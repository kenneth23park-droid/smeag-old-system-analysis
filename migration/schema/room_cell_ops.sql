-- ============================================================================
-- 배치도 셀 작업 — 퇴실(CHECK-OUT) · 빈방(CLEAR) 실데이터 쓰기 (2026-12-06)
-- ----------------------------------------------------------------------------
-- 원칙(방 이동과 동일):
--   · 원본 legacy.room_reserve 는 절대 수정하지 않는다. 재실 구간을 "자르는" 것은
--     app.assignment_terminations(조기 종료일)로 표현하고, 배치도·검증은 그 값을 반영한다.
--   · 신전산 배정(app.room_assignments)은 상태/종료일로 처리한다(삭제 없음).
--   · 모든 작업은 app.bed_cell_events 에 남고, 멱등키(idem_key)로 재전송을 막는다.
--   · 홀딩은 기존 방막기 원장(app.room_blocks, reason='HOLD')을 쓴다 — 여기서 다루지 않는다.
-- 권한: Lv8+ (API 에서 한 번, 여기서 p_level 로 다시 확인)
-- 빈방(취소)은 삭제 성격 → API 가 비밀번호 재확인 토큰을 검증한 뒤에만 호출한다.
-- ============================================================================

create table if not exists app.bed_cell_events (
  id         bigserial primary key,
  op         text        not null,                 -- CHECKOUT / CLEAR
  r_idx      integer     not null,
  s_idx      integer     not null,
  on_date    date        not null,
  detail     jsonb       not null default '{}'::jsonb,
  result     jsonb,
  actor      text        not null default 'unknown',
  at         timestamptz not null default now(),
  idem_key   text,
  constraint bed_cell_events_op_ck check (op in ('CHECKOUT','CLEAR'))
);
create unique index if not exists ux_bed_cell_events_idem on app.bed_cell_events (idem_key) where idem_key is not null;
create index if not exists ix_bed_cell_events_bed on app.bed_cell_events (r_idx, on_date);
alter table app.bed_cell_events enable row level security;
comment on table app.bed_cell_events is '배치도 셀 작업(퇴실·빈방) 감사 이력 + 멱등키';

-- ════════════════════════════════════════════════════════════════════════════
-- 퇴실: p_date 에 퇴실. 그 날짜를 포함하는 재실 구간을 p_date 까지로 자른다.
--   · 레거시 구간 → assignment_terminations.end_date = p_date
--   · 신전산 ACTIVE 배정 → end_date = p_date, status = COMPLETED
--   · 체류 확정정보 actual_checkout_date = p_date
-- ════════════════════════════════════════════════════════════════════════════
create or replace function app.bed_checkout(
  p_s_idx integer, p_r_idx integer, p_date date,
  p_by text default 'unknown', p_level integer default 0, p_idem text default null
) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare
  v_prev  jsonb;
  v_span  record;
  v_term  integer := 0;
  v_asg   integer := 0;
  v_open  integer;
  v_res   jsonb;
begin
  if p_level < 8 then return jsonb_build_object('ok', false, 'error', 'forbidden', 'message', '퇴실 처리 권한이 없습니다.'); end if;
  if p_s_idx is null or p_r_idx is null or p_date is null then
    return jsonb_build_object('ok', false, 'error', 'bad_request', 'message', '학생·침대·퇴실일이 필요합니다.');
  end if;
  if p_idem is not null then
    select result into v_prev from app.bed_cell_events where idem_key = p_idem;
    if v_prev is not null then return v_prev || jsonb_build_object('replayed', true); end if;
  end if;

  for v_span in
    select b.ri_idx, b.r_idx, b.s_idx, b.start_date,
           least(b.end_date, coalesce(t.end_date, b.end_date)) eff_end
      from app.v_legacy_bed_span b
      left join app.assignment_terminations t on t.r_idx = b.r_idx and t.s_idx = b.s_idx
                                             and coalesce(t.ri_idx,-1) = coalesce(b.ri_idx,-1)
     where b.r_idx = p_r_idx and b.s_idx = p_s_idx
       and b.start_date <= p_date
       and least(b.end_date, coalesce(t.end_date, b.end_date)) >= p_date
  loop
    insert into app.assignment_terminations(ri_idx, r_idx, s_idx, end_date, created_by)
    values (v_span.ri_idx, v_span.r_idx, v_span.s_idx, p_date, coalesce(nullif(p_by,''),'unknown'))
    on conflict (r_idx, s_idx, coalesce(ri_idx, -1))
    do update set end_date = excluded.end_date, move_id = null,
                  created_by = excluded.created_by, created_at = now();
    v_term := v_term + 1;
  end loop;

  update app.room_assignments
     set end_date = greatest(start_date, p_date), status = 'COMPLETED',
         updated_by = p_by, updated_at = now()
   where r_idx = p_r_idx and s_idx = p_s_idx and status = 'ACTIVE'
     and start_date <= p_date and end_date >= p_date;
  get diagnostics v_asg = row_count;

  if v_term = 0 and v_asg = 0 then
    return jsonb_build_object('ok', false, 'error', 'not_found',
      'message', format('%s 에 이 침대를 사용 중인 재실 기록이 없습니다.', p_date));
  end if;

  perform app.stay_facts_set(p_s_idx, jsonb_build_object('actual_checkout_date', p_date), p_by);

  select count(*) into v_open from app.room_moves
   where s_idx = p_s_idx and move_status in ('REVIEW','PLANNED','CONFIRMED');

  v_res := jsonb_build_object('ok', true, 'op', 'CHECKOUT', 'on_date', p_date,
                              'terminated_spans', v_term, 'assignments_closed', v_asg,
                              'open_moves', v_open);
  insert into app.bed_cell_events(op, r_idx, s_idx, on_date, detail, result, actor, idem_key)
  values ('CHECKOUT', p_r_idx, p_s_idx, p_date, '{}'::jsonb, v_res, coalesce(nullif(p_by,''),'unknown'), p_idem);
  return v_res;
end;
$$;

-- ════════════════════════════════════════════════════════════════════════════
-- 빈방(취소): p_date 부터 이 침대를 비운다(그 날짜 전날까지만 재실).
--   · p_date 가 구간 시작일 이하이면 구간 전체 취소(종료일 = 시작일-1 → 화면에서 사라짐)
--   · 신전산 ACTIVE 배정도 같은 규칙(시작 전이면 CANCELLED)
--   · 미확정 이동(PENDING/CONFIRMED 배정)은 여기서 다루지 않는다 → room_move_cancel
-- ════════════════════════════════════════════════════════════════════════════
create or replace function app.bed_clear(
  p_s_idx integer, p_r_idx integer, p_date date,
  p_by text default 'unknown', p_level integer default 0, p_idem text default null
) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare
  v_prev  jsonb;
  v_span  record;
  v_term  integer := 0;
  v_asg   integer := 0;
  v_n     integer;
  v_res   jsonb;
begin
  if p_level < 8 then return jsonb_build_object('ok', false, 'error', 'forbidden', 'message', '빈방 처리 권한이 없습니다.'); end if;
  if p_s_idx is null or p_r_idx is null or p_date is null then
    return jsonb_build_object('ok', false, 'error', 'bad_request', 'message', '학생·침대·날짜가 필요합니다.');
  end if;
  if p_idem is not null then
    select result into v_prev from app.bed_cell_events where idem_key = p_idem;
    if v_prev is not null then return v_prev || jsonb_build_object('replayed', true); end if;
  end if;

  for v_span in
    select b.ri_idx, b.r_idx, b.s_idx, b.start_date,
           least(b.end_date, coalesce(t.end_date, b.end_date)) eff_end
      from app.v_legacy_bed_span b
      left join app.assignment_terminations t on t.r_idx = b.r_idx and t.s_idx = b.s_idx
                                             and coalesce(t.ri_idx,-1) = coalesce(b.ri_idx,-1)
     where b.r_idx = p_r_idx and b.s_idx = p_s_idx
       and least(b.end_date, coalesce(t.end_date, b.end_date)) >= p_date
       and least(b.end_date, coalesce(t.end_date, b.end_date)) >= b.start_date
       and b.start_date <= p_date
  loop
    insert into app.assignment_terminations(ri_idx, r_idx, s_idx, end_date, created_by)
    values (v_span.ri_idx, v_span.r_idx, v_span.s_idx, p_date - 1, coalesce(nullif(p_by,''),'unknown'))
    on conflict (r_idx, s_idx, coalesce(ri_idx, -1))
    do update set end_date = excluded.end_date, move_id = null,
                  created_by = excluded.created_by, created_at = now();
    v_term := v_term + 1;
  end loop;

  -- 시작 전 취소 → CANCELLED, 진행 중 → 전날로 종료
  update app.room_assignments
     set status = 'CANCELLED', cancelled_at = now(), updated_by = p_by, updated_at = now()
   where r_idx = p_r_idx and s_idx = p_s_idx and status = 'ACTIVE'
     and start_date >= p_date;
  get diagnostics v_n = row_count; v_asg := v_n;
  update app.room_assignments
     set end_date = p_date - 1, status = 'COMPLETED', updated_by = p_by, updated_at = now()
   where r_idx = p_r_idx and s_idx = p_s_idx and status = 'ACTIVE'
     and start_date < p_date and end_date >= p_date;
  get diagnostics v_n = row_count; v_asg := v_asg + v_n;

  if v_term = 0 and v_asg = 0 then
    return jsonb_build_object('ok', false, 'error', 'not_found',
      'message', format('%s 에 이 침대를 사용 중인 재실 기록이 없습니다.', p_date));
  end if;

  v_res := jsonb_build_object('ok', true, 'op', 'CLEAR', 'on_date', p_date,
                              'terminated_spans', v_term, 'assignments_closed', v_asg);
  insert into app.bed_cell_events(op, r_idx, s_idx, on_date, detail, result, actor, idem_key)
  values ('CLEAR', p_r_idx, p_s_idx, p_date, '{}'::jsonb, v_res, coalesce(nullif(p_by,''),'unknown'), p_idem);
  return v_res;
end;
$$;

revoke all on function app.bed_checkout(integer,integer,date,text,integer,text) from public, anon, authenticated;
revoke all on function app.bed_clear(integer,integer,date,text,integer,text) from public, anon, authenticated;
revoke all on table app.bed_cell_events from public, anon, authenticated;
