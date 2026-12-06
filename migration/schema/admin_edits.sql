-- ════════════════════════════════════════════════════════════════
-- 행정팀 요청 저장 계층 (2026-07-30)
--   Q-8: 변경환불 접수의 **약속기한(info_due_date)** 을 앞으로 입력 → 저장 필요
--        + 처리상태(info_process/info_result/info_complete_date) 확정 전이
--   Q-9: 센터수납의 **달러/페소 분할납부**를 구조화 입력(2칸 + 행 추가)으로 저장
--
--   규약(기존 write_layer.sql·change_log.sql 과 동일):
--     · 멱등키: app.write_audit.idempotency_key UNIQUE → 재요청은 최초 응답 재생(_replay)
--     · 감사: app.write_audit 에 결과 스냅샷 · 에러는 app.db_error_log(error_id 응답)
--     · 예외를 throw 하지 않고 구조화 응답으로 강등(쓰기 의도 유실 금지)
--     · 화이트리스트 컬럼만 UPDATE · PK 는 WHERE 로만(SET 금지)
--     · app.log_change() 호출 → 구전산 역방향 일일동기화(legacy_writeback.py)가 집어감
--   원본 MySQL 은 불변. 여기 쓰기는 전부 Supabase 내부.
--   재실행 안전(idempotent).
-- ════════════════════════════════════════════════════════════════
begin;

create schema if not exists app;

-- 사전조건: 이관된 legacy 테이블
do $$
begin
  if to_regclass('legacy.student_change') is null then
    raise exception 'admin_edits.sql 전제 미충족: legacy.student_change 없음(재이관 먼저)';
  end if;
  if to_regclass('legacy.student_info') is null then
    raise exception 'admin_edits.sql 전제 미충족: legacy.student_info 없음(재이관 먼저)';
  end if;
end $$;

-- ────────────────────────────────────────────────────────────────
-- 0) 공통 헬퍼 — 레거시 날짜칸은 varchar('' · '0000-00-00' 혼재)
-- ────────────────────────────────────────────────────────────────
create or replace function app._ymd_ok(p text) returns boolean
language sql immutable as $$
  select p is null or p = '' or p ~ '^\d{4}-\d{2}-\d{2}$';
$$;

-- ────────────────────────────────────────────────────────────────
-- 1) Q-8 · 변경환불 접수 수정 — app.student_change_set
--    허용 컬럼: info_due_date · info_process · info_result · info_complete_date
--    상태전이 가드: 종결상태(collection/refund/holding/cancel) → 다른 종결상태로의
--      역/횡전이는 p_force 없이는 차단(실수 방지). 대기(''/center/account)→종결은 허용.
--    코스변경 자동 반영(2026-12-06): info_result 를 collection(수금완료)·refund(환급완료)로
--      확정하면, 그 접수가 코스변경(info_course_new_detail 이 기존과 다름)일 때
--      legacy.student_info(수강등록)의 코스를 새 코스로 같은 트랜잭션에서 바꾼다.
--      레거시가 확정 시 하던 것과 같은 모양: course_cate=코스 수, course_info=첫 코스,
--      course_info_detail / course_info_week = 신규 목록(복수면 끝에 ','), s_period=주 합계,
--      주 합계가 바뀌면 s_edate = s_sdate + 7×주 − 1.
--      · 학생 코스가 이미 새 코스면 건너뜀(already) — 재확정·멱등
--      · 학생 코스가 접수 당시(old)와도 다르면 덮어쓰지 않음(student_course_differs, 나중 변경 보호)
-- ────────────────────────────────────────────────────────────────
create or replace function app.student_change_set(
  p_key    text,                       -- 멱등키
  p_idx    bigint,                     -- legacy.student_change.change_idx
  p_patch  jsonb,                      -- {"info_due_date":"2026-08-10", "info_result":"collection", ...}
  p_by     text default 'admin',
  p_force  boolean default false
) returns jsonb
language plpgsql security definer set search_path = app, public, legacy
as $$
declare
  v_allow   text[] := array['info_due_date','info_process','info_result','info_complete_date'];
  v_final   text[] := array['collection','refund','holding','cancel'];
  v_k       text;
  v_v       text;
  v_cur     record;
  v_sets    text[] := '{}';
  v_cols    jsonb  := '{}'::jsonb;
  v_sql     text;
  v_res     jsonb;
  v_err     bigint;
  v_state   text; v_msg text; v_det text; v_hint text; v_ctx text;
  v_sc      record;
  v_si      record;
  v_course  jsonb;
  v_new     text; v_newp text; v_old text; v_oldp text;
  v_ids     text[]; v_wks text[]; v_tot int; v_sfx text; v_ecols jsonb;
begin
  -- 멱등: 같은 키면 최초 결과 재생
  if exists (select 1 from app.write_audit where idempotency_key = p_key) then
    return app._replay(p_key);
  end if;

  if p_idx is null then
    return jsonb_build_object('ok',false,'error','no_pk','message','change_idx 가 필요합니다.');
  end if;
  if p_patch is null or p_patch = '{}'::jsonb then
    return jsonb_build_object('ok',false,'error','empty_patch','message','수정할 값이 없습니다.');
  end if;

  select change_idx, coalesce(info_result,'') info_result, coalesce(info_due_date,'') info_due_date,
         coalesce(info_complete_date,'') info_complete_date, coalesce(k_name,'') k_name
    into v_cur
    from legacy.student_change where change_idx = p_idx;
  if not found then
    return jsonb_build_object('ok',false,'error','not_found','message',format('접수 #%s 를 찾을 수 없습니다.',p_idx));
  end if;

  -- 화이트리스트·형식 검증
  for v_k, v_v in select key, value #>> '{}' from jsonb_each(p_patch) loop
    if not (v_k = any(v_allow)) then
      return jsonb_build_object('ok',false,'error','col_not_allowed',
        'message',format('허용되지 않은 컬럼: %s (허용: %s)',v_k,array_to_string(v_allow,', ')));
    end if;
    if v_k in ('info_due_date','info_complete_date') and not app._ymd_ok(v_v) then
      return jsonb_build_object('ok',false,'error','bad_date',
        'message',format('%s 형식 오류(YYYY-MM-DD): %s',v_k,coalesce(v_v,'null')));
    end if;
    if v_k = 'info_result' and coalesce(v_v,'') <> ''
       and not (v_v = any(array['center','account','collection','refund','holding','cancel'])) then
      return jsonb_build_object('ok',false,'error','bad_result','message',format('허용되지 않은 RESULT: %s',v_v));
    end if;
    v_sets := v_sets || format('%I = %L', v_k, coalesce(v_v,''));
    v_cols := v_cols || jsonb_build_object(v_k, coalesce(v_v,''));
  end loop;

  -- 상태전이 가드(종결 → 다른 종결)
  if p_patch ? 'info_result' and not p_force
     and v_cur.info_result = any(v_final)
     and coalesce(p_patch->>'info_result','') <> v_cur.info_result then
    return jsonb_build_object('ok',false,'error','need_confirm','need_confirm',true,
      'from',v_cur.info_result,'to',p_patch->>'info_result',
      'message',format('이미 %s 로 종결된 건입니다. %s 로 바꾸려면 확인이 필요합니다.',
                        v_cur.info_result, p_patch->>'info_result'));
  end if;

  begin
    v_sql := format('update legacy.student_change set %s where change_idx = %L',
                    array_to_string(v_sets,', '), p_idx);
    execute v_sql;

    -- 구전산 역방향 동기화용 변경로그(화이트리스트 검증은 log_change 내부에서 재확인)
    perform app.log_change('student_change', jsonb_build_object('change_idx',p_idx), v_cols, 'admin_ui', 'update');

    -- 코스변경 확정 → 수강등록(student_info) 코스 자동 갱신
    if coalesce(p_patch->>'info_result','') in ('collection','refund') then
      select s_idx,
             regexp_replace(coalesce(info_course_new_detail,''),'[\s]|,+$','','g') nd,
             regexp_replace(coalesce(info_course_new_period,''),'[\s]|,+$','','g') np,
             regexp_replace(coalesce(info_course_old_detail,''),'[\s]|,+$','','g') od,
             regexp_replace(coalesce(info_course_old_period,''),'[\s]|,+$','','g') op
        into v_sc from legacy.student_change where change_idx = p_idx;
      v_new := v_sc.nd; v_newp := v_sc.np; v_old := v_sc.od; v_oldp := v_sc.op;
      if v_new <> '' and (v_new <> v_old or (v_newp <> '' and v_newp <> v_oldp)) then
        select s_idx, coalesce(course_info,'') ci,
               regexp_replace(coalesce(course_info_detail,''),'[\s]|,+$','','g') cd,
               regexp_replace(coalesce(course_info_week,''),'[\s]|,+$','','g') cw,
               coalesce(s_sdate,'') sd, s_period sp
          into v_si from legacy.student_info where s_idx = v_sc.s_idx;
        v_ids := string_to_array(v_new, ',');
        v_wks := string_to_array(coalesce(nullif(v_newp,''), v_si.cw), ',');
        if v_si.s_idx is null then
          v_course := jsonb_build_object('applied',false,'reason','student_not_found');
        elsif v_si.cd = v_new and v_si.cw = array_to_string(v_wks, ',') then
          v_course := jsonb_build_object('applied',false,'reason','already','course',v_new);
        elsif not (v_si.cd = v_old or v_si.ci = v_old) then
          v_course := jsonb_build_object('applied',false,'reason','student_course_differs',
                        'student_course',v_si.cd,'old',v_old,'new',v_new);
        elsif array_length(v_wks,1) is distinct from array_length(v_ids,1)
              or exists (select 1 from unnest(v_wks) w where w !~ '^\d{1,2}$') then
          v_course := jsonb_build_object('applied',false,'reason','bad_period','new',v_new,'weeks',v_newp);
        else
          select sum(w::int) into v_tot from unnest(v_wks) w;
          v_sfx := case when array_length(v_ids,1) > 1 then ',' else '' end;
          v_ecols := jsonb_build_object('course_cate', array_length(v_ids,1)::text,
                       'course_info', v_ids[1], 'course_info_detail', v_new || v_sfx,
                       'course_info_week', array_to_string(v_wks, ',') || v_sfx, 's_period', v_tot::text);
          update legacy.student_info
             set course_cate = array_length(v_ids,1), course_info = v_ids[1],
                 course_info_detail = v_new || v_sfx,
                 course_info_week = array_to_string(v_wks, ',') || v_sfx,
                 s_period = v_tot
           where s_idx = v_si.s_idx;
          if v_tot is distinct from v_si.sp and v_si.sd ~ '^\d{4}-\d{2}-\d{2}$' then
            update legacy.student_info set s_edate = to_char(v_si.sd::date + v_tot*7 - 1,'YYYY-MM-DD')
             where s_idx = v_si.s_idx;
            v_ecols := v_ecols || jsonb_build_object('s_edate', to_char(v_si.sd::date + v_tot*7 - 1,'YYYY-MM-DD'));
          end if;
          perform app.log_change('student_info', jsonb_build_object('s_idx',v_si.s_idx), v_ecols,
                                 'admin_ui:chgref_confirm', 'update');
          v_course := jsonb_build_object('applied',true,'s_idx',v_si.s_idx,
                        'from',v_si.cd,'to',v_new,'weeks',array_to_string(v_wks, ','),'set',v_ecols);
        end if;
      end if;
    end if;

    v_res := jsonb_build_object('ok',true,'change_idx',p_idx,'patch',v_cols,
                               'name',v_cur.k_name,'by',p_by,'at',now(),'course',v_course);
    insert into app.write_audit(idempotency_key,op,level,result,actor)
      values (p_key,'chgref_set','ok',v_res,p_by);
    return v_res;
  exception when others then
    get stacked diagnostics v_state=RETURNED_SQLSTATE, v_msg=MESSAGE_TEXT,
      v_det=PG_EXCEPTION_DETAIL, v_hint=PG_EXCEPTION_HINT, v_ctx=PG_EXCEPTION_CONTEXT;
    v_err := app._log_error('chgref_set',p_key,jsonb_build_object('change_idx',p_idx),p_patch,
                            v_state,v_msg,v_det,v_hint,v_ctx);
    return jsonb_build_object('ok',false,'error','db_error','error_id',v_err,'message',v_msg);
  end;
end $$;

-- ────────────────────────────────────────────────────────────────
-- 2) Q-9 · 센터수납 분할납부 원장 — app.center_pay_split
--    레거시는 center_pay_amount 1칸뿐이라 "달러$1,800과 페소4,880(=$80)" 같은
--    분할내역이 MEMO 텍스트에만 남아 있었다(실측 1,367건). 구조화해서 보관한다.
--    · 레거시 호환: 합계는 그대로 legacy.student_info.center_pay_* 에 반영
--    · 여기 테이블은 신전산 전용(구전산 스키마 불변)
-- ────────────────────────────────────────────────────────────────
create table if not exists app.center_pay_split (
  split_id   bigserial primary key,
  s_idx      bigint  not null,                    -- legacy.student_info.s_idx
  seq        smallint not null,                   -- 입력 순서(1..n)
  unit       text    not null check (unit in ('dollor','peso','won','usd')),
  amount     numeric(14,2) not null check (amount >= 0),
  note       text,
  pay_date   date,
  created_by text,
  created_at timestamptz not null default now(),
  unique (s_idx, seq)
);
create index if not exists idx_cps_sidx on app.center_pay_split(s_idx);

comment on table app.center_pay_split is
  '센터수납 분할납부 구조화 원장(행정팀 Q-9). 레거시 center_pay_amount 는 합계(그로스)만 보관하므로 내역을 여기 저장.';

-- ────────────────────────────────────────────────────────────────
-- 3) Q-9 · 센터수납 저장 — app.center_pay_set
--    허용 컬럼(legacy.student_info): pay_status · pay_channel · exchange_date ·
--      exchange_rate · center_pay_amount · center_pay_unit · center_pay_date · center_pay_memo
--    p_splits 가 있으면 app.center_pay_split 을 해당 학생 기준으로 교체(전량 재기록).
-- ────────────────────────────────────────────────────────────────
create or replace function app.center_pay_set(
  p_key    text,
  p_sidx   bigint,
  p_patch  jsonb,
  p_splits jsonb default null,        -- [{"unit":"dollor","amount":1800,"note":"현금"},{"unit":"peso","amount":4880}]
  p_by     text default 'admin'
) returns jsonb
language plpgsql security definer set search_path = app, public, legacy
as $$
declare
  v_allow text[] := array['pay_status','pay_channel','exchange_date','exchange_rate',
                          'center_pay_amount','center_pay_unit','center_pay_date','center_pay_memo'];
  v_k text; v_v text;
  v_sets text[] := '{}';
  v_cols jsonb := '{}'::jsonb;
  v_res jsonb; v_err bigint; v_n int := 0;
  v_item jsonb; v_seq smallint := 0;
  v_name text;
  v_state text; v_msg text; v_det text; v_hint text; v_ctx text;
begin
  if exists (select 1 from app.write_audit where idempotency_key = p_key) then
    return app._replay(p_key);
  end if;
  if p_sidx is null then
    return jsonb_build_object('ok',false,'error','no_pk','message','s_idx 가 필요합니다.');
  end if;

  select coalesce(e_name, k_name, '') into v_name from legacy.student_info where s_idx = p_sidx;
  if not found then
    return jsonb_build_object('ok',false,'error','not_found','message',format('학생 #%s 없음',p_sidx));
  end if;

  for v_k, v_v in select key, value #>> '{}' from jsonb_each(coalesce(p_patch,'{}'::jsonb)) loop
    if not (v_k = any(v_allow)) then
      return jsonb_build_object('ok',false,'error','col_not_allowed',
        'message',format('허용되지 않은 컬럼: %s',v_k));
    end if;
    if v_k in ('exchange_date','center_pay_date') and not app._ymd_ok(v_v) then
      return jsonb_build_object('ok',false,'error','bad_date',
        'message',format('%s 형식 오류(YYYY-MM-DD): %s',v_k,coalesce(v_v,'null')));
    end if;
    if v_k = 'pay_status' and coalesce(v_v,'') <> '' and not (upper(v_v) = any(array['N','Y','X','R'])) then
      return jsonb_build_object('ok',false,'error','bad_status',
        'message',format('pay_status 는 N/Y/X/R 만 허용: %s',v_v));
    end if;
    if v_k = 'center_pay_unit' and coalesce(v_v,'') <> ''
       and not (lower(v_v) = any(array['dollor','peso','won','usd'])) then
      return jsonb_build_object('ok',false,'error','bad_unit','message',format('허용되지 않은 단위: %s',v_v));
    end if;
    v_sets := v_sets || format('%I = %L', v_k, coalesce(v_v,''));
    v_cols := v_cols || jsonb_build_object(v_k, coalesce(v_v,''));
  end loop;

  begin
    if array_length(v_sets,1) > 0 then
      execute format('update legacy.student_info set %s where s_idx = %L',
                     array_to_string(v_sets,', '), p_sidx);
      perform app.log_change('student_info', jsonb_build_object('s_idx',p_sidx), v_cols, 'admin_ui', 'update');
    end if;

    if p_splits is not null then                 -- 분할내역 전량 교체
      delete from app.center_pay_split where s_idx = p_sidx;
      for v_item in select * from jsonb_array_elements(p_splits) loop
        v_seq := v_seq + 1;
        insert into app.center_pay_split(s_idx,seq,unit,amount,note,pay_date,created_by)
        values (p_sidx, v_seq,
                lower(coalesce(v_item->>'unit','peso')),
                coalesce(nullif(regexp_replace(coalesce(v_item->>'amount','0'),'[^0-9.]','','g'),'')::numeric,0),
                nullif(v_item->>'note',''),
                case when app._ymd_ok(v_item->>'pay_date') and coalesce(v_item->>'pay_date','')<>''
                     then (v_item->>'pay_date')::date else null end,
                p_by);
        v_n := v_n + 1;
      end loop;
    end if;

    v_res := jsonb_build_object('ok',true,'s_idx',p_sidx,'name',v_name,'patch',v_cols,
                               'splits',v_n,'by',p_by,'at',now());
    insert into app.write_audit(idempotency_key,op,level,result,actor)
      values (p_key,'center_pay_set','ok',v_res,p_by);
    return v_res;
  exception when others then
    get stacked diagnostics v_state=RETURNED_SQLSTATE, v_msg=MESSAGE_TEXT,
      v_det=PG_EXCEPTION_DETAIL, v_hint=PG_EXCEPTION_HINT, v_ctx=PG_EXCEPTION_CONTEXT;
    v_err := app._log_error('center_pay_set',p_key,jsonb_build_object('s_idx',p_sidx),
                            jsonb_build_object('patch',p_patch,'splits',p_splits),
                            v_state,v_msg,v_det,v_hint,v_ctx);
    return jsonb_build_object('ok',false,'error','db_error','error_id',v_err,'message',v_msg);
  end;
end $$;

-- 분할내역 조회(화면 프리필용)
create or replace function app.center_pay_split_list(p_sidx bigint) returns jsonb
language sql stable security definer set search_path = app as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'seq',seq,'unit',unit,'amount',amount,'note',note,
           'pay_date',to_char(pay_date,'YYYY-MM-DD')) order by seq), '[]'::jsonb)
    from app.center_pay_split where s_idx = p_sidx;
$$;

-- RLS: 서버(pg 직접접속·service 역할)만 사용. anon 직접 호출은 막는다.
alter table app.center_pay_split enable row level security;
revoke all on function app.student_change_set(text,bigint,jsonb,text,boolean) from public, anon;
revoke all on function app.center_pay_set(text,bigint,jsonb,jsonb,text) from public, anon;
revoke all on function app.center_pay_split_list(bigint) from anon;

commit;
