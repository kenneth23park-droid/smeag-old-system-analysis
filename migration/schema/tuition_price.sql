-- =============================================================================
-- 연도별 학비표 (2026-12-06)
--   규정: 방변경·환불·코스변경은 학생 "등록 연도" 학비로 계산한다
--         (26년 등록 → 26년 학비, 시작이 27년이어도 27년 학비 적용 금지).
--   레거시 legacy.course_info / legacy.room_info 의 i_pay* 는 "현재" 주당 단가 1벌뿐(연도 없음)이라
--   연도가 바뀌면 덮어써진다 → 신전산 app.tuition_price 에 연도별로 보관하고 조회한다.
--   · 레거시 원본은 읽기만 한다(시드 복사). 수정·삭제 없음.
--   · 단가 = 주당(1주) 금액. 통화: kor=원, jap=엔, 그 외 국가=달러($).
--   · kind='course' : item_key = legacy.course_info.i_idx
--     kind='dorm'   : item_key = 방 정원(1~8인실) — 레거시 기숙사비는 정원별 단가
--                     (student_info.room_info_detail = 학생별 정원, 예 "4," → 4인실)
--   시드: 2025·2026 = 현재 레거시 단가(실제 등록 학생 학비 최빈값과 일치 확인 — 2024년 이전은 단가가 달라 시드 안 함).
--         2027 은 시드하지 않는다(학비표 화면에서 「전년도 복사」 후 수정).
-- =============================================================================

create table if not exists app.tuition_price (
  year        int  not null check (year between 2000 and 2100),
  kind        text not null check (kind in ('course','dorm')),
  item_key    text not null,
  label       text not null default '',
  campus      text not null default '',
  active      boolean not null default true,
  p_kor numeric, p_jap numeric, p_chi numeric, p_twa numeric, p_vtn numeric,
  p_rus numeric, p_sa  numeric, p_mgl numeric, p_etc numeric,
  updated_by  text not null default 'seed',
  updated_at  timestamptz not null default now(),
  primary key (year, kind, item_key)
);

create table if not exists app.tuition_price_log (
  id         bigserial primary key,
  year       int not null,
  kind       text not null,
  item_key   text not null,
  before     jsonb,
  after      jsonb,
  actor      text not null,
  idem       text,
  at         timestamptz not null default now()
);
create unique index if not exists tuition_price_log_idem on app.tuition_price_log(idem, year, kind, item_key) where idem is not null;

-- 국적 → 단가 칸 (없으면 p_etc)
create or replace function app.tuition_price_of(p_year int, p_kind text, p_key text, p_nation text)
returns jsonb language sql stable as $$
  select case when t.year is null then null else jsonb_build_object(
    'year', t.year, 'kind', t.kind, 'item_key', t.item_key, 'label', t.label,
    'unit', case lower(coalesce(p_nation,'')) when 'kor' then 'won' when 'jap' then 'yen' else '$' end,
    'weekly', coalesce(nullif(case lower(coalesce(p_nation,''))
        when 'kor' then t.p_kor when 'jap' then t.p_jap when 'chi' then t.p_chi when 'twa' then t.p_twa
        when 'vtn' then t.p_vtn when 'rus' then t.p_rus when 'sa' then t.p_sa when 'mgl' then t.p_mgl
        else t.p_etc end, 0), case when lower(coalesce(p_nation,'')) in ('kor','jap') then null else nullif(t.p_etc,0) end)
  ) end
  from (select 1) d left join app.tuition_price t
    on t.year = p_year and t.kind = p_kind and t.item_key = p_key;
$$;

-- 저장(일괄 upsert): p_rows = [{kind,item_key,label,campus,active,p_kor..p_etc}], 멱등키 재전송은 무시
create or replace function app.tuition_price_save(p_year int, p_rows jsonb, p_actor text, p_idem text)
returns jsonb language plpgsql as $$
declare r jsonb; v_before jsonb; v_after jsonb; n int := 0; k text; ik text;
begin
  if p_idem is not null and exists(select 1 from app.tuition_price_log where idem = p_idem) then
    return jsonb_build_object('ok', true, 'dup', true, 'saved', 0);
  end if;
  for r in select * from jsonb_array_elements(coalesce(p_rows,'[]'::jsonb)) loop
    k := r->>'kind'; ik := r->>'item_key';
    if k not in ('course','dorm') or coalesce(ik,'') = '' then continue; end if;
    select to_jsonb(t) - 'updated_at' - 'updated_by' into v_before from app.tuition_price t
     where year = p_year and kind = k and item_key = ik;
    insert into app.tuition_price as t (year,kind,item_key,label,campus,active,
        p_kor,p_jap,p_chi,p_twa,p_vtn,p_rus,p_sa,p_mgl,p_etc,updated_by,updated_at)
    values (p_year,k,ik,coalesce(r->>'label',''),coalesce(r->>'campus',''),coalesce((r->>'active')::boolean,true),
        nullif(r->>'p_kor','')::numeric,nullif(r->>'p_jap','')::numeric,nullif(r->>'p_chi','')::numeric,
        nullif(r->>'p_twa','')::numeric,nullif(r->>'p_vtn','')::numeric,nullif(r->>'p_rus','')::numeric,
        nullif(r->>'p_sa','')::numeric,nullif(r->>'p_mgl','')::numeric,nullif(r->>'p_etc','')::numeric,p_actor,now())
    on conflict (year,kind,item_key) do update set
        label=excluded.label, campus=excluded.campus, active=excluded.active,
        p_kor=excluded.p_kor,p_jap=excluded.p_jap,p_chi=excluded.p_chi,p_twa=excluded.p_twa,p_vtn=excluded.p_vtn,
        p_rus=excluded.p_rus,p_sa=excluded.p_sa,p_mgl=excluded.p_mgl,p_etc=excluded.p_etc,
        updated_by=excluded.updated_by, updated_at=now();
    select to_jsonb(t) - 'updated_at' - 'updated_by' into v_after from app.tuition_price t
     where year = p_year and kind = k and item_key = ik;
    if v_before is distinct from v_after then
      insert into app.tuition_price_log(year,kind,item_key,before,after,actor,idem)
      values (p_year,k,ik,v_before,v_after,p_actor,p_idem);
      n := n + 1;
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'saved', n);
end $$;

-- 전년도 복사: 대상 연도에 없는 항목만 채운다(이미 입력한 값은 덮지 않음)
create or replace function app.tuition_price_copy(p_from int, p_to int, p_actor text)
returns jsonb language plpgsql as $$
declare n int;
begin
  insert into app.tuition_price (year,kind,item_key,label,campus,active,
      p_kor,p_jap,p_chi,p_twa,p_vtn,p_rus,p_sa,p_mgl,p_etc,updated_by,updated_at)
  select p_to,kind,item_key,label,campus,active,p_kor,p_jap,p_chi,p_twa,p_vtn,p_rus,p_sa,p_mgl,p_etc,
         p_actor||' (copy '||p_from||')',now()
    from app.tuition_price where year = p_from
  on conflict (year,kind,item_key) do nothing;
  get diagnostics n = row_count;
  insert into app.tuition_price_log(year,kind,item_key,before,after,actor)
  values (p_to,'*','*',null,jsonb_build_object('copied_from',p_from,'rows',n),p_actor);
  return jsonb_build_object('ok', true, 'copied', n);
end $$;

-- ── 시드 2025·2026 (레거시 현재 단가 복사, 이미 있으면 건드리지 않음) ──────────
insert into app.tuition_price (year,kind,item_key,label,campus,active,p_kor,p_jap,p_chi,p_twa,p_vtn,p_rus,p_sa,p_mgl,p_etc)
select y, 'course', c.i_idx::text, coalesce(nullif(c.i_name_en,''), c.i_name, ''), coalesce(c.s_campus,''),
       upper(coalesce(c.i_state,'')) = 'Y',
       nullif(c.i_pay,0), nullif(c.i_pay_jp,0), nullif(c.i_pay_cn,0), nullif(c.i_pay_tw,0), nullif(c.i_pay_vt,0),
       nullif(c.i_pay_ru,0), nullif(c.i_pay_sa,0), nullif(c.i_pay_mgl,0), nullif(c.i_pay_etc,0)
  from legacy.course_info c cross join (values (2025),(2026)) v(y)
on conflict do nothing;

insert into app.tuition_price (year,kind,item_key,label,active,p_kor,p_jap,p_chi,p_twa,p_vtn,p_rus,p_sa,p_mgl,p_etc)
select y, 'dorm', r.i_limit::text, r.i_limit||'-person room', true,
       mode() within group (order by nullif(r.i_pay,0)),    mode() within group (order by nullif(r.i_pay_jp,0)),
       mode() within group (order by nullif(r.i_pay_cn,0)), mode() within group (order by nullif(r.i_pay_tw,0)),
       mode() within group (order by nullif(r.i_pay_vt,0)), mode() within group (order by nullif(r.i_pay_etc,0)),
       mode() within group (order by nullif(r.i_pay_sa,0)), mode() within group (order by nullif(r.i_pay_mgl,0)),
       mode() within group (order by nullif(r.i_pay_etc,0))
  from legacy.room_info r cross join (values (2025),(2026)) v(y)
 where upper(coalesce(r.i_state,'')) = 'Y' and r.i_limit between 1 and 8
 group by y, r.i_limit
on conflict do nothing;
