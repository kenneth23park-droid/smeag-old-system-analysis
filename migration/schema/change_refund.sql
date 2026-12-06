-- ════════════════════════════════════════════════════════════════
-- 변경·환불 신청서 (A2) — 기존 등록 비용 기준 계산 (2026-12-06)
--   요구: "환불신청 및 코스변경 시 기존 등록된 교육비·로컬비용·비자비용으로 반영해서
--          환불 및 코스 변경해야 한다."
--
--   화면: 변경·환불·홀딩 접수 「➕ 변경/환불 신청」, 학생 상세 「변경/환불 신청서」
--         → GET  /api/edit?op=feebase&sidx=N      (기존 등록 비용 기준선 조회)
--         → POST /api/edit {op:'chgref_new', sidx, data, idem, force?}
--                → app.student_change_create
--
--   기준선(서버 api/edit.js 가 조립, 화면은 수정만 가능):
--     교육비  : student_info.fee_regist1 / fee_class1 / fee_dorm1 / fee_special1(할인)
--     로컬비용: student_info.fee_gac_local(LOCAL COSTS, 주통화)
--               + 지난 변경환불 접수의 ETC 항목(info_etc_title/price, 페소) 중 비자 외 항목
--               + student_payment 현지납부 항목(페소)
--     비자비용: 위 ETC 항목/student_payment 중 SSP·VISA·I-CARD·ACR·CRTV
--
--   저장
--     · legacy.student_change(Supabase 사본)에 900,000,001~ 대역으로 1행 생성
--       (구전산 MySQL AUTO_INCREMENT 27,046~ 과 겹치지 않음. 원본 MySQL 불변)
--     · app.student_change_fees 에 줄별 스냅샷(기존·공제·신규·결과) 보존
--       → 나중에 학생 비용이 바뀌어도 "그때 무엇을 기준으로 계산했는지" 남는다
--     · 결과(환불액·차액)는 화면 값을 믿지 않고 여기서 줄별로 다시 계산한다
--   안전장치: 멱등키(write_audit UNIQUE) · 같은 학생·같은 유형 미종결 건 있으면 need_confirm
--   지급 통화·환율(2026-12-06 추가): p_data.fx = {target, rates:{unit:rate}, time, source}
--     · 서버(api/edit.js)가 학생 국적으로 지급 통화를 정한다: kor=KRW, jap=JPY, 그 외=USD
--     · 환율은 Wise 실시간(wise.com/rates/live). 통화별 결과 × 환율 합 = combined(지급 통화)
--     · fx 가 있으면 info_refund_amount / change_gap_price 는 combined(지급 통화) 값
--   재실행 안전(create if not exists / or replace).
-- ════════════════════════════════════════════════════════════════
begin;

create schema if not exists app;

create sequence if not exists app.student_change_new_idx start with 900000001 minvalue 900000001;

create table if not exists app.student_change_fees (
  change_idx   bigint primary key,
  s_idx        bigint not null,
  kind         text   not null check (kind in ('change','refund')),
  main_unit    text   not null default '$',
  lines        jsonb  not null,          -- [{key,label,group,unit,registered,deducted,new,result,src}]
  totals       jsonb  not null,          -- {"<unit>":{"registered":..,"deducted":..,"new":..,"result":..}}
  calc         jsonb  not null default '{}'::jsonb,  -- 기준일·사용주수·총주수·규칙 등
  idem         text   unique not null,
  created_by   text,
  created_at   timestamptz not null default now()
);
create index if not exists idx_scf_sidx on app.student_change_fees(s_idx);
comment on table app.student_change_fees is
  '변경/환불 신청 시 기준이 된 기존 등록 비용(교육비·로컬·비자)과 줄별 계산 스냅샷.';

create or replace function app.student_change_create(
  p_key   text,
  p_sidx  bigint,
  p_data  jsonb,
  p_by    text default 'admin',
  p_force boolean default false
) returns jsonb
language plpgsql security definer set search_path = app, public, legacy
as $$
declare
  v_kind  text := lower(coalesce(p_data->>'kind',''));
  v_st    record;
  v_line  jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_tot   jsonb := '{}'::jsonb;
  v_unit  text; v_reg numeric; v_ded numeric; v_new numeric; v_res numeric;
  v_main  text := coalesce(nullif(p_data->>'main_unit',''),'$');
  v_mainres numeric := 0; v_tuigap numeric := 0; v_dormgap numeric := 0;
  v_etc_t text[] := '{}'; v_etc_p text[] := '{}';
  v_idx   bigint;
  v_now   timestamp := now() at time zone 'Asia/Manila';
  v_open  jsonb;
  v_row   jsonb;
  v_out   jsonb; v_err bigint;
  v_state text; v_msg text; v_det text; v_hint text; v_ctx text;
  v_fx    jsonb := case when jsonb_typeof(p_data->'fx')='object' and jsonb_typeof(p_data->'fx'->'rates')='object' then p_data->'fx' end;
  v_comb  numeric; v_u text; v_rate numeric;
  num constant text := '[^0-9.\-]';
begin
  if exists (select 1 from app.write_audit where idempotency_key = p_key) then
    return app._replay(p_key);
  end if;
  if v_kind not in ('change','refund') then
    return jsonb_build_object('ok',false,'error','bad_kind','message','유형은 change 또는 refund 입니다.');
  end if;

  select s_idx, coalesce(uhak_id,'') uhak_id, coalesce(nullif(k_name,''),e_name,'') k_name,
         coalesce(e_name,'') e_name, upper(coalesce(s_campus,'')) campus,
         coalesce(course_info,'') course_info, coalesce(course_info_week,'') course_week,
         coalesce(s_sdate::text,'') s_sdate, coalesce(s_edate::text,'') s_edate,
         coalesce(s_period::text,'') s_period
    into v_st from legacy.student_info where s_idx = p_sidx;
  if not found then
    return jsonb_build_object('ok',false,'error','not_found','message',format('학생 #%s 를 찾을 수 없습니다.',p_sidx));
  end if;

  if jsonb_typeof(p_data->'lines') <> 'array' or jsonb_array_length(p_data->'lines') = 0 then
    return jsonb_build_object('ok',false,'error','no_lines','message','비용 줄이 없습니다.');
  end if;
  if jsonb_array_length(p_data->'lines') > 60 then
    return jsonb_build_object('ok',false,'error','too_many_lines','message','비용 줄은 60개까지입니다.');
  end if;
  if coalesce(p_data->>'base_date','') <> '' and not app._ymd_ok(p_data->>'base_date') then
    return jsonb_build_object('ok',false,'error','bad_date','message','기준일 형식은 YYYY-MM-DD 입니다.');
  end if;

  -- 줄별 재계산(화면 값 불신): 환불=기존−공제, 변경=신규−기존
  for v_line in select * from jsonb_array_elements(p_data->'lines') loop
    v_unit := lower(coalesce(nullif(v_line->>'unit',''),v_main));
    v_reg  := coalesce(nullif(regexp_replace(coalesce(v_line->>'registered',''),num,'','g'),'')::numeric,0);
    v_ded  := coalesce(nullif(regexp_replace(coalesce(v_line->>'deducted',''),num,'','g'),'')::numeric,0);
    v_new  := coalesce(nullif(regexp_replace(coalesce(v_line->>'new',''),num,'','g'),'')::numeric,v_reg);
    v_res  := case when v_kind='refund' then v_reg - v_ded else v_new - v_reg end;
    v_lines := v_lines || jsonb_build_object(
      'key',left(coalesce(v_line->>'key',''),40),'label',left(coalesce(v_line->>'label',''),80),
      'group',left(coalesce(v_line->>'group',''),20),'unit',v_unit,
      'registered',v_reg,'deducted',case when v_kind='refund' then v_ded end,
      'new',case when v_kind='change' then v_new end,'result',v_res,
      'src',left(coalesce(v_line->>'src',''),80));
    v_tot := jsonb_set(v_tot, array[v_unit], jsonb_build_object(
      'registered', coalesce((v_tot->v_unit->>'registered')::numeric,0) + v_reg,
      'deducted',   coalesce((v_tot->v_unit->>'deducted')::numeric,0) + case when v_kind='refund' then v_ded else 0 end,
      'new',        coalesce((v_tot->v_unit->>'new')::numeric,0) + case when v_kind='change' then v_new else 0 end,
      'result',     coalesce((v_tot->v_unit->>'result')::numeric,0) + v_res), true);
    if v_unit = lower(v_main) then v_mainres := v_mainres + v_res; end if;
    if v_line->>'key' = 'tuition' then v_tuigap := v_res; end if;
    if v_line->>'key' = 'dorm'    then v_dormgap := v_res; end if;
    -- 페소 등 부통화 줄(로컬·비자)은 레거시 ETC 칸(title/price 개행목록)에도 남긴다
    if v_unit <> lower(v_main) and v_res <> 0 then
      v_etc_t := v_etc_t || left(coalesce(v_line->>'label',''),60);
      v_etc_p := v_etc_p || (v_res::text);
    end if;
  end loop;

  -- 지급 통화 합산(Wise 환율). 환율 없는 통화가 하나라도 있으면 합산하지 않는다.
  if v_fx is not null then
    v_comb := 0;
    for v_u in select jsonb_object_keys(v_tot) loop
      v_rate := nullif(v_fx->'rates'->>v_u,'')::numeric;
      if v_rate is null or v_rate <= 0 then v_comb := null; exit; end if;
      v_comb := v_comb + (v_tot->v_u->>'result')::numeric * v_rate;
    end loop;
    if v_comb is not null then
      v_comb := round(v_comb, case when v_fx->>'target' = 'USD' then 2 else 0 end);
    end if;
  end if;

  -- 같은 학생·같은 유형의 미종결 접수가 있으면 확인
  select jsonb_agg(jsonb_build_object('change_idx',change_idx,'apply_date',apply_date,'result',info_result))
    into v_open
    from (select change_idx, apply_date, info_result from legacy.student_change
           where s_idx = p_sidx
             and coalesce(info_result,'') not in ('collection','refund','holding','cancel')
             and coalesce(info_complete_date,'') = ''
             and case when v_kind='refund' then coalesce(info_refund_amount,'') <> ''
                      else coalesce(change_gap_price,'') <> '' end
             and left(coalesce(apply_date,''),10) >= to_char(v_now - interval '180 days','YYYY-MM-DD')
           order by change_idx desc limit 5) o;
  if v_open is not null and not p_force then
    return jsonb_build_object('ok',false,'error','need_confirm','open',v_open,
      'message','이 학생에게 아직 처리되지 않은 같은 유형의 접수가 있습니다. 그래도 새로 접수할까요?');
  end if;

  begin
    v_idx := nextval('app.student_change_new_idx');
    v_row := jsonb_build_object(
      'change_idx', v_idx, 's_idx', p_sidx, 'uhak_id', v_st.uhak_id, 'k_name', v_st.k_name,
      'origin_period', case when v_st.s_sdate<>'' then v_st.s_sdate||'~'||v_st.s_edate||'('||v_st.s_period||'weeks)' else '' end,
      'info_course_old_detail', v_st.course_info, 'info_course_old_period', v_st.course_week,
      'exchange_rate', left(coalesce(p_data->>'exchange_rate',''),10),
      'info_process', 'normal', 'info_result', '', 'info_due_date', coalesce(nullif(p_data->>'due_date',''),''),
      'apply_date', to_char(v_now,'YYYY-MM-DD(HH24:MI:SS)'),
      'apply_sme_campus', v_st.campus, 'apply_sme_manager', p_by, 'apply_sme_manager_id', p_by,
      'change_comment', left(coalesce(p_data->>'comment',''),2000),
      'info_etc_title', array_to_string(v_etc_t, E'\n'),
      'info_etc_price', left(array_to_string(v_etc_p, E'\n'),200),
      'info_etc_note', case when array_length(v_etc_t,1) > 0 then '기존 등록 로컬·비자비용 기준 차액/환불(신전산)' else '' end);
    if v_kind = 'change' then
      v_row := v_row || jsonb_build_object(
        'info_course_new_detail', left(coalesce(p_data->>'new_course',''),50),
        'info_course_new_period', left(coalesce(p_data->>'new_weeks',''),50),
        'course_gap_price', v_tuigap::text, 'dorm_gap_price', v_dormgap::text,
        'change_gap_price', coalesce(v_comb, v_mainres)::text);
    else
      v_row := v_row || jsonb_build_object(
        'info_refund_course_detail', v_st.course_info,
        'info_refund_course_period', left(coalesce(p_data->>'remain_weeks',''),50),
        'info_refund_amount', greatest(coalesce(v_comb, v_mainres),0)::text,
        'info_refund_date', coalesce(nullif(p_data->>'base_date',''),to_char(v_now,'YYYY-MM-DD')),
        'info_refund_note', left(coalesce(p_data->>'note',''),2000));
    end if;

    insert into legacy.student_change
      select * from jsonb_populate_record(null::legacy.student_change, v_row);

    insert into app.student_change_fees(change_idx,s_idx,kind,main_unit,lines,totals,calc,idem,created_by)
      values (v_idx, p_sidx, v_kind, v_main, v_lines, v_tot,
              coalesce(p_data->'calc','{}'::jsonb) || jsonb_build_object('base_date',p_data->>'base_date',
                'fx',v_fx,'combined',v_comb,'pay_currency',v_fx->>'target'),
              p_key, p_by);
    perform app.log_change('student_change', jsonb_build_object('change_idx',v_idx), v_row - 'change_idx',
                           'admin_ui:student_change_create', 'insert');

    v_out := jsonb_build_object('ok',true,'change_idx',v_idx,'s_idx',p_sidx,'kind',v_kind,
               'name',v_st.k_name,'main_unit',v_main,'main_result',v_mainres,'totals',v_tot,
               'pay_currency',v_fx->>'target','combined',v_comb,'fx',v_fx,
               'forced',(v_open is not null),'by',p_by,'at',now());
    insert into app.write_audit(idempotency_key,op,level,result,actor)
      values (p_key,'chgref_create','ok',v_out,p_by);
    return v_out;
  exception when others then
    get stacked diagnostics v_state=RETURNED_SQLSTATE, v_msg=MESSAGE_TEXT,
      v_det=PG_EXCEPTION_DETAIL, v_hint=PG_EXCEPTION_HINT, v_ctx=PG_EXCEPTION_CONTEXT;
    v_err := app._log_error('chgref_create',p_key,jsonb_build_object('s_idx',p_sidx),
                            jsonb_build_object('data',p_data),v_state,v_msg,v_det,v_hint,v_ctx);
    return jsonb_build_object('ok',false,'error','db_error','error_id',v_err,'message',v_msg);
  end;
end $$;

revoke all on function app.student_change_create(text,bigint,jsonb,text,boolean) from public, anon, authenticated;
grant execute on function app.student_change_create(text,bigint,jsonb,text,boolean) to service_role;

commit;
