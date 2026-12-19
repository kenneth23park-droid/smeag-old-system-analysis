-- 2026-12-19 (3) 복귀 이동: 원래 가족실 복귀 시 FAMILY_ROOM_MIXED 를 경고→참고로
begin;
create or replace function app.room_move_validate(
  p_s_idx              integer,
  p_to_r_idx           integer,
  p_planned_at         timestamptz,
  p_end_date           date    default null,
  p_ignore_assignment  bigint  default null,
  p_ignore_move        bigint  default null,
  -- 복귀 이동(중간 구간만 다른 방 → 원래 방으로 돌아오기)의 돌아오는 구간:
  -- 출발지를 "그때 있을 방"(= 나가는 이동의 도착 침대)으로 본다. 아직 나가는 이동이
  -- 완료 전이면 레거시상 원래 침대에 있는 것으로 보여 SAME_BED 로 막히기 때문이다.
  p_from_override      integer default null
) returns jsonb
language plpgsql stable security definer set search_path = app, public as $$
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
      left join legacy.student_info si on si.s_idx = b.s_idx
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
      left join legacy.student_info si on si.s_idx = a.s_idx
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
      join legacy.student_info si on si.s_idx = b.s_idx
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
$$;
commit;
