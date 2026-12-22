-- ============================================================================
-- 입학 가능일(Admission Date) — 2026-12-23 (감사보고서 5.K1)
-- ----------------------------------------------------------------------------
-- 레거시 smeag_admissiondate.php 의 저장소 = legacy.room_date (조회 전용, 41행)
--   room '01'~'40' = 입학가능일 칸, room '41' = 공지사항(rcomment, <BR> 줄바꿈), rtime = 공실 확인 시점
--   칸 번호 n(1~40) 해석 (레거시 화면 캡처 exploration/shots/smeag_admissiondate.php.png 와 대조해 확인):
--     성별   = (n-1)/20       → 0 남(M) · 1 여(F)
--     줄     = ((n-1)/4)%5    → 0~3 = 1~4인실, 4 = 빈 줄(레거시 화면에도 비어 있음)
--     열     = (n-1)%4        → 3 = 1st Campus(CAPITAL), 0 = 2nd Campus(ENCANTO), 1·2 = 레거시 화면에 안 나오는 열(제외)
--   레거시 화면은 CAPITAL 1~4인실 + ENCANTO 3인실만 보여 준다 → 초기 공개(published) 여부도 그대로 따른다.
-- 신전산 저장 = app.admission_dates(칸) + app.admission_notice(공지 1행). legacy.* 는 읽기만 한다.
-- 조회 = app.v_admission_dates : 신전산 저장값이 있으면 그것, 없으면 legacy 값(초기 표시).
-- 저장 = app.admission_save(p_slots, p_notice, p_actor, p_idem) — 멱등키(app.write_audit.idempotency_key UNIQUE)
--        + 감사로그(app.write_audit, BACK-UP LOG 의 APP_WRITE 로 보임) + 변경 이력(app.admission_log)
-- 추가형만: CREATE TABLE/INDEX IF NOT EXISTS, CREATE OR REPLACE VIEW/FUNCTION.
-- ============================================================================

create table if not exists app.admission_dates (
  campus      text      not null,                         -- app.centers.name (예 CAPITAL, ENCANTO)
  gender      char(1)   not null check (gender in ('M','F')),
  capacity    smallint  not null check (capacity between 1 and 8),
  avail_date  date,                                       -- 입학 가능일 (비우면 '문의')
  avail_note  text      not null default '',              -- 칸 메모(예 '취소자리 대기')
  published   boolean   not null default true,            -- 홈페이지 공개 여부
  updated_by  text,
  updated_at  timestamptz not null default now(),
  primary key (campus, gender, capacity)
);

create table if not exists app.admission_notice (
  id          int primary key default 1 check (id = 1),
  body        text not null default '',
  updated_by  text,
  updated_at  timestamptz not null default now()
);

create table if not exists app.admission_log (
  id          bigserial primary key,
  idem        text,
  actor       text,
  before      jsonb,
  after       jsonb,
  at          timestamptz not null default now()
);

-- legacy.room_date → 칸 해석 뷰(조회 전용)
create or replace view app.v_admission_legacy as
with b as (
  select (room)::int n, nullif(btrim(rdate),'') rdate, rtime
    from legacy.room_date
   where room ~ '^\d{1,2}$' and (room)::int between 1 and 40
)
select case (n-1)%4 when 3 then 'CAPITAL' when 0 then 'ENCANTO' end::text campus,
       case when (n-1)/20 = 0 then 'M' else 'F' end::char(1) gender,
       (((n-1)/4)%5 + 1)::smallint capacity,
       case when rdate ~ '^\d{4}-\d\d-\d\d$' then rdate::date end avail_date,
       ((n-1)%4 = 3 or ((n-1)%4 = 0 and ((n-1)/4)%5 = 2))::boolean published,
       rtime, n slot_no
  from b
 where (n-1)%4 in (0,3) and ((n-1)/4)%5 < 4;

-- 신전산 값 우선, 없으면 legacy 값
create or replace view app.v_admission_dates as
select coalesce(a.campus, l.campus)               campus,
       coalesce(a.gender, l.gender)               gender,
       coalesce(a.capacity, l.capacity)           capacity,
       case when a.campus is not null then a.avail_date else l.avail_date end avail_date,
       coalesce(a.avail_note, '')                 avail_note,
       coalesce(a.published, l.published, true)   published,
       case when a.campus is not null then 'app' else 'legacy' end source,
       a.updated_by,
       a.updated_at,
       l.rtime                                    legacy_checked
  from app.admission_dates a
  full join app.v_admission_legacy l
    on l.campus = a.campus and l.gender = a.gender and l.capacity = a.capacity;

create or replace function app.admission_notice_text()
returns jsonb language sql stable as $$
  select coalesce(
    (select jsonb_build_object('body', n.body, 'source', 'app', 'updated_by', n.updated_by,
                               'updated_at', to_char(n.updated_at at time zone 'Asia/Manila','YYYY-MM-DD HH24:MI'))
       from app.admission_notice n where n.id = 1),
    (select jsonb_build_object('body', btrim(regexp_replace(coalesce(r.rcomment,''), '<br\s*/?>', E'\n', 'gi'), E' \n\r\t'),
                               'source', 'legacy', 'legacy_checked', r.rtime)
       from legacy.room_date r where r.room = '41' limit 1),
    jsonb_build_object('body', '', 'source', 'none'));
$$;

-- 저장: p_slots = [{campus, gender, capacity, avail_date('YYYY-MM-DD'|''), avail_note, published}]
--       p_notice = 공지 본문(null 이면 공지 변경 없음)
create or replace function app.admission_save(p_slots jsonb, p_notice text, p_actor text, p_idem text)
returns jsonb language plpgsql as $$
declare
  v_prev jsonb; s jsonb; v_cnt int := 0; v_before jsonb; v_after jsonb; v_res jsonb;
  v_campus text; v_gender text; v_cap int; v_date date; v_d text;
begin
  if p_idem is null or length(p_idem) < 8 then
    raise exception 'BAD_IDEM: 멱등키가 없습니다.';
  end if;
  select result into v_prev from app.write_audit where idempotency_key = p_idem;
  if v_prev is not null then
    return v_prev || jsonb_build_object('replay', true);
  end if;
  select coalesce(jsonb_agg(to_jsonb(v) order by campus, gender, capacity), '[]'::jsonb) into v_before
    from app.v_admission_dates v;

  for s in select * from jsonb_array_elements(coalesce(p_slots, '[]'::jsonb)) loop
    v_campus := upper(btrim(coalesce(s->>'campus','')));
    v_gender := upper(btrim(coalesce(s->>'gender','')));
    v_cap    := nullif(s->>'capacity','')::int;
    v_d      := btrim(coalesce(s->>'avail_date',''));
    if v_campus !~ '^[A-Z0-9 _()-]{1,40}$' then raise exception 'BAD_CAMPUS: 캠퍼스 값이 잘못됐습니다.'; end if;
    if v_gender not in ('M','F') then raise exception 'BAD_GENDER: 성별은 M/F 입니다.'; end if;
    if v_cap is null or v_cap < 1 or v_cap > 8 then raise exception 'BAD_CAPACITY: 인실은 1~8 입니다.'; end if;
    if v_d = '' then v_date := null;
    elsif v_d ~ '^\d{4}-\d\d-\d\d$' then v_date := v_d::date;
    else raise exception 'BAD_DATE: 날짜 형식은 YYYY-MM-DD 입니다.'; end if;
    insert into app.admission_dates(campus, gender, capacity, avail_date, avail_note, published, updated_by, updated_at)
    values (v_campus, v_gender, v_cap, v_date, left(coalesce(s->>'avail_note',''), 200),
            coalesce((s->>'published')::boolean, true), p_actor, now())
    on conflict (campus, gender, capacity) do update
      set avail_date = excluded.avail_date, avail_note = excluded.avail_note, published = excluded.published,
          updated_by = excluded.updated_by, updated_at = now();
    v_cnt := v_cnt + 1;
  end loop;

  if p_notice is not null then
    insert into app.admission_notice(id, body, updated_by, updated_at) values (1, left(p_notice, 2000), p_actor, now())
    on conflict (id) do update set body = excluded.body, updated_by = excluded.updated_by, updated_at = now();
  end if;

  select coalesce(jsonb_agg(to_jsonb(v) order by campus, gender, capacity), '[]'::jsonb) into v_after
    from app.v_admission_dates v;
  insert into app.admission_log(idem, actor, before, after)
  values (p_idem, p_actor, jsonb_build_object('slots', v_before), jsonb_build_object('slots', v_after, 'notice', p_notice));
  v_res := jsonb_build_object('ok', true, 'saved', v_cnt, 'notice', p_notice is not null, 'name', 'Admission Date');
  insert into app.write_audit(idempotency_key, op, level, result, actor)
  values (p_idem, 'admission_save', 'ok', v_res, p_actor);
  return v_res;
end $$;
