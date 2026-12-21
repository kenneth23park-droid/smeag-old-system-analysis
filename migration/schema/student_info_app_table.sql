-- ════════════════════════════════════════════════════════════════
-- 신규 학생 등록 → 별도 테이블 app.student_info (2026-12-21)
--   배경: 테스트 모드 잠금(legacy_readonly.sql, 12-18) 후 student_create 의 legacy.student_info INSERT 가 막힘.
--   결정(사용자 12-21): 변경·환불(change_refund_app_table.sql)과 같은 방식.
--     · app.student_info    = legacy.student_info 와 같은 모양(900,000,001~ 대역, app.student_new_idx)
--     · app.v_student_info  = legacy ∪ app — 모든 조회(API·함수·뷰)는 이 뷰를 읽는다
--     · 뷰 INSTEAD OF UPDATE 트리거: 행이 app 쪽이면 app 를, 아니면 legacy 를 UPDATE
--       (과거 학생은 여전히 잠금 → LEGACY_READONLY, 신규 학생은 수정·코스변경 확정까지 정상)
--     · student_create → app.student_info INSERT
--   재실행 안전. 이전(12-18 이전) 신규 학생(900000001~5)은 legacy 사본에 그대로 둔다.
-- ════════════════════════════════════════════════════════════════
begin;
create table if not exists app.student_info (like legacy.student_info including all);
do $$ begin
  if not exists (select 1 from pg_constraint where conname='student_info_new_band' and conrelid='app.student_info'::regclass) then
    alter table app.student_info add constraint student_info_new_band check (s_idx >= 900000001);
  end if; end $$;
comment on table app.student_info is '신전산 신규 학생 등록(테스트 모드 포함). 과거분은 legacy.student_info. 합친 뷰 = app.v_student_info';
create or replace view app.v_student_info as
  select * from legacy.student_info
  union all
  select * from app.student_info;
revoke all on app.student_info, app.v_student_info from anon, authenticated;

-- 뷰 UPDATE 라우팅(컬럼 목록은 legacy.student_info 정의에서 생성)
do $do$
declare v_set text;
begin
  select string_agg(format('%I = NEW.%I', column_name, column_name), ', ' order by ordinal_position)
    into v_set from information_schema.columns
   where table_schema='legacy' and table_name='student_info' and column_name <> 's_idx';
  execute format($f$
    create or replace function app.v_student_info_upd() returns trigger
    language plpgsql security definer set search_path = app, public, legacy as $b$
    begin
      if NEW.s_idx is distinct from OLD.s_idx then
        raise exception 's_idx 는 바꿀 수 없습니다';
      end if;
      if exists (select 1 from app.student_info where s_idx = OLD.s_idx) then
        update app.student_info set %1$s where s_idx = OLD.s_idx;
      else
        update legacy.student_info set %1$s where s_idx = OLD.s_idx;
      end if;
      return NEW;
    end $b$;$f$, v_set);
end $do$;
drop trigger if exists v_student_info_upd on app.v_student_info;
create trigger v_student_info_upd instead of update on app.v_student_info
  for each row execute function app.v_student_info_upd();
revoke all on function app.v_student_info_upd() from public, anon, authenticated;

-- app.bed_timeline_integer_date_date_.sql (2곳)
CREATE OR REPLACE FUNCTION app.bed_timeline(p_r_idx integer, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public'
AS $function$
  with win as (
    select coalesce(p_from, (now() at time zone 'Asia/Manila')::date - 30) f,
           coalesce(p_to,   (now() at time zone 'Asia/Manila')::date + 180) t
  )
  select coalesce(jsonb_agg(to_jsonb(x) order by x.start_date, x.kind), '[]'::jsonb)
  from (
    select 'CURRENT'::text as kind, b.s_idx,
           coalesce(nullif(si.e_name,''), si.k_name, '') as name,
           b.start_date,
           least(b.end_date, coalesce(tm.end_date, b.end_date)) as end_date,
           null::text as status
      from app.v_legacy_bed_span b
      left join app.assignment_terminations tm on tm.r_idx = b.r_idx and tm.s_idx = b.s_idx
                                              and coalesce(tm.ri_idx,-1) = coalesce(b.ri_idx,-1)
      left join app.v_student_info si on si.s_idx = b.s_idx
      cross join win
     where b.r_idx = p_r_idx
       and b.start_date <= win.t
       and least(b.end_date, coalesce(tm.end_date, b.end_date)) >= win.f
    union all
    select 'FUTURE', a.s_idx, coalesce(nullif(si.e_name,''), si.k_name, ''),
           a.start_date, a.end_date, a.status
      from app.room_assignments a
      left join app.v_student_info si on si.s_idx = a.s_idx
      cross join win
     where a.r_idx = p_r_idx and a.status in ('PENDING','CONFIRMED','ACTIVE','COMPLETED')
       and a.period && daterange(win.f, win.t, '[]')
    union all
    select 'BLOCK', null, bl.reason, coalesce(bl.from_date, win.f), coalesce(bl.to_date, win.t), null
      from app.room_blocks bl
      join app.v_bed vb on vb.room_key = bl.room_key and bl.bed_no in (0, vb.r_num)
      cross join win
     where vb.r_idx = p_r_idx and bl.released_at is null
       and (bl.from_date is null or bl.to_date is null
            or (bl.from_date <= win.t and bl.to_date >= win.f))
  ) x;
$function$;

-- app.center_pay_set_text_bigint_jsonb_jsonb_text_.sql (2곳)
CREATE OR REPLACE FUNCTION app.center_pay_set(p_key text, p_sidx bigint, p_patch jsonb, p_splits jsonb DEFAULT NULL::jsonb, p_by text DEFAULT 'admin'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'legacy'
AS $function$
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

  select coalesce(e_name, k_name, '') into v_name from app.v_student_info where s_idx = p_sidx;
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
      execute format('update app.v_student_info set %s where s_idx = %L',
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
end $function$;

-- app.room_move_validate_integer_integer_timestamp_with_time_z.sql (3곳)
CREATE OR REPLACE FUNCTION app.room_move_validate(p_s_idx integer, p_to_r_idx integer, p_planned_at timestamp with time zone, p_end_date date DEFAULT NULL::date, p_ignore_assignment bigint DEFAULT NULL::bigint, p_ignore_move bigint DEFAULT NULL::bigint, p_from_override integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public'
AS $function$
declare
  TZ        constant text := 'Asia/Manila';
  v_bed     record;
  v_stu     record;
  v_start   date;
  v_end     date;
  v_blocks  jsonb := '[]'::jsonb;
  v_warns   jsonb := '[]'::jsonb;
  v_info    jsonb := '[]'::jsonb;
  v_occ     record;
  v_cur     record;
  v_from_r  integer;
  v_from_lb text;
  v_min_gap integer;
  v_gap_min numeric;
  v_prev_out timestamptz;
  v_cnt     integer;
  v_occupants jsonb := '[]'::jsonb;
  v_notes   jsonb := '[]'::jsonb;
  v_rt      integer;
  v_rt_src  text := 'requested';
begin
  -- ── 대상 침대 ──────────────────────────────────────────────────────────
  select * into v_bed from app.v_bed where r_idx = p_to_r_idx;
  if not found then
    return jsonb_build_object('ok', false,
      'blocks', jsonb_build_array(jsonb_build_object('code','BED_NOT_FOUND','message','대상 침대를 찾을 수 없습니다.')),
      'warnings','[]'::jsonb, 'info_required','[]'::jsonb);
  end if;
  if v_bed.r_state <> 'Y' or v_bed.i_state <> 'Y' then
    v_blocks := v_blocks || jsonb_build_object('code','BED_INACTIVE',
      'message', format('사용하지 않는 방/침대입니다 (%s %s).', v_bed.group_name, v_bed.room_no));
  end if;

  -- ── 학생 ───────────────────────────────────────────────────────────────
  select * into v_stu from app.v_student_stay where s_idx = p_s_idx;
  if not found then
    return jsonb_build_object('ok', false,
      'blocks', jsonb_build_array(jsonb_build_object('code','STUDENT_NOT_FOUND','message','학생을 찾을 수 없습니다.')),
      'warnings','[]'::jsonb, 'info_required','[]'::jsonb);
  end if;

  -- ── 기간 확정 ──────────────────────────────────────────────────────────
  v_start := (p_planned_at at time zone TZ)::date;
  v_end   := coalesce(p_end_date, v_stu.checkout_date);
  if v_end is null then
    v_info := v_info || jsonb_build_object('code','CHECKOUT_DATE',
      'message', format('%s 학생의 퇴실일이 확인되지 않았습니다.', v_stu.name));
    v_end := v_start;                       -- 최소 구간으로 두고 확정은 막는다
  elsif v_end < v_start then
    v_blocks := v_blocks || jsonb_build_object('code','BAD_RANGE',
      'message', format('퇴실일(%s)이 이동 예정일(%s)보다 빠릅니다.', v_end, v_start));
    v_end := v_start;
  end if;

  -- ── 현재 배정(출발지) ──────────────────────────────────────────────────
  select * into v_cur from app.student_current_bed(p_s_idx, v_start);
  v_from_r  := coalesce(p_from_override, v_cur.r_idx);
  v_from_lb := v_cur.label;
  if p_from_override is not null then
    select b.group_name || ' / ' || b.room_no || ' / Bed ' || b.r_num into v_from_lb
      from app.v_bed b where b.r_idx = p_from_override;
  end if;
  if v_from_r is not null and v_from_r = p_to_r_idx then
    v_blocks := v_blocks || jsonb_build_object('code','SAME_BED',
      'message','이미 그 침대를 사용 중입니다. 이동할 필요가 없습니다.');
  end if;

  -- ── V5(부분) 운영상 차단: app.room_blocks 활성 블록과 겹치는가 ──────────
  select count(*) into v_cnt
    from app.room_blocks b
   where b.released_at is null
     and b.room_key = v_bed.room_key
     and b.bed_no in (0, v_bed.r_num)
     and (b.from_date is null or b.to_date is null
          or (b.from_date <= v_end and b.to_date >= v_start));
  if v_cnt > 0 then
    v_blocks := v_blocks || jsonb_build_object('code','BED_BLOCKED',
      'message', format('%s %s 는 방막기(차단) 상태입니다. 먼저 해제해야 합니다.', v_bed.group_name, v_bed.room_no));
  end if;

  -- ── V1 기존 입실자(레거시 정본) ─────────────────────────────────────────
  for v_occ in
    select b.s_idx, b.ri_idx, b.start_date, b.end_date,
           least(b.end_date, coalesce(t.end_date, b.end_date))       as eff_end,
           coalesce(f.actual_checkout_date, t.end_date)              as confirmed_end,
           coalesce(nullif(si.e_name,''), si.k_name, '')             as name,
           f.checkout_time
      from app.v_legacy_bed_span b
      left join app.assignment_terminations t on t.r_idx = b.r_idx and t.s_idx = b.s_idx
                                             and coalesce(t.ri_idx, -1) = coalesce(b.ri_idx, -1)
      left join app.student_stay_facts f on f.s_idx = b.s_idx
      left join app.v_student_info si on si.s_idx = b.s_idx
     where b.r_idx = p_to_r_idx
       and b.s_idx is distinct from p_s_idx
       and b.start_date <= v_end
       and least(b.end_date, coalesce(t.end_date, b.end_date)) >= v_start
  loop
    v_occupants := v_occupants || jsonb_build_object(
      's_idx', v_occ.s_idx, 'name', v_occ.name,
      'start_date', v_occ.start_date, 'end_date', v_occ.eff_end,
      'checkout_confirmed', v_occ.confirmed_end is not null,
      'checkout_time', v_occ.checkout_time);

    if v_occ.eff_end >= v_start then
      v_blocks := v_blocks || jsonb_build_object('code','OCCUPANT_NOT_LEFT',
        'message', format('%s 학생이 %s 까지 재실합니다. 이동 예정일(%s) 이전에 퇴실해야 합니다.',
                          coalesce(nullif(v_occ.name,''),'기존'), v_occ.eff_end, v_start),
        'detail', jsonb_build_object('s_idx', v_occ.s_idx, 'end_date', v_occ.eff_end));
    end if;
    if v_occ.confirmed_end is null then
      v_info := v_info || jsonb_build_object('code','OCCUPANT_CHECKOUT',
        'message', format('기존 학생 %s 의 실제 퇴실일이 확인되지 않았습니다.', coalesce(nullif(v_occ.name,''),'(이름없음)')),
        'detail', jsonb_build_object('s_idx', v_occ.s_idx));
    end if;
  end loop;

  -- ── V6 청소 시간(경고) — 직전 퇴실 → 이동 시각 사이 간격 ────────────────
  v_min_gap := app.min_cleaning_minutes(v_bed.i_idx, v_bed.g_idx);
  select max((b.end_date + coalesce(f.checkout_time, time '12:00')) at time zone TZ)
    into v_prev_out
    from app.v_legacy_bed_span b
    left join app.assignment_terminations t on t.r_idx = b.r_idx and t.s_idx = b.s_idx
                                           and coalesce(t.ri_idx,-1) = coalesce(b.ri_idx,-1)
    left join app.student_stay_facts f on f.s_idx = b.s_idx
   where b.r_idx = p_to_r_idx
     and b.s_idx is distinct from p_s_idx
     and least(b.end_date, coalesce(t.end_date, b.end_date)) < v_start;
  if v_prev_out is not null then
    v_gap_min := extract(epoch from (p_planned_at - v_prev_out)) / 60.0;
    if v_gap_min >= 0 and v_gap_min < v_min_gap then
      v_warns := v_warns || jsonb_build_object('code','CLEANING_SHORT',
        'message', format('직전 퇴실 후 %s분만에 입실합니다 (최소 청소시간 %s분).',
                          round(v_gap_min), v_min_gap));
    end if;
  end if;

  -- ── V2 미래 배정 겹침 ───────────────────────────────────────────────────
  for v_occ in
    select a.id, a.s_idx, a.status, a.start_date, a.end_date,
           coalesce(nullif(si.e_name,''), si.k_name, '') as name
      from app.room_assignments a
      left join app.v_student_info si on si.s_idx = a.s_idx
     where a.r_idx = p_to_r_idx
       -- COMPLETED = 실제로 그 기간 머문 기록(이동해 나간 방 · 퇴실). 겹치면 막는다.
       and a.status in ('PENDING','CONFIRMED','ACTIVE','COMPLETED')
       and a.s_idx is distinct from p_s_idx
       and (p_ignore_assignment is null or a.id <> p_ignore_assignment)
       and a.period && daterange(v_start, v_end, '[]')
  loop
    if v_occ.status in ('CONFIRMED','ACTIVE','COMPLETED') then
      v_blocks := v_blocks || jsonb_build_object('code','ASSIGNMENT_OVERLAP',
        'message', format('%s 학생의 확정 배정(%s~%s)과 기간이 겹칩니다.',
                          coalesce(nullif(v_occ.name,''),'다른'), v_occ.start_date, v_occ.end_date),
        'detail', jsonb_build_object('assignment_id', v_occ.id, 's_idx', v_occ.s_idx));
    else
      v_warns := v_warns || jsonb_build_object('code','PENDING_ASSIGNMENT_OVERLAP',
        'message', format('%s 학생의 미확정 배정(%s~%s)과 기간이 겹칩니다.',
                          coalesce(nullif(v_occ.name,''),'다른'), v_occ.start_date, v_occ.end_date),
        'detail', jsonb_build_object('assignment_id', v_occ.id, 's_idx', v_occ.s_idx));
    end if;
  end loop;

  -- ── V4 성별 ─────────────────────────────────────────────────────────────
  if v_stu.gender_raw is null or v_stu.gender_raw not in ('M','F') then
    v_info := v_info || jsonb_build_object('code','GENDER',
      'message', format('%s 학생의 성별이 확인되지 않았습니다.', v_stu.name));
  elsif v_bed.g_type in ('M','F') and v_bed.g_type <> v_stu.gender_raw then
    v_blocks := v_blocks || jsonb_build_object('code','GENDER_RULE',
      'message', format('%s 는 %s 전용 구역입니다 (학생 성별 %s).',
                        v_bed.group_name, case v_bed.g_type when 'M' then '남자' else '여자' end,
                        case v_stu.gender_raw when 'M' then '남자' else '여자' end));
  else
    -- 같은 방(다른 침대) 재실자 중 다른 성별이 기간에 겹치는가
    select count(*) into v_cnt
      from app.v_legacy_bed_span b
      join app.v_bed vb on vb.r_idx = b.r_idx
      left join app.assignment_terminations t on t.r_idx = b.r_idx and t.s_idx = b.s_idx
                                             and coalesce(t.ri_idx,-1) = coalesce(b.ri_idx,-1)
      join app.v_student_info si on si.s_idx = b.s_idx
     where vb.i_idx = v_bed.i_idx
       and b.s_idx is distinct from p_s_idx
       and si.s_gender in ('M','F')
       and si.s_gender <> v_stu.gender_raw
       and b.start_date <= v_end
       and least(b.end_date, coalesce(t.end_date, b.end_date)) >= v_start;
    if v_cnt > 0 then
      if v_bed.g_type = 'C' and p_from_override is not null then
        -- 복귀 이동: 원래 지내던 가족실로 돌아오는 것이라 이미 확인된 구성 → 참고 안내만
        v_notes := v_notes || jsonb_build_object('code','FAMILY_ROOM_MIXED',
          'message', format('가족실 %s 에 다른 성별 %s명이 함께 지냅니다(원래 방 복귀).', v_bed.room_no, v_cnt));
      elsif v_bed.g_type = 'C' then
        -- 가족실: 관계 정보(app.family_groups)는 2차. 지금은 넘길 수 있는 경고로 둔다.
        v_warns := v_warns || jsonb_build_object('code','FAMILY_ROOM_MIXED',
          'message', format('가족실 %s 에 다른 성별 %s명이 같은 기간에 있습니다. 가족 관계를 확인하세요.',
                            v_bed.room_no, v_cnt));
      else
        v_blocks := v_blocks || jsonb_build_object('code','GENDER_RULE',
          'message', format('%s 방에 다른 성별 %s명이 같은 기간에 재실합니다.', v_bed.room_no, v_cnt));
      end if;
    end if;
  end if;

  -- ── V7 룸타입 (2026-12-08 변경) ─────────────────────────────────────────
  --  신청 룸타입은 확정을 막지 않는다. 담당자가 저장한 값(stay_facts)이 없으면
  --  학생이 지금 쓰는 방의 인실 수를 기준으로 삼고, 다를 때만 넘길 수 있는 경고.
  --  기준이 없으면(입실 전·값 없음) 검사하지 않는다.
  v_rt := v_stu.requested_room_type;
  if v_rt is null and v_cur.r_idx is not null then
    select vb.i_limit into v_rt from app.v_bed vb where vb.r_idx = v_cur.r_idx;
    v_rt_src := 'current_room';
  end if;
  if v_rt is not null and coalesce(v_bed.i_limit, 0) > 0 and v_rt <> v_bed.i_limit then
    v_warns := v_warns || jsonb_build_object('code','ROOM_TYPE_MISMATCH',
      'message', format('%s %s인실 ≠ 배정 %s인실 (%s).',
                        case when v_rt_src = 'current_room' then '현재 방' else '신청' end,
                        v_rt, v_bed.i_limit, v_bed.room_no));
  end if;

  -- ── V10 같은 학생의 다른 미완료 이동 ────────────────────────────────────
  select count(*) into v_cnt
    from app.room_moves m
   where m.s_idx = p_s_idx
     and m.move_status in ('REVIEW','PLANNED','CONFIRMED')
     and (p_ignore_move is null or m.id <> p_ignore_move)
     -- 복귀 이동 짝(나가는 이동 ↔ 돌아오는 이동)은 한 묶음이라 중복으로 세지 않는다
     and (p_ignore_move is null or (
           m.return_of_move_id is distinct from p_ignore_move
           and m.id is distinct from (select x.return_of_move_id from app.room_moves x where x.id = p_ignore_move)));
  if v_cnt > 0 then
    v_warns := v_warns || jsonb_build_object('code','DUPLICATE_FUTURE',
      'message', format('이 학생에게 아직 완료되지 않은 이동이 %s건 더 있습니다.', v_cnt));
  end if;

  -- ── V3 신규 입실 예정자 도착시각(정보) ──────────────────────────────────
  --  2026-12-08: 확정을 막지 않는 참고 안내(notes)로 내림.
  if v_stu.arrival_at is null and v_from_r is null then
    v_notes := v_notes || jsonb_build_object('code','ARRIVAL_TIME',
      'message', format('%s 학생의 도착 예정 시각이 확인되지 않았습니다.', v_stu.name));
  end if;

  return jsonb_build_object(
    'ok', jsonb_array_length(v_blocks) = 0,
    'blocks', v_blocks,
    'warnings', v_warns,
    'info_required', v_info,
    'notes', v_notes,
    'confirmable', jsonb_array_length(v_blocks) = 0 and jsonb_array_length(v_info) = 0,
    'info', jsonb_build_object(
      'student', jsonb_build_object('s_idx', p_s_idx, 'name', v_stu.name,
                                    'gender', v_stu.gender_raw, 'nation', v_stu.s_nation,
                                    'checkout_date', v_stu.checkout_date,
                                    'requested_room_type', v_stu.requested_room_type),
      'from', case when v_from_r is null then null else
              jsonb_build_object('r_idx', v_from_r, 'label', v_from_lb,
                                 'source', case when p_from_override is not null then 'return' else v_cur.source end,
                                 'end_date', v_cur.end_date) end,
      'to',   jsonb_build_object('r_idx', v_bed.r_idx, 'bed_no', v_bed.r_num,
                                 'room_no', v_bed.room_no, 'group', v_bed.group_name,
                                 'i_limit', v_bed.i_limit, 'g_type', v_bed.g_type),
      'period', jsonb_build_object('start_date', v_start, 'end_date', v_end),
      'min_cleaning_minutes', v_min_gap,
      'occupants', v_occupants));
end;
$function$;

-- app.roomstat_overlay_date_date_.sql (1곳)
CREATE OR REPLACE FUNCTION app.roomstat_overlay(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public'
AS $function$
  select jsonb_build_object(
    'assignments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', a.id, 'rid', a.r_idx, 'si', a.s_idx,
               'nm', coalesce(nullif(si.e_name,''), si.k_name, ''),
               's', a.start_date, 'e', a.end_date,
               'st', a.status, 'ty', a.assignment_type,
               'at', a.start_at, 'mv', a.source_move_id) order by a.r_idx, a.start_date)
        from app.room_assignments a
        left join app.v_student_info si on si.s_idx = a.s_idx
       -- COMPLETED 포함: 이동해 나간 방에 머문 기간도 배치도에 남긴다(복귀 이동의 중간 구간)
       where a.status in ('PENDING','CONFIRMED','ACTIVE','COMPLETED')
         and a.period && daterange(p_from, p_to, '[]')), '[]'::jsonb),
    'moves', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', m.id, 'from', m.from_r_idx, 'to', m.to_r_idx, 'si', m.s_idx,
               'nm', m.student_name, 'at', m.planned_move_at, 'st', m.move_status,
               'ap', m.awaiting_approval, 'pr', m.priority) order by m.planned_move_at)
        from app.v_room_moves m
       where m.move_status in ('REVIEW','PLANNED','CONFIRMED')
         and (m.planned_move_at at time zone 'Asia/Manila')::date between p_from and p_to), '[]'::jsonb),
    'terminations', coalesce((
      select jsonb_agg(jsonb_build_object('rid', t.r_idx, 'si', t.s_idx, 'e', t.end_date))
        from app.assignment_terminations t
       where t.end_date >= p_from - 400), '[]'::jsonb));
$function$;

-- app.student_change_create_text_bigint_jsonb_text_boolean_.sql (1곳)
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
    into v_st from app.v_student_info where s_idx = p_sidx;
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

-- app.student_change_set_text_bigint_jsonb_text_boolean_.sql (4곳)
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
          into v_si from app.v_student_info where s_idx = v_sc.s_idx;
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
          begin  -- 테스트 모드: app.v_student_info 잠금이면 코스 갱신만 건너뛰고 확정은 저장
          update app.v_student_info
             set course_cate = array_length(v_ids,1), course_info = v_ids[1],
                 course_info_detail = v_new || v_sfx,
                 course_info_week = array_to_string(v_wks, ',') || v_sfx,
                 s_period = v_tot
           where s_idx = v_si.s_idx;
          if v_tot is distinct from v_si.sp and v_si.sd ~ '^\d{4}-\d{2}-\d{2}$' then
            update app.v_student_info set s_edate = to_char(v_si.sd::date + v_tot*7 - 1,'YYYY-MM-DD')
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

-- app.student_create_text_jsonb_text_boolean_.sql (1곳)
CREATE OR REPLACE FUNCTION app.student_create(p_key text, p_data jsonb, p_by text DEFAULT 'admin'::text, p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'legacy'
AS $function$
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
            from app.v_student_info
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
    insert into app.student_info
      select * from jsonb_populate_record(null::app.student_info, v_row);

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
end $function$;

-- app.student_period_set_text_bigint_text_text_integer_text_.sql (2곳)
CREATE OR REPLACE FUNCTION app.student_period_set(p_key text, p_sidx bigint, p_sdate text, p_edate text, p_weeks integer, p_by text DEFAULT 'admin'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'legacy'
AS $function$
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
    into v_cur from app.v_student_info where s_idx = p_sidx;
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
      update app.v_student_info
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
end $function$;

create or replace view app.v_room_moves as
SELECT m.id,
    m.s_idx,
    m.from_r_idx,
    m.from_label,
    m.to_r_idx,
    m.to_label,
    m.to_assignment_id,
    m.planned_move_at,
    m.actual_move_at,
    m.move_reason,
    m.move_status,
    m.priority,
    m.depends_on_move_id,
    m.vehicle,
    m.staff,
    m.note,
    m.exception_flags,
    m.exception_reason,
    m.exception_approved_by,
    m.exception_approved_at,
    m.created_by,
    m.created_at,
    m.updated_by,
    m.updated_at,
    m.completed_by,
    m.cancelled_by,
    m.cancelled_at,
    m.idem_key,
    m.return_of_move_id,
    COALESCE(NULLIF((st.e_name)::text, ''::text), (st.k_name)::text, ''::text) AS student_name,
    st.s_gender,
    st.s_nation,
    fr_i.i_name AS from_room_no,
    fr_c.g_name AS from_group,
    fr.r_num AS from_bed_no,
    to_i.i_name AS to_room_no,
    to_c.g_name AS to_group,
    to_bed.r_num AS to_bed_no,
    ((jsonb_array_length(m.exception_flags) > 0) AND (m.exception_approved_at IS NULL)) AS awaiting_approval
   FROM (((((((app.room_moves m
     LEFT JOIN app.v_student_info st ON ((st.s_idx = m.s_idx)))
     LEFT JOIN legacy.room_list fr ON ((fr.r_idx = m.from_r_idx)))
     LEFT JOIN legacy.room_info fr_i ON ((fr_i.i_idx = fr.i_idx)))
     LEFT JOIN legacy.room_category fr_c ON ((fr_c.g_idx = fr_i.g_idx)))
     LEFT JOIN legacy.room_list to_bed ON ((to_bed.r_idx = m.to_r_idx)))
     LEFT JOIN legacy.room_info to_i ON ((to_i.i_idx = to_bed.i_idx)))
     LEFT JOIN legacy.room_category to_c ON ((to_c.g_idx = to_i.g_idx)));

create or replace view app.v_student_stay as
SELECT st.s_idx,
    COALESCE(NULLIF((st.e_name)::text, ''::text), (st.k_name)::text, ''::text) AS name,
    NULLIF((st.s_gender)::text, ''::text) AS gender_raw,
    st.s_nation,
    f.graduation_date,
    COALESCE(f.actual_checkout_date, d.actual_check_out,
        CASE
            WHEN ((st.s_edate)::text ~ '^\d{4}-\d{2}-\d{2}$'::text) THEN (st.s_edate)::date
            ELSE NULL::date
        END) AS checkout_date,
    (f.actual_checkout_date IS NOT NULL) AS checkout_confirmed,
    f.checkout_time,
    f.arrival_at,
    f.pickup_confirmed,
    COALESCE(f.gender_confirmed, false) AS gender_confirmed,
    COALESCE(f.requested_room_type,
        CASE
            WHEN ((st.r_limit >= 1) AND (st.r_limit <= 12)) THEN (st.r_limit)::smallint
            ELSE NULL::smallint
        END) AS requested_room_type,
    f.note AS facts_note,
    st.s_flight AS pickup_text
   FROM ((app.v_student_info st
     LEFT JOIN app.student_stay_facts f ON ((f.s_idx = st.s_idx)))
     LEFT JOIN LATERAL ( SELECT max(dr.actual_check_out) AS actual_check_out
           FROM (legacy.reserve_info ri
             JOIN dorm_reservations dr ON ((dr.ri_idx = ri.ri_idx)))
          WHERE (ri.s_idx = st.s_idx)) d ON (true));

create or replace view masked.student_info as
SELECT s_idx,
    masked.mask_mid((k_name)::text) AS k_name,
    masked.mask_mid((e_name)::text) AS e_name,
    masked.mask_full((s_jumin)::text) AS s_jumin,
    masked.mask_mid((s_tel)::text) AS s_tel,
    masked.mask_mid((uhak_phone)::text) AS uhak_phone,
    masked.mask_mid((s_addr)::text) AS s_addr
   FROM app.v_student_info;

create or replace view public.v_students as
SELECT s_idx,
    uhak_id AS agency,
    s_nation AS nationality,
    e_name AS name_en,
    k_name AS name_kr,
    app.jumin_to_birth((s_jumin)::text) AS birth,
    s_age AS age,
    s_gender AS gender,
    s_regdate AS apply_date,
    s_departure AS departure_date,
    s_sdate AS begin_date,
    s_flight AS pickup,
    s_edate AS end_date,
    s_period AS period,
    now_status AS status,
    course_info AS course,
    s_room AS room,
    s_campus AS campus
   FROM app.v_student_info;

commit;
