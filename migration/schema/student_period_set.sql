-- 학생 정보 수정(STUDENT MANAGEMENT INFORMATION) — PERIOD 저장  (2026-12-18)
--   legacy.student_info(Supabase 사본)의 s_sdate·s_edate·s_period 만 고친다. 구전산 MySQL 은 불변
--   (역방향 반영은 app.change_log → legacy_writeback.py 로 별도·수동).
--   1코스 학생이면 course_info_week 도 같은 주 수로 맞춘다(여러 코스는 코스별 주 수를 건드리지 않음).
--   멱등: 같은 p_key 재요청은 최초 결과 재생(app.write_audit).
--   기숙사 예약은 자동으로 바꾸지 않는다 — 화면에서 '기숙사 재설정 필요' 안내.
create or replace function app.student_period_set(
  p_key text, p_sidx bigint, p_sdate text, p_edate text, p_weeks int, p_by text default 'admin')
returns jsonb language plpgsql security definer
set search_path to 'app','public','legacy'
as $$
declare
  v_cur record; v_cols jsonb := '{}'::jsonb; v_res jsonb; v_one boolean; v_err bigint;
  v_state text; v_msg text; v_det text; v_hint text; v_ctx text;
begin
  if exists (select 1 from app.write_audit where idempotency_key = p_key) then
    return app._replay(p_key);
  end if;
  if p_sidx is null then
    return jsonb_build_object('ok',false,'error','no_pk','message','s_idx 가 필요합니다.');
  end if;
  if not app._ymd_ok(p_sdate) or not app._ymd_ok(p_edate) then
    return jsonb_build_object('ok',false,'error','bad_date','message','시작일·종료일 형식은 YYYY-MM-DD 입니다.');
  end if;
  if p_edate::date < p_sdate::date then
    return jsonb_build_object('ok',false,'error','bad_range','message','종료일이 시작일보다 빠릅니다.');
  end if;
  if p_weeks is null or p_weeks < 1 or p_weeks > 52 then
    return jsonb_build_object('ok',false,'error','bad_weeks','message','주 수는 1~52 입니다.');
  end if;

  select s_idx, coalesce(s_sdate,'') sd, coalesce(s_edate,'') ed, s_period sp,
         coalesce(course_cate,1) cc, coalesce(course_info_week,'') cw, coalesce(e_name,'') nm
    into v_cur from legacy.student_info where s_idx = p_sidx;
  if not found then
    return jsonb_build_object('ok',false,'error','not_found','message',format('학생 #%s 를 찾을 수 없습니다.',p_sidx));
  end if;
  v_one := v_cur.cc <= 1 and position(',' in rtrim(v_cur.cw, ', ')) = 0;

  if v_cur.sd is distinct from p_sdate then v_cols := v_cols || jsonb_build_object('s_sdate',p_sdate); end if;
  if v_cur.ed is distinct from p_edate then v_cols := v_cols || jsonb_build_object('s_edate',p_edate); end if;
  if v_cur.sp is distinct from p_weeks then v_cols := v_cols || jsonb_build_object('s_period',p_weeks::text); end if;
  if v_one and rtrim(v_cur.cw, ', ') is distinct from p_weeks::text then
    v_cols := v_cols || jsonb_build_object('course_info_week',p_weeks::text);
  end if;

  begin
    if v_cols <> '{}'::jsonb then
      update legacy.student_info
         set s_sdate = p_sdate, s_edate = p_edate, s_period = p_weeks,
             course_info_week = case when v_one then p_weeks::text else course_info_week end
       where s_idx = p_sidx;
      perform app.log_change('student_info', jsonb_build_object('s_idx',p_sidx), v_cols, 'admin_ui:student_edit', 'update');
    end if;
    v_res := jsonb_build_object('ok',true,'s_idx',p_sidx,'name',v_cur.nm,'changed',v_cols,
               'unchanged', v_cols = '{}'::jsonb,
               'dates_changed', (v_cols ? 's_sdate') or (v_cols ? 's_edate'),
               'before', jsonb_build_object('s_sdate',v_cur.sd,'s_edate',v_cur.ed,'s_period',v_cur.sp),
               'by',p_by,'at',now());
    insert into app.write_audit(idempotency_key,op,level,result,actor)
      values (p_key,'student_period_set','ok',v_res,p_by);
    return v_res;
  exception when others then
    get stacked diagnostics v_state=RETURNED_SQLSTATE, v_msg=MESSAGE_TEXT,
      v_det=PG_EXCEPTION_DETAIL, v_hint=PG_EXCEPTION_HINT, v_ctx=PG_EXCEPTION_CONTEXT;
    v_err := app._log_error('student_period_set',p_key,jsonb_build_object('s_idx',p_sidx),
               jsonb_build_object('s_sdate',p_sdate,'s_edate',p_edate,'s_period',p_weeks),
               v_state,v_msg,v_det,v_hint,v_ctx);
    return jsonb_build_object('ok',false,'error','db_error','error_id',v_err,'message',v_msg);
  end;
end $$;
