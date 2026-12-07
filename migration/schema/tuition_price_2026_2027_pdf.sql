-- =============================================================================
-- 2026·2027 공식 가격표(PDF) → app.tuition_price 반영 (2026-12-07)
--   출처: 「(행정용)2026년 가격표(학비).pdf」, 「2027_SMEAG_Tuition.pdf」 (KOREA ₩ / JAPAN ¥ /
--         CHINA·TAIWAN $ / INTERNATIONAL $ 4개 표). 단가 = 표 맨 아래 「1W」 행(= 4주 금액 ÷ 4).
--   국적 칸 ↔ 표:  p_kor=KOREA · p_jap=JAPAN · p_chi,p_twa=CHINA/TAIWAN ·
--                  p_vtn,p_rus,p_sa,p_mgl,p_etc=INTERNATIONAL
--
--   ① 기숙사 1~5인실(Good for 1~5): 2026·2027 둘 다 PDF 값으로 맞춘다(2027 = 2026 과 동일, 인상 없음).
--      6~8인실은 PDF 에 없으므로 건드리지 않는다.
--   ② 2027 코스: 2026 → 2027 복사(빈 항목만) 후, 2026 단가를 아래 대응표로 바꾼다.
--      PDF 의 2026 1W 값은 국가별로 서로 겹치지 않게 한 칸씩 2027 값에 대응한다(같은 2026 값 → 같은 2027 값):
--        KOR +₩20,000 · JAP +¥2,000(단 IELTS Pre ¥33,250 → ¥36,750) · CHI/TWA·INTL +$20.
--      대응표에 없는 단가(PDF 에 없는 코스·특수 단가)는 2027 값을 그대로 둔다 → 확인용 쿼리
--      tuition_price_2026_2027_check.sql 로 목록을 보고 학비표 화면에서 직접 고친다.
--   ③ 2026 코스 단가는 바꾸지 않는다(레거시 단가 = PDF 값인지 check 쿼리로 확인만).
--   재실행 안전: 2027 코스 값은 항상 "2026 값 기준"으로 계산하므로 두 번 돌려도 이중 인상 없음.
--   변경된 행만 app.tuition_price_log 에 전/후 기록(actor = pdf-2026-2027).
--   레거시 legacy.* 는 읽지도 쓰지도 않는다.
-- =============================================================================
begin;

create temp table _tp_map (grp text, y2026 numeric, y2027 numeric, note text) on commit drop;
insert into _tp_map values
  -- KOREA (₩)
  ('kor',210000,230000,'ESL c1-3 / Parents'), ('kor',332500,352500,'ESL c4-5'),
  ('kor',285000,305000,'ESL2 c1-3 / IELTS Pre / TOEIC c2-5'), ('kor',405000,425000,'ESL2 c4-5'),
  ('kor',385000,405000,'Family'), ('kor',312500,332500,'IELTS/TOEFL c2-5'),
  ('kor',270000,290000,'TOEIC Pre'), ('kor',417500,437500,'BIZ'),
  -- JAPAN (¥)
  ('jap',27000,29000,'ESL c1-3 / Parents'), ('jap',34250,36250,'ESL c4-5'),
  ('jap',34750,36750,'ESL2 c1-3'), ('jap',43000,45000,'ESL2 c4-5'),
  ('jap',39500,41500,'Family'), ('jap',33250,36750,'IELTS Pre'),
  ('jap',37750,39750,'IELTS/TOEFL c2-5'), ('jap',30250,32250,'TOEIC Pre'),
  ('jap',32750,34750,'TOEIC c2-5'), ('jap',45250,47250,'BIZ'),
  -- CHINA / TAIWAN ($)
  ('cn',210,230,'ESL c1-3 / Parents'), ('cn',330,350,'ESL c4-5'),
  ('cn',285,305,'ESL2 c1-3 / IELTS Pre / TOEIC c2-5'), ('cn',405,425,'ESL2 c4-5'),
  ('cn',385,405,'Family'), ('cn',315,335,'IELTS/TOEFL c2-5'),
  ('cn',270,290,'TOEIC Pre'), ('cn',415,435,'BIZ'),
  -- INTERNATIONAL ($)
  ('intl',205,225,'ESL c1-3 / Parents'), ('intl',330,350,'ESL c4-5'),
  ('intl',275,295,'ESL2 c1-3 / IELTS Pre / TOEIC c2-5'), ('intl',395,415,'ESL2 c4-5'),
  ('intl',370,390,'Family'), ('intl',305,325,'IELTS/TOEFL c2-5'),
  ('intl',255,275,'TOEIC Pre'), ('intl',405,425,'BIZ');

-- 기숙사 1W (2026 = 2027)
create temp table _tp_dorm (cap text, kor numeric, jap numeric, cn numeric, intl numeric) on commit drop;
insert into _tp_dorm values
  ('1',297500,33250,295,285), ('2',255000,29000,255,240), ('3',222500,25500,220,210),
  ('4',197500,22750,195,190), ('5',182500,20250,180,170);

create temp table _tp_before on commit drop as
  select * from app.tuition_price where year in (2026, 2027);

-- ① 기숙사 1~5인실 (2026, 2027)
insert into app.tuition_price as t (year,kind,item_key,label,active,
    p_kor,p_jap,p_chi,p_twa,p_vtn,p_rus,p_sa,p_mgl,p_etc,updated_by,updated_at)
select y, 'dorm', d.cap, d.cap||'-person room', true,
       d.kor, d.jap, d.cn, d.cn, d.intl, d.intl, d.intl, d.intl, d.intl, 'pdf-2026-2027', now()
  from _tp_dorm d cross join (values (2026),(2027)) v(y)
on conflict (year,kind,item_key) do update set
    p_kor=excluded.p_kor, p_jap=excluded.p_jap, p_chi=excluded.p_chi, p_twa=excluded.p_twa,
    p_vtn=excluded.p_vtn, p_rus=excluded.p_rus, p_sa=excluded.p_sa, p_mgl=excluded.p_mgl, p_etc=excluded.p_etc,
    updated_by=excluded.updated_by, updated_at=now()
  where (t.p_kor,t.p_jap,t.p_chi,t.p_twa,t.p_vtn,t.p_rus,t.p_sa,t.p_mgl,t.p_etc)
        is distinct from
        (excluded.p_kor,excluded.p_jap,excluded.p_chi,excluded.p_twa,excluded.p_vtn,
         excluded.p_rus,excluded.p_sa,excluded.p_mgl,excluded.p_etc);

-- ② 2027: 2026 에 있고 2027 에 없는 항목 복사(6~8인실·코스 포함, 이미 있는 항목은 그대로)
insert into app.tuition_price (year,kind,item_key,label,campus,active,
    p_kor,p_jap,p_chi,p_twa,p_vtn,p_rus,p_sa,p_mgl,p_etc,updated_by,updated_at)
select 2027,kind,item_key,label,campus,active,p_kor,p_jap,p_chi,p_twa,p_vtn,p_rus,p_sa,p_mgl,p_etc,
       'pdf-2026-2027 (copy 2026)', now()
  from app.tuition_price where year = 2026
on conflict (year,kind,item_key) do nothing;

-- ② 2027 코스 = 2026 단가를 대응표로 변환 (대응표에 없으면 현재 2027 값 유지)
with calc as (
  select n.item_key,
    coalesce((select y2027 from _tp_map where grp='kor'  and y2026=o.p_kor), n.p_kor) p_kor,
    coalesce((select y2027 from _tp_map where grp='jap'  and y2026=o.p_jap), n.p_jap) p_jap,
    coalesce((select y2027 from _tp_map where grp='cn'   and y2026=o.p_chi), n.p_chi) p_chi,
    coalesce((select y2027 from _tp_map where grp='cn'   and y2026=o.p_twa), n.p_twa) p_twa,
    coalesce((select y2027 from _tp_map where grp='intl' and y2026=o.p_vtn), n.p_vtn) p_vtn,
    coalesce((select y2027 from _tp_map where grp='intl' and y2026=o.p_rus), n.p_rus) p_rus,
    coalesce((select y2027 from _tp_map where grp='intl' and y2026=o.p_sa ), n.p_sa ) p_sa,
    coalesce((select y2027 from _tp_map where grp='intl' and y2026=o.p_mgl), n.p_mgl) p_mgl,
    coalesce((select y2027 from _tp_map where grp='intl' and y2026=o.p_etc), n.p_etc) p_etc
  from app.tuition_price n
  join app.tuition_price o on o.year = 2026 and o.kind = n.kind and o.item_key = n.item_key
  where n.year = 2027 and n.kind = 'course'
)
update app.tuition_price t set
    p_kor=c.p_kor, p_jap=c.p_jap, p_chi=c.p_chi, p_twa=c.p_twa, p_vtn=c.p_vtn,
    p_rus=c.p_rus, p_sa=c.p_sa, p_mgl=c.p_mgl, p_etc=c.p_etc,
    updated_by='pdf-2026-2027', updated_at=now()
  from calc c
 where t.year = 2027 and t.kind = 'course' and t.item_key = c.item_key
   and (t.p_kor,t.p_jap,t.p_chi,t.p_twa,t.p_vtn,t.p_rus,t.p_sa,t.p_mgl,t.p_etc)
       is distinct from (c.p_kor,c.p_jap,c.p_chi,c.p_twa,c.p_vtn,c.p_rus,c.p_sa,c.p_mgl,c.p_etc);

-- 변경 이력 (바뀐 행만)
insert into app.tuition_price_log (year,kind,item_key,before,after,actor)
select a.year, a.kind, a.item_key,
       case when b.year is null then null else to_jsonb(b) - 'updated_at' - 'updated_by' end,
       to_jsonb(a) - 'updated_at' - 'updated_by', 'pdf-2026-2027'
  from app.tuition_price a
  left join _tp_before b on b.year = a.year and b.kind = a.kind and b.item_key = a.item_key
 where a.year in (2026, 2027)
   and (b.year is null or (to_jsonb(b) - 'updated_at' - 'updated_by') is distinct from (to_jsonb(a) - 'updated_at' - 'updated_by'));

commit;
