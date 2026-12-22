-- 1.2 기숙사 현황(roomstat) 로딩 속도 — 예약 세그먼트 사전 집계 (2026-12-23)
--
-- 배경
--   /api/data?parts=roomstat 의 가장 무거운 단계는 legacy.room_reserve(62.7만 일자행)를
--   예약단위(r_idx, ri_idx, s_idx)로 압축하는 집계다. 13개월 창 = 약 12.8만 행을 매번 정렬·집계
--   (실측 EXPLAIN ANALYZE 420ms, work_mem 초과로 디스크 정렬 4.4MB).
--   legacy.* 사본은 12-18 부터 쓰기 차단 트리거(zz_legacy_readonly)로 잠겨 있어 내용이 바뀌지 않는다.
--   → 세그먼트(약 1.9만 행)를 app.* 머티리얼라이즈드 뷰로 한 번만 집계해 두고, 창 경계에 걸친
--     세그먼트만 레거시 일자행에서 정확히 다시 잘라낸다(기존 결과와 동일).
--
-- 안전장치
--   · 추가형만: app.* MV/함수 신설. legacy.* 는 읽기만 하고 인덱스도 만들지 않는다.
--   · 신선도 검사: MV 를 만든 시점의 max(rr_idx) 와 현재 legacy.room_reserve 의 max(rr_idx)(PK 인덱스)를
--     비교해 다르면(=레거시 사본이 재적재됨) 기존 실시간 집계로 자동 폴백한다. 결과가 틀릴 수 없다.
--   · 레거시 재적재 후에는 select app.refresh_room_reserve_seg(); 한 번이면 다시 빨라진다.
--
-- 적용: node exploration/live-data/apply_sql.mjs migration/schema/roomstat_perf_20261223.sql

-- 1) 예약 세그먼트(전체 기간) — 기존 data.js loadRoomstat 의 집계식과 같은 정의
create materialized view if not exists app.mv_room_reserve_seg as
select rr.r_idx, rr.ri_idx, rr.s_idx,
       min(rr.rr_date) s, max(rr.rr_date) e,
       (array_agg(rr.rr_type order by rr.rr_date, rr.rr_idx))[1]           st,
       (array_agg(rr.rr_type order by rr.rr_date desc, rr.rr_idx desc))[1] et
  from legacy.room_reserve rr
 group by rr.r_idx, rr.ri_idx, rr.s_idx;

create index if not exists mv_room_reserve_seg_e_idx on app.mv_room_reserve_seg (e);
create index if not exists mv_room_reserve_seg_s_idx on app.mv_room_reserve_seg (s);

-- 2) MV 를 만든 시점의 레거시 버전(신선도 비교용)
create materialized view if not exists app.mv_room_reserve_seg_meta as
select max(rr_idx) rr_max, now() built_at from legacy.room_reserve;

-- 3) 재집계(레거시 사본을 다시 적재했을 때만 필요)
create or replace function app.refresh_room_reserve_seg()
returns text
language plpgsql
as $$
begin
  refresh materialized view app.mv_room_reserve_seg;
  refresh materialized view app.mv_room_reserve_seg_meta;
  return (select 'rr_max=' || rr_max || ' built_at=' || built_at from app.mv_room_reserve_seg_meta);
end;
$$;

-- 4) 창 [p_from, p_to] 안의 예약 세그먼트 — 반환 형식은 기존 집계와 동일(r_idx, s_idx, s, e, st, et)
--    · 창 안에 완전히 들어오는 세그먼트: MV 값 그대로
--    · 창 경계에 걸친 세그먼트: 창 안 첫/마지막 일자행을 레거시에서 (r_idx, rr_date) 인덱스로 찾아 잘라낸다
--      (기존 집계는 창 안 행만으로 min/max·첫/끝 유형을 냈으므로 결과가 같다)
--    · MV 가 낡았거나(레거시 재적재) 없으면 기존 실시간 집계로 폴백
create or replace function app.roomstat_segments(p_from text, p_to text)
returns table (r_idx integer, s_idx integer, s varchar, e varchar, st varchar, et varchar)
language plpgsql
stable
as $$
declare
  v_fresh boolean := false;
begin
  begin
    select (m.rr_max is not distinct from (select max(x.rr_idx) from legacy.room_reserve x))
      into v_fresh
      from app.mv_room_reserve_seg_meta m;
  exception when others then
    v_fresh := false;          -- MV 미적재 등 → 폴백
  end;

  if coalesce(v_fresh, false) then
    return query
      select g.r_idx, g.s_idx,
             (case when g.s >= p_from then g.s  else b.d end)::varchar,
             (case when g.e <= p_to   then g.e  else x.d end)::varchar,
             (case when g.s >= p_from then g.st else b.t end)::varchar,
             (case when g.e <= p_to   then g.et else x.t end)::varchar
        from app.mv_room_reserve_seg g
        left join lateral (
             select rr.rr_date d, rr.rr_type t from legacy.room_reserve rr
              where g.s < p_from
                and rr.r_idx = g.r_idx and rr.rr_date >= p_from and rr.rr_date <= p_to
                and rr.ri_idx = g.ri_idx and rr.s_idx = g.s_idx
              order by rr.rr_date, rr.rr_idx limit 1) b on true
        left join lateral (
             select rr.rr_date d, rr.rr_type t from legacy.room_reserve rr
              where g.e > p_to
                and rr.r_idx = g.r_idx and rr.rr_date >= p_from and rr.rr_date <= p_to
                and rr.ri_idx = g.ri_idx and rr.s_idx = g.s_idx
              order by rr.rr_date desc, rr.rr_idx desc limit 1) x on true
       where g.s <= p_to and g.e >= p_from
         and (g.s >= p_from or b.d is not null)      -- 창 안에 일자행이 하나도 없으면 기존 집계에도 없다
         and (g.e <= p_to   or x.d is not null);
  else
    return query
      select rr.r_idx, rr.s_idx,
             min(rr.rr_date)::varchar, max(rr.rr_date)::varchar,
             ((array_agg(rr.rr_type order by rr.rr_date, rr.rr_idx))[1])::varchar,
             ((array_agg(rr.rr_type order by rr.rr_date desc, rr.rr_idx desc))[1])::varchar
        from legacy.room_reserve rr
       where rr.rr_date between p_from and p_to
       group by rr.r_idx, rr.ri_idx, rr.s_idx;
  end if;
end;
$$;

comment on materialized view app.mv_room_reserve_seg is
  '1.2 roomstat 속도: legacy.room_reserve 예약단위 세그먼트 사전집계. 레거시 재적재 시 app.refresh_room_reserve_seg()';
comment on function app.roomstat_segments(text, text) is
  '1.2 roomstat 속도: 창 안 예약 세그먼트(MV + 경계 재절단, 낡으면 실시간 집계 폴백)';
