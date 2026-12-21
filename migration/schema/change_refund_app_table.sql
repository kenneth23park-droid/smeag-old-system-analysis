-- ════════════════════════════════════════════════════════════════
-- 변경·환불 신규 접수 → 별도 테이블 app.student_change (2026-12-21)
--   배경: 테스트 모드 잠금(legacy_readonly.sql, 12-18) 이후 신청서 저장이
--         legacy.student_change INSERT 에서 막혀 접수 목록에 나오지 않았다(예: hong seul).
--   결정(사용자 12-21): 신전산 접수는 별도 테이블에 저장, 과거 데이터는 그대로 조회 전용.
--     · app.student_change            = legacy.student_change 와 같은 모양(900,000,001~ 대역)
--     · app.v_student_change          = legacy ∪ app (목록·이력·중복확인은 이 뷰를 읽는다)
--     · app.student_change_create     → app.student_change 에 INSERT
--     · app.student_change_set        → 행이 app 쪽이면 app 를, 아니면 legacy 를 UPDATE
--                                       (legacy 행은 여전히 잠금 → 423 안내)
--       확정 시 코스 자동 갱신(legacy.student_info)이 잠금이면 건너뛰고 course.reason='legacy_readonly'
--   재실행 안전.
-- ════════════════════════════════════════════════════════════════
begin;
create table if not exists app.student_change (like legacy.student_change including all);
do $$ begin
  if not exists (select 1 from pg_constraint where conname='student_change_new_band' and conrelid='app.student_change'::regclass) then
    alter table app.student_change add constraint student_change_new_band check (change_idx >= 900000001);
  end if; end $$;
create index if not exists idx_app_sc_sidx on app.student_change(s_idx);
comment on table app.student_change is '신전산 변경/환불 접수(테스트 모드 포함). 과거분은 legacy.student_change. 둘을 합친 뷰 = app.v_student_change';
create or replace view app.v_student_change as
  select * from legacy.student_change
  union all
  select * from app.student_change;

CREATE OR REPLACE FUNCTION app.student_change_create(p_key text, p_sidx bigint, p_data jsonb, p_by text DEFAULT 'admin'::text, p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'legacy'
AS $function$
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
    from (select change_idx, apply_date, info_result from app.v_student_change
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

    insert into app.student_change
      select * from jsonb_populate_record(null::app.student_change, v_row);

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
end $function$;

CREATE OR REPLACE FUNCTION app.student_change_set(p_key text, p_idx bigint, p_patch jsonb, p_by text DEFAULT 'admin'::text, p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'legacy'
AS $function$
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
    from app.v_student_change where change_idx = p_idx;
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
    v_sql := format('update %s set %s where change_idx = %L',
                    case when exists (select 1 from app.student_change where change_idx = p_idx)
                         then 'app.student_change' else 'legacy.student_change' end,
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
        into v_sc from app.v_student_change where change_idx = p_idx;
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
          begin  -- 테스트 모드: legacy.student_info 잠금이면 코스 갱신만 건너뛰고 확정은 저장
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
          exception when others then
            if sqlerrm like 'LEGACY_READONLY%' then
              v_course := jsonb_build_object('applied',false,'reason','legacy_readonly','from',v_si.cd,'new',v_new);
            else raise; end if;
          end;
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
end $function$;

commit;
