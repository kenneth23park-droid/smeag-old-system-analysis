-- tuition_price_2026_2027_pdf.sql 적용 후 확인: 판매중(active) 코스 중 단가가 PDF 표의 1W 값에 없는 칸 목록.
--   2026 행이 나오면 = 레거시 단가가 2026 PDF 와 다름 → 학비표 화면에서 확인.
--   2027 행이 나오면 = 자동 변환 못 한 칸(2026 값 그대로 복사됨) → 학비표 화면에서 2027 값 직접 입력.
--   결과 0행이면 두 해 모두 PDF 와 일치.
-- 실행: node exploration/live-data/apply_sql.mjs -e "$(cat migration/schema/tuition_price_2026_2027_check.sql)"
with pdf(year, grp, v) as (values
  (2026,'kor',210000),(2026,'kor',332500),(2026,'kor',285000),(2026,'kor',405000),(2026,'kor',385000),
  (2026,'kor',312500),(2026,'kor',270000),(2026,'kor',417500),
  (2027,'kor',230000),(2027,'kor',352500),(2027,'kor',305000),(2027,'kor',425000),(2027,'kor',405000),
  (2027,'kor',332500),(2027,'kor',290000),(2027,'kor',437500),
  (2026,'jap',27000),(2026,'jap',34250),(2026,'jap',34750),(2026,'jap',43000),(2026,'jap',39500),
  (2026,'jap',33250),(2026,'jap',37750),(2026,'jap',30250),(2026,'jap',32750),(2026,'jap',45250),
  (2027,'jap',29000),(2027,'jap',36250),(2027,'jap',36750),(2027,'jap',45000),(2027,'jap',41500),
  (2027,'jap',39750),(2027,'jap',32250),(2027,'jap',34750),(2027,'jap',47250),
  (2026,'cn',210),(2026,'cn',330),(2026,'cn',285),(2026,'cn',405),(2026,'cn',385),(2026,'cn',315),(2026,'cn',270),(2026,'cn',415),
  (2027,'cn',230),(2027,'cn',350),(2027,'cn',305),(2027,'cn',425),(2027,'cn',405),(2027,'cn',335),(2027,'cn',290),(2027,'cn',435),
  (2026,'intl',205),(2026,'intl',330),(2026,'intl',275),(2026,'intl',395),(2026,'intl',370),(2026,'intl',305),(2026,'intl',255),(2026,'intl',405),
  (2027,'intl',225),(2027,'intl',350),(2027,'intl',295),(2027,'intl',415),(2027,'intl',390),(2027,'intl',325),(2027,'intl',275),(2027,'intl',425)
), cells as (
  select t.year, t.item_key, t.label, t.campus, x.col, x.grp, x.v
    from app.tuition_price t
    cross join lateral (values ('p_kor','kor',t.p_kor),('p_jap','jap',t.p_jap),('p_chi','cn',t.p_chi),('p_twa','cn',t.p_twa),
      ('p_vtn','intl',t.p_vtn),('p_rus','intl',t.p_rus),('p_sa','intl',t.p_sa),('p_mgl','intl',t.p_mgl),('p_etc','intl',t.p_etc)) x(col,grp,v)
   where t.year in (2026, 2027) and t.kind = 'course' and t.active and x.v is not null
)
select c.year, c.item_key, c.label, c.campus, c.col, c.v as price
  from cells c
 where not exists (select 1 from pdf p where p.year = c.year and p.grp = c.grp and p.v = c.v)
 order by c.year, (case when c.item_key ~ '^\d+$' then c.item_key::int end), c.col;
