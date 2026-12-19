-- ============================================================================
-- 2026-12-19 방 이동 — 「중간 구간만 다른 방 → 원래 방 복귀」(복귀 이동) 라이브 적용분
-- ----------------------------------------------------------------------------
-- 정본: room_moves.sql · room_validate.sql · room_move_rpc.sql (이 파일은 그 발췌)
--   · app.room_moves.return_of_move_id  (돌아오는 이동 → 나가는 이동 id)
--   · room_move_validate(+p_from_override)  돌아오는 구간의 출발지를 다른 방으로 본다
--   · room_move_create  return_to_origin=true → 나가는/돌아오는 이동 2건을 한 트랜잭션으로
--   · room_move_confirm 복귀 이동 재검증 시 출발지 보정
--   · room_move_cancel  나가는 이동 취소 → 복귀 이동 함께 취소
--   · room_move_complete 이미 조기종료된 레거시 구간을 다시 늘리지 않음
-- app 스키마 전용 — legacy/cms 데이터 무수정.
-- ============================================================================
begin;

alter table app.room_moves add column if not exists return_of_move_id bigint references app.room_moves(id);
create index if not exists ix_room_moves_return_of on app.room_moves (return_of_move_id) where return_of_move_id is not null;

drop view if exists app.v_room_moves;
create or replace view app.v_room_moves as
select m.*,
       coalesce(nullif(st.e_name,''), st.k_name, '') as student_name,
       st.s_gender, st.s_nation,
       fr_i.i_name as from_room_no, fr_c.g_name as from_group, fr.r_num as from_bed_no,
       to_i.i_name as to_room_no,   to_c.g_name as to_group,   to_bed.r_num as to_bed_no,
       (jsonb_array_length(m.exception_flags) > 0 and m.exception_approved_at is null) as awaiting_approval
  from app.room_moves m
  left join legacy.student_info st on st.s_idx = m.s_idx
  left join legacy.room_list  fr     on fr.r_idx = m.from_r_idx
  left join legacy.room_info  fr_i   on fr_i.i_idx = fr.i_idx
  left join legacy.room_category fr_c on fr_c.g_idx = fr_i.g_idx
  left join legacy.room_list  to_bed on to_bed.r_idx = m.to_r_idx
  left join legacy.room_info  to_i   on to_i.i_idx = to_bed.i_idx
  left join legacy.room_category to_c on to_c.g_idx = to_i.g_idx;

comment on view app.v_room_moves is '이동 목록 화면용 — 학생명·출발/도착 방번호까지 조인';

drop function if exists app.room_move_validate(integer,integer,timestamptz,date,bigint,bigint);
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
       and a.status in ('PENDING','CONFIRMED','ACTIVE')
       and a.s_idx is distinct from p_s_idx
       and (p_ignore_assignment is null or a.id <> p_ignore_assignment)
       and a.period && daterange(v_start, v_end, '[]')
  loop
    if v_occ.status in ('CONFIRMED','ACTIVE') then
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
      if v_bed.g_type = 'C' then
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

create or replace function app.room_move_create(
  p       jsonb,
  p_by    text    default 'unknown',
  p_level integer default 0,
  p_idem  text    default null
) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare
  TZ constant text := 'Asia/Manila';
  v_s_idx    integer := nullif(p->>'s_idx','')::integer;
  v_to       integer := nullif(p->>'to_r_idx','')::integer;
  v_at       timestamptz := nullif(p->>'planned_move_at','')::timestamptz;
  v_end      date    := nullif(p->>'end_date','')::date;
  v_val      jsonb;
  v_flags    jsonb;
  v_cur      record;
  v_bed      record;
  v_start    date;
  v_endeff   date;
  v_assign   bigint;
  v_move     bigint;
  v_status   text;
  v_exreason text := nullif(btrim(coalesce(p->>'exception_reason','')), '');
  v_existing bigint;
  -- 복귀 이동(2026-12-19): 중간 구간만 다른 방 → 종료일 다음날 원래 침대로 돌아온다
  v_ret      boolean := coalesce(nullif(p->>'return_to_origin','')::boolean, false);
  v_ret_at   timestamptz;
  v_val2     jsonb;
  v_flags2   jsonb := '[]'::jsonb;
  v_obed     record;
  v_assign2  bigint;
  v_move2    bigint;
  v_status2  text;
begin
  if p_level < 8 then
    return jsonb_build_object('ok', false, 'error', 'forbidden', 'message', '이동 등록 권한이 없습니다.');
  end if;
  if v_s_idx is null or v_to is null or v_at is null then
    return jsonb_build_object('ok', false, 'error', 'bad_request',
                              'message', '학생·대상 침대·이동 예정일시는 필수입니다.');
  end if;

  -- 화면에서 결측 칸(퇴실일·성별·룸타입 등)을 함께 채워 보낼 수 있게 한다.
  -- 왕복을 줄이려는 편의가 아니라, "확인해야 확정된다"(§13)를 등록 흐름 안에서 끝내기 위한 것.
  if p ? 'facts' and jsonb_typeof(p->'facts') = 'object' then
    perform app.stay_facts_set(v_s_idx, p->'facts', p_by);
  end if;

  -- 멱등: 같은 요청(더블서밋/재전송)이면 최초 결과를 그대로 재생한다.
  if p_idem is not null then
    select id into v_existing from app.room_moves where idem_key = p_idem;
    if v_existing is not null then
      return jsonb_build_object('ok', true, 'replayed', true, 'move_id', v_existing,
        'move', app.room_move_json(v_existing),
        'return_move_id', (select r.id from app.room_moves r where r.return_of_move_id = v_existing
                            and r.move_status <> 'CANCELLED' order by r.id limit 1));
    end if;
  end if;

  v_val := app.room_move_validate(v_s_idx, v_to, v_at, v_end);
  if (v_val->>'ok')::boolean is not true then
    -- v_val 을 앞에 둔다: 뒤에 오는 객체가 이긴다. 순서를 바꾸면 v_val.ok(true)가
    -- 우리가 방금 세운 ok=false 를 덮어써 "거부했는데 성공"이 나간다.
    return v_val || jsonb_build_object('ok', false, 'error', 'blocked');
  end if;

  select * into v_bed from app.v_bed where r_idx = v_to;
  select * into v_cur from app.student_current_bed(v_s_idx, (v_at at time zone TZ)::date);
  v_start  := (v_val->'info'->'period'->>'start_date')::date;
  v_endeff := (v_val->'info'->'period'->>'end_date')::date;

  -- 복귀 이동: 돌아오는 구간(종료일 다음날 ~ 퇴실일, 원래 침대)을 먼저 검사한다.
  --   두 구간 중 하나라도 막히면 아무것도 저장하지 않는다(한 묶음).
  if v_ret then
    if v_end is null then
      return v_val || jsonb_build_object('ok', false, 'error', 'return_needs_end',
        'message', '원래 방 복귀는 배정 종료일(다른 방의 마지막 날)이 있어야 합니다.');
    end if;
    if v_cur.r_idx is null then
      return v_val || jsonb_build_object('ok', false, 'error', 'return_no_origin',
        'message', '이동일 기준 현재 방이 없어 복귀할 원래 방을 알 수 없습니다.');
    end if;
    -- 돌아오는 시각: 화면이 보낸 값, 없으면 종료일 다음날 + 나가는 이동과 같은 시각
    v_ret_at := coalesce(nullif(p->>'return_at','')::timestamptz,
                         ((v_endeff + 1) + (v_at at time zone TZ)::time) at time zone TZ);
    if (v_ret_at at time zone TZ)::date <= v_endeff then
      return v_val || jsonb_build_object('ok', false, 'error', 'bad_return_date',
        'message', format('복귀일은 배정 종료일(%s) 다음날 이후여야 합니다.', v_endeff));
    end if;
    v_val2 := app.room_move_validate(v_s_idx, v_cur.r_idx, v_ret_at, null, null, null, v_to);
    if (v_val2->>'ok')::boolean is not true then
      return jsonb_build_object('ok', false, 'error', 'blocked', 'leg', 'return',
        'message', '원래 방 복귀 구간에서 막혔습니다.',
        'blocks', (select coalesce(jsonb_agg(b || jsonb_build_object('message', '[복귀] ' || (b->>'message'))), '[]'::jsonb)
                     from jsonb_array_elements(v_val2->'blocks') b),
        'warnings', v_val->'warnings', 'info_required', v_val->'info_required');
    end if;
    v_flags2 := coalesce((select jsonb_agg(w->>'code') from jsonb_array_elements(v_val2->'warnings') w), '[]'::jsonb);
  end if;

  -- 경고가 있으면 사유를 반드시 받는다(예외 승인 대상이 된다 — 결정 5)
  v_flags := coalesce((select jsonb_agg(w->>'code') from jsonb_array_elements(v_val->'warnings') w), '[]'::jsonb);
  if (jsonb_array_length(v_flags) > 0 or jsonb_array_length(v_flags2) > 0) and v_exreason is null then
    return v_val || jsonb_build_object('ok', false, 'error', 'need_exception_reason',
                              'message', '경고를 넘기려면 예외 사유를 입력해야 합니다.');
  end if;

  -- 미래 배정(오버레이) — 아직 PENDING. 확정 시점에 CONFIRMED 로 올려 EXCLUDE 를 태운다.
  insert into app.room_assignments(
    s_idx, r_idx, i_idx, g_idx, assignment_type, start_date, end_date, start_at,
    status, room_type_at_assignment, gender_rule, note, created_by, idem_key)
  values (v_s_idx, v_to, v_bed.i_idx, v_bed.g_idx,
          case when v_bed.g_type = 'C' then 'FAMILY' else 'FUTURE' end,
          v_start, v_endeff, v_at,
          'PENDING', v_bed.i_limit, v_bed.g_type, nullif(p->>'note',''),
          coalesce(nullif(p_by,''),'unknown'),
          case when p_idem is null then null else p_idem || '#a' end)
  returning id into v_assign;

  -- 정보 미확인이 남아 있으면 '검토 필요', 아니면 '이동 예정'
  v_status := case when jsonb_array_length(v_val->'info_required') > 0 then 'REVIEW' else 'PLANNED' end;

  insert into app.room_moves(
    s_idx, from_r_idx, from_label, to_r_idx, to_label, to_assignment_id,
    planned_move_at, move_reason, move_status, priority, depends_on_move_id,
    vehicle, staff, note, exception_flags, exception_reason, created_by, idem_key)
  values (v_s_idx, v_cur.r_idx, v_cur.label, v_to,
          v_bed.group_name || ' / ' || v_bed.room_no || ' / Bed ' || v_bed.r_num,
          v_assign, v_at, nullif(p->>'move_reason',''), v_status,
          coalesce(nullif(p->>'priority','')::smallint, 100),
          nullif(p->>'depends_on_move_id','')::bigint,
          nullif(p->>'vehicle',''), nullif(p->>'staff',''), nullif(p->>'note',''),
          v_flags, v_exreason, coalesce(nullif(p_by,''),'unknown'), p_idem)
  returning id into v_move;

  update app.room_assignments set source_move_id = v_move where id = v_assign;
  perform app.room_move_log(v_move, v_s_idx, 'CREATE', p_by,
    jsonb_build_object('assignment_id', v_assign, 'status', v_status,
                       'warnings', v_val->'warnings', 'info_required', v_val->'info_required',
                       'return_to_origin', v_ret));

  -- 복귀 이동: 원래 침대로 돌아오는 두 번째 이동(나가는 이동이 끝나야 완료 가능)
  if v_ret then
    select * into v_obed from app.v_bed where r_idx = v_cur.r_idx;
    insert into app.room_assignments(
      s_idx, r_idx, i_idx, g_idx, assignment_type, start_date, end_date, start_at,
      status, room_type_at_assignment, gender_rule, note, created_by, idem_key)
    values (v_s_idx, v_cur.r_idx, v_obed.i_idx, v_obed.g_idx,
            case when v_obed.g_type = 'C' then 'FAMILY' else 'FUTURE' end,
            (v_val2->'info'->'period'->>'start_date')::date,
            (v_val2->'info'->'period'->>'end_date')::date, v_ret_at,
            'PENDING', v_obed.i_limit, v_obed.g_type, nullif(p->>'note',''),
            coalesce(nullif(p_by,''),'unknown'),
            case when p_idem is null then null else p_idem || '#ra' end)
    returning id into v_assign2;

    v_status2 := case when jsonb_array_length(v_val2->'info_required') > 0 then 'REVIEW' else 'PLANNED' end;
    insert into app.room_moves(
      s_idx, from_r_idx, from_label, to_r_idx, to_label, to_assignment_id,
      planned_move_at, move_reason, move_status, priority, depends_on_move_id, return_of_move_id,
      vehicle, staff, note, exception_flags, exception_reason, created_by, idem_key)
    values (v_s_idx, v_to, v_bed.group_name || ' / ' || v_bed.room_no || ' / Bed ' || v_bed.r_num,
            v_cur.r_idx, v_cur.label, v_assign2, v_ret_at,
            format('원래 방 복귀 (#%s)', v_move), v_status2,
            coalesce(nullif(p->>'priority','')::smallint, 100),
            v_move, v_move,
            nullif(p->>'vehicle',''), nullif(p->>'staff',''), nullif(p->>'note',''),
            v_flags2, case when jsonb_array_length(v_flags2) > 0 then v_exreason end,
            coalesce(nullif(p_by,''),'unknown'),
            case when p_idem is null then null else p_idem || '#r' end)
    returning id into v_move2;

    update app.room_assignments set source_move_id = v_move2 where id = v_assign2;
    perform app.room_move_log(v_move2, v_s_idx, 'CREATE', p_by,
      jsonb_build_object('assignment_id', v_assign2, 'status', v_status2, 'return_of', v_move,
                         'warnings', v_val2->'warnings', 'info_required', v_val2->'info_required'));
  end if;

  return v_val || jsonb_build_object('ok', true, 'move_id', v_move, 'assignment_id', v_assign,
                            'move', app.room_move_json(v_move))
               || case when v_ret then jsonb_build_object('return_move_id', v_move2,
                            'return_move', app.room_move_json(v_move2), 'return_validate', v_val2)
                       else '{}'::jsonb end;
end;
$$;

create or replace function app.room_move_confirm(
  p_move_id bigint, p_by text default 'unknown', p_level integer default 0
) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare
  v_m   app.room_moves;
  v_val jsonb;
  v_end date;
begin
  if p_level < 8 then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  select * into v_m from app.room_moves where id = p_move_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if v_m.move_status not in ('REVIEW','PLANNED') then
    return jsonb_build_object('ok', false, 'error', 'bad_state',
                              'message', format('현재 상태(%s)에서는 확정할 수 없습니다.', v_m.move_status));
  end if;

  -- 등록 때 굳어진 배정 구간으로 재검증한다. 여기서 다시 퇴실일을 유추하면
  -- 저장된 배정과 다른 기간을 검사하게 되어 "검증은 통과했는데 겹친다"가 생긴다.
  select a.end_date into v_end from app.room_assignments a where a.id = v_m.to_assignment_id;
  v_val := app.room_move_validate(v_m.s_idx, v_m.to_r_idx, v_m.planned_move_at,
                                  v_end, v_m.to_assignment_id, v_m.id,
                                  case when v_m.return_of_move_id is not null then v_m.from_r_idx end);
  if (v_val->>'ok')::boolean is not true then
    return v_val || jsonb_build_object('ok', false, 'error', 'blocked');
  end if;
  if jsonb_array_length(v_val->'info_required') > 0 then
    return v_val || jsonb_build_object('ok', false, 'error', 'info_required',
                              'message', '확인이 필요한 정보가 남아 있어 확정할 수 없습니다.');
  end if;
  -- 결정 5: 예외가 걸린 이동은 Lv10+ 승인 없이는 확정 불가
  if jsonb_array_length(v_m.exception_flags) > 0 and v_m.exception_approved_at is null then
    return v_val || jsonb_build_object('ok', false, 'error', 'need_approval',
      'message', format('예외 승인이 필요합니다 (Lv%s 이상). 승인 대기 중입니다.', app.room_move_approver_level()));
  end if;

  begin
    update app.room_assignments
       set status = 'CONFIRMED', updated_by = p_by, updated_at = now()
     where id = v_m.to_assignment_id;
  exception when exclusion_violation then
    return jsonb_build_object('ok', false, 'error', 'bed_conflict',
      'message', '같은 침대에 이미 확정된 배정이 있어 확정할 수 없습니다.');
  end;

  update app.room_moves set move_status = 'CONFIRMED', updated_by = p_by, updated_at = now()
   where id = p_move_id;
  perform app.room_move_log(p_move_id, v_m.s_idx, 'CONFIRM', p_by, '{}'::jsonb);
  return v_val || jsonb_build_object('ok', true, 'move', app.room_move_json(p_move_id));
end;
$$;

create or replace function app.room_move_cancel(
  p_move_id bigint, p_by text default 'unknown', p_level integer default 0, p_reason text default null
) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare v_m app.room_moves; v_c record;
begin
  if p_level < 8 then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  select * into v_m from app.room_moves where id = p_move_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if v_m.move_status = 'COMPLETED' then
    return jsonb_build_object('ok', false, 'error', 'bad_state',
      'message', '이미 완료된 이동은 취소할 수 없습니다. 되돌리려면 반대 방향 이동을 등록하세요.');
  end if;
  if v_m.move_status = 'CANCELLED' then
    return jsonb_build_object('ok', true, 'replayed', true, 'move', app.room_move_json(p_move_id));
  end if;

  -- 미래 배정만 취소. 레거시(현재 배정)는 손대지 않는다 — 애초에 손댄 적이 없다.
  update app.room_assignments
     set status = 'CANCELLED', cancelled_at = now(), updated_by = p_by, updated_at = now()
   where id = v_m.to_assignment_id;
  update app.room_moves
     set move_status = 'CANCELLED', cancelled_by = p_by, cancelled_at = now(),
         updated_by = p_by, updated_at = now()
   where id = p_move_id;
  perform app.room_move_log(p_move_id, v_m.s_idx, 'CANCEL', p_by, jsonb_build_object('reason', p_reason));

  -- 복귀 이동 짝: 나가는 이동이 없어지면 돌아올 일도 없다 → 함께 취소
  for v_c in
    select r.id, r.to_assignment_id from app.room_moves r
     where r.return_of_move_id = p_move_id and r.move_status not in ('COMPLETED','CANCELLED')
     for update
  loop
    update app.room_assignments
       set status = 'CANCELLED', cancelled_at = now(), updated_by = p_by, updated_at = now()
     where id = v_c.to_assignment_id;
    update app.room_moves
       set move_status = 'CANCELLED', cancelled_by = p_by, cancelled_at = now(),
           updated_by = p_by, updated_at = now()
     where id = v_c.id;
    perform app.room_move_log(v_c.id, v_m.s_idx, 'CANCEL', p_by,
      jsonb_build_object('reason', coalesce(p_reason,'') || ' (나가는 이동 #' || p_move_id || ' 취소에 따라)'));
  end loop;
  return jsonb_build_object('ok', true, 'move', app.room_move_json(p_move_id));
end;
$$;

create or replace function app.room_move_complete(
  p_move_id bigint, p_by text default 'unknown', p_level integer default 0,
  p_at timestamptz default null
) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare
  TZ constant text := 'Asia/Manila';
  v_m     app.room_moves;
  v_dep   app.room_moves;
  v_at    timestamptz := coalesce(p_at, now());
  v_day   date;
  v_span  record;
  v_term  integer := 0;
begin
  if p_level < 8 then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  select * into v_m from app.room_moves where id = p_move_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if v_m.move_status = 'COMPLETED' then
    return jsonb_build_object('ok', true, 'replayed', true, 'move', app.room_move_json(p_move_id));
  end if;
  if v_m.move_status <> 'CONFIRMED' then
    return jsonb_build_object('ok', false, 'error', 'bad_state',
      'message', format('이동 확정 상태에서만 완료할 수 있습니다 (현재 %s).', v_m.move_status));
  end if;
  if jsonb_array_length(v_m.exception_flags) > 0 and v_m.exception_approved_at is null then
    return jsonb_build_object('ok', false, 'error', 'need_approval',
      'message', '승인되지 않은 예외가 남아 있어 완료할 수 없습니다.');
  end if;

  -- 선행 이동(§11): 먼저 끝나야 할 이동이 안 끝났으면 완료 불가
  if v_m.depends_on_move_id is not null then
    select * into v_dep from app.room_moves where id = v_m.depends_on_move_id;
    if v_dep.move_status is distinct from 'COMPLETED' then
      return jsonb_build_object('ok', false, 'error', 'dependency_open',
        'message', format('선행 이동 #%s 가 아직 완료되지 않았습니다 (현재 %s).',
                          v_m.depends_on_move_id, coalesce(v_dep.move_status,'없음')));
    end if;
  end if;

  v_day := (v_at at time zone TZ)::date;

  -- ③ 기존 방 배정 종료 — 원본(room_reserve)은 자르지 않고 오버레이에 종료일을 남긴다.
  if v_m.from_r_idx is not null then
    for v_span in
      select b.ri_idx, b.r_idx, b.s_idx, b.end_date
        from app.v_legacy_bed_span b
        left join app.assignment_terminations t0 on t0.r_idx = b.r_idx and t0.s_idx = b.s_idx
                                                and coalesce(t0.ri_idx,-1) = coalesce(b.ri_idx,-1)
       where b.r_idx = v_m.from_r_idx and b.s_idx = v_m.s_idx
         -- 이미 앞당겨 끝난 구간(복귀 이동으로 원래 방에 돌아온 뒤 다시 나가는 경우 등)은
         -- 종료일을 뒤로 되돌리면 비어 있던 기간이 다시 "재실"로 보이므로 건드리지 않는다
         and least(b.end_date, coalesce(t0.end_date, b.end_date)) >= v_day
    loop
      insert into app.assignment_terminations(ri_idx, r_idx, s_idx, end_date, move_id, created_by)
      values (v_span.ri_idx, v_span.r_idx, v_span.s_idx, v_day - 1, p_move_id, p_by)
      on conflict (r_idx, s_idx, coalesce(ri_idx, -1))
      do update set end_date = excluded.end_date, move_id = excluded.move_id,
                    created_by = excluded.created_by, created_at = now();
      v_term := v_term + 1;
    end loop;
    -- 신전산에서 이미 이동해 온 배정(ACTIVE)이 출발지였다면 그것도 종료 처리
    update app.room_assignments
       set end_date = greatest(start_date, v_day - 1), status = 'COMPLETED',
           updated_by = p_by, updated_at = now()
     where s_idx = v_m.s_idx and r_idx = v_m.from_r_idx and status = 'ACTIVE';
  end if;

  -- ④ 미래 배정 → 현재 배정(ACTIVE). 실제 이동일부터 재실한 것으로 굳힌다.
  begin
    update app.room_assignments
       set status = 'ACTIVE',
           start_date = v_day,
           end_date = greatest(end_date, v_day),
           start_at = v_at,
           updated_by = p_by, updated_at = now()
     where id = v_m.to_assignment_id;
  exception when exclusion_violation then
    return jsonb_build_object('ok', false, 'error', 'bed_conflict',
      'message', '실제 이동일 기준으로 대상 침대에 겹치는 배정이 있어 완료할 수 없습니다.');
  end;

  -- ⑤ 실제 이동 시각·담당자
  update app.room_moves
     set move_status = 'COMPLETED', actual_move_at = v_at, completed_by = p_by,
         updated_by = p_by, updated_at = now()
   where id = p_move_id;

  -- ⑥ 이력
  perform app.room_move_log(p_move_id, v_m.s_idx, 'COMPLETE', p_by,
    jsonb_build_object('actual_move_at', v_at, 'from_r_idx', v_m.from_r_idx,
                       'to_r_idx', v_m.to_r_idx, 'terminated_spans', v_term,
                       'from_label', v_m.from_label, 'to_label', v_m.to_label));

  return jsonb_build_object('ok', true, 'terminated_spans', v_term,
                            'move', app.room_move_json(p_move_id));
end;
$$;

revoke all on function app.room_move_validate(integer,integer,timestamptz,date,bigint,bigint,integer) from public, anon, authenticated;
revoke all on function app.room_move_create(jsonb,text,integer,text) from public, anon, authenticated;

commit;
