-- ============================================================================
-- 기숙사 방 배정 보완 (2026-12-23, 감사 5.3 · 5.4 · 5.5 · 5.10) — 멱등 실행 가능, app.* 추가형만
-- ----------------------------------------------------------------------------
-- 5.3  이성이 있는 방 배정/이동: 경고 → 담당자가 확인(가족 등)하면 진행
--      · app.room_moves.gender_ack / gender_ack_by / gender_ack_at (추가 컬럼)
--      · app.room_move_validate  (CREATE OR REPLACE, 시그니처 그대로)
--          재실자 기준 GENDER_RULE 차단에 ackable=true 표시. 확인 요청(app.gender_ack=on) 또는
--          이미 확인된 이동(p_ignore_move.gender_ack)이면 차단 대신 notes(GENDER_MIXED_ACK).
--          구역 성별 규칙(남자 전용 구역 등)은 확인으로 넘길 수 없다(가장 보수적).
--      · app.room_move_validate_ack(...) — 화면 '충돌 검사'가 확인 상태로 다시 검사할 때
--      · app.room_move_create    (CREATE OR REPLACE, 시그니처 그대로) p.gender_ack=true 지원
--          → 확인 기록 + room_move_events(GENDER_ACK) + app.write_audit(room_move_gender_ack)
-- 5.4  가족/단체 함께 이동: app.family_groups(group_type family|group) · family_members
--      · app.room_family_move_create — 구성원 이동을 한 트랜잭션으로(하나라도 막히면 전부 취소)
--        (/api/moves op:'family_create' 가 이미 부르던 함수 — 라이브 DB 에 없어 500 이던 것을 채움)
--      · room_moves.group_id (추가 컬럼) — 같은 묶음 이동끼리 연결
-- 5.5  수강등록관리 일괄 상태 변경(cancel / paycancel)
--      · app.student_status_bulk_set — app.v_student_info UPDATE 라우팅(INSTEAD OF 트리거) 경로.
--        과거 학생(legacy.*)은 테스트 모드 잠금(LEGACY_READONLY)이라 행별 'locked' 로 돌려준다.
--        멱등키(write_audit.idempotency_key) + app.change_log + write_audit 기록.
-- 5.10 BACK-UP LOG: app.v_room_ops_log — 신전산 방배정·방이동(room_move_events) · 방막기/해제
--      (room_blocks) · 퇴실/빈방(bed_cell_events) 을 한 모양으로. /api/data changelog 가 합쳐 보여준다.
--
-- 원본 불가침: legacy.* 는 읽기만(이 파일은 legacy 를 읽지도 않는다). 쓰기는 app 스키마에만.
-- ============================================================================
begin;

-- ── 5.3 / 5.4 추가 컬럼 ─────────────────────────────────────────────────────
alter table app.room_moves add column if not exists gender_ack    boolean not null default false;
alter table app.room_moves add column if not exists gender_ack_by text;
alter table app.room_moves add column if not exists gender_ack_at timestamptz;
alter table app.room_moves add column if not exists group_id      bigint;
comment on column app.room_moves.gender_ack is '5.3 이성 재실 방 — 담당자가 경고를 확인(가족 등)하고 진행한 이동';
comment on column app.room_moves.group_id   is '5.4 가족/단체 함께 이동 묶음(app.family_groups.id)';

-- ── 5.4 가족/단체 묶음 ─────────────────────────────────────────────────────
create table if not exists app.family_groups (
  id          bigserial primary key,
  label       text        not null,
  note        text,
  created_by  text        not null default 'unknown',
  created_at  timestamptz not null default now()
);
alter table app.family_groups add column if not exists group_type text not null default 'family';
alter table app.family_groups add column if not exists idem_key   text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'family_groups_type_ck') then
    alter table app.family_groups add constraint family_groups_type_ck check (group_type in ('family','group'));
  end if;
end $$;
create unique index if not exists ux_family_groups_idem on app.family_groups (idem_key) where idem_key is not null;
create table if not exists app.family_members (
  family_group_id bigint  not null references app.family_groups(id) on delete cascade,
  s_idx           integer not null,
  relation        text,
  created_by      text    not null default 'unknown',
  created_at      timestamptz not null default now(),
  primary key (family_group_id, s_idx)
);
create index if not exists ix_family_members_s on app.family_members (s_idx);
alter table app.family_groups  enable row level security;
alter table app.family_members enable row level security;
comment on table app.family_groups  is '가족(family)·단체(group) 묶음 — 함께 방 이동할 때 만든다';
comment on table app.family_members is '가족·단체 묶음 구성원';

-- ── 5.3 검증(재실자 기준 이성 규칙을 확인 가능하게) ─────────────────────────────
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
  -- 5.3 (2026-12-23): 이성 재실 방 — 담당자가 경고를 확인(가족 등)하면 진행.
  --   이번 요청(set_config app.gender_ack=on) 또는 이미 확인 기록이 있는 이동(p_ignore_move)이면 확인된 것으로 본다.
  v_gack    boolean := coalesce(current_setting('app.gender_ack', true), '') = 'on'
                       or (p_ignore_move is not null and exists (select 1 from app.room_moves gm
                                                                  where gm.id = p_ignore_move and gm.gender_ack));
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

  -- ── V4 성별 (2026-12-23 5.3: 이성이 있는 방 = 경고 후 확인하면 진행) ──────────
  --   · 학생 성별 미확인 → 정보 필요(기존)
  --   · 같은 방(다른 침대)에 다른 성별 재실자가 기간에 겹치면 → ackable 차단(GENDER_RULE).
  --     담당자가 확인(가족 등)하면 참고 안내(GENDER_MIXED_ACK)로 낮춘다. 가족실(C) 규칙은 기존 그대로.
  --   · 성별 전용 구역(M/F)에 다른 성별 학생 → 기존처럼 확인으로도 넘길 수 없는 차단(가장 보수적).
  --     경고 후 진행(5.3)은 남녀 공용·가족실처럼 구역 규칙에 맞는 방에서만.
  if v_stu.gender_raw is null or v_stu.gender_raw not in ('M','F') then
    v_info := v_info || jsonb_build_object('code','GENDER',
      'message', format('%s 학생의 성별이 확인되지 않았습니다.', v_stu.name));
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
    if v_bed.g_type in ('M','F') and v_bed.g_type <> v_stu.gender_raw then   -- 리뷰(12-23): 성별 전용 구역 불일치는 재실자와 무관하게 항상 확인 불가 차단(기존 규칙 유지)
      v_blocks := v_blocks || jsonb_build_object('code','GENDER_RULE',
        'message', format('%s 는 %s 전용 구역입니다 (학생 성별 %s).',
                          v_bed.group_name, case v_bed.g_type when 'M' then '남자' else '여자' end,
                          case v_stu.gender_raw when 'M' then '남자' else '여자' end));
    elsif v_cnt > 0 then
      if v_bed.g_type = 'C' and p_from_override is not null then
        -- 복귀 이동: 원래 지내던 가족실로 돌아오는 것이라 이미 확인된 구성 → 참고 안내만
        v_notes := v_notes || jsonb_build_object('code','FAMILY_ROOM_MIXED',
          'message', format('가족실 %s 에 다른 성별 %s명이 함께 지냅니다(원래 방 복귀).', v_bed.room_no, v_cnt));
      elsif v_bed.g_type = 'C' then
        -- 가족실: 넘길 수 있는 경고(기존 그대로)
        v_warns := v_warns || jsonb_build_object('code','FAMILY_ROOM_MIXED',
          'message', format('가족실 %s 에 다른 성별 %s명이 같은 기간에 있습니다. 가족 관계를 확인하세요.',
                            v_bed.room_no, v_cnt));
      elsif v_gack then
        -- 담당자가 경고를 확인하고 진행(가족 등). 확인자·시각은 room_moves.gender_ack_* + 이력(GENDER_ACK)에 남는다.
        v_notes := v_notes || jsonb_build_object('code','GENDER_MIXED_ACK',
          'message', format('%s %s 방에 다른 성별 %s명이 같은 기간에 재실합니다 — 담당자 확인 후 진행(가족 등).',
                            v_bed.group_name, v_bed.room_no, v_cnt));
      else
        -- ackable: 화면이 경고 대화상자로 확인을 받으면(gender_ack) 진행할 수 있다.
        v_blocks := v_blocks || jsonb_build_object('code','GENDER_RULE', 'ackable', true,
          'message', format('%s %s 방에 다른 성별 %s명이 같은 기간에 재실합니다%s. 가족 등으로 함께 지내도 되는지 확인하세요.',
                            v_bed.group_name, v_bed.room_no, v_cnt,
                            case when v_bed.g_type in ('M','F') and v_bed.g_type <> v_stu.gender_raw
                                 then format(' (%s 전용 구역)', case v_bed.g_type when 'M' then '남자' else '여자' end)
                                 else '' end));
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
revoke all on function app.room_move_validate(integer,integer,timestamptz,date,bigint,bigint,integer)
  from public, anon, authenticated;

-- 화면 '충돌 검사'에서 담당자가 이성 재실 경고를 확인한 뒤 다시 검사할 때
create or replace function app.room_move_validate_ack(
  p_s_idx integer, p_to_r_idx integer, p_planned_at timestamptz,
  p_end_date date default null, p_ack boolean default false
) returns jsonb
language plpgsql volatile security definer set search_path = app, public as $$
begin
  if coalesce(p_ack, false) then perform set_config('app.gender_ack', 'on', true); end if;
  return app.room_move_validate(p_s_idx, p_to_r_idx, p_planned_at, p_end_date);
end;
$$;
revoke all on function app.room_move_validate_ack(integer,integer,timestamptz,date,boolean) from public, anon, authenticated;

-- ── 5.3 이동 등록(p.gender_ack 지원) ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION app.room_move_create(p jsonb, p_by text DEFAULT 'unknown'::text, p_level integer DEFAULT 0, p_idem text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public'
AS $function$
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
  -- 5.3: 이성 재실 경고 확인(가족 등) — 확인하면 GENDER_RULE(재실자 기준)을 참고 안내로 낮춘다
  v_gack     boolean := coalesce(nullif(p->>'gender_ack','')::boolean, false);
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

  if v_gack then perform set_config('app.gender_ack', 'on', true); end if;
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

  -- 5.3: 이성 재실을 확인하고 진행한 이동은 확인자·시각을 남긴다(확정 재검증에서도 확인된 것으로 본다) + 감사로그
  if v_gack and (exists (select 1 from jsonb_array_elements(coalesce(v_val->'notes','[]'::jsonb)) n where n->>'code' = 'GENDER_MIXED_ACK')
                 or (v_ret and exists (select 1 from jsonb_array_elements(coalesce(v_val2->'notes','[]'::jsonb)) n where n->>'code' = 'GENDER_MIXED_ACK'))) then
    update app.room_moves set gender_ack = true, gender_ack_by = coalesce(nullif(p_by,''),'unknown'), gender_ack_at = now()
     where id in (v_move, v_move2);
    perform app.room_move_log(v_move, v_s_idx, 'GENDER_ACK', p_by,
      jsonb_build_object('to_label', v_bed.group_name || ' / ' || v_bed.room_no || ' / Bed ' || v_bed.r_num,
                         'notes', v_val->'notes', 'return_move_id', v_move2));
    insert into app.write_audit(idempotency_key, op, level, result, actor)
    values ('gender_ack:move:' || v_move, 'room_move_gender_ack', 'ok',
            jsonb_build_object('move_id', v_move, 's_idx', v_s_idx, 'name', v_val->'info'->'student'->>'name',
                               'to', v_bed.group_name || ' ' || v_bed.room_no || ' Bed ' || v_bed.r_num),
            coalesce(nullif(p_by,''),'unknown'))
    on conflict (idempotency_key) do nothing;
  end if;

  return v_val || jsonb_build_object('ok', true, 'move_id', v_move, 'assignment_id', v_assign,
                            'move', app.room_move_json(v_move))
               || case when v_ret then jsonb_build_object('return_move_id', v_move2,
                            'return_move', app.room_move_json(v_move2), 'return_validate', v_val2)
                       else '{}'::jsonb end;
end;
$function$;
revoke all on function app.room_move_create(jsonb,text,integer,text) from public, anon, authenticated;

-- ════════════════════════════════════════════════════════════════════════════
-- 5.4 가족/단체 함께 이동 — 구성원 이동을 한 묶음으로(하나라도 막히면 전부 취소)
--   p = {moves:[{s_idx,to_r_idx}], planned_move_at, end_date?, move_reason?, note?, staff?,
--        vehicle?, priority?, exception_reason?, gender_ack?, group_type?('family'|'group'), group_label?}
-- ════════════════════════════════════════════════════════════════════════════
create or replace function app.room_family_move_create(
  p       jsonb,
  p_by    text    default 'unknown',
  p_level integer default 0,
  p_idem  text    default null
) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare
  v_item  jsonb;
  v_r     jsonb;
  v_fail  jsonb;
  v_out   jsonb := '[]'::jsonb;
  v_n     integer;
  v_gid   bigint;
  v_type  text := case when lower(coalesce(p->>'group_type','')) = 'group' then 'group' else 'family' end;
  v_label text := nullif(btrim(coalesce(p->>'group_label','')), '');
  v_ids   jsonb;
begin
  if p_level < 8 then
    return jsonb_build_object('ok', false, 'error', 'forbidden', 'message', '이동 등록 권한이 없습니다.');
  end if;
  v_n := coalesce(jsonb_array_length(p->'moves'), 0);
  if v_n < 1 or v_n > 30 then
    return jsonb_build_object('ok', false, 'error', 'bad_request', 'message', '함께 이동할 학생은 1~30명입니다.');
  end if;
  if (select count(distinct x->>'s_idx') from jsonb_array_elements(p->'moves') x) <> v_n
     or (select count(distinct x->>'to_r_idx') from jsonb_array_elements(p->'moves') x) <> v_n then
    return jsonb_build_object('ok', false, 'error', 'bad_request',
      'message', '학생·침대가 중복되었습니다. 한 사람에 침대 하나씩 골라 주세요.');
  end if;

  -- 멱등: 같은 요청(더블서밋/재전송)이면 처음 만든 묶음을 그대로 돌려준다
  if p_idem is not null then
    select id into v_gid from app.family_groups where idem_key = p_idem;
    if v_gid is not null then
      select coalesce(jsonb_agg(m.id order by m.id), '[]'::jsonb) into v_ids
        from app.room_moves m where m.group_id = v_gid and m.return_of_move_id is null;
      return jsonb_build_object('ok', true, 'replayed', true, 'group_id', v_gid, 'group_type', v_type,
                                'count', jsonb_array_length(v_ids), 'move_ids', v_ids);
    end if;
  end if;

  begin
    insert into app.family_groups(label, note, created_by, group_type, idem_key)
    values (coalesce(v_label, case v_type when 'group' then '단체 함께 이동 ' else '가족 함께 이동 ' end
                              || to_char(now() at time zone 'Asia/Manila', 'YYYY-MM-DD')),
            nullif(p->>'note',''), coalesce(nullif(p_by,''),'unknown'), v_type, p_idem)
    returning id into v_gid;
    insert into app.family_members(family_group_id, s_idx, created_by)
    select v_gid, (x->>'s_idx')::integer, coalesce(nullif(p_by,''),'unknown')
      from jsonb_array_elements(p->'moves') x
    on conflict do nothing;

    for v_item in select * from jsonb_array_elements(p->'moves') loop
      v_r := app.room_move_create(
        (p - 'moves' - 'group_type' - 'group_label')
          || jsonb_build_object('s_idx', v_item->'s_idx', 'to_r_idx', v_item->'to_r_idx',
                                'move_reason', coalesce(nullif(p->>'move_reason',''),
                                  case v_type when 'group' then '단체 함께 이동' else '가족 함께 이동' end)),
        p_by, p_level,
        case when p_idem is null then null else left(p_idem, 60) || '#f' || (v_item->>'s_idx') end);
      if (v_r->>'ok')::boolean is not true then
        v_fail := v_r || jsonb_build_object('s_idx', v_item->'s_idx');
        raise exception using errcode = 'P0001', message = 'family_batch_failed';
      end if;
      update app.room_moves set group_id = v_gid
       where id = (v_r->>'move_id')::bigint or return_of_move_id = (v_r->>'move_id')::bigint;
      v_out := v_out || jsonb_build_array(v_r);
    end loop;

    perform app.room_move_log((v_out->0->>'move_id')::bigint, (v_out->0->'info'->'student'->>'s_idx')::integer,
      'GROUP_CREATE', p_by,
      jsonb_build_object('group_id', v_gid, 'group_type', v_type, 'count', v_n,
                         'move_ids', (select jsonb_agg(r->'move_id') from jsonb_array_elements(v_out) r)));
    insert into app.write_audit(idempotency_key, op, level, result, actor)
    values ('room_group:' || v_gid, 'room_group_move', 'ok',
            jsonb_build_object('group_id', v_gid, 'group_type', v_type, 'count', v_n,
                               'name', coalesce(v_label, v_type),
                               'gender_ack', coalesce(nullif(p->>'gender_ack','')::boolean, false),
                               'move_ids', (select jsonb_agg(r->'move_id') from jsonb_array_elements(v_out) r)),
            coalesce(nullif(p_by,''),'unknown'))
    on conflict (idempotency_key) do nothing;
  exception when raise_exception then
    if v_fail is null then raise; end if;
    return v_fail || jsonb_build_object('ok', false,
      'error', coalesce(v_fail->>'error', 'blocked'),
      'family_failed_s_idx', v_fail->'s_idx',
      'message', '한 명의 이동이 막혀 아무것도 저장하지 않았습니다. ' || coalesce(v_fail->>'message', ''));
  end;

  return jsonb_build_object('ok', true, 'count', v_n, 'group_id', v_gid, 'group_type', v_type,
    'results', v_out, 'move_ids', (select jsonb_agg(r->'move_id') from jsonb_array_elements(v_out) r));
end;
$$;
revoke all on function app.room_family_move_create(jsonb,text,integer,text) from public, anon, authenticated;

-- ════════════════════════════════════════════════════════════════════════════
-- 5.5 수강등록관리 일괄 상태 변경 — cancel / paycancel 만
-- ════════════════════════════════════════════════════════════════════════════
create or replace function app.student_status_bulk_set(
  p_key    text,
  p_sidxs  bigint[],
  p_status text,
  p_by     text default 'admin'
) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare
  v_sid   bigint;
  v_cur   record;
  v_rows  jsonb := '[]'::jsonb;
  v_ok    integer := 0;
  v_same  integer := 0;
  v_lock  integer := 0;
  v_fail  integer := 0;
  v_res   jsonb;
begin
  if p_key is null or btrim(p_key) = '' then
    return jsonb_build_object('ok', false, 'error', 'no_idem', 'message', '멱등키가 필요합니다.');
  end if;
  if exists (select 1 from app.write_audit where idempotency_key = p_key) then
    return app._replay(p_key);
  end if;
  if p_status is null or p_status not in ('cancel','paycancel') then
    return jsonb_build_object('ok', false, 'error', 'bad_status', 'message', '상태는 cancel / paycancel 만 일괄 변경할 수 있습니다.');
  end if;
  if p_sidxs is null or cardinality(p_sidxs) = 0 or cardinality(p_sidxs) > 200 then
    return jsonb_build_object('ok', false, 'error', 'bad_request', 'message', '학생을 1~200명 고르세요.');
  end if;

  foreach v_sid in array (select array_agg(distinct x) from unnest(p_sidxs) x) loop
    select s_idx, coalesce(now_status,'') st, coalesce(nullif(e_name,''), k_name, '') nm
      into v_cur from app.v_student_info where s_idx = v_sid;
    if not found then
      v_fail := v_fail + 1;
      v_rows := v_rows || jsonb_build_object('s_idx', v_sid, 'result', 'not_found');
      continue;
    end if;
    if lower(v_cur.st) = p_status then
      v_same := v_same + 1;
      v_rows := v_rows || jsonb_build_object('s_idx', v_sid, 'name', v_cur.nm, 'result', 'unchanged', 'before', v_cur.st);
      continue;
    end if;
    begin
      -- app.v_student_info INSTEAD OF UPDATE 라우팅: 신전산 학생(app.student_info)만 실제로 바뀐다.
      update app.v_student_info set now_status = p_status where s_idx = v_sid;
      perform app.log_change('student_info', jsonb_build_object('s_idx', v_sid),
                             jsonb_build_object('now_status', p_status), 'admin_ui:status_bulk', 'update');
      v_ok := v_ok + 1;
      v_rows := v_rows || jsonb_build_object('s_idx', v_sid, 'name', v_cur.nm, 'result', 'ok', 'before', v_cur.st, 'after', p_status);
    exception when others then
      if sqlerrm like 'LEGACY_READONLY%' then
        v_lock := v_lock + 1;
        v_rows := v_rows || jsonb_build_object('s_idx', v_sid, 'name', v_cur.nm, 'result', 'locked', 'before', v_cur.st);
      else
        v_fail := v_fail + 1;
        v_rows := v_rows || jsonb_build_object('s_idx', v_sid, 'name', v_cur.nm, 'result', 'error', 'message', sqlerrm);
      end if;
    end;
  end loop;

  v_res := jsonb_build_object('ok', true, 'status', p_status, 'changed', v_ok, 'unchanged', v_same,
             'locked', v_lock, 'failed', v_fail, 'rows', v_rows, 'by', p_by, 'at', now(),
             'name', format('%s명 → %s', v_ok, p_status));
  insert into app.write_audit(idempotency_key, op, level, result, actor)
  values (p_key, 'student_status_bulk', case when v_ok > 0 then 'ok' else 'noop' end, v_res, p_by);
  return v_res;
end;
$$;
revoke all on function app.student_status_bulk_set(text,bigint[],text,text) from public, anon, authenticated;

-- ════════════════════════════════════════════════════════════════════════════
-- 5.10 BACK-UP LOG 용 신전산 방 처리 기록(누가·언제·어떤 방→어떤 방)
-- ════════════════════════════════════════════════════════════════════════════
create or replace view app.v_room_ops_log as
select ('MV' || e.id)::text as log_key, e.id::bigint as src_id, e.at,
       'ROOM_MOVE'::text as kind, e.event as event, e.s_idx,
       coalesce(e.actor,'') as actor,
       coalesce(m.from_label,'') as old_label, coalesce(m.to_label,'') as new_label,
       coalesce(nullif(split_part(coalesce(m.from_label,''),' / ',2),''),'') as old_room,
       coalesce(nullif(split_part(coalesce(m.to_label,''),' / ',2),''),'') as new_room,
       e.event || ' #' || e.move_id
         || coalesce(' · ' || nullif(m.move_reason,''), '')
         || case when m.gender_ack and e.event in ('CREATE','GENDER_ACK') then ' · 이성 재실 확인' else '' end
         || case when m.group_id is not null then ' · 묶음 #' || m.group_id else '' end as detail
  from app.room_move_events e
  left join app.room_moves m on m.id = e.move_id
union all
select ('BC' || c.id), c.id::bigint, c.at,
       case when c.op = 'CLEAR' then 'ROOM_CLEAR' else 'ROOM_CHECKOUT' end, c.op, c.s_idx,
       coalesce(c.actor,''),
       coalesce(b.group_name || ' / ' || b.room_no || ' / Bed ' || b.r_num, '#' || c.r_idx), '',
       coalesce(b.room_no,''), '',
       c.op || ' ' || coalesce(c.on_date::text,'')
  from app.bed_cell_events c
  left join app.v_bed b on b.r_idx = c.r_idx
union all
select ('BS' || k.id), k.id::bigint, k.created_at,
       'ROOM_BLOCK', 'BLOCK', null::integer,
       coalesce(k.created_by,''),
       '', coalesce(k.group_name,'') || ' / ' || coalesce(k.room_no,'') || case when k.bed_no > 0 then ' / Bed ' || k.bed_no else '' end,
       '', coalesce(k.room_no,''),
       'BLOCK ' || coalesce(k.reason,'') || ' ' || coalesce(k.from_date::text,'') || '~' || coalesce(k.to_date::text,'')
         || coalesce(' · ' || nullif(k.memo,''), '')
  from app.room_blocks k
union all
select ('BR' || k.id), k.id::bigint, k.released_at,
       'ROOM_BLOCK', 'UNBLOCK', null::integer,
       coalesce(k.released_by,''),
       coalesce(k.group_name,'') || ' / ' || coalesce(k.room_no,'') || case when k.bed_no > 0 then ' / Bed ' || k.bed_no else '' end, '',
       coalesce(k.room_no,''), '',
       'UNBLOCK ' || coalesce(k.reason,'') || ' ' || coalesce(k.from_date::text,'') || '~' || coalesce(k.to_date::text,'')
  from app.room_blocks k
 where k.released_at is not null;
comment on view app.v_room_ops_log is '5.10 신전산 방배정·방이동·방막기/해제·퇴실/빈방 기록(BACK-UP LOG 합치기용, 조회 전용)';
revoke all on app.v_room_ops_log from public, anon, authenticated;

commit;
