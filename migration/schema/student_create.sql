-- ════════════════════════════════════════════════════════════════
-- 학생 신규 등록 — app.student_create  (2026-12-05)
--   화면: 수강등록관리 「🧾 신규 등록 신청」 → POST /api/edit {op:'student'}
--   레거시 대응: student_modify.php(lesson_form) 의 학생·과정·기숙사 칸.
--                요금/인보이스 칸은 여기서 받지 않는다(인보이스 발행 경로 별도).
--
--   안전장치
--     · 멱등키: app.write_audit.idempotency_key UNIQUE → 같은 키 재요청은 최초 결과 재생
--     · 중복 의심(같은 영문이름 + 같은 시작일, 취소 제외) → need_confirm, force 로만 통과
--     · 화이트리스트 컬럼만 입력. 날짜는 YYYY-MM-DD 검증.
--     · s_idx 는 신전산 전용 대역(900,000,001~)에서 발급 → 구전산 MySQL AUTO_INCREMENT 와
--       절대 겹치지 않는다(구전산이 병행 운용 중이라 같은 번호를 쓰면 역반영 때 충돌).
--     · app.student_created 에 발급 이력(누가·언제·멱등키). change_log 에 op='insert' 기록.
--       ※ 현재 역방향 동기화(legacy_writeback.py)는 update 만 소비 → 신규 학생은
--         구전산 MySQL 로 자동 복사되지 않는다(원본 불변 원칙 유지). 필요 시 별도 결정.
--   재실행 안전(create if not exists / or replace).
-- ════════════════════════════════════════════════════════════════
begin;

create schema if not exists app;

create sequence if not exists app.student_new_idx start with 900000001 minvalue 900000001;

create table if not exists app.student_created (
  s_idx       bigint primary key,
  idem        text unique not null,
  created_by  text,
  created_at  timestamptz not null default now(),
  payload     jsonb not null
);
comment on table app.student_created is
  '신전산에서 신규 등록한 학생(legacy.student_info 에 900,000,001~ 대역으로 생성). 구전산 미반영.';

create or replace function app.student_create(
  p_key   text,
  p_data  jsonb,
  p_by    text default 'admin',
  p_force boolean default false
) returns jsonb
language plpgsql security definer set search_path = app, public, legacy
as $$
declare
  v_allow text[] := array[
    'k_name','e_name','s_gender','s_age','s_jumin','s_nation','s_tel','s_addr',
    'uhak_id','uhak_consult','uhak_phone',
    's_campus','r_campus','course_cate','course_info','course_info_week','course_module',
    's_sdate','s_edate','s_period','s_departure','s_flight',
    'r_limit','room_info','s_health','pre_pay','pay_channel','s_info','comment','now_status',
    -- 2026-12-06 레거시 폼 동일화: 그룹·인보이스양식·다중코스·계좌·신청일
    'group_id','invoice_form','course_info_detail','bank_name','bank_account','s_regdate',
    -- 2026-12-17 등록 시 자동 계산 조건: 입학금(재등록 면제 0)·수업료·기숙사비·센터납부 환율(일본 0.4)
    'fee_regist1','fee_class1','fee_dorm1','exchange_rate'];
  v_k text; v_v text;
  v_row jsonb := '{}'::jsonb;
  v_idx bigint;
  v_dup jsonb;
  v_res jsonb; v_err bigint;
  v_state text; v_msg text; v_det text; v_hint text; v_ctx text;
begin
  if exists (select 1 from app.write_audit where idempotency_key = p_key) then
    return app._replay(p_key);
  end if;

  for v_k, v_v in select key, value #>> '{}' from jsonb_each(coalesce(p_data,'{}'::jsonb)) loop
    if not (v_k = any(v_allow)) then
      return jsonb_build_object('ok',false,'error','col_not_allowed','message',format('허용되지 않은 칸: %s',v_k));
    end if;
    v_row := v_row || jsonb_build_object(v_k, btrim(coalesce(v_v,'')));
  end loop;

  -- 필수값
  if coalesce(v_row->>'e_name','') = '' then
    return jsonb_build_object('ok',false,'error','required','field','e_name','message','영문 이름은 필수입니다.');
  end if;
  if coalesce(v_row->>'s_gender','') not in ('M','F') then
    return jsonb_build_object('ok',false,'error','required','field','s_gender','message','성별(M/F)은 필수입니다.');
  end if;
  if coalesce(v_row->>'s_campus','') = '' then
    return jsonb_build_object('ok',false,'error','required','field','s_campus','message','캠퍼스는 필수입니다.');
  end if;
  if not app._ymd_ok(v_row->>'s_sdate') or coalesce(v_row->>'s_sdate','') = '' then
    return jsonb_build_object('ok',false,'error','bad_date','field','s_sdate','message','시작일(YYYY-MM-DD)은 필수입니다.');
  end if;
  if not app._ymd_ok(v_row->>'s_edate') or coalesce(v_row->>'s_edate','') = '' then
    return jsonb_build_object('ok',false,'error','bad_date','field','s_edate','message','종료일(YYYY-MM-DD)은 필수입니다.');
  end if;
  if (v_row->>'s_edate') < (v_row->>'s_sdate') then
    return jsonb_build_object('ok',false,'error','bad_range','field','s_edate','message','종료일이 시작일보다 빠릅니다.');
  end if;
  if coalesce(v_row->>'s_departure','') <> '' and not app._ymd_ok(v_row->>'s_departure') then
    return jsonb_build_object('ok',false,'error','bad_date','field','s_departure','message','출발일 형식은 YYYY-MM-DD 입니다.');
  end if;

  -- 중복 의심: 같은 영문이름(대소문자·공백 무시) + 같은 시작일, 취소/납부취소 제외
  select jsonb_agg(jsonb_build_object('s_idx',s_idx,'e_name',e_name,'k_name',k_name,
                                      'uhak_id',uhak_id,'s_campus',s_campus,'now_status',now_status))
    into v_dup
    from (select s_idx,e_name,k_name,uhak_id,s_campus,now_status
            from legacy.student_info
           where lower(regexp_replace(coalesce(e_name,''),'\s+','','g'))
                 = lower(regexp_replace(v_row->>'e_name','\s+','','g'))
             and s_sdate::text = v_row->>'s_sdate'
             and coalesce(now_status::text,'') not in ('cancel','paycancel')
           limit 5) d;
  if v_dup is not null and not p_force then
    return jsonb_build_object('ok',false,'error','need_confirm','dups',v_dup,
      'message','같은 이름·같은 시작일 학생이 이미 있습니다. 그래도 등록할까요?');
  end if;

  begin
    v_idx := nextval('app.student_new_idx');
    v_row := v_row || jsonb_build_object(
      's_idx', v_idx,
      'now_status', coalesce(nullif(v_row->>'now_status',''),'normal'),
      's_state', 'Y',
      's_regdate', case when app._ymd_ok(v_row->>'s_regdate') and coalesce(v_row->>'s_regdate','')<>''
                        then v_row->>'s_regdate' else to_char(now() at time zone 'Asia/Manila','YYYY-MM-DD') end,
      's_date', to_char(now() at time zone 'Asia/Manila','YYYY-MM-DD'),
      'maker_id', p_by, 'maker_name', p_by);
    if coalesce(v_row->>'s_period','') = '' then
      v_row := v_row || jsonb_build_object('s_period',
        ceil((((v_row->>'s_edate')::date - (v_row->>'s_sdate')::date) + 1) / 7.0)::int);
    end if;

    -- 컬럼 타입은 레거시 사본 정의를 그대로 따른다(jsonb_populate_record 가 캐스팅).
    insert into legacy.student_info
      select * from jsonb_populate_record(null::legacy.student_info, v_row);

    insert into app.student_created(s_idx, idem, created_by, payload)
      values (v_idx, p_key, p_by, v_row);
    perform app.log_change('student_info', jsonb_build_object('s_idx',v_idx), v_row - 's_idx',
                           'admin_ui:student_create', 'insert');

    v_res := jsonb_build_object('ok',true,'s_idx',v_idx,'e_name',v_row->>'e_name',
                                'k_name',v_row->>'k_name','by',p_by,'at',now(),
                                'forced', (v_dup is not null));
    insert into app.write_audit(idempotency_key,op,level,result,actor)
      values (p_key,'student_create','ok',v_res,p_by);
    return v_res;
  exception when others then
    get stacked diagnostics v_state=RETURNED_SQLSTATE, v_msg=MESSAGE_TEXT,
      v_det=PG_EXCEPTION_DETAIL, v_hint=PG_EXCEPTION_HINT, v_ctx=PG_EXCEPTION_CONTEXT;
    v_err := app._log_error('student_create',p_key,jsonb_build_object('e_name',v_row->>'e_name'),
                            jsonb_build_object('data',p_data),v_state,v_msg,v_det,v_hint,v_ctx);
    return jsonb_build_object('ok',false,'error','db_error','error_id',v_err,'message',v_msg);
  end;
end $$;

revoke all on function app.student_create(text,jsonb,text,boolean) from public, anon, authenticated;
grant execute on function app.student_create(text,jsonb,text,boolean) to service_role;

commit;
