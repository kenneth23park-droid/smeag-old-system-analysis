# SMEAG 레거시 예약시스템 → Supabase 이관 : 작업 진행 이력

> 이 문서는 모든 작업 진행 내역을 누적 기록한다. **작업이 진행될 때마다 항상 갱신**한다.

---

## 프로젝트 개요
- **대상**: SMEAG 기숙사 객실 예약 시스템
- **레거시**: PHP 5.2 + MySQL 5.1 (MyISAM), phpMyAdmin 덤프 `sunjae2117_backup2.sql` (228MB, 280만 행)
- **타깃**: Supabase (Postgres 17.6, AWS 도쿄 ap-northeast-1)
- **원칙**: UI/화면은 레거시 그대로, **백엔드만 개선**(속도·무결성). 분석 결과에 맞춰 튜닝·이관.

---

## 진행 이력 (시간순)

### 1) 데이터 분석
- 레거시 스키마: `room_reserve` / `room_reserve_2026` (rr_idx, r_idx, ri_idx, rr_date, s_idx, rr_type, bldg_type, timestamp)
- **핵심 안티패턴 발견**: "1일 = 1행" → 예약 7.9만건이 **280만 행**으로 비대화(35배).
- rr_type 의미: S(입실)/I(재실)/E(퇴실)/R(예약대기). bldg_type: E/S/C/P.
- 문제 13종 매트릭스 도출(비대화, 이중예약 방지 부재, 중복입력, 무결성 부재 등).

### 2) 구간(interval) 모델 변환
- 일자행 → `check_in ~ check_out` 구간으로 변환(awk, 20초). **79,953 예약**.
- 무손실 검증: `num_days 합계 = 2,800,593 = 원본 행수` 정확히 일치.
- 부수 발견: 두 테이블 겹침으로 **중복 일자행 103,697개**(3,328그룹, num_days>span_days) → 구간모델이 자동 병합.

### 3) 산출물 (엑셀/문서)
- `SMEAG_예약DB_분석.xlsx` — 10시트(개요/문제분석_솔루션/테이블별/예약유형/건물유형/연도별/데이터품질/월별추이/재실기간/이관_로드맵)
- `SMEAG_중복의심_크로스체크.xlsx` — 3시트(개요 / A_중복day-row 3,328 / B_이중예약의심 90)

### 4) Supabase 이관 (flat 적재)
- 접속: Supavisor 풀러 `aws-0-ap-northeast-1.pooler.supabase.com:5432` (직접접속 db.*는 IPv6-only라 로컬 라우팅 불가 → 풀러 사용).
- `dorm_reservations`(flat) 79,953행 적재 완료(psycopg2 + COPY).

### 5) 정규화 테이블 분리 (2026-07-14)
- r_idx는 건물 유일키 아님(25개가 건물 넘나듦) → 객실키 = **(bldg_type, r_idx)**.
- ri_idx는 예약별(65,746) 속성 → 정규화 대상 아님.
- 원본 bldg_type NULL 32행 → 'X(미지정)' 건물로 매핑.
- 생성 테이블:
  | 테이블 | 행수 | 비고 |
  |---|---|---|
  | `dorm_buildings` | 5 | E/S/C/P + X |
  | `dorm_students` | 61,251 | s_idx |
  | `dorm_rooms` | 2,487 | (building_id, r_idx) FK |
  | `dorm_reservations` | 79,953→79,870 | room_id/student_id FK, 생성열 span_days·status |
- 인덱스: (room_id, check_in), (student_id), (check_in, check_out).
- `dorm_reservations_flat` = 롤백 안전용 백업(검증 후 삭제 예정).

### 6) 중복 크로스체크 & 정제 (2026-07-14)
- 이중예약 의심 90쌍 재분류:
  - 88쌍 = **완전동일 중복입력**(같은 학생·객실·기간, ri_idx만 다름) → **정제 대상**
  - 1쌍 = 학생 다름, 동일기간 → **2인실 룸메이트(정상)** ← 초기 "진짜충돌" 판단 뒤집힘
  - 1쌍 = 부분겹침, 학생 동일 → 연장(정상)
- **완전중복 83행 삭제** (79,953 → 79,870). 그룹당 최소 id 1행만 보존.
- 정제 후 확정예약 이중배정 오류 **실제 0건**.

### 7) 무결성 제약 (2026-07-14)
- GiST exclusion 미적용(2인실/연장 실재 → 전면 겹침금지 불가).
- `UNIQUE(room_id, student_id, check_in, check_out, is_reserved)` = **uq_res_no_dup** 추가 → 유령행 재발 차단.

### 8) 레거시 UI → Supabase 리포인트 (2026-07-14)
- **호환 뷰** 재생성:
  - `room_reserve_compat` — 구간을 일자행으로 전개(레거시 컬럼 + timestamp=created_at). bldg_type는 nullif('X')로 원복.
  - `room_reserve`(rr_date < 2026, 2,466,323행) / `room_reserve_2026`(>= 2026, 232,226행) — 두 탭 UX 유지.
- **PHP 데이터계층 교체** (HTML/화면 불변):
  - `src/db.php`: mysqli → **PDO pgsql**(Supabase). 자격증명은 env(PG_*), 소스 하드코딩 금지.
  - `src/index.php`: mysqli_* → PDO. 쿼리/화면 동일.
- **Docker**: `config/web.Dockerfile` php:5.6+mysqli → **php:8.2 + pdo_pgsql**.
  - 이유: PHP 5.6의 구형 libpq는 Supabase의 **scram-sha-256 인증 미지원** → 접속 불가. 모던 PHP 필수.
  - `docker-compose.yml` web 서비스 env를 PG_*로 전환, `.env`(gitignore) 사용.
- 쿼리 성능(풀러): 목록/검색 0.08s, 대시보드 통계 2건 각 ~1.5s(전개 뷰 COUNT/GROUP).

---

### 9) Docker 구동 & 화면 확인 (2026-07-14)
- 로컬 Docker 데몬은 OrbStack으로 기동(Server 29.4.0). docker 바이너리 경로: `/Applications/OrbStack.app/Contents/MacOS/xbin`.
- `docker compose up --build -d web` 성공 → http://localhost:8000 **HTTP 200 정상 렌더**.
- 버그 수정: index.php 테이블 감지 루프에 옛 `$conn` 잔존 → `$pdo`로 교체(볼륨마운트라 즉시 반영).
- 화면 확인: 탭(room_reserve/room_reserve_2026), 총 행 수 2,466,323, 목록/학생링크 정상.
- 성능: 첫 로드 ~6.7s(대시보드 통계 2쿼리 각 ~1.5s over 2.4M 전개행 + 콜드커넥션). 목록/검색 페이지는 빠름 → 대시보드 통계 최적화 여지.

## 현재 상태 (2026-07-14 기준)
- ✅ 정규화 분리 / ✅ 중복 정제(83행) / ✅ uq_res_no_dup 제약 / ✅ 호환 뷰 / ✅ PHP PDO 전환 / ✅ Docker php8.2 / ✅ 화면 구동 확인
- 실행: 루트에서 `docker compose up --build -d web` → http://localhost:8000 (docker 데몬=OrbStack)

### 10) 전체 DB 덤프(sql/ 63개 테이블) 분석 (2026-07-14)
- 위치: `sql/` — 전체 시스템 phpMyAdmin 덤프(테이블별 파일, 총 ~1.7GB). 전부 MyISAM/utf8(mb3), 튜플 1줄=1행 포맷.
- **결정적 발견**:
  - `reserve_info`(69,350행) = **예약 원장(구간모델)**. ri_idx PK, s_date~e_date(입·퇴실일), s_idx/r_idx. → 우리가 room_reserve에서 파생시킨 구간모델이 원본에 이미 존재.
  - `room_reserve`(일자전개)는 reserve_info를 일자로 편 것(ri_idx로 연결).
  - `room_reserve_old.sql` = **2,800,593행**(내부 테이블명 room_reserve) = 이전 Desktop 백업과 동일 = **이미 이관한 dorm_reservations의 원천**.
  - `room_reserve.sql` = 627,174행(현재 스냅샷, 별도 버전).
- 실측 행수(주요): reserve_info 69,350 / reserve_info_history 54,698 / room_reserve 627,174 / room_reserve_old 2,800,593 / room_elec 1,670,841 / room_elec_temp 709,230 / room_change_log 552,118 / room_move 148,854 / student_info 90,524 / student_info_history 183,991 / student_info_invoice 128,580 / student_payment 89,477 / g4_point 146,387 / g4_score 14,271(×1593컬럼) / zipcode 52,032.
- **이관 리스크(요약)**: ①예약 정본 불일치(reserve_info vs room_reserve vs 기이관분) ②g4_score 1593컬럼→PG 1600 한계근접 ③제로데이트 '0000-00-00' 24개 테이블 ④문자열 날짜 char(10) ⑤enum/set 10개 ⑥하이픈 테이블명 student_payment-new ⑦MyISAM FK부재/고아행 ⑧임시·백업·테스트 중복테이블 ⑨민감 개인정보(주민번호/비번/여권) ⑩대용량 COPY전략 ⑪g4_* 그누보드 CMS 25개 이관범위.
- **상태: 이관 보류. 사용자 승인/결정 대기(정본 선택·CMS 포함여부·개인정보 요건).**

### 11) 이관 스크립트 작성(실행 안 함) (2026-07-14)
- 사용자 요청: "스크립트만 만들고 코드진행은 하지마", "파랄렐+오케스트레이션으로 5가지 모두".
- `migration/` 생성 — 병렬(ProcessPoolExecutor) + 페이즈 DAG 오케스트레이션. **기본 dry-run, --execute 없으면 무적재. 원본 sql/ 읽기전용.**
  - config.py(결정 A~E 매니페스트) / mysql_dump.py(덤프 스트리밍 파서) / transforms.py(타입·제로데이트·enum·날짜) / pg_ddl.py / loader.py(COPY 워커) / orchestrator.py.
  - schema/00_init.sql, reservations.sql(A: reserve_info 정본→dorm_*, 기존은 _prev 보존), g4_score_eav.sql(C), constraints.sql(7)
  - scripts/g4_score_eav.py(C: 1593컬럼→EAV) / security/rls.sql(E: RLS+masked뷰) / run.sh / README.md
  - 결정 매핑: A=reservations.sql, B=g4_*→cms스키마, C=EAV, D=EXCLUDE_TABLES, E=rls.sql.
- 검증: 파이썬 7개 py_compile 통과. **미실행(승인 대기).**

### 12) GitHub push 완료 (2026-07-14)
- 원격을 jitnet57 → **kenneth23park-droid** 로 변경, private repo `smeag-old-system-analysis` 생성/push(커밋 803d1a3, 25파일).
- 하드코딩 DB 비번 제거(normalize.py/make_dupe_xlsx.py → env). .gitignore에 sql/·*.zip·*.xlsx·.env·.pptx 제외. migration/*.sql은 force-add.
- 키체인 자격증명 kenneth23park-droid로 교체. **PAT·DB비번 노출 → 로테이션 필요.**

### 13) 운영 관리자 UI(smeadmin.com) 화면/메뉴 분석 (2026-07-14)
- 브라우저 세션으로 운영중 관리자(그누보드4) 전 메뉴 순회·캡처. 결과를 `진행사항_화면캡쳐_메뉴설명_정리.md`로 저장.
- 대분류 4개(Record/Student's/Dormitory/Cash Cards). 학생 90,527 / 기숙사 1,127실 / 방변경로그 552,177 / 방이동 4,318.
- 검색폼 파라미터·공통코드(캠퍼스 sparta=ENCANTO/classic/capital, pay_status N/Y/X/R, condition 13종) 도출 + 신규 시스템 설계 초안.
- **캠퍼스 코드 화면별 불일치 발견**: DEPOSIT(sparta/classic/capital) vs DORM SEARCH(1/4/5) vs ELEC&WATER(S/C/E) → 신규는 campus_id 단일화 필요.
- 전 화면 폼 파라미터 명세 + ERD(텍스트) + REST API 초안까지 문서에 확장(11~13장).
- 개인정보는 담지 않고 화면구성/컬럼만 정리.

### 14) 이관 실행 완료·검증 (2026-07-14)
- `migration/` 오케스트레이션 --execute 실행(Phase 0~4). 원본 MySQL 무접속(로컬 sql/ 덤프 읽기전용→Supabase 적재).
- **파서/제약 버그 수정 후 완주**:
  - `mysql_dump.py _split_tuple`: 콤마 뒤 공백이 값에 포함되던 버그(`' F'`,`' 135'` → varchar 초과) → 따옴표/무따옴표 필드 상태추적으로 수정.
  - `pg_ddl.py`: 레거시 NOT NULL enum에 `''` 저장 사례 → CHECK에 `''` 허용, set타입(조합값)은 CHECK 생략(text 보존). 7개 테이블 재적재.
  - `reservations.sql`: 테이블 rename(_prev) 시 제약명 `uq_res_no_dup` 충돌 → _prev 제약 개명.
  - `security/rls.sql`: masked.student_info가 가상 컬럼(s_name/s_email/s_passport) 참조 → 실제 컬럼(k_name/e_name/s_jumin/s_tel/uhak_phone/s_addr)으로 수정.
- **행수 검증 OK**: room_elec 1,670,841 / room_reserve 627,174 / room_change_log 552,118 / reserve_info 69,350 / student_info 90,524 / student_info_history 183,991 / g4_point 146,387 / g4_visit 58,816 — 전부 덤프와 일치.
- **정본 모델**: dorm_reservations 69,326 + rejects 32(≈reserve_info 69,350, 나머지 uq 중복 제거) / dorm_rooms 4,846 / dorm_students 64,883. masked.student_info 90,524 정상.
- 총 54개 테이블 적재 + Phase4 후처리(reservations/g4_score_eav/rls/constraints) 전부 OK. **이관 완료.**

### 15) 신규 관리자 화면설계 + Playwright 자동 화면탐구 (2026-07-14)
- **화면설계서** 작성: `docs/design-admin/화면설계서.md` — 전체 메뉴 IA(4대분류·45화면), 공통 레이아웃/컴포넌트, 핵심6화면 와이어프레임, 설계원칙 P1~P6(캠퍼스코드 단일화·i18n·캠퍼스분기폐지 등).
- **인터랙티브 프로토타입**: `docs/design-admin/prototype.html`(Artifact 게시) + `prototype_local.html`(로컬). teal 강조색, 성별/결제상태/캠퍼스 의미색, 대시보드·STUDENT LIST·DEPOSIT·기숙사배치도·BACK-UP LOG·Admission Date 실렌더. Playwright 검증(콘솔에러 0, bar-fill span display:block 버그 수정).
- **Playwright 자동 화면탐구**(`exploration/`): kenneth 로그인 자동화(핵심: flogin의 onsubmit이 action을 login_check.php로 바꿈 → `<input type=image>` 버튼 **클릭** 필요) → 세션 재사용 병렬 크롤(동시성4) **45화면 100%**. 구조 메타만 수집, PII 미기록, 산출물 gitignore.
- **실측 정정/확장**(기존 문서 대비): `pay_status X=분납(INSTALL)`(문서 "예외"는 오류) / 캠퍼스코드 **4중**(sparta·1·S·SP + SPARTA/CLASSIC/CAPITAL) / 국적 **12종**(sa=러시아 라벨오류) / 코스 71·유학원 111·방구역 31·그룹 36 전량 확보. → `result.md`에 전체 과정·결과 보고.
- **신규 요구사항 반영**: 저장·인보이스 발행 **중복실행 방지(idempotency)** — 더블서밋 가드 + 멱등키 + DB 유니크제약. 화면설계서 §4-1, 프로토타입 데모, result.md §5.

### 16) 정본 vs 레거시 교차검증 + 계획/실제 퇴실 이원화 (2026-07-14)
- **교차검증**(dorm_reservations 정본 vs legacy.room_reserve): 공통키는 **ri_idx**(예약원장). room_reserve.r_idx(1330885 등)는 reserve_info.r_idx(객실ID)와 다른 자체키 → r_idx 조인 금지.
  - ri_idx 커버리지: reserve_info 69,350 / dorm 69,326(−24, null_date rejects) / room_reserve 17,163(최근 부분 스냅샷).
  - 공통 17,149건 중 **날짜구간 완전일치 99.29%(17,028)**. 정본 span_days 총합 2,893,205 = room_reserve_compat 뷰와 100% 일치.
  - 불일치 121건 전부 방향성 설명됨: 정본 퇴실>실적 74(조기퇴실/방변경) + 입실일 상이 49, 역방향(실적>계획) 0건. room_reserve 단독 14건 중 13건은 reserve_info에 없는 고아행 → 정본이 더 정합.
- **계획/실제 퇴실 이원화**(`schema/actual_checkout.sql`, Phase4 배선): dorm_reservations에 `actual_check_in/out`(room_reserve 실적 min/max 주입) + 생성컬럼 `actual_days`·`early_checkout_days`(계획퇴실−실제퇴실). check_in/out(계획)은 정본 유지. 재실행 안전.
  - 결과: 실적매칭 17,149 / 계획만 52,177 / 조기퇴실 74·연장 0·일치 17,075. `dorm_early_checkouts` 뷰 + `idx_res_actual_co` 생성. 최대 조기 147일(ri_idx 174466: 계획167→실적20).

### 2026-07-16 — 배치도 보강 + DB 쓰기 안전 계층
- **배치도(room_stat3) 방/회원 검색**: dorm-bar `#rsSearch` 라이브 필터(재렌더 없이 행 표시/숨김+이름 하이라이트+건수). NAME 폰트 레거시 동일화(`#c15b1e`·12.5px).
- **roomstat 실데이터 전 빌딩 재추출**: 기존 real.json이 4그룹(32방)만 샘플 → `room_category.g_display='Y'` 기준 **30그룹/416방/1016베드**(CAPITAL1~4 남·여, ENCANTO2~4·VIP·O, S hotel(H), Amethyst, Canberry, Casablu, Citadines 등), 2025~2027 예약 11,514건. 조인 검증: g68 room 301-1 "준블락_single use" = 레거시 일치. `build_roomstat.py`.
- **DB 쓰기 안전 계층 `migration/schema/write_layer.sql`** (결정 F): insert/update/delete/move(방변경=rewrite) 멱등 RPC.
  - `app.reservation_preflight()` **신뢰도 4종**(중복/멱등30·정원/충돌30·참조25·날짜15) → confidence 0–100 + level(ok/warn/block) + checks[].
  - **더블서밋 가드**: `app.write_audit.idempotency_key UNIQUE` 재요청 replay + DB `uq_res_no_dup` 유니크 3중 방어.
  - **에러 폴백**: 예외 throw 안 함 → `app.db_error_log` 적재 후 `{error_id,sqlstate,message}` 반환. `need_confirm`+checks[]로 저장/삭제 메세지박스 구동.
  - `dorm_rooms.capacity` 보강(legacy.room_list.r_limit, 폴백 4).
  - **Postgres 16 실검증 전 시나리오 통과**: 정상100 / 멱등 replay / 중복 block / 정원초과 conf70 / 참조·날짜 block / move / 삭제 멱등 / 내부오류 error_id 적재.
  - UI 소비 계약: `smeag system plan/docs/db-write-layer.md`.
- 배포: smeag-bay.vercel.app 갱신(CAPITAL 반영, 인증 게이트 정상).

### 2026-07-16(2) — 배치도 회원 표시 레거시 일치 (전체 방)
- **증상**: 배치도 이름칸이 레거시와 불일치(예: CAPITAL3/FEMALE 519 가 Sofia 대신 2024년 입주자 표시).
- **원인(읽기전용 진단)**: 방/조인/예약 데이터는 정상(reserve_info 에 Sofia Ryzhmanova·Kiseleva 실재, 레거시 일치). 문제는 **이름칸 생성 방식** — `build_roomstat.py` 가 침대별 2025~2027 전체 점유자를 시작일순 concat 후 앞8명만 표시 → **가장 오래된(2024) 입주자**가 이름칸을 차지. 창 필터가 `종료일≥2025-01-01` 이라 2024-10 예약도 유입.
- **수정(전체 방)**: seg 마다 학생명 동봉(`{s,e,t,nm}`) + prototype `R.roomstat` 가 **표시 중 13개월 창과 겹치는 seg 의 학생명만** 이름칸에 렌더(월 이동 시 갱신) — 레거시 배치도와 동일 원리. 30그룹/416방/1016베드 전부 적용.
- **검증**: Playwright — 519 4침대 7월 점유 Margarita/EUNSONG/**Sofia Ryzhmanova**/**Sofia Kiseleva** 표시, 2024 입주자(HARU FUJINE) 선두 아님, JS오류 0.
- **원칙 준수**: 레거시 MySQL `sql/*.sql` **무변경(read-only)**, build 스크립트는 읽기만+scratchpad 기록. Supabase 정본(dorm_reservations)은 예약 단위로 이미 정확 → 본 건은 **표시(렌더) 계층 수정**이라 Supabase 데이터 변경 불필요.
- 배포: smeag-bay.vercel.app 갱신.

### 2026-07-16(3) — 배치도 소스 교체: reserve_info → room_reserve (방변경 반영, 레거시 일치)
- **불일치 근본원인(읽기전용 진단)**: 배치도 데이터 소스가 신·구 다름.
  - 신전산(구): `reserve_info`(예약원장) = **최초 예약 방**. 방변경(room move) 미반영.
  - 구전산(레거시 room_stat3): `room_reserve`(방×일자 일별 실적) = **방변경 반영 실제 배치**.
  - 증거(519, 2026-07): XU WEI reserve_info=417→room_reserve=519bed1 / RINKA=100-temp→519bed2 / Margarita=519→417. `room_change_log`에 XU WEI(417→519 2026-06-24 katie), RINKA(100-temp→…→519 2026-06-23 katie) 이동 확정. 세 명 자리바뀜이 화면차와 정확히 일치.
  - 이관 "결정 A(정본=reserve_info)"가 배치도엔 부적절. 배치도 정답 소스 = room_reserve.
- **수정**: `build_roomstat_rr.py` — room_reserve(627,174행·2014~2036, 2025~2027 충분)에서 bed-slot(r_idx=room_list.r_idx, slot밖 0건)별 연속일 구간을 세그먼트화(방변경 자연 반영). 30그룹/416방/1016베드/12,887세그.
- **검증**: 519 2026-07 = XU WEI / RINKA·LIN CHUN CHIEN / Sofia Ryzhmanova / Sofia Kiseleva → **레거시 스크린샷과 일치**. Playwright OK, JS오류 0.
- 원본 MySQL read-only 유지. 배포: smeag-bay.vercel.app.

### 2026-07-16(4) — 배치도 이름칸 규칙 레거시 완전 일치
- 잔차: room_reserve 교체 후에도 이름칸 명단이 레거시와 미세 불일치(뒤 학생 누락/홀딩 노출).
- 원인: (1) 내 규칙이 "선택월만" 봐서 뒤 확정재실(TASHIRO/HSU) 누락, (2) 홀딩(Tammy for=now_status checking)이 노출.
- 규칙 확정(레거시 room_stat3 동일): 선택월부터 앞으로 **확정 재실(rr_type=S)** 만 표기, **예약(R)** 또는 **홀딩(now_status∈checking/holding/holdinguse/waiting)** 만나면 중단.
- 결과 519 4침대 전부 레거시 일치(XU WEI / RINKA·LIN CHUN CHIEN·TASHIRO KAON / Sofia Ryzhmanova·HSU JIA JIE / Sofia Kiseleva), 520도 일치. build_roomstat_rr.py 에 seg.h(홀딩) 플래그.
- 잔여(경미): 이름 언어 — 레거시는 한국인 k_name(안미진), 내 추출은 e_name 우선(AN mijin). 배치는 100% 일치, 표기 언어만 상이(선택 시 k_name 우선으로 전환 가능).

### 2026-07-16(5) — 이관 검증 대조 + write_layer 적용 + 리포트
- **레거시(sql/) ↔ Supabase 대조(읽기전용)**: exact COUNT 51개 테이블 전부 일치(불일치 0), 값 스팟체크 reserve_info 5건 전건 동일. 스키마 타입변환 정상(varchar 날짜 원형 보존, datetime→timestamptz).
- 파생 정본 dorm_reservations 69,326 = reserve_info 69,350 − 격리32 − uq중복. 미이관 ≈3.53M행(room_reserve_old 2.8M 등 테스트/백업/대체분, 의도적 제외).
- **write_layer.sql 운영 Supabase 적용**(additive): app 7함수/3테이블 + dorm_rooms.capacity 4,846. 운영 preflight 검증(신규100/ok, 중복48/block). ※ MCP 계정에 이관 프로젝트 없어 .env pooler 직결로 대조/적용.
- 산출: 검증 리포트 아티팩트 게시. 정리 권고 스크립트 `migration/schema/cleanup_recommended.sql`(미실행: 백업 drop·smeag 스키마 분리 — 승인 후).
- 부수: ROOM M-LIST 등 데이터그리드 헤더/좌측컬럼 freeze, Manage Cash 실데이터 전체컬럼 반영.

## 남은 작업 / TODO
- [ ] (이관 반영) Supabase 배치도용 정본을 room_reserve 기반으로 재구성(현 dorm_reservations=reserve_info 파생은 예약원장 용도로 유지, 배치도는 room_reserve 뷰 별도) — 방변경 반영 필요
- [ ] 핵심 6화면 고해상도 목업 확정 + 나머지 화면 실렌더 확장
- [ ] `sa=러시아` 등 라벨오류 신규 마스터에서 교정(SA=사우디), 캠퍼스 4중코드→campus_id 매핑표 확정
- [ ] course(71)/agency(111)/zone(31) 마스터를 신규 DB 시드로 이관
- [x] ~~sql/ 덤프 이관 실행~~ **완료(2026-07-14)** — 54테이블 + Phase4 후처리, 행수검증 OK.
- [ ] 대시보드 통계 쿼리 최적화(구간 테이블 직접 집계 or 요약 뷰) — 첫 로드 6.7s 단축
- [ ] 검증 후 `dorm_reservations_flat` 백업 테이블 삭제
- [ ] (선택) 대시보드 통계 쿼리 최적화(구간 테이블 직접 집계 or 요약 뷰)
- [ ] GitHub push (인증 이슈 — gh auth login 또는 새 PAT 필요)
- [ ] **보안**: 노출된 Supabase secret key / DB 비밀번호 마이그레이션 완료 후 **로테이션**

## 접속 정보(참고, 비밀번호는 .env)
- host=`aws-0-ap-northeast-1.pooler.supabase.com` port=5432 user=`postgres.bauhnnpioaephlwurxzg` db=postgres sslmode=require

- **2026-07-16** 배치도 셀 클릭 → 레거시 ROOM REPLACEMENT(reserve_move.php) 직접 표시. 학생 실데이터(studentsFull)·후보방 실그룹 416행·빠른작업 통합. 배포 smeag-bay.vercel.app, 커밋 7869d9d. (re.sub 백슬래시 이스케이프 주입버그 → str.replace 로 수정)

- **2026-07-16** 모바일 버전 신설: `docs/design-admin/prototype.mobile.html`(단일파일, 동일 REAL/토큰/게이트). 5탭(홈·학생·기숙사·픽업·더보기)+바텀시트. 섹션 렌더러 7종(홈·학생·배치도·픽업·캐시·범용표·백업로그)을 워크플로 7에이전트 병렬 생성 후 CSS 스코프 격리(.mvsc-*)로 조립. window.REAL/DICT 브리지 버그 수정. `/m/` 배포(smeag-bay.vercel.app/m/), 데스크톱↔모바일 상호링크. Playwright 모바일 뷰포트 전수검증 무오류.

- **2026-07-17** 배치도 십자선(룰러) 개선: 휠클릭 없이 **📏 룰러 토글 버튼**(헤더)으로 표시/숨김. 컨트롤러 전역노출(window.__xhRuler), 재렌더 후 버튼 상태 동기화, ON 시 강조. 휠클릭/Esc 토글 병행 유지. 배포·검증 완료.

- **2026-07-17** 메뉴 실작동 보강: R.spec 이 데이터 없으면 명세(골격) 폴백만 뜨던 19개 메뉴 중 14개를 파생 데이터 계층(specDerived)으로 실제 작동시킴 — studentsFull/deposits/기존테이블/roomstat로 계산(Graduate 7,344·변경환불홀딩 2,061·POPULATION2·STDNT STATUS·MC Report2·REGISTER STATS 42·DAY IN&OUT·VISIT캘린더·FARM리포트·Deposit(test)/Pre-paid·Group Students). DORM STATUS는 배치도 재사용. 나머지 5개(게시판3·DAYOFF·외부포털4종)는 데이터 미크롤/외부라 사유 명확화. 무오류.

- **2026-07-17** Group Students(student_group_payment.php)를 레거시와 동일하게 구현: Supabase legacy.student_group_info(12행) + student_info.group_id 카운트를 추출해 REAL.groups 임베드. R.groups 전용화면(#·Group Name·Country·#of Students(View)·Status·Added by·Created·Action(EDIT)) + Group Name 검색·EXCEL·Add New Group·(View)학생명단·EDIT/추가 모달(확인 플로우). 국적그룹 파생은 제거. 배포·검증 완료.

- **2026-07-17** ① 모바일/데스크톱 자동 분리: 데스크톱 루트에서 모바일 기기 감지 시 /m/ 자동 이동, 모바일 "PC 버전"=../?pc=1(강제 데스크톱·루프방지). E2E 검증(데스크톱 유지/모바일→m//?pc=1 유지). ② AGENCY PAGE(유학원 포털) 신설: R.agency — 히어로(3캠퍼스)+MY PAGE 사이드바(MY INFO/STUDENT LIST/APPLICATION/LOGOUT), 레거시 컬럼 17종(NO~Score), UHAK ID·연도·월·이름 검색·EXCEL·페이지네이션·Edit(상세폼)·등록신청 폼. studentsFull에 uhak_id 백필(이름+출발일 조인 99.7
- **2026-07-17** ① 모바일/데스크톱 자동 분리: 데스크톱 루트에서 모바일 기기 감지 시 /m/ 자동 이동, 모바일 "PC 버전"=../?pc=1(강제 데스크톱·루프방지). E2E 검증(데스크톱 유지 / 모바일→m/ / ?pc=1 유지). ② AGENCY PAGE(유학원 포털) 신설: R.agency — 히어로(3캠퍼스)+MY PAGE 사이드바, 레거시 컬럼 17종, UHAK ID·연도·월·이름 검색·EXCEL·페이지네이션·Edit(상세폼)·등록신청 폼. studentsFull에 uhak_id 백필(조인 99.7%)로 유학원 필터 실동작.

- **2026-07-17** AGENCY PAGE 항공/픽업 등록에 마감 규칙 적용: 출발일 7일 전까지 등록 가능, 지나면 입력·저장 비활성 + 안내메세지("등록은 출발일 기준 일주일 전입니다"). STUDENT LIST FILE열에 ✈ 버튼(등록가능=녹색·완료=✓), openFlightReg 모달(출발일·마감일·항공편/도착/픽업 입력, 마감일 당일까지 편집 허용, 출발일 미정 시 비활성). 마감일 표시는 로컬(KST) 기준으로 계산해 UTC 밀림 방지. Playwright 검증(OPEN/CLOSED/미정/경계일) 무오류.

- **2026-07-17** AGENCY 등록화면(APPLICATION 등록신청) 실연결: 제출→"등록신청 하시겠습니까?" 확인→studentsFull에 실제 학생행 추가(상태 waiting, 종료일=시작+기간주 자동계산)→STUDENT LIST에 즉시 표시(해당 유학원+이름검색으로 확인). 유학원(UHAK ID) 드롭다운을 DICT.uhak(불일치) 대신 실 studentsFull uhak_id 값·건수순으로 생성해 검색/등록 모두 실데이터 연결.

- **2026-07-20** 레거시 관리자 로그인 계정을 Supabase(app.admin_users)에 등록: gnuboard cms.g4_member level>=8 관리자 7명(cebusme·cebusme00·cebusme2[최고관리자]·Joon·katie[lv10]·cebusme1[lv9]·fumi[lv8]). 레거시 비번은 MySQL PASSWORD() 해시(복호화 불가) → 초기 비번=아이디·must_change=true(최초 로그인 시 변경 강제). mb_name/mb_level/source 컬럼 보강. app.admin_login RPC 인증 검증 통과. admin_auth.sql에 멱등 등록 블록 반영.

- **2026-07-20** 출발일 기준 만나이 + 미성년(만18미만) 빨강 블링크: 여권 생년월일(studentsFull col17)+출발일(col7)로 만나이 계산, 없으면 저장나이(col4) 근사(≈배지). 적용 섹션 — 수강등록관리/STUDENT LIST, AGENCY PAGE STUDENT LIST, ROOM REPLACEMENT. 여권 생년월일 입력칸 추가(AGENCY 등록신청 apDob, 상세폼 smiBirth 라이브계산·row[17] 저장). prefers-reduced-motion 대응. 데이터 확인: 학생 생년월일 미저장(s_age만) → DOB 입력 시 정확, 기존건 근사. Playwright 단위·렌더 검증 무오류.

- **2026-07-20** 수강등록관리 상세폼(openStudentEdit)을 레거시 student_modify.php 전체와 동일하게 확장: AGENCY INFO(COUNTRY 라디오·BANK·ACCOUNT·CONSULTANT·OFFICE PHONE), STUDENT INFO(NAME/eng·Apply·Group·AGE·SEX·BIRTHDAY(만나이)·PASSPORT·DEPARTURE·PICKUP항공·PERIOD·Medical·Parents·AGENCY COMMENT·ROOM·PRE PAY·DORMITORY·CAMPUS(하이라이트)·INVOICE FORMAT·MULTI COURSE·COURSE CHOICE 2행·MODULE), DORMITORY CONDITION 표, DETAIL COST(REGIST·TUITION·DORMITORY·ETC FEE·PRE PAY·TOTAL), PAY INFORMATION(PAY CHECK·ETC DOC·LOA/RECEIPT·STUDENT CONDITION·AMOUNT·STAFF COMMENT), COMMISSION INFO(COMMISSION·ETC COMMISSION·INVOICE 이력·FINANCIAL·NEW INVOICE PUBLISH), SUBMIT/LIST. Playwright 7섹션 렌더 검증 무오류.

- **2026-07-20** 생년월일 입력 시 나이 자동계산+AGE칸 잠금(수정불가): 상세폼(openStudentEdit smiAgeInput)·등록폼(apAge) 모두, 여권 생년월일 입력하면 출발일 기준(없으면 오늘 기준) 만나이로 자동채움·disabled, 삭제 시 재편집. 출발일 기준 + 오늘(생일) 기준 두 나이 동시 표시(미성년 블링크). Playwright 검증 무오류.

- **2026-07-20** 리스트에서 학생 이름 클릭 시 작업 팝업(수정·변경·연장·상담·약식) 표시: openStudentActions 신설, STUDENT LIST/수강등록관리(.std-name)·AGENCY PAGE STUDENT LIST(.std-name-ag) 이름 클릭 → 5버튼 팝업 → 수정/연장/상담/약식=상세폼, 변경=ROOM REPLACEMENT. Playwright 검증 무오류.

- **2026-07-20** ① 리스트 행 아무 곳이나 클릭 시 작업 팝업(버튼/링크 제외) — STUDENT LIST·수강등록관리·AGENCY PAGE. ② 메뉴 기본 영어화: langBtn(EN/한) 토글, MENU_EN 매핑(대시보드→Dashboard·수강등록관리→Course Registration·기숙사현황→Dormitory Status(Batch) 등), 기본 en·localStorage 저장, m.t 기반 페이지 제목도 연동. Playwright 검증 무오류.

- **2026-07-20** 만나이 기준일 개선: 기준일=출발일과 오늘 중 나중(ageRef). 미래출발→출발일 기준, 출발일 경과→오늘 기준(그 사이 생일 지났으면 +1 자동). manAge/manAgeCell·상세폼 chkAge·등록폼 apAgeCalc 모두 적용, 적용 만나이·기준 표기·미성년 블링크 유지. Playwright 경계 검증 무오류.

- **2026-07-20** 화면 문구 영어화 시작: T(ko,en) 헬퍼 추가, 작업팝업(Edit/Move/Extend/Consult/Brief)·배치도 화면(제목·룰러·센터/성별/방구분 필터·범례·상태범례·placeholder·note) 언어 연동(EN 기본, 한 토글). Playwright EN/KO 검증 무오류.

- **2026-07-20** 인보이스 중복발행 방지(4중 방어) 구현·적용: ①UI 즉시 잠금+스피너 ②클릭당 멱등키 ③Supabase app.invoice_issue UNIQUE(idem_key / target_key,seq) + app.invoice_publish RPC(중복 시 기존 발행건 반환) ④중복 시 "이미 발행되었습니다" 메시지박스(인보이스번호·발행일시·발행자) + 감사로그. 상세폼 NEW INVOICE PUBLISH도 동일 경로. DB 검증(3회 호출→1건), Playwright 검증(연타/완료후 재클릭) 무오류. 용어: TOCTOU 경쟁상태·중복제출·비멱등연산·이중발행.

- **2026-07-21** ① 비밀번호 변경 강제 화면 비활성(로그인 즉시 진입) + Supabase must_change 전 계정 해제. ② 로그인 폴백 계정목록에 레거시 관리자 7명 추가(데스크톱·모바일) — anon 키 없이도 실 관리자 아이디로 로그인 가능. ③ 전 메뉴 영어화: 런타임 번역 계층(I18N_EN 사전 294항목 + 동적 패턴 규칙 + MutationObserver로 모달까지 자동 적용). 전 메뉴 순회 검증 결과 UI 잔여 한글 4건(학생명 등 데이터는 미번역 유지). 무오류 배포.

- **2026-07-21** 학생리스트 UX 조정: ①행 클릭 작업팝업 제거(STUDENT LIST·AGENCY) → 오른쪽 ACTION 버튼(수정·변경·연장·상담·약식)으로만 진행 ②이름 컬럼 선택·복사 가능(user-select:text, 전체 이름 title 툴팁) ③이름/KOR 폭 제한·말줄임, KOR이 NAME과 동일하면 생략, 셀 여백·액션버튼 축소 → 1500px 이상에서 가로스크롤 없이 한 화면 표시.

- **2026-07-21** 레거시 표 타이포 조건 반영: 실 레거시(student_list.php) 로그인 측정값(Tahoma,굴림 · 본문11px/헤더11px · #222 · 행 30px · 가운데정렬, AGENCY만 좌측)을 신전산 리스트 표(#stdBody·#specBody·AGENCY)에 적용. 이름 강조 해제(폭제한·복사·툴팁 유지), 미성년 빨강·상태 pill·캠퍼스 칩은 유지. 부수효과로 1440px에서도 가로스크롤 제거.

- **2026-07-21** 학생리스트 한 페이지 맞춤: ①freeze 레이아웃의 min-height:0 로 행 영역이 0으로 눌리던 버그 수정(.main.freeze #stdBody .twrap{min-height:280px}) → 짧은 화면·확대에서도 행 항상 표시 ②날짜 YY-MM-DD 축약(전체 날짜는 title 툴팁) ③이름150/KOR88, 셀 여백 3px → 1000~1500px 전 구간 가로스크롤 없음(확대 150%까지).

- **2026-07-22** 이름 클릭 → 상세정보(STUDENT MANAGEMENT INFORMATION 7섹션) 열기: STUDENT LIST/수강등록관리(.std-name)·AGENCY PAGE(.std-name-ag) 이름 클릭 시 openStudentEdit(row,'edit') 오픈. 이름 셀 링크 스타일(밑줄·포인터)·툴팁, 오른쪽 ACTION 버튼은 그대로. 드래그 복사 유지.

- **2026-07-22** 기본 테마 낮(라이트) 고정: 데스크톱·모바일 모두 저장된 선택 없으면 OS가 다크여도 light로 초기화(head 조기 스크립트로 FOUC 방지). 데스크톱 테마 토글이 선택을 localStorage(smeag-theme)에 저장·재로드 유지. Playwright(OS=dark 에뮬) 검증: 초기 light, 토글 dark 저장·유지, 모바일 light 확인.

- **2026-07-22** 표 화면(spec)에서도 이름 클릭 → 상세정보: STUPROJ(studentsFull 1:1) 표(멀티수강관리·APPLY LIST·HISTORY·수금관리·MC Report1)의 이름 컬럼을 클릭 가능(td.sp-name, data-abs)하게 하고 paintPaged 에 nameCol/getFull 옵션 추가 → openStudentEdit. 5개 표 검증 정상.

- **2026-07-22** 배치도(기숙사현황) 학생 이름 클릭 → 상세정보: 좌측 이름 셀에 .rs-name(data-name) 부여, document 클릭 핸들러에서 셀 팝업보다 우선 처리 → findStudent 로 studentsFull 조회 후 openStudentEdit. 실학생 매칭 정상(비학생 홀드는 '학생 정보 없음' 안내), 날짜 셀 클릭은 기존대로 ROOM REPLACEMENT/팝업 유지.

- **2026-07-22** 배치도 방구분에 Temporary(임시방) 옵션 추가: rsPer 에 TEMP 추가, 선택 시 센터·성별 무관 TEMPORARY 카테고리 전체 표시(임시방 15실). 검증 정상.

- **2026-07-22** ① Vercel Basic Auth 미들웨어(deploy/middleware.js, admin/smeagadmin) 제거 → 사이트 직접 접근(200). ② 로그인 계정 5개로 정리(admin·master·admin1·admin2·manager, 비번=아이디), Supabase에 admin 계정 추가. ③ 로그인 게이트 비활성 — 데스크톱·모바일 모두 아이디/비번 없이 즉시 실행(기본 admin 세션 자동). ⚠ PII 임베드 상태에서 접근 보호가 사라짐(주의 고지).

- **2026-07-22** 만나이 기준·표기 변경: 기준일=시작일(BEGIN col8, 지났으면 오늘). 빨강 임계 만18미만→만14세 이하(MINOR_AGE 15). 셀에서 "만/age" 접두어 생략(숫자만, 빨강). 생년월일 병기·근사(≈)는 유지. 적용: STUDENT LIST·수강등록관리·AGENCY·ROOM REPLACEMENT.

- **2026-07-22** 배치도 CAPITAL 권역 기숙사 분류 보정: campusOf 가 CAPITAL로 시작하지 않는 실제 CAPITAL 권역 빌딩(S hotel(H)·Amethyst(AM)·Canberry(Cb)·Casablu·Citadines·Commercial·CAPITAL RECORD ROOM)을 ETC로 분류해 CAPITAL 센터에서 누락되던 문제 수정 → CAPITAL 센터 남/여/공용(FAMILY) 모두에 해당 카테고리 표시. 이름/방 클릭 → ROOM REPLACEMENT(후보방 포함)도 반영.

- **2026-07-22** 배치도 이름 클릭 = STUDENT INFORMATION 전용(infoOnly): openRoomReplace 에 infoOnly 파라미터 추가 → 이름 클릭 시 후보방(CHANGE PERIOD)·빠른작업 바 숨기고 STUDENT INFORMATION+DORMITORY RESERVED만 단일컬럼 표시(헤더 'STUDENT INFORMATION'). 방번호/방구분 클릭은 전체 ROOM REPLACEMENT(후보방 MOVE 포함) 유지.

- **2026-07-22** 배치도 휠(가운데) 버튼 드래그 패닝: .twrap.dorm-scroll 에서 가운데 버튼 누른 채 드래그하면 상하좌우 이동(scrollLeft/scrollTop). 브라우저 기본 autoscroll(auxclick) 차단, panning 중 grabbing 커서. 휠클릭 룰러 토글은 제거(룰러는 상단 버튼 유지). 검증: 가로180·세로120 이동.

- **2026-07-22** 배치도 이름 셀에서 '/'로 묶인 다중 학생을 개별 클릭 가능화: 각 이름을 .rs-nameseg(data-name)로 분리, 클릭 시 해당 학생의 STUDENT INFORMATION(infoOnly) 표시. 핸들러에서 클릭한 segment 우선. 검증: 1·2번째 이름 각각 정확한 학생 표시.

- **2026-07-22** 배치도 Name 컬럼 폭 조절: 툴바에 이름폭 드롭다운(좁게160/보통230/넓게320/아주넓게460), roomFilter.nameW→INFOW·colgroup 반영, localStorage 저장. 검증: 160/230/460 정확 반영.

- **2026-07-23** 레거시 캡처 기반 남은 메뉴 대거 구현(파랄렐+오케스트레이션, BMAD·LangGraph 프레이밍):
  ① Supabase 7테이블 실추출(회원2053·포인트·방문·유학원커미션4004·코스71·등록금100·유학원방문) → REAL.tables.
  ② 상단 카테고리 3개 신설: Member's(회원/포인트/접속자)·Agency(AGENCY LIST/COMMISSION/방문)·Financial(등록금·인보이스/COURSE/TUITION).
  ③ 부서별 권한(RBAC): DEPTS 5부서 + PERMS 매트릭스 화면(부서×카테고리 체크박스, localStorage) + 상단 부서선택기 + 사이드바 필터 + 접근가드.
  ④ 인보이스: 멱등 발행(기존 4중 방어) + PDF 생성(openPdf 인쇄→PDF, 외부라이브러리 없음) — financial 화면 학생별 발행/PDF 버튼.
  ⑤ 워크플로 3에이전트 병렬(perms·agencylist·financial) + 적대적 QA 후 조립. Playwright 검증: 7카테고리·신규화면·인보이스발행·PDF팝업·부서전환 필터 무오류.

- **2026-07-23** 남은 메뉴 마무리 — Financial 변형 4종 + Agency 통계 3종:
  ① Financial 필터 모드(FIN_MODES): 등록금·인보이스(전체 12,150) / 한국학생(5,139) / 외국학생(7,011) / 연장학생(279) / 변경환불홀딩(1,782). URL(m.u)→모드 매핑(FIN_URLMODE), 화면 제목·대상행 모드연동. finFiltered에 모드필터 삽입.
  ② Agency 통계(R.agencystat): BRANCH RECORD·GROUP RECORD(유학원×캠퍼스 ENCANTO/CLASSIC/CAPITAL/기타) + EACH NATIONALITY(유학원×국적 KOR/CHI/JAP/TWA/VTN/ETC). studentsFull에서 실시간 집계, DICT.uhak로 유학원명 해석, 총계순 상위 80. Playwright 검증: 3화면 렌더·80행·필터카운트 정확·무오류. 배포·별칭 완료.

- **2026-07-25** 신전산(Supabase) → 구전산(MySQL) **역방향 일일 동기화** 파이프라인 신설(migration/):
  ① `legacy_writeback.py`(기존, 안전모드) = import 실행부. UPDATE 전용·화이트리스트 테이블(student_info/student_change/reserve_info/student_payment)·PK SET 금지·before-image 백업·감사로그·멱등·트랜잭션·DRY-RUN 기본(--commit --yes 시만 실반영).
  ② `export_daily_changes.py`(신규) = 그날 반영된 Supabase 변경분 → `changes.json` 생성기(**Supabase 읽기전용**, 원본·Supabase 모두 미변경). source 2방식: (기본)`changelog`=앱이 저장 시 남기는 app.change_log(target_table/target_pk/changed_cols/changed_at) 그날치 추출 / (폴백)`column`=updated_at류 컬럼 기준 지정컬럼 export. 매핑은 충실리프트라 identity 기본(MAPPING으로 재정의). writeback과 동일 화이트리스트로 사전 검증. py_compile OK, 검증 4케이스(정상/PK-SET거부/허용외테이블/PK누락) 통과.
  ③ `run_daily_sync.sh`(신규) = export→import 래퍼. import는 DRY-RUN 기본, `COMMIT=1`일 때만 --commit --yes. 접속정보는 env(PG_PASS / MYSQL_*)로만. bash -n OK.
  ⚠ 전제: (a) 이는 기존 원칙 '단방향·원본 불가침'을 의도적으로 벗어남(정책 확인 필요). (b) 실행은 구전산 라이브 MySQL 접속정보 + 앱이 Supabase에 변경로그(app.change_log)를 남기는 배선이 있어야 함 — 아직 미배선(Supabase anon 키 대기와 동일 임계경로). 코드만 제공, 실행 안 함.

- **2026-07-25** 역방향 동기화 **소스 DDL** 추가 `migration/schema/change_log.sql`(멱등):
  ① `app.change_log`(target_table/target_pk/changed_cols/op/changed_at) = export_daily_changes.py 가 읽는 그날 변경분 원장. changed_at::date·미반영 인덱스. ② `app.log_change()` RPC = 앱/기존 RPC에서 구전산 정체성(예: student_info, {s_idx})으로 명시 로깅(화이트리스트 검증+PK 자동제외). ③ `app.tg_change_log()` = legacy.* 직접 UPDATE 시 변경컬럼만 자동 로깅하는 제네릭 트리거. RLS/grant 포함. → 이로써 export→import 파이프라인의 **소스까지 코드로 완결**(단, 앱 저장 로직에서 log_change 호출 배선은 Supabase 쓰기 연동 시 연결 필요). psql 미접속 환경이라 DB 실행검증은 미실시(문법·타입 정합만 검토).

- **2026-07-25** **정방향 최종 이관 원샷화** `migration/migrate_all.py`(+run.sh `all`/`all-exec`): 구 MySQL 백업(sql 디렉터리 또는 단일 통합 .sql 자동분할) → Supabase 전체를 한 번에 이관(phase0 스키마→1~3 병렬적재→4 모델링·보안 후처리) + **100% 검증**(테이블별 원본행=적재행=Supabase행 대조) + **이관 리포트**(reports/*.md·json) 자동생성. 불일치/에러 시 종료코드1로 '에러없는 100% 이전' 강제. 원본(sql/*.sql) 읽기전용·기본 DRY-RUN. DRY-RUN 검증: 63파일→대상55개, 원본 총 3,930,211행 집계 정확(student_info 90,524·room_elec 1,670,841·room_reserve 627,174·g4_point 146,387·g4_score 14,271[특수EAV·1:1검증제외]), 리포트 생성 정상. reports/는 gitignore. 실제 적재는 PG_PASS+--execute 필요(미실행).

- **2026-07-25** 로그인 화면 **운영 콘솔(데이터 이관/일일 동기화)** 추가 `prototype.html`(자기완결·인라인·접두사 ops*):
  ① 로그인 카드 + 하단 관리자 바에 아이콘 2개 주입(🗄️ 데이터 이관 · 🔄 일일 동기화). ② 이관 콘솔: migrate_all.py 산출 `migration_report_*.json` 불러오기→테이블별 원본=적재=Supabase 검증표·요약·후처리·판정 렌더 + **엑셀 export**(HTML→.xls UTF-8 BOM). ③ 동기화 콘솔: 날짜선택+실행+`changes_*.json` 불러오기→테이블별 변경분 표 + 엑셀. ④ 실행(위험작업)은 러너 엔드포인트(window.OPS_MIGRATE_URL/OPS_SYNC_URL) 설정 시 호출, 없으면 실행명령 표시·복사. ⑤ **실행 인증 게이트: `kenneth / 2300555` 통과해야만 이관/동기화 실행**(오답 차단·로그 기록). Playwright 검증: 아이콘 카드2·바2, 모달·탭, 인증(오답 차단/정답 진행), 리포트 렌더(2행·PASS)·엑셀 활성, 동기화 렌더·엑셀, 콘솔에러 0. ⚠ 배포는 real 데이터 주입 소스 확인 후 진행(미배포).

- **2026-07-26** 배치도(Dormitory Status) 그룹 필터 개선: ① 그룹 드롭다운에 **`::Select group::` placeholder**(미선택 기본) 추가 — "All groups (SELECT ALL)"(value=ALL) 위. ② **조회 게이트를 center+gender+group** 으로 변경(방구분/인실은 선택적 추가필터로 강등) → 그룹까지 선택해야 배치도 렌더. 필터 로직 group!=='ALL' 가드, placeholder 안내문 갱신. Playwright 검증: placeholder·ALL 옵션·게이트(센터+성별만=미표시, 그룹선택=조회)·콘솔에러0.

- **2026-07-27** **행정팀 요구사항 5건 분석·기획**(코딩 없음) `docs/ADMIN_TEAM_REQUESTS_2026-07-27.md`: 제출 자료 2장(레거시 캡처+지적) 해독 → 레거시 DDL·신전산 prototype.html 라인 대조. 5건 모두 신규기능이 아닌 **패리티(누락)** 이슈로 판정. ①커미션 % 선택란(유학원 계약회차 `uhak_agency_com` 4,004행 기반 선택 모델 ↔ 신전산은 국적/코스/빌딩 규칙 자동계산 — **산출모델 불일치**, student_info.com_no 참조) ②변경환불 서류(`student_change` 26,857행·60+컬럼 업무축 **통째 미구현**, 코스5·기숙사8 슬롯·차액·환율) ③센터수납 현장결제(`center_pay_amount/date/memo`·`exchange_rate/date` 5필드 누락 — 컬럼은 이미 존재, **최저공수**) ④변경환불 체크목록(컬럼 정의만 있고 실동작·상태전이 없음, info_result=DICT pay_result 기 정의) ⑤학비 완납체크(pay_status 4값 중 반환(R) 누락·분납금액/환불일자 없음, 인보이스 이력 1행 하드코딩 — `student_info_invoice` 128,580행 미연결). 착수순서 제안 ③→⑤→①→④→②. **재이관 범위 (A)안으로는 4건 구현 불가 → (B)안(전체+전필드, uhak_agency_com·student_change·student_info_invoice 포함) 권장**. 행정팀 확인필요 7건(커미션 기준·소급, 완납 판정범위, 센터수납 이력, 슬롯 가변화, 승인단계, 차액 규칙) 제시.

- **2026-07-27** **레거시 계정 로그인 → Supabase 연동**(기존 아이디/비번 그대로, 사용자 결정 A):
  ① 조사(코딩전): Supabase(`bauhnnpioaephlwurxzg`)에 레거시 로그인 데이터 **전부 이관 확인** — `cms.g4_member` 2,053계정(lv10 관리자 5·lv9 1·lv8 1·lv7 스태프 24·lv5 유학원 1,583·lv3 지점 287·lv1~2 내부 151), 비번은 MySQL `PASSWORD()` 해시 2,040건 보존. 관리자 bcrypt는 `app.admin_users`(admin_auth.sql)에 기구축. `public.adminuser/user`는 0행(빈껍데기).
  ② 검증: MySQL `PASSWORD()` = `'*'+UPPER(SHA1(SHA1(pw)))`를 pgcrypto로 재현 가능 확인(공개상수 `PASSWORD('1234')=*A4B6157319…` 완전일치). → 기존 비번 무변경으로 검증 가능(A안 성립).
  ③ RPC `migration/schema/member_auth.sql`(멱등·적용완료): `app.mysql_password(text)` + `app.member_login(p_id,p_pw)`(security definer, 읽기전용). 폴백순서 **admin_users(bcrypt) → g4_member(MySQL해시)**, 성공시 {mb_id,mb_name,mb_level,source} 반환·`app.admin_activity_log`에 auth 로그, 실패시 invalid_credentials. anon/authenticated에 execute 부여(비번/해시 미반환). 실DB 테스트 통과(cebusme00/1234 lv10, cebusme1/1234 lv9, admin1/admin1 bcrypt, 오답·빈값·없는계정 거부).
  ④ 화면(`src/`): `login.php`(그누보드 flogin 재현—mb_id/mb_password/auto_login, PDO로 RPC 호출·세션·오픈리다이렉트 가드), `auth.php`(세션·require_login/require_level), `logout.php`, `index.php`에 `require_login()`+사용자바(이름·Lv·로그아웃) 주입. 컨테이너(web:8000, php8.2+pdo_pgsql)에서 구동. 로컬 PHP/도커 미가용으로 php -l 은 미실시(DB/RPC 계층은 실검증 완료).

- **2026-07-27** 행정팀 5건 **작업 투두 파일** 생성 `docs/TODO_ADMIN_TEAM_2026-07-27.md`: 대시보드(ID·상태·선행·공수) + Q(확인 7건)·D(재이관 선행)·A3/A5/A1/A4/A2 항목별 체크리스트 40여개 + 진행로그. 상태표기 ☐대기/▶진행/✅완료/⛔차단. **현재 착수 가능한 것은 Q(회신)와 A3(센터수납, 단독) 둘뿐이고 나머지는 재이관(D)+anon키 대기로 ⛔.** 코드 변경 없음.

- **2026-07-27** 배치도(room_stat3) 개선 커밋(2건 함께):
  ① 방번호·인실 셀 **rowspan 병합** — 같은 방(모든 침대)을 좌측 방번호/인실 1칸으로 합침(빌딩구분 CAPITAL1 등은 방번호 앞 표시 유지). Playwright 검증: 다침대방 10개 전부 병합·콘솔에러0.
  ② **구간막대(dlane) 렌더링**(기존 워킹트리 반영분): 하루당 `<td>` 대신 colspan 1칸 + 절대배치 막대(span) — 전체 방 조회 렌더비용 대폭↓. `.dlane/.dbar/.dcap` CSS, realPat(같은날 퇴실+입실 대각선 boutin), dcells 재작성, rsLaneIdx/rsOccAt 헬퍼, rsAfterWrite(쓰기 후 재렌더).

- **2026-07-28** **PHP 전면 폐기 → Supabase 네이티브 로그인(Edge Function, 방식 B)** 전환. 사용자 지시 "PHP 절대 사용 안 함" 반영:
  ① 인증 RPC `migration/schema/member_auth_edge.sql`(적용·테스트 완료): `app.member_authenticate(p_id,p_pw,p_ip)` = 기존 member_login 로직 + **레이트리밋(15분·10회, IP 또는 아이디 기준)** + **IP 로깅**. security definer·**service_role 전용**(anon 미노출 → 브루트포스 표면 제거). 구 2-arg member_login 은 anon 권한 회수(service_role만). 실DB 검증: 성공(cebusme00/1234 Lv10·admin1 bcrypt), 실패 거부, **잠금 동작 확인**(동일 IP 10회 후 정답도 차단·타 IP 정상·테스트로그 정리).
  ② Edge Function `supabase/functions/auth/index.ts`(Deno, **의존성 0**, Web Crypto만): GET=로그인폼/랜딩, POST login=검증→**httpOnly·Secure 쿠키 JWT(HS256) 발급**→303, POST logout=쿠키파기, GET ?me=세션JSON. 검증은 service_role 로 RPC 호출(키·로직 서버측 은닉). 레거시 로그인 화면(아이디/비번/자동로그인) 재현.
  ③ `supabase/config.toml`(verify_jwt=false, 공개 로그인) + `functions/auth/README.md`(배포순서: CLI설치→link→`secrets set AUTH_SESSION_SECRET`→`functions deploy auth --no-verify-jwt`, 접속 `…supabase.co/functions/v1/auth`).
  ⚠ 로컬에 supabase CLI·Deno 없어 함수 실행검증은 미실시(코드·DB계층은 실검증). 배포는 사용자 CLI 인증 필요 → 가이드 제공. ⚠ 기존 `src/*.php`(login/auth/logout/index/db) + web(php) 컨테이너는 **사표(死票)** — 정리 대상. ⚠ 배포 전 약한 비번(1234 등) 관리자단 must_change 강제 권장.

- **2026-07-28** **PHP 정리 + 관리자(Lv8+) 강제 비밀번호 변경** 추가:
  ① PHP 폐기 정리: `src/{login,auth,logout}.php` 삭제, `src/index.php`(조회앱)에 넣었던 로그인 가드·사용자바 원복(기존 예약 조회앱 상태로). 로그인은 전부 Edge Function 이관.
  ② 강제변경 정책 `migration/schema/member_auth_forcechange.sql`(적용·테스트 완료): member_authenticate 재정의 — **앱 자격증명(admin_users) 우선·독점**(must_change=false면 레거시 폴백 차단) + 레거시 g4_member 성공 시 **mb_level≥8이면 must_change=true**(강제). `app.member_set_password(id,old,new,ip)` 신설 — 현재비번 검증→새비번 정책(8자+·아이디≠·단순값 금지·기존≠)→**app.admin_users bcrypt upsert(원본 g4_member 불가침)**→이후 레거시 무력화. seed 되었던 legacy 관리자행(초기비번=아이디) 제거. service_role 전용. 실DB 검증 6케이스 통과: 관리자 강제(must_change=true)/유학원 비강제(false)/약한새비번 거부/정상설정/새비번 로그인 성공/**옛 1234 무력화 거부**. 테스트 데이터 롤백.
  ③ Edge Function `auth/index.ts` 확장: must_change 시 세션발급 전 **변경 화면(changePage)** 유도 + `action=change` 처리(member_set_password 호출→성공 시 쿠키 발급). README 라우팅·강제변경 문서화. 괄호균형·라우팅 정합 확인(로컬 Deno 없어 실행검증은 미실시).

- **2026-07-27** 2단계(가) Supabase Auth 배선 + 배치도 버그 2건:
  ① **Supabase Auth 로그인**: 로그인 폼 → `/auth/v1/token?grant_type=password`(email/pw)→access_token 세션 보관, `window.supaFetch(path)`(토큰 Bearer) 헬퍼, init은 supaReady 시 로그인 요구. **config-gated**(window.SUPA_URL/ANON 미설정 시 기존 동작 유지).
  ② **재실인데 공실 표시 수정**: 재실(X)은 패턴(dbar)로 그려지나 점유판정이 이름저장소만 봐서 이름 전개 멈춘 날이 공실로 오표시 → `rsBarOccAt()`(dbar 기준 재실 판정) 추가, 툴팁·셀팝업이 이름 없어도 '재실(이름 미상)'으로 처리.
  ③ **룰러 기본 ON**: `__xhRuler` 로드 시 set(true)(안내배너는 숨김).
  Playwright 검증: 룰러 기본ON·재실판정(막대내 true/밖 false)·콘솔에러0.

- **2026-07-29** **Vercel 배포 완료 — 로그인 라이브** (smeag-bay.vercel.app):
  ① 실 배포 구조 확인: 사이트는 Vercel 프로젝트 `smeag-bay`(정적 `deploy/index.html` + `deploy/api/*` 서버리스). 로그인은 Supabase Edge Function 대신 **동일 도메인 Vercel 함수**로 감(쿠키 정상 작동). service_role 키 미보유 → 함수가 **pg(pooler) 직접 접속**해 RPC 호출(키 불필요, PG_* env만).
  ② `deploy/api/auth.js`(Node 서버리스, 의존성 pg): app.member_authenticate/member_set_password 호출, HS256 httpOnly·Secure 쿠키 세션, 로그인/관리자강제변경/로그아웃/`?me`. `deploy/vercel.json` 에 `/login→/api/auth` 리라이트. `deploy/package.json` pg 의존성.
  ③ Vercel env(production) 설정: PG_HOST/PORT/DB/USER/PASS + AUTH_SESSION_SECRET(openssl rand -hex 32). `vercel deploy --prod` 배포(READY) 후 `smeag-bay.vercel.app` 별칭을 신배포로 재지정.
  ④ **실 배포 검증(라이브 DB)**: 유학원 fss_gn/1234→303+httpOnly세션쿠키 / 관리자 cebusme00/1234→강제변경화면 / 오답→401. `smeag-bay.vercel.app/login` 200. (초기 404는 CDN 캐시, 재지정 후 정상)
  ⚠ 홈(`index.html`)의 기존 프로토타입 로그인 게이트는 아직 `/api/auth` 미연결 — 작동 로그인은 `/login`(=`/api/auth`). 홈 게이트 연결은 후속.

- **2026-07-29** 배치도 그룹을 **별도 첫 컬럼(Group)** 으로 분리 + 같은 그룹 시각적 셀 병합:
  · 좌측 고정 컬럼 c0(Group) 신설(sticky left:0, c1/c2/c3 오프셋 96/182/240으로 이동), 헤더 'Group' 추가.
  · 그룹의 **첫 방에만 그룹명 표시**, 이후 방은 빈칸 + 그룹칸 위 경계선 제거 → **한 칸으로 병합돼 보임**(rowspan은 tbody 못 넘으므로 방1개=tbody·드래그방막기 구조 유지하면서 시각적 병합).
  · 그룹 첫 방은 상단 accent 경계선(그룹 구분). **방번호 컬럼에서 그룹 접두어(.bldg) 제거 → 번호만**. 기존 grp-head 밴드 제거(검색필터·셀/방 판정 영향 없음 확인).
  Playwright 검증: Group 헤더·첫방 그룹명·후속방 빈칸(병합)·방번호 번호만·콘솔에러0.

- **2026-07-29** **홈 로그인 게이트 → /api/auth 연결** (smeag-bay.vercel.app 첫 화면부터 실계정 로그인):
  ① `deploy/api/auth.js` JSON 모드 추가: Accept:application/json 요청 시 HTML 리다이렉트 대신 JSON({ok,must_change,mb_id,mb_name,mb_level,message}) 반환 + Set-Cookie 유지(폼 POST용 HTML 흐름과 병행). ② `deploy/index.html` 게이트 재배선: 클라이언트 폴백(weakHash)·5계정 화이트리스트 제거 → `authApi()`가 `/api/auth`(same-origin, 쿠키 include) 호출. 로그인/강제변경/로그아웃/init 모두 서버 세션 기준. init 은 `GET /api/auth?me`로 httpOnly 세션 확인→있으면 진입/없으면 로그인 오버레이(자동진입 폐지). enter()가 mb_name·레벨 표시. 강제변경 최소 8자로 상향, 힌트문구 갱신.
  ③ 배포 후 실사이트 전 사이클 검증: 유학원 JSON 로그인 ok+쿠키 / ?me 세션조회 / logout / 관리자 must_change→변경(Set-Cookie member_set)→새비번 로그인(admin_users)→**원복(app.admin_users 삭제)**→다시 must_change. 홈 `/`에 게이트 오버레이·`/api/auth` 배선 확인. smeag-bay.vercel.app 별칭 신배포 재지정.
  ⚠ 이제 홈 접속 시 로그인 필수(기존 자동진입 제거). 운영콘솔 등 기존 스크립트는 로그인 후 session() 존재하므로 정상.

- **2026-07-29** **로그인 화면 지점(세부/딸락) 선택 추가** `deploy/index.html`:
  ① 로그인 카드 왼쪽(aa-left)에 세부(CEBU)/딸락(TALAK) 세그먼트 버튼 추가(기본 세부 활성). ② 선택값 sessionStorage(smeBranch) 저장, `applyBranch()`가 로그인 후 상단 메뉴 타이틀(.top .brand)을 지점명으로 교체 — 화면·기능은 동일, 타이틀만 세부/딸락. enter() 및 세션복원 시 반영. ③ Playwright 실검증(smeag-bay.vercel.app): 기본 cebu→딸락 클릭 talak 활성→fss_gn 로그인→메뉴 타이틀 "S 딸락 ADMIN · 신규" 확인(PASS). 테스트 로그 정리. 배포·별칭 재지정 완료.

- **2026-07-29** 세로(버티컬)·좁은 뷰포트에서 배치도 방셀이 어긋나 보이던 문제 수정: 원인은 `.app` 그리드가 `1fr`이라 넓은 배치도 표가 트랙을 밀어 `.main`이 뷰포트를 초과(내부 스크롤이 아니라 페이지째 가로 넘침, twW 1651>vw). `.app{grid-template-columns:minmax(0,1fr)}` + `.main{min-width:0}` 로 트랙 축소 허용 → 래퍼가 뷰포트 내(852≤900)로 잡혀 표 내부 스크롤 복원. Playwright(900 세로) 검증: twW 1651→852. (모든 넓은 표에 공통 개선)

- **2026-07-30** **신시스템(배포본 `deploy/index.html`)에도 배치도 '구분' 컬럼 적용** — 프로토타입에만 있던 첫 컬럼을 라이브 화면으로 이관:
  · 좌측 고정 c0(구분/Group) 컬럼 신설(sticky left:0, c1/c2/c3 오프셋 96/182/240), 헤더 `${T('구분','Group')}`. `INFOW=GRPW(96)+86+58+nameW` 로 정정(프로토타입도 동일 수정 — 표 폭·선택월 센터링 오차 제거).
  · 그룹의 첫 방(tbody `.grp-first`)만 라벨 표시, 나머지는 `.grpname{visibility:hidden}` + 그룹칸 상단 경계 제거 → **한 칸으로 병합돼 보임**. 방번호 컬럼에서 그룹 접두어(.bldg) 제거, 기존 grp-head 밴드 제거.
  · 검색 시 첫 방이 걸러져 그룹명이 사라지는 문제 대비: 검색 중 `table.gantt.rs-filtering` → 남은 모든 행에 구분 라벨 표시(프로토타입에도 동일 적용).
  · Playwright 검증(deploy/index.html, CAPITAL·MALE·전체그룹): 헤더 `Group|Room Number|Room Type|Name`, 첫방 grp-first+CAPITAL1, 후속방 병합표시, 방번호 번호만, '301' 검색 시 2행 각각 구분 라벨 표시, 콘솔에러 0(로컬 file:// 의 /api/auth 제외).

- **2026-07-30** **배치도 방구분(카테고리) 파리티 — 구시스템 24개 확인 후 신시스템 반영**:
  · 근거(원본 읽기전용): `sql/room_category.sql` `g_display='Y'` = **30그룹**, `bldg_type='E'`(CAPITAL 센터) **24개** / `bldg_type='S'`(ENCANTO 센터) **6개**. `sql/room_list.sql`(r_state='Y') 조인 = **416방/1016베드**. 레거시 `room_stat2.php` 드롭다운 30개 목록과 일치(크롤 `exploration/crawl_results.json` 대조).
  · 원인: 신시스템 배치도는 `REAL.roomstat` 미주입 시 **목데이터 4그룹(TEMPORARY·CAPITAL1/M·CAPITAL2/F·S hotel(H))** 만 생성 → 방구분 드롭다운이 3개로 보였음(구시스템 24개 대비 부족).
  · 조치: 목데이터를 레거시 실구성 압축표(`LEGACY_CATS`, `g_name|성별|센터|방번호*침대수`)로 교체 → **30그룹/416방/1016베드**, g_order 순서까지 레거시와 동일. `deploy/index.html` + `docs/design-admin/prototype.html` 동시 적용.
  · `campusOf` 정정: `TEMPORARY`→CAPITAL(bldg E), `Casablu`→**ENCANTO**(bldg S, 기존엔 CAPITAL로 오분류).
  · 용어 정리: 레거시 `room_gubun`=방구분=**카테고리** → 그룹 셀렉트 라벨을 `방구분(카테고리)/Room category`, 인실 셀렉트는 `인실(정원)/Beds per room`(신시스템 추가필터)로 명확화.
  · Playwright 검증: CAPITAL+전체성별 → 방구분 **24개**(TEMPORARY … Canberry(Cb)_Family, 레거시 순서 동일), ENCANTO → **6개**(Casablu·ENCANTO2·3·4·VIP·O), 전체선택 렌더 **335방/713베드**(=bldg E 실측치), 인실=3 필터 85방·전부 3-person, Amethyst(AM)_F 단일선택 19방, 페이지에러 0.

- **2026-07-30** **배치도 방셀 "클릭 안 됨 · 정보 안 보임" 수정 (배포본 누락 이관 + 인실칸 잘림)**:
  · 원인1(핵심): 2026-07-29 프로토타입에만 적용했던 좁은/일반 뷰포트 가로넘침 수정이 **배포본 `deploy/index.html`에 미이관**. `.app{grid-template-columns:1fr}` + `.main{overflow-x:hidden}`(min-width 없음) → 넓은 배치도 표가 그리드 트랙을 밀어 래퍼가 뷰포트 초과(1280 화면에서 twW **1651**), 표 내부 가로스크롤 대신 페이지째 넘쳐 화면 밖 방셀은 보이지도·클릭되지도 않음. → `.app{grid-template-columns:minmax(0,1fr)}` + `.main{...;min-width:0}` 이관(twW 1280→**1232**, 1024→**976**).
  · 원인2: 상단 필터 셀렉트 줄(inline flex)이 `flex-wrap` 없어 폭 1375px로 넘침 → 1280 화면에서 검색창이 화면 밖. → `flex-wrap:wrap` 추가(2줄 배치).
  · 원인3: 인실(Room Type) 칸 58px < `3-person` 칩 폭 → 이름열(sticky) 아래로 잘려 "3-perso"로 보임. → 컬럼 80px, `.c3` sticky offset 240→**262px**, `INFOW=GRPW(96)+86+80+nameW`. `deploy/index.html` + `docs/design-admin/prototype.html` 동일 적용.
  · Playwright 검증(1600/1280/1024/820): 방번호셀 클릭→ROOM REPLACEMENT 모달, 일자레인 클릭→셀액션 팝업(#cellpop), 이름 클릭→학생정보 모달 모두 정상, 인실칩 전체 표시, 페이지에러 0.

- **2026-07-30** **배치도 이름 클릭 → 학생정보 + 그 학생의 방 셀(점유구간) 동시 강조** (`deploy/index.html`):
  · 기존: 이름 클릭 시 STUDENT INFORMATION 모달만 열림(방 셀에서 그 학생이 어느 날짜·어느 방을 쓰는지 눈으로 못 찾음).
  · 추가: `rsHighlight(name, scroll)` — `window._rsOcc`(침대별 점유 세그먼트)에서 그 이름의 세그먼트를 배치도 전 범위에서 찾아 `.dlanein` 위에 `.rs-hl` 오버레이(accent 테두리+반투명 배경)를 올리고, 이름칸 행(`tr.rs-hl-row`)·방번호 셀(`tbody.rs-hl-block`)·클릭한 이름칩(`.rs-nameseg.on`)을 함께 강조. 방을 옮긴 학생은 **여러 방 행이 동시에** 강조된다.
  · 강조구간이 가시창 밖이면 그 날짜로 가로 스크롤(첫 세그먼트 -2일 위치, smooth).
  · 세그먼트 정보가 없는 샘플데이터(REAL 미주입) 폴백: 이름이 일치하는 침대의 재실 막대(.dbar) 전체 강조.
  · 유지/해제: 모달을 닫아도 강조 유지(배치도에서 계속 추적) · **Esc** 로 해제(`rsClearHl`) · 다른 이름 클릭 시 자동 교체. 스크롤로 이름칸이 재렌더돼도(`rsUpdateNames`) 강조 칩 복원. 모달 상단에 안내 note 추가(EN/한).
  · Playwright 검증(file://, CAPITAL1/Male): 이름칩 클릭 → `.rs-hl` 생성 + `tr.rs-hl-row` 1행 + STUDENT INFORMATION 모달, Esc → 강조 0개, 페이지에러 0. 모바일(`deploy/m/index.html`)에는 배치도 이름칩이 없어 대상 아님.
  · **라이브 배포 완료**: `smeag-eil3qdwxk-jitnet-7048s-projects.vercel.app` → 별칭 `smeag-bay.vercel.app` 재지정. 라이브 Playwright 검증: 이름칩 클릭 → `.rs-hl` 강조 + 행/방번호 강조 + STUDENT INFORMATION 모달(안내 note), Esc → 해제, 페이지에러 0. (이후 화면 변경은 **항상 배포까지** 진행)

- **2026-07-30** **배치도 실데이터 주입 빌드 + 라이브 반영** (구시스템과 내용이 달랐던 근본 원인 해소):
  · 원인: 배포본 `deploy/index.html` 은 `let REAL=null` 상태로 나가서 **목데이터(fakeName 랜덤 이름·랜덤 입퇴실)** 로 렌더 → 방 골격만 맞고 셀 내용이 레거시와 전부 달랐음. (`/api/data` 라이브 경로는 로그인 세션 필요)
  · `migration/build_roomstat_real.py` 신설 — sql 덤프(읽기전용) 조인: `room_category(g_display='Y')` 30그룹 × `room_list(r_state='Y')` 416방/1016베드 × `room_reserve`(2025-01-01~2027-12-31 창) → 침대슬롯별 연속구간 세그먼트 **12,887건**, `student_info` 로 표시이름·홀딩플래그. 값 파서는 escape(`\'`,`''`)·콤마 포함 문자열·멀티라인 text 연속행 방어.
  · seg.h(홀딩) 대상에 `checking`/`waiting` 포함 — 'Tammy for …' 등 담당자 임시선점이 실학생 뒤 이름칸에 끼는 문제 제거(레거시 규칙 재현).
  · `migration/inject_realdata.py` 신설 — `let REAL=null; /*__REALDATA__*/` 자리를 `JSON.parse('…')` 로 교체(멱등). 세션 없이도 실데이터 표시, 로그인 시 `/api/data` 응답이 덮어씀. index.html 367KB → 1.5MB.
  · **버그 수정**: `genderOf` 가 `'CAPITAL3 / FEMALE'`(슬래시 뒤 공백)을 못 읽어 **성별=FEMALE/FAMILY 선택 시 방구분 드롭다운이 비활성**됐음 → `/\/\s*FEMALE/` 등으로 수정(FEMALE·FAMILY 를 MALE 보다 먼저 판정). deploy·prototype 동일 적용.
  · 검증(Playwright): 301-1 `준블락_single use` · 301-2 `staff_준매니저` · 519호 4침대 `Margarita Rodikova-XU WEI / RINKA MIYASHITA-LIN CHUN CHIEN-TASHIRO KAON / Sofia Ryzhmanova-HSU JIA JIE / Sofia Kiseleva` = 레거시 대조값 일치. 방구분 CAPITAL 24개(남8·여8·공용8)/ENCANTO 6개, 전체 조회 335방·713베드 렌더 405ms, 이름 누락 0건, 페이지에러 0.
  · 배포: `vercel deploy --prod` + **`vercel alias set` 로 `smeag-bay.vercel.app` 별칭 재지정**(직전 배포는 별칭이 이동하지 않아 구버전이 보이고 있었음) → dpl_CyvMFZPLmYxJCLkAWawoiUViWbSs.

- **2026-07-30** **메뉴를 고르면 DB를 먼저 최신화하고 그 값으로 화면을 그린다 (라이브 조회 `/api/data` 신설)**:
  · 요구: "메뉴 선택 시 데이터베이스를 갱신하고 최신 정보를 보여줄 것". 기존은 빌드시 주입 스냅샷(`inject_realdata.py`)이라 화면이 배포시점 값에 고정.
  · `deploy/api/data.js` 신설 — Vercel 서버리스 → Supabase Postgres **읽기 전용**(select 만, 레거시 MySQL 무접속). 인증은 `/api/auth` 가 발급한 httpOnly 쿠키 세션(`sme_session`) 필수, 없으면 401. **유학원 계정(Lv8 미만 + 아이디가 실제 uhak_id)은 자기 유학원 학생만** 조회(PII 최소노출, 검증 `blued` → 1,297건).
  · 조각(parts) 단위 조회 — `students`(legacy.student_info 2025년 이후 슬라이스 **12,389건**, 화면 18칸 배열) · `roomstat`(선택월 ±6개월 창: room_category 30그룹 × room_info 418방 × room_list 1,024베드 × room_reserve 일자행을 예약단위로 압축한 **6,351구간**) · `pickup`(주간 목→다음주 수, 편명·도착시각 파싱 + 신입(In) 판정) · `groups`(student_group_info 12) · `deposits`(student_payment ⨝ student_info, 상한 3,000건) · `changelog`(room_change_log 최근 300).
  · 생년월일은 `app.jumin_to_birth(s_jumin)` 결과가 **1930~올해 범위일 때만** 채택(외국인은 주민칸이 여권번호 등 잡값이라 1820년대 같은 오연도가 나옴) → 나머지는 기존 화면 로직대로 저장나이 근사(≈) 표시.
  · 클라이언트(`deploy/index.html`): 메뉴 클릭·해시이동 → `goMenu()` = **DB 최신화 → 렌더**. 조각별 TTL 캐시(학생 60초·배치도 5분·그룹 10분) + ETag 304 + 동일요청 중복발사 차단(inflight). 이미 데이터가 있으면(주입 스냅샷 포함) 즉시 그린 뒤 새 값 도착 시 교체, 없으면 "불러오는 중" 후 렌더. 상단에 **상태배지**(`DB 최신 HH:MM:SS` / 갱신중 / 오류·캐시표시 / 로그인 필요)와 **수동 ⟳ 버튼**(현재 화면 강제 재조회). 배치도 월 이동은 즉시 표시 + 백그라운드로 해당 창 보강. 로그인 게이트 `enter()` 직후 자동 최신화. 실패 시 이전 데이터 유지 + 토스트.
  · 모바일(`deploy/m/index.html`): 탭·전체메뉴·스위처 이동을 `navRender()`(최신화 → 렌더)로 통일, 앱바 ⟳ 버튼 = 상태표시 겸 수동 재조회.
  · **부하 대책**(질문 반영): ① 조회 인덱스 9개 추가(`legacy.student_info` s_departure/s_sdate/s_edate/s_regdate/lower(uhak_id)/e_name/timestamp, `student_payment.deposit_day`, `room_reserve(rr_date,r_idx)`) — 인덱스는 **Supabase 이관본에만**, 원본 MySQL 불가침. ② warm 인스턴스 커넥션 재사용 ③ 버전스탬프(=변경 흔적 해시) 기반 서버 메모리 캐시 90초 ④ 픽업 신입판정 쿼리를 전체 90k 그룹핑 → 대상자 한정 CTE로 축소(2,418ms → **576ms**).
  · 측정(실 DB): 학생 cold **1,451ms/2,191KB** → 메모리캐시 **134ms** → 304 **134ms/0KB**, 배치도 cold **1,423ms/573KB** → 캐시 137ms, 버전스탬프 136ms, 픽업 576ms, 입금 639ms, 변경이력 290ms.
  · 검증(Playwright, 로컬서버+실 핸들러): 부팅 1회 조회 → 배지 `DB 최신`, 수강등록관리 **12,389건** 실데이터, 배치도 30그룹·"실데이터(MySQL) 2026-01-01~2027-01-31", 같은 메뉴 재진입 **추가호출 0**, ⟳ → 재조회, 주간픽업 65행(날짜그룹 헤더 포함), BACK-UP LOG 300행, Group Students 12행(`?parts=groups`), DEPOSIT 3,000행(`?parts=deposits`), Deposit(test) 캐시재사용 0회, 모바일 탭 이동(홈 students+roomstat / 픽업 62행) 정상, 페이지에러 0.
  · 검증 하네스: `exploration/live-data/`(perf·probe·e2e·e2e2·e2e_m + README).
  · 남은 제약: `REAL.tables`(레거시 크롤 표 16종)는 DB 파생이 아니라 그대로 스냅샷 사용 · DEPOSIT 3,000건 상한(전체 12,336건 중 최신순) · 로그인 세션이 없으면(게이트 폴백 로그인) 라이브 조회 대신 스냅샷/샘플 표시.

- **2026-07-30** 배치도 구분 컬럼 **같은 그룹 셀병합 + 라벨 그룹내 고정(sticky)**:
  · 셀병합: `rowspan` 은 tbody 를 넘을 수 없고 배치도는 '방1개=tbody1개'(드래그 방막기·content-visibility 가상화 단위)라, **구분칸의 그룹 내부 가로선 제거**(`td.c0{border-bottom:0}`) + **그룹 마지막 방(`grp-last`)에만 accent 아래경계** → 실제 병합셀과 동일한 모양.
  · 라벨 고정: `rsPinGrpLabels(tw)` 신설(가로/세로 스크롤 rAF 핸들러 + 초기 1회). 라벨을 `position:absolute` 로 바꾸고, **고정헤더 바로 아래 지점을 `elementFromPoint` 로 찍어** 그 시점 '헤더에 걸린 방'(`grp-pin`)의 구분칸 안에서 라벨 top 을 헤더 밑으로 이동(칸 밖으로는 안 나가게 clamp). 그룹 원위치 라벨은 `grp-mute` 로 숨겨 중복 방지.
  · ⚠ 화면 밖 tbody 는 `content-visibility:auto` 로 렌더 스킵되어 `getBoundingClientRect`/`offsetTop` 이 부정확 → 전체 tbody 순회 방식은 폐기하고 elementFromPoint(O(1)) 로 확정. 또 thead 자체 rect 은 sticky 가 아니라 th 셀만 sticky → 기준선은 `래퍼 top + thead 높이` 로 계산.
  · Playwright 검증(CAPITAL·MALE·전체그룹 147방/8그룹): 스크롤 0/700/1600/4000 에서 **그룹당 라벨 정확히 1개**, 현재 그룹 라벨이 헤더 바로 아래 유지, 다음 그룹은 시작 위치에 표시. 그룹 중간 방 구분칸 아래테두리 0px·grp-last 만 2px. 검색('321') 1건 필터 시 남은 행 라벨 표시. 콘솔에러 0. (셀 클릭 팝업 동작은 변경 전/후 동일 — 본 변경과 무관)
  · **구분 표기 구분자 변경**: 방구분 드롭다운 라벨을 `CAPITAL1/Male` → **`CAPITAL1 - Male`** (`grpLabel` 반환부). deploy·prototype 동일 적용, 24개 목록·콘솔에러0 재검증 후 배포+별칭 재지정.

- **2026-07-30** 배치도 하단 배지 `Real MySQL reservations (undefined~undefined)` 정리:
  원인 — `/api/data` 응답은 `roomstat.from/to` 키를 주지만 정적 주입본(`inject_realdata.py`)은 `roomstat.meta.window` 만 담고 있어, 세션 없이 초기 로드하면 `from/to` 가 undefined.
  · 화면: 표시범위 라벨을 `from/to` → 없으면 `meta.window` → 둘 다 없으면 **라벨 자체 생략** 으로 폴백(`rsRange`). deploy/index.html · prototype.html 동일.
  · 생성기: `build_roomstat_real.py` 가 `roomstat.from/to` 를 함께 출력, `inject_realdata.py` 는 구버전 JSON 도 `meta.window` 로 from/to 를 채워 주입(재실행 시 자동 보정).
  · 검증: 배치도 배지 `(2025-01-01~2027-12-31)` 정상 표시. 전체 60개 화면 순회 스윕에서 `undefined`/`NaN`/`[object Object]` 0건, 콘솔에러 0.

- **2026-07-30** **배치도 방 셀 이름·기간 오버레이(반투명) + 투명도 조절 — 룰러 아래 컨트롤**:
  · 구간막대마다 `<span class="dlab">학생명 · MM/DD~MM/DD</span>` 를 렌더 시 심고(점유 세그먼트 = `occStore`(bed.occ) 의 창클램프 목록 재사용), 표시는 **테이블 클래스 `rs-dlab` + CSS 변수 `--dlabop`** 로만 제어 → 토글·투명도 변경에 **재렌더 없음**.
  · 컨트롤: 룰러 버튼 **바로 아래**(`.rs-lblstack` 세로 스택) 에 `🏷 이름·기간` 토글 + **range 슬라이더(10~100%, 기본 50%)** + 현재값 표시. 슬라이더를 움직이면 자동 ON. 상태는 localStorage(`smeag-dlab`,`smeag-dlabop`) 유지, 재렌더 후 `__xhDlab.apply()` 로 복원.
  · z-index 미지정(DOM 순서상 막대·X캡 위, 좌측 고정열 z-index:1 아래) → **라벨이 구분/방번호/인실/이름 고정열을 덮지 않음**. X 무늬 위 가독성용 얇은 후광(text-shadow).
  · 검증(Playwright): 기본 OFF·라벨 273개 심김, 토글 ON→`display:block`, 10/25/50/90% 전환 시 `--dlabop`·표시값 동기화, 그룹 변경 재렌더 후 상태 유지, 페이지에러 0. 캡처 `exploration/shots/new_roomstat_dlab.png`.
  · 배포 + `smeag-bay.vercel.app` 별칭 재지정 완료.

- **2026-07-30** 방막기(Block) **제약 2건 해소 — 공유 저장 + 기간 차단**:
  ① **서버 원장 신설** `migration/schema/room_blocks.sql`(멱등) — `app.room_blocks`(room_key='BX|그룹|방번호' · bed_no 0=방전체 · from/to NULL=무기한 · reason MAINT/CLEAN/HOLD/ETC · created_by/verified · released_at/by 소프트해제로 이력보존) + RPC 3종(`room_block_list/_set/_release`). 중복 방지 3중(활성블록 UNIQUE 부분인덱스 · idem_key UNIQUE · ON CONFLICT). Supabase 실적용 후 12케이스 검증(기간차단/재전송replay/같은구간/다른구간/무기한/역순범위거부/잘못된사유보정/겹침조회/해제/재해제멱등) 통과.
  ② **`/api/blocks` 서버리스**(deploy/api/blocks.js) — pg 풀러 직결(anon 키 불필요, /api/data 와 동일 패턴). GET 목록 · POST block/release. actor 는 JWT 세션쿠키 우선, 없으면 `X-SME-User` 헤더(verified=false 로 정직 표기) → 로그인 게이트가 꺼져 있는 현 상태에서도 동작하고, /api/auth 로그인을 켜면 무수정으로 승격.
  ③ **프런트(배치도·DORM LIST, deploy/index.html + prototype.html 동기)** — localStorage 전용 저장을 서버 공유로 전환(`BLK` 캐시 + 오프라인 폴백 + 기존 localStorage 차단분 1회 자동 승격). **날짜축 가로 드래그 → 그 기간만 Block**(사유 선택·메모·2인실 이상은 침대/방전체 범위 선택), 간트에 사유별 색 빗금 막대 렌더, 막대 클릭 → 등록자·시각 표시 후 해제. 좌측 고정열 세로 드래그(방 전체 무기한)는 기존대로 유지.
  ④ 부수 수정: DORM LIST 키를 `RL|<NO>` → 배치도와 같은 `BX|<그룹>|<방번호>`로 통일(두 화면 차단상태가 서로 안 보이던 문제) · 기간 막대 클릭이 ROOM REPLACEMENT 를 동시에 열던 문제 · 드래그 직후 click 이 해제 모달을 여는 문제.
  ⑤ 검증: 로컬(dev server)·**라이브 모두 Playwright 통과** — 새 브라우저 프로필(localStorage 비어있음)에서 타인이 만든 블록이 보임(=공유 성립), 침대범위 선택, 같은 구간 재등록 시 막대 증가 없음(멱등), 막대 클릭 해제 후 제3 프로필에서도 해제 반영, 콘솔에러 0(잔여 401 은 기존 /api/data 세션 미연결 건).
  ⑥ 배포 이슈 발견·해결: `smeag-bay.vercel.app` 별칭이 15분 전 배포(dpl c77sk1dfy)에 **고정**돼 있어 `vercel deploy --prod` 를 해도 라이브가 갱신되지 않았음 → `vercel alias set` 으로 최신 배포에 재지정. 이후 라이브 = 로컬 바이트 동일(1,561,081).
  ⚠ 남은 것: 모바일 `/m/` 미반영 · 막힌 방에 배정 시 실제 차단(프리플라이트 연동) 미구현 · actor 가 로그인 게이트 비활성으로 'anonymous'(로그인 켜면 자동 해소).

- **2026-07-30** 인보이스 커미션 정책 명시 — **PRE PAY(선불금)는 커미션에 반영하지 않음**:
  · 현황 확인: 커미션 산정은 SMI 모달 1곳(`calcComm(nat,course,campus,tuition)`)에서만 수행 · 기준값이 `tuition`(=주차×주단가, prePay 차감 전)이라 **금액상 이미 prepay 제외** 상태였고 `grand`(=regist+tuition+dorm+etc−prePay)는 TOTAL/NET 표기에만 사용. 등록금·인보이스(financial) 화면·PDF 는 커미션 항목이 없어 영향 없음.
  · 조치: 커미션 기준학비를 별도 상수 `commBase=tuition` 로 분리 + "PRE PAY 는 커미션에 반영하지 않는다 / grand 사용 금지" 주석 명시(향후 `grand` 로 잘못 바뀌는 회귀 차단). COMMISSION INFO 행에 `(PRE PAY 450$ 커미션 미반영)` 근거 표기 추가. COMMISSION RULES 화면 배너에도 정책 문장 추가(KO/EN).
  · 적용 파일: `deploy/index.html`, `docs/design-admin/prototype.html`(동기).
  · 배포: `vercel deploy --prod` + `vercel alias set smeag-bay.vercel.app` 재지정 → 라이브 = 로컬 바이트 동일(1,567,945), 라이브 문구 확인(`커미션 미반영`, `PRE PAY is excluded from commission`).

- **2026-07-30** 수강등록관리(Course Registration) 표 표기 정리 — PERI 주단위 · COURSE 레거시식 코스명 · 이름 클릭 비활성:
  · **PERI**: `s_period`(주 단위 정수)를 그대로 숫자만 찍던 것을 `periW()` 헬퍼로 **`16w` / `2w`** 형태 표기(0·빈값은 `—`). 엑셀 내보내기도 동일 표기.
  · **COURSE**: 학생행의 `course_info` 는 코스 **코드**(46·94·14 …)라 숫자가 그대로 노출되던 것을 `courseNameOf()`(course_list.php 마스터 캐시, 필터 드롭다운이 이미 쓰던 매핑)로 **레거시와 같은 코스명**으로 표시. 원 코드값은 셀 title 로 유지, 마스터에 없는 코드는 코드 그대로 폴백. 엑셀도 코스명.
  · **이름 클릭 → 상세정보 비활성화**(요청): `#stdBody` 위임 핸들러에서 `.std-name` 분기 제거 + 링크형 CSS(밑줄·포인터·강조색) 해제. 상세 진입은 ACTION 의 `Edit` 버튼으로 일원화. 프로토타입(prototype.html)은 이미 비활성 상태여서 표기 2건만 동기.
  · 적용 파일: `deploy/index.html`, `docs/design-admin/prototype.html`(동기).
  · 배포: `vercel deploy --prod` + `vercel alias set smeag-bay.vercel.app` → 라이브 = 로컬 바이트 동일(1,568,149).

- **2026-07-30** 배치도(기숙사현황) **좌측 고정열 폭 드래그 조절** — 이름칸 좌/우 양쪽 경계:
  · 요청: "name column left and right side can adjust cell" — 이름 컬럼을 프리셋(4단계 셀렉트)이 아니라 셀 경계 드래그로 직접 조절.
  · 구현: 좌측 고정 4열 폭을 `roomFilter.colW=[구분,방번호,인실,이름]` 배열로 통합(`localStorage 'smeag-colW'`, 구버전 `'smeag-nameW'` 자동 승계). 표 머리글에 드래그 핸들 `.rs-rz` 4개 — 구분·방번호는 우측 경계, **이름칸은 좌·우 양쪽**. 이름 **우측** = 이름폭 자체(표 전체폭 증가), 이름 **좌측** = 인실↔이름 경계 이동(둘이 폭을 주고받아 좌측 고정폭 총합 유지). 각 핸들 **더블클릭 = 기본폭 복원**. 최소폭 `[48,44,40,90]`·최대 900px.
  · 고정열 `left` 오프셋이 96/182/262px 하드코딩이라 폭 변경 시 어긋나던 문제 → 테이블 CSS 변수 `--w0~--w3` + `calc()` 로 전환. 드래그 중에는 재렌더 없이 `rsApplyColW()` 가 CSS 변수·`<colgroup>`·표 전체폭·스크롤 계산용 `data-infow` 만 갱신(13개월 표 재생성 비용 회피).
  · 기존 `#rsNameW` 셀렉트는 유지 — 드래그로 만든 임의 폭은 `이름 사용자 지정 (405px)` 옵션으로 반영(`rsSyncNameWSel`). 방막기 드래그와 충돌하지 않도록 핸들에서 `pointerdown` stopPropagation.
  · 적용 파일: `deploy/index.html`, `docs/design-admin/prototype.html`(동기).
  · 검증: 로컬·**라이브 Playwright 통과** — 이름 우측 +150px→`--w3 380px`·`data-infow 642`, 이름 좌측 −25px→인실 55px/이름 405px(총합 유지), 더블클릭 초기화, 리로드·재렌더 후 유지(localStorage), 고정열 `left` 재계산 정상, 콘솔에러 0.
  · 배포: `vercel deploy --prod` + `vercel alias set smeag-bay.vercel.app` → 라이브 = 로컬 바이트 동일(1,568,149).

- **2026-07-30** 배치도 학생정보 모달의 **DORMITORY RESERVED INFORMATION = 레거시 `student_room.php` 와 동일한 방 패턴**:
  · 레거시 원본 확인(Playwright, 읽기전용): 배치도 이름 클릭 → `open_student(s_idx)` → `adm/student_room.php?s_idx=…` 팝업. 그 표는 **예약행(room_reserve 예약단위) 1건 = 1행** 으로 `ROOM NUMBER / CAPACITY(‘4bed’ 처럼 침대수) / PERIOD` 를 나열. 실측: s_idx 98597 → `311 · 3bed · 2026-05-17~06-13`, 연장분 s_idx 100134 → `337 · 4bed · 06-14~06-20`, `337 · 4bed · 06-21~06-27`.
  · 신전산 문제: 이 표가 항상 **1행 고정**이었고 값도 클릭한 방(`room`)·`s_period`(→ `2wk`)를 그대로 찍어 **방번호·정원 모두 레거시와 불일치**(예: 337 구간인데 `311 / 2wk` 표시).
  · 조치 ①(API) `/api/data` roomstat 세그먼트에 **`si`(예약주체 s_idx)** 추가 — 동명이인·연장(별도 s_idx) 예약이 섞이지 않게.
  · 조치 ②(화면) 모달에서 `_rsv`(예약행 단위, 병합 없음)를 만들어 표를 **행 반복 렌더** — 방번호는 방 그대로, CAPACITY 는 `room_info.i_limit` 에서 뽑은 **`N bed`**, PERIOD 는 각 예약행 구간. `si` 매칭 0건이면 이름 매칭으로 폴백. 기존 **ROOM MOVE PATH** 는 이 `_rsv` 를 같은 방 연속구간으로 병합해 그대로 유지(레거시에 없는 부가 정보).
  · 적용 파일: `deploy/api/data.js`, `deploy/index.html`, `docs/design-admin/prototype.html`(동기).
  · 검증: 로컬 Playwright(실 DB) — SHANG BOWEN 모달이 `337 / 4bed / 06-14~06-20`, `337 / 4bed / 06-21~06-27` 로 **레거시 캡처와 행·값 일치**, 콘솔에러 0.
  · 배포: `vercel deploy --prod` → 라이브(`smeag-bay`) = 로컬 바이트 동일(1,568,149).
  · ⚠ 남은 것: 레거시는 **클릭한 예약의 s_idx** 로 팝업을 열지만, 신전산은 이름칸이 침대 단위 합성문자열이라 학생 s_idx 를 **이름 매칭**으로 정한다 — 원본/연장처럼 같은 이름의 s_idx 가 여러 개면 그중 하나(먼저 매칭된 레코드) 기준으로 표가 그려진다.
  · **후속(같은 날)**: 핸들을 `mousedown/mousemove` → **Pointer Events**(`pointerdown` + `setPointerCapture` + `pointermove/up/cancel`)로 교체 — 마우스뿐 아니라 **터치·펜(태블릿)** 에서도 조절 가능. 핸들에 `touch-action:none` 을 줘서 터치 드래그가 표 가로스크롤로 새지 않게 하고, 포인터 캡처로 커서가 핸들 밖(세로 300px 이탈)으로 나가도 추적 유지. 방막기 모드 ON 상태에서 핸들 드래그 시 **폭만 변경·블록 미생성** 회귀 확인. 모바일 `/m/` 은 카드 리스트(간트표·이름컬럼 없음)라 대상 아님.
  · 검증: 로컬·라이브 Playwright — 마우스 +140px→`--w3 370px`(이탈 추적 OK), 터치 +120px→`350px`(`scrollTop` 0 유지), 좌측 pair 핸들·더블클릭 초기화 정상, 콘솔에러 0. 라이브 = 로컬 바이트 동일(1,571,471).

- **2026-07-30** **실데이터 페이지 서버측 보호 (Edge Middleware 게이트)** `deploy/middleware.js` 신규:
  · 문제: 배포본 `index.html` 에 실 MySQL 데이터(학생 실명·기숙사 배정)가 임베드되는데 로그인 오버레이는 **클라이언트측**이라, 미로그인 상태의 공개 URL(`https://smeag-bay.vercel.app/`)에서 **HTML 소스에 실명이 그대로 내려갔다**(1.5MB, 실명 검색 hit).
  · 조치: Vercel Edge Middleware 로 정적 페이지 자체를 게이트. `/api/auth` 가 발급한 HS256 세션쿠키(`sme_session`)를 **Web Crypto 로 서명·만료 검증**, 실패 시 `302 /login?next=…`. 제외: `/api/*`(각 함수 자체 인증) · `/login` · favicon/robots · `_vercel`. `AUTH_SESSION_SECRET` 미설정이면 로그인 자체가 불가하므로 통과(fail-open, 사이트 잠금 방지).
  · 검증(라이브): 쿠키 없음 `/` → **302 /login?next=%2F** (응답 15바이트, 실명 **0건**) · 위조 쿠키 → 302 · `/m/`(모바일) → 302 · `/login` → 200 · `/api/data` → 401(기존 유지). 서명 호환성은 `auth.js signSession` ↔ `middleware verifySession` 로컬 교차검증(정상/위조/만료/한글 payload) PASS.
  · 되돌리기: `deploy/middleware.js` 삭제 후 재배포. 배포 `smeag-m32t2xpj7-…` → 별칭 `smeag-bay.vercel.app`.

- **2026-07-30** ROOM REPLACEMENT(방변경) 학생정보 표 — **레거시 reserve_move.php 패턴 그대로**(요청: "room replacement pattern view same like legacy"):
  · 기존: 라벨·값 1쌍씩 세로로 쌓인 2칸 표(NAME→KOR→AGE→SEX…) + 코멘트칸은 빈 textarea(rows=2).
  · 변경: 레거시와 같은 **4칸 페어 레이아웃**(한 줄에 라벨·값 두 쌍) — `NAME|KOR` / `AGE|SEX` / `DEPARTURE|FLIGHT` / `COURSE|DORM` / `NATIONALITY|CONDITION`, 그 아래 `STAFF COMMENT` · `AGENTS COMMENT` 는 라벨 + 값 3칸 병합 큰 코멘트칸(rows=5). `table-layout:fixed` 로 값 2칸 폭을 동일하게(레거시 좌우 대칭), 라벨칸 136px(=`AGENTS COMMENT` 한 줄).
  · 제목도 레거시식으로 `※ STUDENT INFORMATION : <s_idx>` (기존 코드의 `stu.__idx` 는 어디서도 세팅되지 않아 항상 안 나오던 죽은 참조였음).
  · **/api/data studentsFull 5칸 추가**(18~22): `18 SID(s_idx)` `19 COURSE_TXT(fee_class2)` `20 DORM_TXT(fee_dorm2)` `21 AGENT_CMT(s_info)` `22 STAFF_CMT(comment)`. COURSE/DORM 은 그동안 파생값(`4주 · 코스 17`, 방번호)을 보여줬는데 레거시는 원문구(`6 weeks-IELTS 6.0`, `6 Weeks- 3 Persons/room-CAPITAL ,`)를 쓰므로 원값 우선 + 기존 파생값 폴백. 코멘트 2칸은 text 라 `left(...,400)` 으로 잘라 페이로드 방어. `comment` 는 PG 키워드라 큰따옴표 인용.
  · 적용 파일: `deploy/api/data.js`, `deploy/index.html`, `docs/design-admin/prototype.html`(동기).
  · 검증(로컬 Playwright + 실 DB): 12,389행 중 s_idx 12,389 · COURSE_TXT 12,164 · DORM_TXT 9,451 · AGENTS 4,904 · STAFF 2,268 유입 확인. 배치도 점유셀 클릭 → 모달 헤더 `※ STUDENT INFORMATION : 79091`, 페어 5행 + 코멘트 2행 렌더, 콘솔에러 0(잔여 404 는 favicon).
  · 배포: `vercel deploy --prod` + `vercel alias set smeag-bay.vercel.app` → 라이브 1,577,855바이트, `rp-info pair`/`th{width:136px}` 확인.
  ⚠ 이 배포는 **15:26 시점 스냅샷**(같은 시각 다른 세션이 index.html·blocks.js 를 계속 편집 중이라 그 이후 변경분은 미포함) · 그 세션의 미완성 `deploy/middleware.js`(전체 페이지 로그인 게이트)는 의도적으로 제외하고 배포함.
  · **후속(같은 날)**: 정책이 화면에서 실제로 검증되도록 DETAIL COST·COMMISSION **라이브 재계산** 구현 — `ETC FEE`/`PRE PAY`/`ETC COMMISSION` 입력에 id 부여 + `input` 이벤트 재계산: `TOTAL = REGIST+TUITION+DORM+ETC FEE−PRE PAY`, `COMMISSION = 규칙합(commBase 기준)+ETC COMMISSION`, `NET = TOTAL−COM` → TOTAL·COMMISSION·FINANCIAL 행·INVOICE 행·PRE PAY 근거표기 동시 갱신. **PRE PAY·ETC FEE 는 COMMISSION 에 절대 반영되지 않음**(입력 바꿔도 COM 불변). 인보이스 발행 금액도 고정 상수 대신 재계산값(`curGrand`) 전달 — 중복차단은 target 기준 멱등키라 금액 변경과 무관.
  · 검증(Playwright + 로컬 하네스 `deploy/api/data.js` 직결, 합성 학생 row 6주/KOR/ESL/CAPITAL): ① PRE PAY 450→1000→0 시 COM 225 불변 ② TOTAL 차이 정확히 1,000 ③ 근거표기 동기화 ④ ETC FEE +500 → TOTAL만 +500·COM 불변 ⑤ ETC COMMISSION 77 → COM 302 ⑥ NET=TOTAL−COM ⑦ INVOICE 행=FINANCIAL 행 — **7/7 PASS, pageerror 0**.
  · 배포: prod 재배포 + `smeag-bay.vercel.app` 별칭 재지정. 라이브는 Edge middleware 로그인 게이트가 걸려 있어 `POST /login`(fss_gn) 세션쿠키로 받아 비교 → **라이브 = 로컬 바이트 동일(1,656,164)**, `smiPrePay/smiEtcCom/commBase/커미션 미반영` 문구 개수 일치.

- **2026-07-30** **전용화면 5종 완성 — 회원관리 · COMMISSION · COURSE LIST · TUITION FEE · ELEC & WATER** (`{k:'spec'}` 표 폴백 → 전용 렌더러):
  · 진행 방식(요청: 병렬·오케스트레이션): 공용 규약(`docs/design-admin/screens-2026-07-30/CONVENTIONS.md`) 배포 → **화면 5개 × [구현 → QA] 2단 파이프라인 = 에이전트 10개 병렬**. 산출물은 리포 밖(스크래치패드)에 먼저 쓰게 해 기존 파일을 건드리지 않았고, 통합은 오케스트레이터가 단독 수행.
  · QA 가 잡은 치명 결함: **`window.REAL`·`window.MENU` 미존재**(`index.html` 은 `let REAL`/`const MENU` = 스크립트 스코프) → commission 화면이 데이터가 와도 영구 '미로딩' 폴백 · **colspan 14 vs 실제 17**(courses 표 어긋남) · **2페이지부터 pill 이 HTML 문자로 노출**(`paintPaged` 가 페이저 클릭마다 재-paint 하는데 1회성 복원이라) · elec 7건.
  · 오케스트레이터 정정: courses QA 가 "`R.*__init` 은 호출되는 곳이 전무 → `renderMain` 에 2줄 추가 필요"라고 지시했으나 **사실이 아님** — `deploy/index.html` 의 `if(typeof R[curKey+'__init']==='function')…` 훅이 이미 자동 호출한다(prototype.html 도 동일). 그대로 넣었으면 `__init` 이 2회 호출됐다.
  · **동시 편집 충돌 처리**: 같은 시각 다른 세션이 `deploy/api/data.js`·`index.html` 을 계속 저장 중이었고, 그 세션이 이미 같은 이름(`loadMembers`/`loadCommission`/`loadCourses`/`loadTuition`/`loadElec`)·같은 조각명으로 **명세화면 표 폴백 라이브 로더**를 넣어둔 상태였다. → 사용자 승인 하에 **병합안 A**: 이 5개는 전용 렌더러(응답 `out.<part>`)가 대체하므로 표 로더 5종과 `TABLE_LOADERS`·`PART_TABLES` 등록을 제거하고, 나머지 7종(points·visits·farmgym·boards·agencyvisit·dayoff)은 그대로 보존. 특히 ELEC 은 **167만 행 중 500행** 표라 화면으로 성립하지 않았다.
  · 통합은 `docs/design-admin/screens-2026-07-30/integrate.py` 로 **원자적 1회 적용** — 파일마다 [읽기 → 메모리 변환 → **sha256 재확인** → 한 번에 쓰기], 읽은 뒤 다른 세션이 저장했으면 아무것도 쓰지 않고 전체 중단(부분 적용 방지) · 마커(`SMEAG-5SCREENS-2026-07-30`)로 멱등.
  · **API**(`deploy/api/data.js`): `loadMembers`(g4_member ⨝ 학생수·커미션건수, PII 컬럼 미조회) · `loadCommission`(uhak_agency_com ⨝ g4_member, com_amt varchar 잡값 3건 방어 + 원문 동봉, **유학원 계정은 자기 계약만** — 타사 %/금액은 영업기밀) · `loadCourses`(course_info ⨝ course_category, 국가별 가격 9종) · `loadTuition`(tution_fee ⨝ course_info, 코스×주차 매트릭스용) · `loadElecMeter`(**방 단위 서버 집계**). elec 전용 쿼리파라미터 `elecFrom`/`elecTo`/`elecRoom` 신설 + 캐시키(version)에 포함.
  · **ELEC 성능**: `legacy.room_elec` 인덱스가 `pkey` 뿐이라 기간 필터가 Parallel Seq Scan(≈222MB read). 전기간(2006~2026) 집계는 **18.5s** 로 `statement_timeout(20s)` 위험 → 서버에서 `MAX_ELEC_SPAN_DAYS=400` 클램프. `max(re_date)` 직접조회 1,082ms → pkey 역순 5,000행 서브쿼리 **179ms**(같은 값). 사용량은 `끝-시작` 이 아니라 **일자별 delta 합**(0~2000 클램프, 계량기 교체·오타 제외), 검침 0 인 행(2026년 약 40%)은 시작·종료검침 산정에서 제외. **인덱스 제안(DDL 미실행)**: `room_elec(re_date)`, `room_elec(i_idx,re_date)` → 1.4s → 수십 ms 예상, +약 50MB.
  · **화면**: members(레벨·구분(ADMIN/AGENCY/STAFF)·상태 필터 + 검색 + 페이지네이션) · commission(유학원별 **현재 계약** 요약표 + 전체 이력표 2단, COMMISSION RULES 화면과 성격 구분 배너) · courses(카테고리 그룹 + 국가별 가격 9열 + 상태 pill) · tuition(**코스×주차 매트릭스** + 원본 목록 토글, 마진 표시) · elec(레거시 3섹션 재현 — 방별 검침표 + 방구분별 정산 롤업 + 검색/기간/캠퍼스 필터, 방 클릭 → 일자별 추이).
  · `_buildCourseCache()` 를 **라이브 코스 마스터(`REAL.courses`) 우선**으로 전환(기존 스냅샷은 폴백) → 수강등록·멀티수강의 코스 숫자코드 노출·`·off` 배지 누락 동시 해소.
  · **검증**(`exploration/live-data/e2e5.mjs` 신설 — 로컬 정적서버 + **실 `/api/data` 핸들러 + 실 Supabase**): 5화면 순회 전부 전용 렌더러로 진입(curKey=members/commission/courses/tuition/elec), 조각 요청이 매핑대로 1건씩만 발사, **폴백 0 · `undefined`/`NaN`/`[object Object]` 0건 · pageerror 0**, 재진입 추가호출 **0**(TTL 캐시). 실측 — members **2,053행 206ms** · commission **4,004행 165ms** · courses **71행 161ms** · tuition **100행(25코스×4주) 182ms** · elec **836방 162ms**(2026-07-01~31, 검침 433방/미검침 403방, 사용량 19,792kWh, 요금 8,038.2, latest 2026-07-13). `prototype.html` 은 라이브 계층이 없어 5화면 모두 안내카드 폴백 + 콘솔에러 0(설계대로).
  · 데이터 관찰: `course_info` 71개가 **전부 g_idx=5(ESL)** — `course_category` 14개 중 1개만 실제 사용 중(화면 칩 `Categories 1/14` 는 버그가 아니라 실측값).
  · 배포: `vercel deploy --prod` → `vercel alias set smeag-bay.vercel.app` 재지정 완료(dpl smeag-bgiqbob4g). ⚠ **라이브 클릭검증 미완** — 같은 날 다른 세션이 켠 Edge middleware 로그인 게이트(`/` → 302 `/login`)로 인해 이 세션에 계정이 없어 화면 순회를 못 했다(`/login` 200 · 무세션 `/api/data` 401 = 게이트 정상). 로컬은 실 DB·실 핸들러로 전 항목 통과.
  · 업무 확인 필요: ① TUITION FEE **5주차 이상 요금 규칙**이 원본에 없음(tution_fee 는 week 1~4) ② ELEC 의 `re_state` 가 전량 빈값이라 레거시 `search_condition2`(STUDYING/GRADUATING) 필터를 이 테이블만으로는 재현 불가 ③ 2026년 검침행 약 40%의 `re_gage=0` 이 미검침인지 실제 0인지.

- **2026-07-30** **라이브 조회 후속 3건 완료 + 자체 QA 결함 수정(인가·무인증쓰기·마스킹·스탬프)**:
  · **① 명세화면 15종 라이브화(11 조각)** — 조사 6갈래 병렬로 테이블·컬럼을 실 DB 로 확정한 뒤 구현. `members`(cms.g4_member 2,053) `points`(g4_point 146,387) `visits`(g4_visit_sum 5,431 — 상세 g4_visit 은 IP·UA 때문에 미사용) `commission`(uhak_agency_com 4,004) `courses`(course_info 71) `tuition`(tution_fee 100) `farmgym`(student_payment⨝student_info 65/47/20) `boards`(g4_write_office_GAC 37·holding 13·share 3) `elec`(room_elec 1,670,841) `agencyvisit`(uhak_day_info 158) `dayoff`(smeag_dayoff+sched_info 115). 조각당 **217~453ms**, 11개 동시 1,214ms/261KB.
  · 조사에서 잡은 함정: `cms."g4_write_office_GAC"` 대문자 인용 필수 · timestamptz 는 **`at time zone 'UTC'`** 로 포맷해야 하루 밀리지 않음 · `course_list` 의 `#`=`i_idx`·`상태`=대문자 Y/N 이어야 코스명 캐시(`_buildCourseCache`)가 안 깨짐 · commission 의 `percent`/`uhak_idx` 는 전 행 빈값이라 `com_amt`+`com_category` 로 분기.
  · **② 모바일 로그인 게이트 복원** — 로컬 폴백 로그인(초기 비번=아이디, localStorage 해시) 제거, `/api/auth` 서버 인증만 허용. 세션 유/무 7항목 E2E PASS.
  · **③ 세션 만료 안내** — 데스크톱 1회성 모달(포커스·Esc·reduced-motion), 모바일 토스트 1회 후 게이트 복귀.
  · **자체 QA 11건 적발 → 수정**(2차 워크플로가 API 529 로 전멸해 직접 수정):
    - **S1(Critical) `/api/blocks` 무인증 쓰기** — 세션 없이 POST 가 통과하고 actor 를 `X-SME-User` 헤더로 위조 가능(외부인이 전 객실 차단 가능)했음. → GET·POST 모두 세션 필수(401), **Lv8+ 만 허용(403)**, actor 는 세션 mb_id 만 사용(헤더 폴백 삭제). 기존 `actorOf` 가 세션 클레임을 `s.id/s.username` 으로 잘못 읽어 실제로는 항상 헤더 경로였던 버그도 함께 수정.
    - **S2(High) 인가 부재** — 레거시 로그인은 회원 전체(2,053, 레벨 무관)를 통과시키는데 `/api/data` 는 레벨을 안 봤음(Lv1 학생·학부모가 회원명부·직원휴무·커미션·전 학생 PII 취득 가능). → `PART_ACCESS` 도입: internal(members·points·visits·boards·dayoff·elec·commission·changelog)=Lv8+, business(students·roomstat·pickup·deposits·farmgym·agencyvisit…)=Lv8+ 또는 **유학원 확정 계정**, master(courses·tuition)=로그인. 거부 조각은 `out.denied` 로 알리고 전부 거부면 403. **유학원 판정 실패 시 deny 기본값**.
    - **S4 자유입력 마스킹** — `MASKFREE()` 신설(이메일·전화패턴·9자리+ 숫자런). 방문요청사항·휴무사유·FARM 코멘트·게시글 제목에 적용, 비밀글은 제목을 `[secret]` 로만 노출(기존 `[secret] 실제제목`).
    - **S5 스탬프 고착** — stamp 가 student_info/room_reserve/change_log/payment 만 봐서 게시판 새 글이 올라와도 ETag 불변 → 304 로 옛 데이터 고착. `PART_STAMP` 로 요청 조각의 PK 최대값을 스탬프에 포함(전 조각 계산 **189ms**). `smeag_dayoff` PK 는 `idx` 가 아니라 `id` 임을 실측으로 정정.
    - **S6 500행 상한 미표시** — `LIVE.truncated` 를 URL 단위로 관리하고 화면 상단 경고칩 + 엑셀 내보내기 토스트에 "최신 500행만" 명시(전용 렌더러 화면에도 renderMain 에서 공통 주입).
    - **S7 조각 매핑 누락** — FARM 리포트(`student_farm2.php`)·VISIT 캘린더(`uhak_agency_schedule_list.php`) 가 매핑에 없어 콜드 진입 시 빈 표였음 → PART_TABLES 보완(E2E 재확인: 20행/50행 표시).
    - **S8 모바일 tables 미병합** — `j.tables` 병합 + URL→조각 매핑(MVPARTS_URL) + truncated 보관 추가.
    - **S9 오류 원문 노출** — 500 응답의 `detail`(스키마 정찰 재료) 제거, 서버 콘솔로만.
    - **S11 `esc` 섀도잉** — 만료 모달의 지역 `esc` 를 `onEscKey` 로 분리(전역 HTML 이스케이퍼 가림 방지).
  · **인가 매트릭스 실측**(주체 5 × 조각 9): 비로그인 전부 401 / Lv1 전부 403(courses 만 허용) / Lv3 유학원 확정 = 학생 1,297건(자기 유학원)·내부조각 403 / Lv3 미확정 전부 403 / Lv9 정상. `/api/blocks` 는 비로그인 401, Lv1·Lv3 는 GET·POST 모두 403, Lv9 만 200.
  · 검증 하네스 추가: `exploration/live-data/authz.mjs`(인가 매트릭스·마스킹·스탬프 확인).
  · **미결/주의**: ⑴ 회원관리 전용 렌더러(다른 세션 작업)가 이메일·전화·로그인IP·메모를 마스킹 없이 2,053행 반환 — Lv8+ 전용이라 외부 노출은 없으나 노출 범위 재검토 필요. ⑵ `loadStudents` 는 여전히 무상한(SLICE_FROM 고정)이라 해가 갈수록 응답이 커짐. ⑶ `student_farm2.php` 의 PAID 는 `deposit_pay` 추정 매핑(레거시 원본 부재) — 실화면 대조 필요. ⑷ 같은 워킹트리를 다른 세션이 동시 편집 중이라(커밋 fc7c38e 에 본 작업분이 함께 포함됨) 배포 전 최종 diff 확인 필요.

- **2026-07-30** **학생정보 모달 문서출력 실동작화 — 레거시 문서 4종 서식 그대로 이식**:
  · **문제**: STUDENT MANAGEMENT INFORMATION 모달의 `ETC DOC · View` 의 `[LOA]` `[RECEIPT]`, INVOICE 행의 `AGENCY` `STUDENT` 가 모두 `<a href="#" onclick="return false">` 죽은 링크였고, `NEW INVOICE PUBLISH` 는 발행만 하고 문서를 내보내지 않았다. 즉 인보이스 발행·ETC DOC·PDF 가 화면에 **기능으로 존재하지 않았음**.
  · **레거시 원본 확보(읽기전용)**: `exploration/tmp_docs_fetch.js` — `/adm/` 경로는 404, **루트 경로**가 실경로였다(`www.smeadmin.com/admission_letter.html?s_no=` · `receipt_fee.html?s_no=` · `invoice_agency2.html?invoice_no=` · `invoice_student2.html?invoice_no=`). 4종 HTML 원문 + `css/style.css`(`.tblue #5569AA` `.t13` `.t15blur #8A91AD`) 확보. 안내문(입금계좌·현지납부비용·환불규정)은 **레거시 원문을 그대로 옮김**(임의 작성 금지).
  · **자산 임베드**: `exploration/tmp_docs_assets.js` — 레터헤드(`loa-logo.png`)·서명(`admis_sign.gif`)·수납도장(`receipt-stamp.png`)·인보이스 배너(`invoice1_top.jpg`/`_top2.jpg`)·섹션타이틀(`tit01~03`)·박스 상하단·불릿·프린트 아이콘 **13종 → base64 data URI(77KB)**. 외부 요청 0(팝업창은 CSP·오프라인에서도 동일하게 렌더).
  · **구현**: `openLegacyDoc()`(690px 고정폭 + 우하단 PRINT OUT) · `docHead()` · `docInfoBox()` · `docLoa()` · `docReceipt()` · `docInvoice(d,kind)`. 모달측은 `smiDocData(invNo)` 하나로 값 조립 → 6개 진입점 배선(`#smiLoa` `#smiRcpt` `#smiInvAg` `#smiInvSt` + INVOICE PUBLISH 행의 `📄 INVOICE (AGENCY)/(STUDENT)` 버튼).
  · **유학원용/학생용 구분(레거시와 동일)**: agency = 배너 `invoice1_top` + `에이전시` 행 + **입금계좌번호 안내** 섹션 + **입학금·커미션 차감 후 합계**. student = 배너 `_top2`, 위 3요소 전부 제외.
  · **레거시 원값 우선**: 수업료 상세=`row[19]`(fee_class2), 기숙사비 상세=`row[20]`(fee_dorm2), `s_no`=`row[18]`(s_idx). 없을 때만 주차·인실로 합성. `납부기간 = 출국일 − 15일`(레거시 샘플 2건에서 역산 확인: 09-06→08-22, 04-25→04-10).
  · **발행 연동**: `publishInvoice()` 가 결과(`invoice_no`)를 **반환**하도록 고쳐 SUBMIT 시 발행 확정분만 유학원용 인보이스를 즉시 출력(중복 발행분은 출력하지 않음 — 멱등 가드 유지).
  · **레거시 대조로 잡은 결함 6건 수정**: ⑴ 번호 연도 하드코딩 `2026` → 등록연도, 미발행은 `(미발행)` ⑵ 수업료 상세 `4 weeks-4 weeks-…` 중복 ⑶ 여권칸 기본값 `0` 이 문서에 `Passport Number: 0` 으로 찍힘 → 공백 ⑷ 유학원 합계가 입학금 미차감(1,833) → 레거시식 차감(1,733) ⑸ 문서폭·정보박스 테두리 gif 우측 흰여백 ⑹ `width:100%` 가 불릿(`acad_dot.gif`)까지 늘려 초록블록화 → 테두리 전용 `.iedge` 로 한정.
  · **의도적 레거시 이탈 1건**: `PAYMENT RECEIVED` 도장을 레거시는 **무조건** 찍는데(미납·총액 0 영수증에도) → **완납(PAID)일 때만** 찍도록 조건화. 미납 학생 영수증에 수납완료 도장이 찍히는 금전사고 방지. 되돌리려면 `d.paid?…` 조건만 제거.
  · **작업 중 사고 1건(복구완료)**: 삽입 스크립트에서 `String.replace(a, b)` 의 `b` 안에 `'$'` 가 있어 **`$'`(match 이후 전체) 치환**이 발동 → 양쪽 파일에 tail 이 2회 중복 삽입됨(+113KB). 3중 tail 동일성 검증 후 정확 복원하고 함수형 `replace(a, () => b)` 로 재적용. 이후 script 블록 파싱 결과가 HEAD 와 동일함을 확인.
  · **검증**: 로컬(스텁서버 8799) + **라이브** 각각 6개 진입점 전부 열림 — 창제목 `ADMISSION LETTER` / `Receipt of Tuition Fee` / `INVOICE (유학원용)` / `INVOICE (학생용)`, 이미지 3·11·15·13 전량 로드, **JS 에러 0**. 도장 조건부 동작 확인(미납 10장 / 완납 11장). 배포: `vercel deploy --prod` → `vercel alias set smeag-bay.vercel.app`.
  · **미결/주의**: ⑴ **통화 단위 불일치** — 레거시 인보이스는 `원`(같은 학생 1,970,000원)인데 신전산 모달 DETAIL COST 는 `$`(1,970). 문서는 모달 값을 그대로 `$` 로 찍으므로 **정책 확정 필요**(1000배 KRW 인지, 실제 USD 인지). ⑵ **NET 정의 2종** — 모달 FINANCIAL 은 `총액−커미션`, 레거시 유학원 인보이스는 `총액−입학금−커미션`. 문서는 레거시를 따랐으므로 모달 표시와 값이 다름 → 어느 쪽을 정본으로 할지 확정 필요. ⑶ 라이브 `/api/data?parts=students` 가 **Lv7 kenneth 에게 403**(다른 세션의 `PART_ACCESS` = internal/business 조각 Lv8+ 규칙). 실데이터 대조는 Lv8+ 계정 또는 유학원 확정 계정으로 재확인 필요.

- **2026-07-30** 행정팀 5건 중 **A3·A4 구현·배포 + 전제 재검증**:
  ① **재이관(D) 이미 완료 실증** — Supabase 읽기전용 접속 대조: uhak_agency_com 4,004 / student_change 26,857 / student_info_invoice 128,580 / student_info 90,524 **전부 원본=적재 100% 일치**, 확장컬럼(com_no·pay_status·exchange_*·center_pay_*·finance_*·s_regdate·s_jumin) 전부 존재 → 논의 중이던 (B)안이 이미 반영. "12,150 부분집합"은 DB가 아니라 앱 API 슬라이스(`data.js` SLICE_FROM='2025-01-01' → 12,389명) 때문이었음.
  ② **anon 키 병목 해소 확인** — 앱이 deploy/api/*.js 에서 pg 직접접속(PG_* env)으로 조회, 쓰기도 app.room_block_set/_release RPC로 실증됨(키 불필요). auth.js 주석에 명시.
  ③ **A3 센터수납 현장결제**: data.js loadStudents 에 8칸 추가(23~30 PAY_STATUS/PAY_CHANNEL/EX_DATE/EX_RATE/CPAY_AMT/CPAY_UNIT/CPAY_DATE/CPAY_MEMO) + 학생상세폼에 `CNETER PAY INFO` 블록(레거시 라벨 그대로). pay_channel=CENTER 일 때만 활성(계좌수금 잠금), **단위별 환산 실의미 반영**(peso=납부액÷환율=그로스 / dollor=달러 그로스, 페소환산은 참고), 화면 TOTAL 은 추정치라 '참고(ref)'로만 병기(경고 아님), MEMO 자동작성(레거시 문장형식·미지원 단위는 생성 차단), CENTER_RECEIPT 인쇄. 실데이터 검증: 12,505₱÷61=$205 → 레거시 메모($205를 페소12,505로)와 정확히 일치.
  ④ **A4 변경환불 체크목록**: API 신규 조각 `chgref`(student_change⨝student_info, 2025+ **2,247건**) + 전용화면 R.chgref(기존 spec 더미표 대체) — 기간·CENTER·유형·RESULT·검색 필터, RESULT 상태배지(pay_result 매핑), 기한초과 빨강+경과일, 체크박스 일괄(엑셀 20컬럼·멱등 인보이스), 읽기전용 상세모달. **확정·삭제는 student_change 쓰기 RPC 미존재로 비활성(툴팁 명시) → A2에서 배선**. 라이브 실측 INTAKE 2,247·PENDING 152·REFUND 554.
  ⑤ 검증·배포: 로컬+라이브 Playwright 콘솔오류 0. ⚠ **smeag-bay.vercel.app 별칭이 구배포를 가리키고 있어 재지정**(프로젝트 프로덕션 URL은 smeag-bay-orpin). 동일 세션에 **다른 작업자가 같은 파일(deploy/index.html) 편집·배포 중**이어서 충돌 회피: LOA/영수증 생성부가 읽는 q('smiPayStat') 문구값을 깨지 않도록 셀렉트 value=레거시 표시문구 유지.
  ⑥ 신규 미결정: **Q-8 약속기한(info_due_date) 실입력 43/26,857·2025+ 0건** → 기한관리 방식 결정 필요(입력 시작 / 접수일+N일 SLA 자동 / 미사용), **Q-9 dollor 건의 달러+페소 분할납부(1,367건)를 구조화 입력할지 MEMO 유지할지**.

- **2026-07-30** 배치도(room_stat3) **룰러·방셀 클릭 → 이름칸 동일이름 강조**:
  · **요청**: 방 셀을 클릭/룰러가 지나갈 때, 그 날짜 점유자와 **같은 이름을 왼쪽 이름칸에서 표시**해달라(어느 학생 행인지 눈으로 못 찾는 문제).
  · **구현(deploy/index.html)**: ⑴ 룰러 `move()` 안에 `hovName(tr,name)` 추가 — `rsOccAt(tr,i)` 로 얻은 그 날짜 점유자와 `data-name` 이 일치하는 `.rs-nameseg` 에만 `.hov` 부여(+행 `.rs-hov-row` 연한 배경). 키(행+이름) 비교로 같은 셀 안에서는 DOM 조작 스킵 → 마우스무브 비용 0에 가깝게 유지. 룰러 OFF·셀 밖으로 나가면 자동 해제. ⑵ 방 셀 클릭 시 `rsHighlight(occ,false)` 호출 — 이름 클릭과 **동일한 강조**(이름칸 `.on` + 그 학생 점유구간 오버레이 `.rs-hl` + 행/방블록 강조)를 방셀 클릭에서도. 스크롤은 이동시키지 않음(`scroll=false`), 빈 날 클릭은 `rsClearHl()`.
  · **CSS 신규 2종**: `.rs-nameseg.hov`(연한 강조 — 클릭 강조 `.on` 과 구분), `tr.rs-hov-row td.c3`.
  · **검증**: Playwright E2E(로컬 정적서버+실 /api/data) — CAPITAL/MALE 배치도에서 점유 셀 좌표 계산 후 hover → `.rs-nameseg.hov=["준블락_single use"]`, 툴팁 `📅 2026-06-16 · 🏠 301-1 · 👤 준블락_single use`, 클릭 → `.on` 1건 + `.rs-hl` 1건, **JS 에러 0**. 배포: `vercel deploy --prod` + `vercel alias set smeag-bay.vercel.app`(별칭 재지정 필수 — 이번에도 필요했음).

- **2026-07-30** 행정팀 **Q-8·Q-9 회신 반영 — 쓰기(저장) 계층 신설 + UI 구현·배포**:
  ① **Q-8 "약속기한 앞으로 입력한다"** → A4 목록 맨 오른쪽 **DUE 입력칸**(변경 즉시 저장) + **선택 일괄 확정**(처리결과 지정 + 완료일=오늘, 이미 종결된 건은 한 번 더 확인받고 force). 기한 경과 시 빨강+경과일 자동 표시(라이브 검증: DUE 2026-07-25 저장 → `+5d`·OVERDUE=1).
  ② **Q-9 "2칸 구조화 + 추가 버튼"** → 센터수납에 **분할납부 입력행**(기본 달러·페소 2칸, `➕ 입력칸 추가`로 동적 생성·상한 20, 행 삭제, 비고). **합계검증**(Σ달러 + Σ페소÷환율 = 납부금액 달러환산, 불일치 시 차액 표시) + **MEMO 자동조합**(레거시 문장형식 "그로스가 $1,880을 달러$1,800과 페소4,880(=$80) 납부($1=61p)") + 저장.
  ③ **DB**: `migration/schema/admin_edits.sql` 신설·적용 — `app.student_change_set`(화이트리스트 4컬럼·날짜형식·RESULT코드 검증·**종결→종결 전이 need_confirm 가드**·멱등·감사·log_change), `app.center_pay_set`(화이트리스트 8컬럼·단위검증·분할내역 전량교체), `app.center_pay_split`(분할 원장, 레거시 스키마 불변), `app.center_pay_split_list`. 저장 시 `app.log_change` 기록 → 기존 역방향 일일동기화가 그대로 집어감.
  ④ **API**: `deploy/api/edit.js` 신설 — 세션 필수·**Lv8+ 쓰기**·멱등키 필수·화이트리스트 1차 검증·need_confirm 중계. pg 직접접속(키 불필요).
  ⑤ **부수 버그 3건 수정**: (a) `change_log.sql` 의 `((changed_at::date))` 인덱스가 IMMUTABLE 아니어서 **여태 적용 자체가 실패**하던 것 → `((changed_at at time zone 'UTC')::date)` 로 수정 후 적용(app.change_log 이제 실존). (b) `/api/data` 캐시 스탬프가 max(PK)만 보므로 **기존 행의 칸만 바뀌는 행정팀 수정을 감지 못해** 저장 후 새로고침 시 옛 값 표시 → 스탬프에 `max(app.write_audit.audit_id)` 추가. (c) 센터수납 저장이 **전 8필드를 통째로 전송**해 손대지 않은 값까지 덮어쓰던 문제 → **변경분만 전송(diff)** 으로 수정. 추가로 게이트가 채널 미지정까지 잠가 신규입력이 불가했던 점 → **ACCOUNT 일 때만 잠금**, 그리고 **저장·행추가 버튼을 게이트에 포함**(빠져 있어 잠긴 화면에서 저장이 나갔음).
  ⑥ ⚠ **검증 중 라이브 데이터 3건 변경 → 원본 덤프(sql/student_info.sql)에서 전 컬럼 대조 복원 완료**(#100108 메모·#100711·#101304, 3건 모두 `원본일치: True` 확인). test 흔적(app.change_log·center_pay_split·write_audit) 정리. **교훈: 라이브 화면 검증은 실행 전 대상 행의 원본값을 확보하고 종료 시 반드시 복원할 것**(전용 테스트 학생 도입 검토).

- **2026-07-30** **메뉴 100% 레거시 정합**(요청: "make new system with same legacy menu"):
  · **근거**: `exploration/discovered_links.json`(레거시 드롭다운 DOM 실측 라벨·순서) + `docs/LEGACY_ALLMENU_2026-07-23.html`(9카테고리·66항목 목차) + 레거시 상단바 캡처.
  · **카테고리 7→9·순서 레거시화**: Setting · Member's · **Board(신설)** · Agency · **Record** · Student's · Dormitory · Financial · Cash Cards (레거시 상단바 순서 그대로). `SIDE_TITLE`·RBAC(DEPTS)·`.cats{flex-wrap}` 동반 수정.
  · **라벨·번호 레거시 원문 채택**: `1.수강등록관리`·`1.1.멀티수강관리`·`1.2 MC Report 1`·`2.변경환불홀딩`·`4.1.Deposit(test)`·`5.1.GYM 리포트`·`1.기숙사현황`·`3.일별 입실&퇴실` 등. **기본 영어 정책은 유지** — `MENU_EN` 에 번호를 포함한 영문 매핑을 추가해 EN 에서도 `1.Course Registration` 처럼 번호가 그대로 보인다(모바일은 항목별 `en` 필드 + `titleFor`).
  · **누락 9개 추가**: 회원메일발송·투표관리·게시판관리·게시판그룹관리(Member's) / AGENCY ADDR·AGENCY OUT(Agency) / DORM SEARCH·Update Rooms(new)(Dormitory) / 세션 삭제·phpMyAdmin(Setting). 전용 렌더러 없는 항목은 기존 `R.spec`(명세·표 폴백)으로 표시.
  · **분리 복원**: 하나로 합쳐 두었던 `STDNT Fullsize/Encanto/Classic/Capital` → 레거시대로 **4개 항목**(각 `student_present2-rey/-sparta/-classic/-capital.php`). 레거시가 드롭다운에 중복 노출하는 게시판(GAC BOARD·Campus Holding Info→Student's, SME_BOARD→Dormitory)도 **중복 그대로** 재현.
  · **신전산 추가분은 남기되 표시**: `ext:1` → 드롭다운에 `＋` 배지(대시보드·권한설정·AGENCY PAGE·COMMISSION RULES·TUITION FEE·DAYOFF/Scheduler·주간 픽업 리스트). 결과: 9카테고리 / 76항목 = 레거시 66 + 드롭다운 중복 3 + 신전산 추가 7.
  · **검증**: 로컬 정적서버 Playwright — 데스크톱 9카테고리 전 항목 **76개 클릭 순회, JS 에러 0**(h1 없는 6건은 에이전시 포털 재현 화면으로 기존과 동일), 한/영 토글 라벨 확인. 모바일(`deploy/m/index.html`) 전체메뉴 시트도 **9그룹·76항목 동일**, 에러 0. 배포: `vercel deploy --prod` + `vercel alias set smeag-bay.vercel.app`. ⚠ 라이브 클릭검증은 이 세션에 로그인 계정이 없어 미실시(Edge 게이트 `/`→302 `/login` 정상 동작 확인).

- **2026-07-31** **수강등록관리 화면 원복(da4217e 이전) + ACTION 열 잘림 수정**:
  · **요청**: "학생수강등록 화면은 이 작업 이전으로 돌려놔"(선택: 어제 커밋 `da4217e` 이전) + "수정·신청 등 학생리스트 오른쪽 아이콘이 안 보인다".
  · **원복 4곳**(deploy/index.html, 같은 커밋의 배치도 열드래그·COMMISSION RULES 문구는 **건드리지 않음**): ⑴ `td.std-name` 링크 스타일(밑줄·포인터·hover) 복구, ⑵ 이름 클릭 → 상세정보(openStudentEdit) 핸들러 복구, ⑶ 표 **PERI = 원래 정수 표기**(`2w` 되돌림)·**COURSE = 원래 코드값**(코스명 매핑 되돌림), ⑷ 엑셀 내보내기도 동일하게 원값(r[10]·r[12]). `periW()`·`courseNameOf()` 함수 자체는 COURSE 필터 등 다른 화면이 쓰므로 존치.
  · **아이콘 안 보이던 원인**: ACTION(수정/변경/연장/상담/약식) 열이 표 오른쪽 끝(표 폭 1,505px)이라 **뷰포트 1,366px 미만에서 잘려** 가로 스크롤을 해야만 보였음(실측: 1100·1280 = 잘림, 1366↑ = 정상). 커밋과 무관한 레이아웃 문제.
  · **수정**: `td.std-act`/`th.th-act` **오른쪽 sticky 고정**(그림자 경계·hover 배경 동기화) → 가로 스크롤 없이 항상 우측에 보이고, 끝까지 스크롤하면 원래 자리에 놓임. 실측 재검증: 1100·1280·1366·1440·1680 **전부 잘림 없음**. (CONSULT LOG/MEDICAL/CONSENT/REPORT 4열은 종전대로 1,680px 미만에서 가로 스크롤 필요 — 별건.)
  · **검증**: 로컬 정적서버+실 `/api/data`(Playwright, 1280×900) — ACTION 5버튼 노출·이름 클릭 시 상세 모달(`modal smi`) 열림·PERI `16`·COURSE `46`(원값) 확인, **JS 에러 0**. 배포: `vercel deploy --prod` + `vercel alias set smeag-bay.vercel.app`.

- **2026-07-31** **"수정·변경·연장·상담·약식 아이콘이 안 보이고 데이터도 다 안 나온다" 원인규명 + 폴백 제거**:
  · **원인**: 화면에 보인 12행은 **실데이터가 아니라 샘플(가상) 폴백**이었다. `paintStd()` 는 `stdFiltered()` 가 null(=`REAL.studentsFull` 없음)이면 `rowsStudents(12)` 로 **가짜 12행**을 그렸고, 이 폴백 행은 컬럼이 10칸뿐이라 ACTION·CONSULT LOG·MEDICAL·CONSENT·REPORT 칸이 **비어 버린다**(스크린샷의 칩 `0 persons`·`Real data(MySQL)` 배지 없음·CLASSIC/ENCANTO 배지가 DEPA/BEGIN 열에 어긋나 찍힌 것이 증거). 즉 아이콘이 사라진 게 아니라 **실데이터가 안 실린 화면**이었다.
  · **실데이터가 안 실리는 경우**: ⑴ 세션 만료(8시간, `/api/data` 401) ⑵ 조각 권한 없음(403 — Lv8 미만·유학원 미확정 계정) ⑶ 조회 실패·타임아웃 ⑷ 아직 로딩 중.
  · **수정**: 학생 목록 화면에서 **샘플 폴백을 완전히 제거**. 대신 상태 패널을 표시 — 🔒 세션없음(다시 로그인 버튼·`/login?next=`) / ⏳ 불러오는 중 / ⚠ 조회 실패(사유 + 다시 시도 → `liveSync({parts:['students'],force:true})`) / 📭 미로드(불러오기). "이 화면은 실데이터 전용이라 샘플 행을 표시하지 않습니다" 문구 병기.
  · **검증**: 스텁 500 응답 — 가짜행 **0개**, `⚠ DB read failed (HTTP 500) · Retry` 패널 노출, JS 에러 0. 실 `/api/data` 정상 경로도 재확인(ACTION 5버튼·이름클릭 상세모달·PERI/COURSE 원값). 배포: `vercel deploy --prod` + `vercel alias set smeag-bay.vercel.app`.
  · ⚠ **남은 확인**: 사용자 계정이 위 ⑴~⑷ 중 무엇이었는지는 화면의 우상단 라이브 배지(`● Live` / `○ 샘플(로그인 필요)` / `▲ DB 오류`)로 즉시 구분 가능 — 이번 배포부터는 표 대신 사유가 뜬다.

- **2026-07-31** **kenneth 403(데이터 안 보임) 원인규명 + 권한 오버라이드 도입(Lv10)**:
  · **원인**: `/api/data?parts=students` → **403 forbidden**. `data.js` 인가규칙은 `STAFF_LEVEL=8` 이상만 업무조각(students·roomstat·pickup·deposits·chgref…) 허용인데, DB 실측 **kenneth = Lv7**(cms.g4_member) 이고 유학원 계정도 아님(`student_info.uhak_id='kenneth'` 0건) → 전면 차단. 레거시 실무자 대부분이 Lv7(24명)이라 kenneth 만의 문제가 아니었다(Lv10 5 · Lv9 1 · Lv8 1 · **Lv7 24** · Lv6 1).
  · **조치(요청: kenneth Lv10)** — 레거시 미러 `cms.g4_member` 는 **손대지 않았다**(원본 불가침 + 다음 동기화 시 원복 + 역방향 동기화 위험). 대신 신전산 소유 테이블 신설: `migration/schema/member_level_override.sql` → `app.member_level_override(mb_id, mb_level, active, memo, updated_by, updated_at)` + `app.member_level_of(mb_id)`. **유효권한 = max(세션레벨, 오버라이드)** 규칙을 `/api/data`·`/api/edit`·`/api/auth`(세션 발급) 세 곳에 배선. 테이블 부재 환경에서도 죽지 않게 try/catch 폴백.
  · **적용**: kenneth → **Lv10**(memo에 사유·일자 기록). g4_member.mb_level 은 7 그대로 확인.
  · **검증**: 실 DB로 핸들러 직접 호출 — `kenneth(Lv7 세션 쿠키 그대로)` → **HTTP 200 · studentsFull 12,389행**(재로그인 불필요, 기존 세션도 즉시 적용), `doris(Lv7·오버라이드 없음)` → **403 denied=students**(무분별 승격 아님 확인). 배포: `vercel deploy --prod` + `vercel alias set smeag-bay.vercel.app`(무세션 `/api/data` 401 정상).
  · **되돌리기**: `delete from app.member_level_override where mb_id='kenneth'` (또는 `active=false`) → 즉시 Lv7 로 복귀.
  · **남은 결정**: 나머지 Lv7 실무자 23명 처리 — ⑴ `STAFF_LEVEL=7` 로 하향 ⑵ 업무조각만 Lv7 허용·내부(members·changelog·commission)는 Lv8 유지 ⑶ 필요한 계정만 오버라이드 추가. 현재는 ⑶ 로 kenneth 만 열려 있음.

- **2026-07-31** **학생 목록 표를 레거시 화면(student.php) 표기로 정합 + BIRTH 유지**:
  · **요청**: "신시스템은 레거시 화면에 맞춰서 보여줘, birth는 포함"(레거시 STUDENT LIST 캡처 제공).
  · **헤더**: `NAME(EN)→NAME` · `STATUS→COND` · `ROOM→DORM` (레거시 라벨), **PICKUP 항상 표시**(레거시와 동일), BIRTH 는 요청대로 AGE 앞에 유지. 최종 = AGENCY·NAT·NAME·KOR·**BIRTH**·AGE·SEX·APPLY·DEPA·BEGIN·PICKUP·END·PERI·COND·COURSE·DORM(+ACTION·문서4).
  · **값 표기 레거시화**: ⑴ 날짜 **연도 4자리 전체**(`2026-07-31`) — 기존 2자리 축약(d8) 대신 `dL()` 신설. ⑵ **PERI = `16w`**(주 단위 표기). ⑶ **COURSE = 코스명**(`ESL 2(CAPITAL)`, 코드값은 title 툴팁). ⑷ **COND = 레거시 축약코드**(`normal→NORM` … `condLegacy()`, 미확인 코드는 앞 4자 규칙). ⑸ **DORM = `ENCANTO3 / E318`** 슬래시 표기(`dormLegacy()`). ⑹ **KOR 은 EN 과 같아도 그대로 표기**(레거시가 중복 표기함 — 기존 `—` 처리 폐지). ⑺ SEX 는 레거시대로 `M/F`. ⑻ BIRTH 전용 컬럼이 생겼으므로 **AGE 칸의 생년월일 겹침 표기 제거**(`manAgeCell(row,hideDob)`).
  · ⚠ **이전 원복과 상충 → 재적용**: 오전에 되돌렸던 `PERI 주단위(2w)`·`COURSE 코스명` 두 가지는 **레거시 화면이 실제로 그렇게 표시**하므로(제공 캡처: `4w`/`6 weeks-Pre-TOEIC`) 이번 요청 기준으로 다시 적용했다. 이름 클릭 → 상세정보는 원복 상태 그대로 유지.
  · **엑셀도 화면과 동일 표기**(BIRTH 컬럼 추가·PERI/COURSE/DORM/COND 레거시식).
  · **검증**: 실 `/api/data`(Playwright 1600×950, kenneth Lv7 세션+오버라이드) — 헤더 21열 순서 일치, 값 `2024-12-26 / 16w / NORM / ESL 2(CAPITAL)`, 12,389건·248페이지, ACTION 5버튼+문서4 노출, **JS 에러 0**. 배포: `vercel deploy --prod` + `vercel alias set smeag-bay.vercel.app`.

- **2026-08-01** **ROOM REPLACEMENT 후보표 → 매칭(MATCHING) 결과표**:
  · **요청**: "CHANGE PERIOD 옆에 MATCHING 버튼 · 방타입/기간/코스 필터로 검색된 것은 카테고리 앞에 매칭색으로, 나머지는 아래로" + "기존 것도 반영하기에 **상단에 매칭버튼**".
  · **문제**: 기존 오른쪽 후보표는 `roomstat` 전 객실을 순서 없이 나열(수백 행)하고 **그 기간에 그 방이 비었는지 판정이 없는데도 모든 행에 MOVE 가 활성** → 겹침 배정 위험.
  · **구현**(`deploy/index.html`): 버튼 **OFF = 레거시 전체 목록 그대로**(기존 동작 보존), **ON = 3등급 매칭**. ⑴ 등급 = 🟢전기간 가능 / 🟡부분 가능(가능 구간 표기) / ⬜불가(접힘 + **MOVE 비활성**) — 2색 대신 3등급으로 둔 이유는 "이 방은 5/2까지만 가능"이 부분이동 판단의 핵심이기 때문. ⑵ 하드필터 = FROM/TO(기본 CHANGE PERIOD, 수정 가능)·SEX(기본 학생 성별, FAMILY 는 양쪽 허용)·CATEGORY·CAPA. ⑶ **코스·국적은 방의 속성이 아니라 재실자의 속성**이라 필터가 아닌 **정렬 가산점**(같은 코스 룸메 우선 / 같은 국적 선호·회피)으로 배선. ⑷ 정렬 = 등급 → 가능일수 → 가산점 → **빈자리 적은 방 먼저**(방 파편화 최소화) → 같은 카테고리 → 방번호. ⑸ 집계바(전기간/부분/불가 건수)·매칭 사유(`빈자리 2/3 · 같은 코스 룸메`) 표기. ⑹ 판정 입력 = `beds[].segs[]` + `blockedRooms()`(무기한) + `BLK.list` 기간블록, **본인 예약 구간은 비우는 자리로 처리**. 서버 왕복·새 테이블 없음.
  · **검증 중 잡은 실제 버그 2건**: ⑴ **날짜 off-by-one** — `new Date(d+'T00:00:00')`(로컬 KST)를 `toISOString()` 하면 하루가 밀려 가능구간이 `05-02`→`05-01` 로 표기됐다 → **UTC 파싱(`T00:00:00Z`·`setUTCDate`)로 수정**. ⑵ **방막기 원장 도착 전 렌더** — `blkLoad()` 완료 전에 그려서 **막아둔 방이 초록(전기간 가능)으로 표시**됐다 → 로드 완료 후 렌더(로딩 중 안내) 로 수정.
  · **검증**: 합성 roomstat 주입 + Playwright 결정론 테스트 8케이스 — 본인자리/전빈방/부분(점유 05-03 → 가능 04-19~05-02)/전침대점유/기간블록(04-25~ → 가능 04-19~04-24)/무기한블록/성별 하드필터/CAPA 필터/코스 가산점 정렬/기간축소/TO<FROM 방어/초기화/OFF 복귀 **전부 기대값 일치, JS 에러 0**. 배포: `vercel deploy --prod` + `vercel alias set smeag-bay.vercel.app`.
  · **실데이터 E2E 완료(2026-08-03)**: 앞서 "로컬 `/api/data?parts=roomstat` 응답이 비었다"고 적은 것은 **오판 — 콜드 커넥션 지연**이었다(웜 상태 roomstat 4.4s·students 1.1s, 콜드 120s+). 실 응답을 캐시해 서빙하고 재검증: **30그룹·418실·학생 12,389** 로드 → 배치도(센터·성별·그룹 3선택 필수) → 재실 방 클릭 → ROOM REPLACEMENT. 대상 `UWANISHI RYO`(CAPITAL1 302, 2026-05-10~07-04, 56일): **전기간 141 · 부분 118 · 불가 27**, 매칭 렌더 **85ms**(418행), 등급 정렬 단조 증가, 불가 27건 전부 **접힘 + MOVE 비활성**, 전기간/부분은 전부 활성, 버튼 OFF 시 **레거시 418행 그대로 복귀**, JS 에러 0.
  · **교차검증**: 화면 결과 286행을 원본 `beds[].segs[]` 로 독립 재계산 → **불일치 0**(단 1건 `CAPITAL1 302` 는 검증 스크립트가 본인 구간을 모달 헤더 문자열(`UWANISHI RYO / NAKASHIO YUTA`, 2인 합성 라벨)로 비교한 탓이며, 원본 확인 결과 침대1 = `si 97169 UWANISHI RYO 05-10~07-04` 로 **앱의 s_idx 기준 본인구간 제외가 정확**했다).
  · ⚠ **라이브(smeag-bay) 클릭검증만 미실시** — Edge 세션 게이트(`/`→302 `/login`)가 정상 동작 중이고 이 세션에 로그인 계정이 없다.
  · **결정(2026-08-01, 확정)**: 국적 정책 = **무관**. 매칭 정렬에 국적을 반영하지 않는다(기본값 `무관` 그대로 유지). 선호/회피 선택지는 담당자가 필요할 때만 쓰는 수동 옵션으로 남겨두고, 어떤 경우에도 자동 적용하지 않는다.

- **2026-08-01** **DORM SEARCH(room_search2.php) 실화면 구현 — 레거시 그대로 + CLASSIC 필터 제외**:
  · **요청**: "legacy 대로 만들어 줘, 근데 **classic 은 필터에서 빼줘**" (기존에는 명세 골격(k:'spec')만 뜨던 화면).
  · **레거시 근거**: 크롤 실측(`exploration/crawl_results.json`, title `USABLE DORMITORY SEARCH!`) — form `lesson_form`(GET): `s_date`·`e_date`(사용기간), `s_period`(주), `r_limit`(1~5 per/room), `s_gender`(M/F), `search_condition`(1=ENCANTO·4=CLASSIC·5=CAPITAL). 결과표 6열 `GROUP · ROOM NUMBER · BED NUMBER · PER/ROOM(인실) · SEX · CENTER`.
  · **구현**(`deploy/index.html`): 메뉴키 `spec`→**`dsearch`** 신설(`LIVE_PARTS.dsearch=['roomstat']`). 폼·결과 컬럼을 레거시 그대로 재현하되 **CENTER 선택지는 ENCANTO/CAPITAL 만**(CLASSIC=레거시 4번 센터 제외, 결과에서도 제외). PERIOD(주) 입력 시 TO 자동계산(`FROM+7w-1`), TO 직접수정 시 주수 역산. 판정은 배치도와 **같은 실데이터**(`REAL.roomstat` 예약 세그먼트) + 방막기 원장(`blockedRooms()` 무기한 + `BLK.list` 기간블록)으로 **선택 기간 전체가 빈 침대만** 출력(레거시 "USABLE"), 서버 왕복·새 API 없음. FAMILY(공용) 그룹은 성별과 무관하게 노출. EXCEL 내보내기·정렬·조회로그(`dorm_search`) 배선. 검색기간이 배치도 데이터창(선택월 ±6개월) 밖이면 그 달로 옮겨 자동 재조회.
  · **검증**(`exploration/live-data/e2e_dsearch.mjs`, 로컬 정적서버+실 `/api/data`, Playwright 1600×950): 폼 6필드·CENTER 옵션 `['','ENCANTO','CAPITAL']`(**CLASSIC 없음**)·헤더 6열 레거시 일치, `2026-08-06 +4주` → 빈 침대 **232 / 방 111**, `ENCANTO+4인실+FEMALE` → 8행(센터·인실 필터 정확), **교차검증 결과행 중 해당 기간 점유 침대 0건**, 기간 역전(TO<FROM) 방어 문구, **JS 에러 0**. 배포: `vercel deploy --prod` + `vercel alias set smeag-bay.vercel.app`(라이브는 Edge 세션 게이트로 무세션 클릭검증 불가 — `/`→302 `/login` 정상).

- **2026-08-03** **회원관리(member_list.php) 레거시 화면 그대로 + ✎ → 회원정보 수정(member_form.php) 프레임**:
  · **요청**: "회원관리 레거시 화면대로 만들어줘" (레거시/신전산 캡처 2장 제공) → 이어서 "**수정 아이콘 필요, 누르면 레거시 프레임처럼 보여야 함**"(레거시 `adm/member_form.php` 캡처 제공).
  · **문제**: 기존 신전산 회원관리는 21열 확장표(KIND·AGENCY·COMM·STUDENTS…)라 레거시와 칸·순서·조작부가 전혀 달랐다.
  · **목록 구현**(`deploy/index.html` `R.members`/`memLegacyInit`): 레거시 칸 순서 그대로 — `☐ · 회원아이디 · 이름 · 별명 · 권한(select) · 포인트 · 최종접속 · 수신 · 공개 · 인증 · 차단(checkbox) · 그룹 · ⊞(✎✉⧉)`. 상단 `처음 (총회원수 : 2,053, 차단 : 125, 탈퇴 : 16)` + 우측 검색(회원아이디/이름/별명/이메일 + SEARCH), 하단 `선택수정·선택삭제` + 레거시식 숫자 페이지(10개 단위 · 다음 · 맨끝) + 삭제 안내 각주. **한 페이지 15행**(레거시와 동일). 최종접속은 레거시 표기 `26-07-13`, 미접속은 `00-00-00`.
  · **읽기 전용 원칙**: 권한 select·차단 checkbox·선택수정/삭제·폼의 확인/삭제는 **전부 disabled**(원본 `cms.g4_member` 불가침 [[feedback_migration_readonly]]). 기존 확장표는 없애지 않고 헤더의 `LEGACY ↔ DETAIL` 토글로 유지.
  · **수정 폼**(`openMemberForm`/`memFormHtml` + `/api/data?member=<id>`): 레거시 `member_form.php` 칸 배치 그대로 2열 — 아이디/패스워드(비노출)·이름/별명·권한/포인트·E-mail/홈페이지·전화/핸드폰·주소/아이콘·생년월일/남녀·메일수신/SMS·정보공개·서명/자기소개·메모·가입일/최근접속·IP·탈퇴일자/접근차단일자·**여분필드 1~10**(각 칸에 실측 의미 라벨: 사업자번호·담당자·계약일·은행·계좌·유선·유학원명·커미션방식·커미션값·유학원코드). 단건 API 는 **Lv8+ 또는 본인**만 허용(그 외 403), `mb_password·mb_jumin·mb_password_q/a·mb_lost_certify` 는 여전히 미노출. 목록 응답은 그대로 두고 상세는 **한 명씩만** 나가도록 분리했다.
  · **API 확장**(`deploy/api/data.js loadMembers`): 레거시 칸에 필요한 `point·mailling·open·certify·intercept·groups(g4_group_member)·leave_date` 추가. 실행검증 **2,053행 · 3.4s**(웜), 차단 125·탈퇴 16 = 레거시 헤더 수치와 일치.
  · ⚠ **부수적으로 발견·수정한 실제 버그**: 메인 스타일시트 723행 `color-mix(in srgb,var(--accent） 6%,…)` 의 **전각 괄호 `）`** 때문에 CSS 파서가 그 지점에서 중단 → **그 뒤 92개 규칙(financial·live-tag·agency-list 등)이 통째로 미적용** 상태였다(CSSOM 534 → 수정 후 626 규칙). 전각괄호를 `)` 로 교정.
  · **검증**(`exploration/live-data/e2e_members_legacy.mjs`, 로컬 정적서버+실 `/api/data`+실 Supabase, Playwright 1600×1000): 헤더 13열 순서 일치, 15행/페이지, 페이저 `1..10 Next Last`(137페이지·2,053건), 2페이지 이동, 검색 `kenneth` 1건, 권한 select·차단 checkbox **disabled 확인**, ✎ → 폼 로드(라벨 36개·입력 전부 readonly·확인/삭제 disabled·이상문자열 0), **JS 에러 0**. 스크린샷 `shots/members_legacy_list.png`·`members_legacy_form.png`.
  · **배포**: `vercel deploy --prod` + `vercel alias set smeag-bay.vercel.app`(dpl_5goTT1uzMrm3oaGWzQAM4QHzSpar). 라이브 클릭검증은 Edge 세션 게이트(`/`→302 `/login`)로 이 세션에서 불가 — 무세션 접근 차단은 정상 동작 확인.
  · **(같은 날 후속) "수정이 안 된다 · 내용을 적을 수 없다" → 입력·저장 가능하게**: 폼 전 칸 입력 + [확 인] 저장, 목록은 권한 select·차단 체크 변경 시 그 행이 자동 선택되고 [선택수정]으로 일괄 저장(행마다 멱등키·순차 전송). 저장 경로는 **레거시 원본이 아니라 신전산 오버레이** — 신규 `migration/schema/member_edits.sql`(`app.member_edits` + RPC `app.member_edit_set`, 화이트리스트 31칸·0/1·YYYY-MM-DD·4000자 검증·멱등키), 권한은 기존 `app.member_level_override` 로 분기, 변경분은 `app.log_change('g4_member',…)` 로 `app.change_log` 에 적재(화이트리스트에 g4_member 추가). 읽기 경로(`loadMembers`·`loadMemberForm`)가 레거시 값 위에 patch 를 덮어 보여주고 수정된 칸은 ● 로 표시. `POST /api/edit {op:'member'}` 는 Lv8+ 필수. 삭제(선택삭제·삭 제)는 계속 비활성 — 신전산은 회원을 지우지 않는다.
  · **쓰기 검증**(`exploration/live-data/e2e_member_edit.mjs`, 실 DB 쓰기 후 원상복구): 저장 성공 → `app.member_edits.patch={mb_nick,mb_memo}` 기록, **원본 `cms.g4_member` 불변 확인**, `change_log` 1건(`target_pk={"mb_id":"test77"}`), 재조회 시 덮인 값 반환(`edited:['memo','nick']`), **같은 멱등키 재요청 → 최초 결과 재생(두 번째 patch 미적용)**, 목록 [선택수정] → `member_level_override=6`·차단일자 기록·원본 레벨 불변, JS 에러 0. 배포 + `vercel alias set smeag-bay.vercel.app`.

- **2026-08-03** **삭제 작업 = 로그인 비밀번호 재확인(전 환경 공통 정책)**:
  · **요청**: "모든 환경에서 삭제 작업시는 로그인 패스워드를 묻도록 한다".
  · **설계**: 화면에서 묻기만 하면 요청 위조로 우회되므로 **서버 게이트**를 정책의 중심에 뒀다. `/api/auth {action:'confirm', password, purpose}` 가 로그인과 **같은 RPC(`app.member_authenticate`, 레이트리밋 15분·10회 포함)** 로 비밀번호를 확인하고, 세션 `mb_id`·목적(`delete`)·만료(**5분**)가 박힌 HMAC 토큰(`typ:'confirm'`)을 발급한다. 삭제 API 가 그 토큰을 다시 검증한다. 세션 JWT 와 같은 시크릿을 쓰되 `typ` 이 달라 **세션으로는 못 쓰고**, 반대로 세션 쿠키만으로는 삭제가 안 된다.
  · **적용 지점**: `/api/blocks {op:'release'}`(방막기 해제 = 원장 삭제) 필수화. `/api/edit` 에는 같은 검증기 + `isDeleteOp()`(op 이 `*_delete` 이거나 `del:true`)를 넣어 앞으로 추가될 삭제 엔드포인트가 자동으로 게이트를 타게 했다. 서버리스 함수끼리 모듈을 공유하지 않아 `verifyConfirm()` 사본을 blocks.js·edit.js 에 둔다(주석 명시).
  · **화면(전 환경)**: 공용 모달 `askDeletePassword(제목, 설명)` → 비밀번호 입력 → `/api/auth confirm` → 토큰. 배선한 곳 = ⑴ **데스크톱**(`deploy/index.html`) 방막기 해제 단일 진입점 `blkApply('release')`(DORM LIST 일괄해제·배치도 드래그 해제·기간블록 막대 클릭 해제 3개 경로가 모두 여기로 모인다) + 예약 쓰기 오케스트레이터 `runWrite(op==='delete')`(토큰을 RPC 페이로드에 실어 서버가 재검증) ⑵ **프로토타입**(`docs/design-admin/prototype.html`) 동일 함수·동일 게이트 이식 ⑶ 모바일(`deploy/m/index.html`)은 삭제 기능이 없어 대상 없음. 취소 시 `{cancelled:true}` 로 조용히 중단(실패 토스트 안 뜨게 호출부 3곳 수정).
  · **검증**(`exploration/live-data/e2e_delete_password.mjs`, 실 핸들러+실 DB): 차단 생성은 재인증 없이 200 · **토큰 없이 해제 403 need_password** · **다른 계정 토큰/목적 다른 토큰/만료 토큰/서명 위조 토큰 전부 403** · 정상 토큰만 200(released 1) · 틀린 비밀번호 confirm → 401 invalid_credentials · 화면에서 해제 클릭 시 비밀번호 모달 표시, **취소하면 삭제요청 0건** · JS 에러 0. 스크린샷 `shots/delete_password_gate.png`.
  · **남은 것**: 맞는 비밀번호로 토큰이 실제 발급되는 경로는 이 세션에 로그인 계정 비번이 없어 자동검증하지 못했다(코드상 로그인과 동일 RPC·동일 분기). 라이브에서 한 번 눌러보면 끝.

- **2026-08-03** **AGENCY LIST(uhak_agency_list.php · CONTRACTED LIST) 레거시 화면 그대로 + ✎ → 유학원 관리 수정 폼**:
  · **요청**: "새로운 시스템에 레거시 시스템처럼 기능이 되도록"(레거시 CONTRACTED LIST · 레거시 유학원 관리 수정 폼 · 신전산 Agency List 캡처 3장 제공).
  · **문제**: 신전산 Agency 화면은 `DICT.uhak` 48건 기준 집계표(#·UHAK ID·AGENCY·STUDENTS·COMMISSION)뿐이라 레거시의 계좌·담당자·연락처·수정 진입(✎)이 전부 없었다.
  · **칸 대응 실측**(라이브 DB 대조 · `cms.g4_member`): 레거시는 유학원 정보를 별도 테이블이 아니라 **회원 테이블 칸**에 넣는다 — `CATE`=`mb_10`이 자기 아이디면 MAIN·아니면 지사, `ID`=`mb_id`, `AGENCY NAME`=`mb_name`, `MAIN ID`=`mb_10`, `e-MAIL`=`mb_email`, `APPLY`=`mb_datetime`, `BANK`=`mb_4`, `ACCOUNT`=`mb_5`, `CONSULTANT`=`mb_2`, `CELL OFFICE`=`mb_hp`/`mb_tel`. 폼 전용: `mb_1` 사업자번호 · `mb_3` 등록일 · `mb_6` 팩스 · `mb_7` 지사 · `mb_8/9` 커미션 · `mb_11` 유학원비중 · `mb_sns` SNS(Line/Skype) · `mb_addr` City.
  · **API**(`deploy/api/data.js`): `parts=agencies` 신설(`loadAgencies`) — 유학원 계정 판정은 회원관리의 `kind='AGENCY'` 와 같은 근거(`mb_10` ∨ 학생 ∨ 커미션 ∨ Lv5, Lv8+ 제외), `app.member_edits` 오버레이 적용, 유학원 계정은 자기 1행만. 정렬은 레거시(MySQL utf8_general_ci)와 같게 `lower(name) collate "C"` — Postgres 기본 콜레이션은 문장부호를 무시해 `"DELGER OD AND" LLC`·`.`로 시작하는 이름의 차례가 레거시와 달라졌던 것을 교정. 실행 **1,926행 · 0.65s**(웜). `loadMemberForm` 에 `mb_sns`·`mb_addr` 추가.
  · **화면**(`deploy/index.html`): `R.agencylist` 를 **레거시 화면(기본) ↔ 집계 통계** 토글로 분리. 레거시 표는 칸·순서·**15행/페이지**·페이저(10개 단위 Next/Last)·상단 `FIRST (유학원 1,926, MAIN 1,744, 지사 182)`·우측 검색(구분 + AGENCY NAME/ID/e-MAIL/CONSULTANT + SEARCH) 그대로. 행 ✎/이름 클릭 → **유학원 관리 수정** 모달(구분·대표유학원·유학원이름·지사·전화/핸폰·팩스·이메일·담당자명·등록일·은행명(datalist)·계좌번호·사업자번호·유학원비중·커미션·홈페이지·SNS·City·우편번호/주소). 구분을 '대표유학원'으로 두면 MAIN ID 는 자기 아이디로 잠긴다.
  · **저장**: 회원수정과 **같은 경로** `POST /api/edit {op:'member'}` → `app.member_edits` 오버레이 + `app.change_log`(원본 `cms.g4_member` 불변 [[feedback_migration_readonly]]). 더블서밋 가드 + 멱등키. `mb_sns`·`mb_addr` 두 칸이 화이트리스트에 없어 막히던 것을 `migration/schema/member_edits_agency_cols.sql`(RPC `app.member_edit_set` 재정의)로 열고 **라이브 DB 적용 완료**. 삭제는 계속 비활성.
  · **검증**(`exploration/live-data/e2e_agency_legacy.mjs`, 로컬 정적서버+실 API+실 Supabase, Playwright 1600×1000): 첫 페이지 15행이 레거시 캡처와 **행·값 일치**(doa/amahn/ames/blueocean/OEA … APPLY·BANK·ACCOUNT·CONSULTANT·CELL OFFICE 동일), 페이저 `1..10 Next Last`(129페이지·1,926건), 2페이지 이동, 검색 `blue ocean` 3건, ✎ 폼 라벨 23개·전 칸 입력가능·이상문자열 0, **저장 → 목록 CONSULTANT 즉시 반영 → 원복**까지 성공, `cms.g4_member` 에 E2E 흔적 **0건**(원본 불변), `change_log` 2건 적재, **JS 에러 0**. 스크린샷 `shots/agency_legacy_list.png`·`agency_legacy_search.png`·`agency_legacy_form.png`.
  · **배포**: `vercel deploy --prod` + `vercel alias set smeag-bay.vercel.app`(dpl 최종 = `smeag-b6iuxpc0u`). 라이브 클릭검증은 Edge 세션 게이트(`/`→302 `/login`, `/login` 200)로 이 세션에서 불가.

- **2026-08-06** **방 이동 관리(Room Move) — 기획서 작성(코딩 미착수)**:
  · **요청**: 「SMEAG 신전산 방 이동 관리 기능 개발 요청」 §1~§21. "우선 기획만 하고 코딩은 하지 마".
  · **산출물**: `docs/기획_방이동관리_2026-08-06.md`.
  · **핵심 분석 3건**: ⑴ `legacy.room_reserve` 가 이미 *침대 × 날짜* 1행 구조라 **미래 배정 전용 테이블이 불필요** — 현재/미래는 기준일(as-of) 파생으로 정의한다. ⑵ 부족한 것은 배정이 아니라 **이동 사건(상태·사유·담당자·예정시각·실제시각)** — `legacy.room_move` 에는 전부 없다. ⑶ **외부 숙소(S hotel·Canberry·Citadines·Amethyst·CAPITAL(O)·ENCANTO(O))는 이미 `room_category` 표시그룹으로 존재** → 새 Accommodation 테이블 없이 그룹 간 이동으로 구현.
  · **설계**: `app.room_assignments`(FUTURE/TEMPORARY/HOTEL/FAMILY 오버레이, `CURRENT` 는 저장 안 함 = 이중 정본 방지) + `app.room_moves`(REVIEW→PLANNED→CONFIRMED→COMPLETED/CANCELLED) + `app.room_ops`(운영정원·단독사용) + `app.cleaning_schedule` + `app.family_groups`. 침대 겹침은 **`btree_gist` EXCLUDE 제약**으로 DB 레벨 차단, 레거시 실적과의 겹침은 RPC 검증으로 이중 방어. 기존 `app.room_blocks` 패턴(멱등키·소프트해제·security definer·RLS 기본거부) 그대로 계승 [[feedback_migration_readonly]] [[project_dedup_requirement]].
  · **선행 과제 발견**: `loadRoomstat()` 이 침대 `r_idx` 를 프론트로 내려주지 않아(현재 `beds[].name` 만) **이동 대상 침대를 식별할 수 없다** → 1차 개발의 0번 작업.
  · **기존 자산 재사용**: `public.dorm_reservations.actual_check_out`(`actual_checkout.sql`) 이 이미 계획/실제 퇴실을 이원화해 둬서 요청서 §20-12 "실제 퇴실일 우선"은 추가 작업 없이 성립.
  · **미결(답변 대기)**: 졸업일·실제퇴실일·도착시각 정형필드 부재(`s_flight` 자유텍스트) 처리방식 · "1st Campus" 그룹 매핑표 · 전환기간 구/신전산 병행 여부(이동완료는 일일 역동기화라 즉시 반영 안 됨) · 최소 청소시간 기본 60분 · 예외승인 권한 레벨 분리 여부.
  · **(같은 날) 5개 미결 중 4개 확정** — ⑴ **정보 미확인 판정용 입력필드를 만든다**: 신규 오버레이 `app.student_stay_facts`(졸업일·실제퇴실일·퇴실시각·도착일시·픽업확정·성별확인·신청룸타입·메모), 읽기 우선순위 `student_stay_facts → dorm_reservations(실적) → legacy.student_info(계획)`, 결측 시 `CONFIRMED` 차단하고 **어느 칸이 비었는지 목록 반환**. 레거시 `student_info` 불변. ⑶ **신전산 단독 운영** — 구전산 방이동 화면 미사용, `app.room_moves` 가 이동의 유일한 정본. 구전산발 변경은 자동반영 없이 §12 정리목록으로만 올린다. ⑷ **최소 청소시간 60분 + 변경 가능** — `app.room_settings` 키-값, 조회는 방→그룹→전역 우선순위(1차는 전역만 UI 노출). ⑸ **예외 승인은 Lv10+ 전용** — 요청서 §3 5단계 상태는 유지하고 승인은 별도 필드(`exception_flags jsonb` · `exception_reason` · `exception_approved_by/at`)로 표현. Lv8 은 예외가 있어도 `PLANNED` 까지만, `CONFIRMED`/`COMPLETED` 는 승인 필수. `/api/moves {op:'approve'|'reject'}` 추가. BLOCK 항목(침대겹침·미퇴실·성별위반·운영잠금·선행미완료)은 Lv10 도 불가.
  · **보류 1건**: "1st Campus" 그룹 매핑표는 담당자가 별도 전달 예정 → `app.accommodation_map(g_idx, campus_label, is_external)` 시드 대기. **1차 개발은 이 표 없이 착수 가능**(캠퍼스/외부 라벨은 §8 외부숙소 전용 뷰 = 2차에서만 필요).

- **2026-08-06** **회의 요구사항서(§1~§30) vs 현 코드베이스 Gap Analysis — 문서 4종 작성(코딩 없음)**:
  · **요청**: 회의 녹취 기반 요구사항서를 신전산에 반영. "우선 Gap Analysis부터, 코드는 수정하지 말고 파일·DB·API·하드코딩 위치를 근거와 함께".
  · **산출물**: `docs/legacy-system-gap-analysis.md` · `docs/new-admin-requirements.md` · `docs/data-migration-plan.md` · `docs/acceptance-test-checklist.md`.
  · **핵심 판정 5건**: ⑴ 조회 계층은 거의 완성인데 **마스터 쓰기 계층이 통째로 없음**(캠퍼스·객실·코스·가격 생성/수정 = §10·§13·§14·§23 전부 미구현). ⑵ **MC Report 2 축이 요구와 다름** — 요구 `코스×날짜(15일)` vs 현재 `캠퍼스×주차구간`(`_courseWeekMatrix` index.html:1481). POPULATION·STDNT STATUS 도 국적×캠퍼스 교차표 하나를 상태집합만 바꿔 3화면으로 쓰고 있어 §11(날짜별·월평균·수용률) 미충족. ⑶ **캠퍼스 문자열이 index.html 59개 라인에 하드코딩**, 게다가 화면별 코드매핑이 상충(`CO_CAMPUS C=CAPITAL·E=CLASSIC`(4784) vs ELEC `C=CLASSIC·E=CAPITAL`(5173)) → campus_id 단일화 없이는 통계 불일치 필연. ⑷ **전기·수도는 레거시 값 재집계까지만** — 단가 마스터·학생별 분담·수도세·직원단가 전무(`loadElecMeter` data.js:1090). ⑸ 인보이스 **중복발행 방지는 이미 4중 충족**이나 **가격 스냅샷 부재**(`app.invoice_issue` 는 amount·detail 만) → §23-4 "가격 변경이 기존 인보이스를 안 바꾼다"를 현 구조로는 보장 못 함.
  · **부수 확인(요구가 이미 충족된 것)**: 멀티 코스 다중선택(검색형 체크박스, 개수제한 없음) · 조회기간 내 객실 전 학생 표시 · 같은날 퇴실+입실 대각선 2이벤트 렌더 · 한국어 이름 우선 · 고정헤더/대량 스크롤 · 삭제 비밀번호 재확인.
  · **오해 정정**: "학생 12,150건만 이관" 은 사실 아님 — DB 는 90,524 전량, 12,389 는 앱 슬라이스(`data.js SLICE_FROM='2025-01-01'`).
  · **미동작 발견(장식 UI)**: 기숙사이동관리 필터 6개(index.html:1729-1738)·일별입퇴실 CAMPUS(1756)·BACK-UP LOG 검색 4개(2029-2035) 가 id/핸들러 없이 렌더만 됨. Admission Date(2041-2052)는 `seed` 난수로 그린 **완전 가짜 데이터**. 멀티수강관리는 studentsFull 1:1 투영이라 멀티코스 학생을 추출하지 않음.
  · **P0 티켓 16개(T1~T16, 약 31일) 분해** — 임계경로는 T1(campus_master)·T2(하드코딩 59곳 치환)·T6(재학생/점유 단일 집계 RPC). 마스터·산출원 먼저, 화면은 그 뒤.
  · **결정 대기 7건**: 인보이스 통화(원/$ 1000배) · NET 정의 2종 · 커미션 산출모델(계약회차 vs 규칙자동) · Lv7 실무자 23명 권한 · MC Report 1 사용여부 · STDNT 4메뉴(레거시 홈 리다이렉트) 사용여부 · 전기 `re_gage=0`(2026년 약 40%) 의미.
  · 코드 변경 0건 · DB 접속 없음(기존 실측치 인용).

- **2026-08-06** **현업 요구사항서(§1~§21) 기획 — `docs/기획_현업요구_2026-08-06.md` (코딩 0건)**:
  · **요청**: 원장·영업·수속 발 요구서 §1~§21(개발원칙·전환일정·학생관리·검색·코스·단기학비·인보이스·커미션·수납·문서·기숙사·객실차단·알림·중복배정·그룹·이력·표시형식·메뉴정리·우선순위·검수·완료기준). "우선 코딩하지말고 기획만".
  · **관계 정리**: 요구서가 2종이 됐다 — A 관리자팀(2026-07-27 → `new-admin-requirements.md` REQ-101~212, 통계축·마스터·전기수도 중심) vs **B 현업(이번, 돈 흐름·객실 자리 중심)**. B에만 있는 신규: 단기 45/65/85 요율 · 추가비용 2종(커미션 적용/제외) · 에이전시별 다건 커미션 · **판매 객실유형 ≠ 실제 객실** · 슬롯 차단으로 가짜 학생 청산 · 수납/완납/환불 필드군 · 관리자 대리등록 · 가족그룹 · 레거시 사이트에서 신전산 진입 · 구·신 병행운영. 티켓은 A+B 합본(B1~B17)으로 재편.
  · **핵심 판정**: ⑴ **돈 계산 엔진이 통째로 없다** — 단기요율 계산 부재, 현재는 `PRE PAY(선불금·커미션제외)` 수동입력으로 금액을 맞추는데 이게 요구서가 "제거하라"고 지목한 그 방식(index.html:6966). ⑵ **추가비용 분류 개념 부재** — `ETC FEE`/`ETC COMMISSION`/`PRE PAY` 3칸이 뒤섞여 커미션 적용/제외를 구분 못 함. ⑶ **상세폼에 객실 배정 버튼이 없다** — DORMITORY CONDITION 은 표시+DELETE 뿐(§11.1). ⑷ **§12 슬롯차단은 이미 절반 이상 구현돼 있다** — `app.room_blocks` + `/api/blocks` 가 방/침대·기간·사유·작업자까지 지원. 남은 건 사유 코드화·통계 제외 보장·이력화면·가짜학생(ROOM 계정) 변환. ⑸ 커미션 정액이 "코스/빌딩 정액"뿐 **"4주당 N원" 주차기준 정액이 없고** 규칙이 localStorage(5505-5514).
  · **설계 신규**: 학비 단일 함수 `/api/fee`(45/65/85 · 입학금 전액 · 4주초과 잠정 "4주블록100%+잔여주 요율") · `app.invoice_line` 5분류 · `app.commission_plan`(에이전시별 N건, rate/fixed_per_4wk, 조건매칭 자동추천) · **`room_assignments` 에 실제축(room_id·bed_no)과 판매축(`sold_room_type`) 병기** → 앵칸토 가상 "Outside 2인실" 불필요 · 중복배정 3중방어(**GiST EXCLUDE 배타제약** + FOR UPDATE 재검증 + 저장직전 새로고침) · `app.student_payment` · `app.v_pending_tasks`.
  · **🔴 원칙 충돌 제기**: §2.3 "구전산 DB에도 동시 저장" 은 [[feedback_migration_readonly]] 정면 위반. 3안(①레거시 동결+**일일 대사 리포트** ②야간 역동기 배치 ③실시간 이중쓰기) 중 **①권장** — 요구의 진짜 목적(롤백·검증)은 대사 리포트로 달성되고 원본은 안전. ③은 2PC 부재로 한쪽만 저장되는 상태·채번 충돌 위험.
  · **🔴 일정 판정**: "수요일(2026-08-12) 적용"은 P0 잔여 ≈38.5일(A와 중복 제거해도 45~50일) 대비 영업일 4일 → 불가. α **부분 컷오버(조회·검색·문서만 8/12 전환, 등록/인보이스/객실은 레거시 유지)** 권장 · β 전면 연기(9월) · γ 축소 전면(수동입력 허용 = §21 완료기준 위반).
  · **신규 결정 대기 6건(D1~D6)**: D1 동시저장 방식 · D2 요율 반올림 단위 · **D3 4주 초과 혼합 계산(6주=100%+65%인지 비례인지 — 정의 공백)** · D4 커미션 정본(계약 `uhak_agency_com` 4,004행 선택식 vs 규칙 자동계산) · D5 판매유형 도입 범위 · D6 통화(원/$). 기존 Gap 미결 7건과 별건.
  · 코드·DB 변경 0건.

- **2026-08-06** **회의 발 Room Management 15항목 → 기존 방이동 기획서에 매핑(§14 추가, 코딩 0건)**:
  · **요청**: 회의 정리본(방 이동 관리~관리자 메모 15항목 + ⭐등급 우선순위). "전략만 보고 아직 코딩하지 말 것".
  · **산출물**: `docs/기획_방이동관리_2026-08-06.md` §14 (매핑표 15행 + 차수 삽입 + 회의 우선순위 대조).
  · **판정**: 15항목 중 **10건은 이미 §1~§13 설계로 성립**(이동 예정 표시·빈 방 4중 합성·충돌 EXCLUDE·일정 연동 `student_stay_facts`·Family Room·룸타입 WARN·청소 60분·호텔↔캠퍼스 그룹이동·일일 이동 보드), **3건 부분 신규**(1.2 이동 가능 시간 제약 `move_window` enum+`move_after_time`, 15 태그형 `student_flags`, 11 색상 토큰 6종), **2건 완전 신규**(3 배정 최적화 / 14 재배치 추천 — 3차, **추천만 하고 자동 실행 안 함**).
  · **파생으로 처리(저장 안 함)**: 1.3 이동 우선순위(🔴🟡🟢) = `다음 입실일시 − 이동가능시각` + BLOCK/WARN 유무, 13 장기/졸업 배지 = `graduation_date`.
  · **회의 등급과의 차이 2건**: ⑴ 색상 체계를 ⭐⭐ → **1차 승격**(색 구분 없이는 1차 배치도가 화면에서 읽히지 않음). ⑵ 자동 배정은 ⭐ 이지만 3차 유지 + **"추천"으로 한정**(오배정 책임을 시스템이 지는 구조 회피).
  · **1차 범위 변경**: `move_window`/`move_after_time` 을 1차로 끌어올림 — 우선순위 표시와 일일 이동 리스트 정렬이 전부 이 필드에 의존.
  · 코드·DB 변경 0건.
  · **(같은 날 착수) 1차 구현 완료 + 라이브 배포**:
  · **DB(app 전용, 레거시 데이터 무수정)** — `migration/schema/room_moves.sql`(`app.room_assignments` 미래배정 오버레이 · `app.room_moves` 이동원장 · `app.room_move_events` 감사 · **btree_gist EXCLUDE 로 침대 기간 겹침 물리 차단**), `room_facts.sql`(`app.student_stay_facts` 졸업일·실제퇴실일·퇴실시각·도착일시·신청룸타입 확정 입력칸 + `app.room_settings` min_cleaning_minutes=60 방>그룹>전역 + **뷰 `app.v_student_stay` = stay_facts > dorm_reservations 실적 > legacy 계획**), `room_validate.sql`(`app.room_move_validate` — 결과를 **blocks / warnings / info_required** 3갈래로 분리 · `app.assignment_terminations` = 원본을 자르지 않는 조기종료 오버레이 · `app.v_bed`·`app.student_current_bed`), `room_move_rpc.sql`(create/confirm/approve/reject/cancel/complete + list/history/timeline + `roomstat_overlay`). **완료 처리는 함수 1개 = 1 트랜잭션**이라 중간 실패 시 전량 롤백된다.
  · **API** — 신규 `deploy/api/moves.js`(`/api/moves`: list·validate·timeline·history·facts·create·confirm·approve·reject·cancel·complete). 조회/등록/확정/취소/완료 **Lv8+**, 예외 승인·반려 **Lv10+**(서버리스와 RPC 양쪽에서 검증). 멱등키로 더블서밋 차단 [[project_dedup_requirement]]. `deploy/api/data.js` `loadRoomstat` 에 오버레이 합성(`moveIn`/`moveOut` + 조기종료 반영해 레거시 구간 끝을 잘라 그림) + **roomstat 스탬프에 이동 원장 최대키·updated_at 추가**(안 넣으면 이동을 등록해도 ETag 가 그대로라 옛 배치도가 '● DB 최신' 배지와 함께 계속 나온다).
  · **화면**(`deploy/index.html`) — ① **ROOM MOVES 보드** 신설(Dormitory 메뉴, `room_move_board`): 기간·상태 필터, 상태별 칩(검토/예정/확정/완료 + ⚠승인대기), 행별 확정·완료·취소·승인·반려. ② **이동 등록 모달**: 학생 검색 → 구역/방/침대 → 실시간 충돌검사(⛔차단 / ⚠경고 / ❓정보확인 3색) → 예외 사유 → 등록. 결측 체류정보를 **모달 안에서 바로 채워** 보낸다(§13 을 등록 흐름에서 끝냄). ③ **배치도**에 `→IN`(미래 배정, 확정=초록·미확정=노랑 점선·재실=파랑)·`↗OUT`(예정 이동, 승인대기는 `!`) 배지 + 범례 3종 + [↔ 이동 등록] 버튼. ④ **학생 상세 모달**에 `※ ROOM MOVES` 이력 표(취소분 포함). ⑤ `.modal-body` 가 기본 2열 그리드라 폼이 반으로 쪼개지던 것을 `.modal.mvm` 로 단일 블록 복원.
  · **버그 1건(구현 중 발견·수정)**: RPC 반환에서 `jsonb_build_object('ok',false,…) || v_val` 순서 때문에 **거부 결과에 `v_val.ok=true` 가 덮어써져 "차단했는데 성공"이 나갔다**(승인 전 확정 시도가 200 으로 회신). 6곳 전부 `v_val || jsonb_build_object(…)` 로 순서를 뒤집어 명시값이 이기게 했다.
  · **검증**(`exploration/live-data/e2e_room_move.mjs`, 실 핸들러 + 실 Supabase + Playwright): **41항목 전부 통과**. §20 시나리오 ①재실중 침대 차단 ③등록해도 현재 방 불변 ④완료 후에만 변경 ⑤취소해도 불변 ⑩중복 이동 경고 ⑪겹침 차단(앱 + **직접 INSERT 도 23P01 로 거부**) ⑫실제 퇴실일 우선 ⑬실패한 완료는 아무것도 안 바꿈, + 성별 차단 · 멱등키 재요청 1건 유지 · **Lv8 승인 403 / Lv11 승인 200** · 선행 이동 미완료 시 완료 차단 · `legacy.room_reserve`·`reserve_info`·`room_list` 무수정 · 배치도 기존 구조(groups/rooms/beds/segs) 유지 · JS 에러 0. 배치도 회귀 `e2e_t10_roomstat.mjs` **10/10**. 스크린샷 `shots/room_moves_board.png`·`room_move_form.png`.
  · **배포**: `vercel deploy --prod` + `vercel alias set smeag-bay.vercel.app`(dpl `smeag-pnln6c5z6`). 라이브 확인 — `/`→302, `/login`→200, `/api/moves` 무세션 → `401 no_session`(신규 함수 배포 확인). 화면 클릭검증은 Edge 세션 게이트로 이 세션에서 불가.
  · **아직 구현하지 않은 것**: ⑴ 2차 범위 전부(운영정원·단독사용 `room_ops`, 청소 일정 `cleaning_schedule` 테이블, 가족실 `family_groups`, 외부숙소 전용 뷰, 이동 순서 UI) ⑵ **이동 완료의 구전산 역방향 동기화** — `app.log_change` 화이트리스트가 `reserve_info` 를 허용하지만 완료는 INSERT 성격이라 target_pk 를 만들 수 없다. 결정 3(신전산 단독)이라 급하지 않으나 별도 설계 필요 ⑶ §14(2차 회의분) 1차 승격 항목 2건 — `room_moves.move_window`/`move_after_time`(요청 1.2)과 배치도 색상 토큰 6종 확정(요청 2·11). ⑷ "1st Campus" 매핑표 미수령 → `accommodation_map` 미생성.
  · **수동 확인 필요**: 라이브에서 Lv10+ 계정으로 승인·반려 1회, 실제 이동 1건 완료 후 배치도에 `↔MOVE` 가 파랑으로 바뀌는지. `*.sql` 이 `.gitignore` 대상이라 신규 스키마 4종은 `git add -f` 로 강제 추가했다.

- **2026-08-06** **BMAD 병렬 오케스트레이션 — Room Management 업무 프로세스·전략 보고서 (에이전트 10, 코딩 0건)**:
  · **요청**: 회의 발 15항목을 "전산에 반영하기 위한 업무 프로세스 및 전략"으로. 코딩 금지, 보고만. 병렬 오케스트레이션 + BMAD 역할 + LangGraph식 그래프.
  · **그래프**: Discover(1) → BMAD 병렬 6(Analyst/PM/Architect/UX/QA/PO·Ops) → Critique 병렬 2(모순·완결성) → Synthesize(1). 총 10 에이전트 · 27분 · 1.13M 토큰 · 오류 0.
  · **산출물**: `docs/기획_방이동관리_업무프로세스_전략_2026-08-06.md` (633줄, 0.한장요약~11.다음단계 + 미해결 D1~D15).
  · **🔴 최대 발견 — "코딩 착수 전" 전제가 깨졌다**: 보고서 작성 중 별도 세션이 `e03a527 방 이동 관리 1차` 를 커밋(`deploy/api/moves.js` 신규 279줄 · `data.js` 오버레이 배선 · `index.html` ROOM MOVES 화면/이동등록 모달 · `room_moves/room_move_rpc/room_validate/room_facts.sql`). **R1 임계경로는 신규 개발이 아니라 결함 수정 + 결정 회신**으로 성격이 바뀜.
  · **실측 확인된 R1 결함 3건**: ⑴ **요구 8 위반** — `room_validate.sql:167 if v_occ.eff_end >= v_start` 이 날짜 단위 비교라 "8/7 오전 퇴실 → 8/7 오후 입실"(회의가 든 바로 그 예시)이 무조건 차단됨. ⑵ **이동 완료 부분커밋** — 기존 구간 종료가 예외 블록 밖에서 확정돼 침대 충돌 시 학생이 옛 방·새 방 어디에도 없는 상태 발생 가능. ⑶ **남녀 혼숙 차단 우회** — `room_validate.sql:53 coalesce(rc.g_type,'C')` 로 성별 결측이 가족실로 해석되고 `:249` 에서 BLOCK → 승인통과 가능 WARN 으로 강등. 임시방 동일 경로. **안전 사안이므로 2차가 아니라 R1**.
  · **판정**: 15건 중 완결 2건 · 사실상 미착수 3건(3 배정최적화 · 10 호텔캠퍼스 · 14 재배치). 요구 10은 라벨 문제가 아니라 **HOTEL 배정 생성 경로 부재**로 ⭐⭐⭐(빈방·충돌) 판정을 오염시켜 R1 승격.
  · **파생 vs 저장 확정**: 우선순위·장기여부·충돌판정·빈방상태·일일리스트·추천결과 = **전부 파생(저장 금지)**. 저장하는 것은 사람의 의도(이동가능시간·예외승인·태그)와 계약값뿐. 방타입 마스터 테이블은 이중 정본이라 영구 불필요.
  · **성패 요인은 알고리즘이 아니라 입력 습관 3개**(이동 가능 시간·청소 상태·이동 등록). 없으면 완전자동 7건이 빈 화면을 그림(레거시 ROOM MOVE LIST 가 현재 그 상태).
  · **권한 서술 정정**: Lv10 승인은 **예외 플래그가 붙은 이동에만** 필요, Lv8 이 등록·확정·완료 전권. "매 건 원장 승인"으로 교육하면 스스로 병목을 만듦. 단 **실무자 Lv8 미확보(Lv7 23명)는 오픈 하드 블로커**.
  · **보고서 §10 자체 정정**: "검증·RPC 1,232줄이 형상관리 밖"은 이미 해소됨 — `.gitignore:4 *.sql` 규칙은 남아 있으나 해당 파일들은 강제 추가되어 `e03a527` 에 커밋됨. **다만 이후 SQL 은 `git add -f` 필요**.
  · **미해결 D1~D15**: D1 같은날 퇴실→입실(권고: 시각 조건부 통과) · D2 청소 4분기 분리 · D3 국적 추천(권고: 수동옵션만) · D4 우선순위 임계값(🔴D0~D+1/🟡D+2~D+3/🟢D+4~) · D5 장기 경계(잔여 8주 추정) · **D6 Lv8 확보(오픈 전 하드 블로커)** · D7 색 팔레트 전환 시점 · D8 이름 없는 예약행 · D9 가족실 인원제한 규칙 미정의 · D10 "가족끼리만" 강도 · D11 HK 직접입력 · D12 메모 열람범위 · D13 룸타입 변경 요금 · D14 관계데이터 수집주체 부재 · D15 캠퍼스 매핑표.
  · 이번 작업의 코드·DB 변경 0건(문서 2개만). 커밋 `e03a527` 은 별도 세션 산출물.

- **2026-08-06** **P0 1차 웨이브 — T10·T12·T8 구현·검증 (파랄렐·오케스트레이션 / BMAD 4단계)**:
  · **방식**: Analyst 5 → Architect 1 → Dev 4 → QA 4 = **에이전트 14개**를 LangGraph식 상태그래프로 병렬 실행. 에이전트는 **리포 쓰기 금지**(스크래치패드에만 산출) → 통합은 오케스트레이터가 앵커 유일성 검증 + sha256 가드로 단독 수행(기존 `integrate.py` 관례). 다른 세션이 같은 파일(방이동 오버레이)을 동시 편집 중이라 이 방식이 필수였다.
  · **T10 배치도** — ⑴ 초기 가로스크롤을 중앙정렬 → **선택월 1일이 좌측 고정열 바로 옆**(`scrollLeft=ms`, sticky 가 INFOW 를 이미 덮으므로 보정 금지). ⑵ `/api/data` roomstat 침대에 **`rid`(legacy room_list.r_idx) 노출** — SELECT 는 이미 조회 중이었고 직렬화에서만 버려지고 있었다(DB 부하 0, gzip +3~5KB). 방이동 개발의 0번 선행과제 해소. ⑶ QA 지적 반영: 필드명 `ri`→`rid`(같은 파일에 ri 가 3가지 의미), 안내문 "중앙 정렬" 문구 정정, 스키마 리비전 토큰 `:sN` 도입(열려 있던 탭이 304 로 옛 스키마 유지하는 것 차단).
  · **T12 BACK-UP LOG** — `loadChangelog` 전면 교체: 검색 10종(기간·학생명·학생ID·방번호·작업자·유형·캠퍼스·쪽·크기) 전부 `$n` 바인딩, **서버 페이징**(300건 상한 폐지), `legacy.room_change_log` + `app.write_audit` + `app.admin_activity_log` **union 통합 조회**, 작업자 목록 실데이터(하드코딩 5명 제거). QA 가 잡은 **치명 1건 = `use` 배열이 비면 `select * from () u` 로 500**(WRITE+학생명 같은 평범한 조합에서 재현) 을 빈결과 반환으로 해소. 그 외 12건(app 분기 total 오류로 뒷페이지 잠김·종료앵커 2회 매치·`esc()` 가 따옴표를 안 막아 속성 XSS → `escA` 신설·10,001+ 표기·무필터 total 누락·PART_STAMP 필수화·reject 시 버튼 영구 비활성·필터 동기화·like `_` 이스케이프) 반영.
  · **T8 미처리 학생 경고 패널** — 수강등록관리 하단 접이식. `loadStudents` 에 판정칸 2개 추가(31 HAS_ROOM = `room_reserve.s_idx` 존재 / 32 HAS_INVOICE = `student_info_invoice` 발행이력). **칸13(s_room)은 90,524행 전량 빈값인 죽은 컬럼**이고 기존 `stuRoom()` 은 이름 문자열 매칭이라 오탐이 구조적 — 그래서 서버 판정으로 갔다. 별도 조각 대신 칸 추가를 택한 이유는 페이로드(+7KB vs +13.5KB)·권한/스코프 상속·TTL 불일치 없음.
  · **검증(Playwright + 실 `/api/data` + 실 Supabase)**: T10 **10/10**, T8+T12 **16/16**. 실측 일치 — 미처리 총 2,985(객실미배정 717·인보이스미발행 2,584·인보이스有객실무 218·N일경과 2,802·항공미등록 302), 2019-03 감사로그 6,909건 조회, AUTH 60건 2쪽 페이징, XSS 페이로드 속성 탈출 0, JS 에러 0. 하네스 `exploration/live-data/e2e_t10_roomstat.mjs`·`e2e_t8_t12.mjs` 신설.
  · **조사에서 뒤집힌 사실(문서 정정 반영)**: 내가 Gap Analysis 에 "화면별 캠퍼스 코드 상충"이라 쓴 것은 절반만 맞았다. DB 실측 결과 `bldg_type` = **C=CLASSIC · E=CAPITAL · S=ENCANTO · F=SPARTA · P=SPARTA PREMIUM**(g_name 분포 + 배방학생 r_campus 일치율 94.6~81.2%)로 **ELEC 화면(5173)이 옳고**, 틀린 것은 `CO_CAMPUS`(4784) 하나다. `course_info.s_campus` 는 **다른 코드공간**이며 C 는 캠퍼스가 아니다(C 코스 수강생이 전 캠퍼스 분산) → 마스터는 단일 코드표가 아니라 **원천별 매핑표**여야 한다.
  · **신규 발견(실사용 버그)**: `student_info.s_campus` 에 **ENCANTO 0건** — 실값은 SPARTA 27,414 + SPARTA PREMIUM 2,218(32.7%). 학생목록 CAMPUS 필터의 ENCANTO 는 항상 0건이고, 상세폼 CAMPUS CHOICE 는 선택지에 SPARTA 가 없어 **저장 시 캠퍼스가 조용히 바뀐다**. 커미션 빌딩정액도 SPARTA 를 몰라 ETC→0.
  · **보류 2건(QA 판정 반영)**: ⑴ **T1 캠퍼스 마스터 DDL = No-Go** — 치명 3건(실운영 **TARLAC/딸락 캠퍼스 마스터 누락** · `campus_set` 정규식이 `public.*` 원천 전면 차단 · `room_reserve`+`student_info_history` 미시드로 **캠퍼스 데이터 81.9%가 UNKNOWN**) + 높음 6건(부분쓰기 잔존·롤백 시그니처 불일치·수용정원/홈페이지노출 누락 등). 수정 후 재추진. ⑵ **T2 하드코딩 치환 배치1 보류** — QA 치명 3건(대표 캠퍼스 선택이 sort_order 최소라 ENCANTO 버킷 대표가 SPARTA 로 잡혀 배치1 부터 화면값이 바뀜 등).
  · 부수: 앞선 문서 4종(gap-analysis·requirements·migration-plan·acceptance-checklist)은 다른 세션 커밋 fd9e9e0 에 함께 포함됨.
  · **배포 이슈(기록)**: 이 라운드의 배포가 4회 실패했다. ⑴~⑶ 은 **내 실수** — 백그라운드 명령이 끝나면 세션 cwd 가 리포 루트로 되돌아가는데 그걸 못 보고 `npx vercel deploy` 를 이어 돌려 **리포 루트 1.8GB**(sql/·Claude.dmg·sql.zip)를 업로드하고 있었다. 오류 문구만 `fetch failed`→`Not authorized`→`File size limit exceeded (100 MB)` 로 바뀌었을 뿐 코드·인증 문제가 아니었다. 그 과정에서 루트에 생긴 `.vercel`·`.env.local`·`.gitignore` 변경은 원복했다. **교훈: vercel 명령은 반드시 `cd <절대경로> && ...` 를 한 명령 안에서 붙여 실행할 것.** ⑷ `deploy/`(3.0MB)에서 올바로 실행한 뒤에도 `fetch failed` 가 남아 디버그 로그로 원인 추적 중. 참고로 `deploy/.vercel` 은 프로젝트 **smeag-bay**(prj_Wxpw9iDs…) 링크이고, 별칭 `smeag-bay.vercel.app` 은 별도 프로젝트 **smeag** 가 보유(alias ls 실측) — 별칭 재지정 시 이 점 확인 필요.
  · 푸시 완료: 커밋 `be15cdc` (main → origin). 라이브 반영은 배포 성공 후.

- **2026-08-10** **레거시 "인보이스 발행" 화면 실측 (탐색만, 코드 변경 0건)**:
  · **결론: 독립된 인보이스 발행 페이지는 없다.** 발행은 학생 상세 팝업 `adm/student_modify.php?mode=modify&modify_no=<student_info>` **하단에 붙은 한 줄**이다 — `INVOICE PUBLISH` 행의 체크박스 `new_invoice=Y` 를 켜고 폼 전체를 `SUBMIT`(→ `student_modify_ok.php`) 하면 `student_info_invoice` 에 **행이 하나 추가**되고 위쪽에 `1th INVOICE`, `2th INVOICE` … 로 누적 표시된다. 추측 URL(`invoice.php`·`student_info_invoice.php` 등 6종)은 전부 **404**.
  · **발행물 8종**: 발행된 행마다 `[AGENCY]`/`[STUDENT]` HTML + 각 PDF 링크. 국문 `invoice_agency2.html?invoice_no=` · `invoice_student2.html?invoice_no=` , 영문 `_for` 변형, 선불 `invoice_student2_for_prepaid.html?invoice_no=&sid=` , PDF 는 `mpdf60/reypdfcreate/invoice_*_pdf.php?s_no=<invoice_no>`. **PDF 의 `s_no` 는 학생번호가 아니라 invoice_no** — 이름이 오해를 부른다. 그룹은 `student_modify_group.php`("Group Invoice (test)").
  · **폼 구분**: `invoice_form` 라디오 general/gac1/gac2 — 실제로는 **gac1·gac2 가 disabled** 라 general 만 발행 가능(2019-04-26 zorro 주석). 학생용은 총액만, 에이전시용은 **커미션·NET 까지** 노출(실측: TOTAL 15,300 / COM 4,830 / NET 10,470).
  · **⚠️ 중복발행 무방비(既知 요구사항과 직결)**: 발행은 append-only 인데 **체크박스를 켠 채 SUBMIT 하면 매번 새 invoice 행이 생긴다**. 더블서밋 가드·멱등키·유니크 제약 **전무** → 신전산 이관 시 1순위 방어 대상.
  · **재현 스크립트**: `exploration/06_invoice_probe.js`(진입점 탐색) · `07_invoice_cell.js` · `08_invoice_html.js`(임의 URL HTML 저장) · `09_modify_probe.js`(modify 1/2/3·group 정체 판별) · `10_invoice_open.js`(발행 화면+발행물 4종 스크린샷). 산출물 `exploration/shots/invopen_*.png`(gitignore).

- **2026-08-18** **출국(Departure) 접수 · Weekly Report 자동화 기획 (기획만, 코드·DB 변경 0건)**:
  · **요청**: `2026.08.03 Weekly Report.xlsx` 같은 리포트를 시스템으로. 6번 창구가 **학생 출발 날짜·시간**을 입력하면 **방 추가요금·해당 방 연장가능 여부** 자동 판정, **센딩 요청 시 센딩비 반영**, **미성년(한국 만18 미만/외국 만17 미만) 빨간 형광 배경**, **졸업식 입력**. 무료체류 규칙 = 금 시작→금 / 토 시작→금 / 일 시작→토, **당일 13:00 체크아웃 기준**.
  · **산출물**: `docs/기획_출국정보_주간리포트_2026-08-18.md` (387줄, 0.결론~10.범위 + 미해결 D1~D8).
  · **엑셀 실측**: 시트 `07.10` — ①Students' status(B6:H10, 기준일 08-08/15/22/29 **전부 토요일** = 입실 기준 주차) ②졸업자 명단 76행(B12:I88, Date 전부 **08-07 금** = 졸업일=금) ③room change 31행(K11:M43) ④extend 5행(B89:I95). 색 규약 실측 — **노랑 `FFFF00` 40셀은 age 칸 전용(현재는 국적 무관 18세 미만 일괄)**, **초록 `92D050` 34셀은 센딩 요청 행 전체**.
  · **🔴 최대 발견 — 필요한 3개가 레거시에 전부 없다**: ⑴ **출발 "시각"** — `student_info.s_departure` 는 **날짜(varchar)뿐**이고 시각은 엑셀 자유텍스트(`8:00am (7d)`/`13:00PM (8D)`/`12:00nn`)로만 존재. ⑵ **생년월일** — `s_age` 는 등록시점 정수라 만나이 계산 불가, `s_jumin` 은 형식 붕괴(`881218-`/`//`/`2`), 실제 DOB 는 `s_info` 자유텍스트에 3종 이상 포맷으로 묻혀 있음. **미성년 빨강 규칙의 하드 블로커** → R0 선행과제로 분리. ⑶ **졸업식** — 테이블·필드 전무.
  · **무료체류 규칙 일반화 가설**: `무료 퇴실일 = max(입실요일 − 1일, 금요일)` 이 주어진 3건(금→금·토→금·일→토)을 모두 만족. 월~목 입실은 요청에 없어 **D-1 회신 전까지 판정 보류(회색 배지)** — 틀린 금액을 자동 청구하지 않기 위함.
  · **새는 돈 확인**: 실측 `WANG ZHENG(327) 23:00pm (7d)` 처럼 **졸업 당일이지만 13시를 넘긴 출발**이 현재 엑셀에서 요금 무표시. 13:00 초과 시 그 날도 1박 계상하도록 규칙화(단, 전액/레이트체크아웃 구분은 D-3).
  · **설계 원칙**: 판정값(추가요금·연장가능·미성년)은 **전부 파생, 저장 금지**. 저장은 사람의 의도(출발일시·센딩요청·졸업식참석)와 **인보이스로 확정된 청구 스냅샷**(`app.departure_charges`, `rule_ver` 동반)뿐. 방이동 기획서의 파생/저장 분리 원칙 그대로.
  · **기존 자산 재사용**: 연장가능 판정 = `legacy.room_reserve` ⊕ `app.room_assignments` ⊕ `app.room_blocks` 3중 검사 + 방이동 충돌검사 **동일 함수 호출**(규칙 이원화 금지). 연장 불가로 방을 옮기면 `app.room_moves` 자동 생성 → **리포트 ③ room change 칸이 자동으로 채워진다**.
  · **중복방지**: 창구 더블서밋이 잦은 화면이라 `UNIQUE(s_idx, ri_idx) WHERE status<>'cancelled'` + `UNIQUE(idem_key)` + 프론트 가드 3중. 추가요금·센딩비는 **자동 청구하지 않고** 창구가 [인보이스 반영]을 눌러야 발행(레거시 인보이스 append-only 중복 무방비 교훈).
  · **권한 블로커 재확인**: 창구 입력은 Lv8 쓰기인데 **실무자 다수가 Lv7** — 방이동 D6 와 같은 하드 블로커.
  · **단계**: R0 생년월일 확보(즉시 착수 가능) → R1 접수화면+판정(D-1 회신 필요) → R2 금액(요율표 D-2/D-4 필요) → R3 리포트/xlsx → R4 졸업식. **R1 은 금액 없이도 무료/유료·연장가능 판정만으로 가치가 있어 요율 확정을 기다리지 않는다.**
  · 코드·DB 변경 0건(문서 1개만). 배포 없음.
  · **푸시·배포(2026-08-18)**: 기획서 + `migration/scripts/legacy_delta_backup.sh` 커밋 `441e478` → `origin/main` 푸시. `exploration/*.html` 덤프는 **실학생 PII(성명·생년월일·성별) 포함**이라 커밋하지 않고 `.gitignore` 에 추가(로컬 전용). 라이브(`smeag-bay`) 프로덕션 재배포 후 검증 — `/login` 200(`SMEAG 관리자 로그인`), `/` 302. 화면 코드 변경은 없으므로 **내용 동일 재배포**.

- **2026-11-10** **로그인 랜딩페이지 제거 (사용자 지시, 2번안 = 로그인 완전 제거·학생 데이터 공개 감수 확인)**:
  · **발단**: `/login` 이 "서버 오류가 발생했습니다" — 원인은 DB. pg pooler 접속 시 `tenant/user postgres.bauhnnpioaephlwurxzg not found` → Supabase 프로젝트 일시정지/삭제 추정(현재 연결된 Supabase 계정 목록에도 없음). 아무 아이디로도 500.
  · **변경**: ①`deploy/middleware.js` 삭제(서버측 세션 게이트) ②`vercel.json` `/login` rewrite(→/api/auth) 제거, `/login`→`/` 307 리다이렉트 ③`index.html` 클라이언트 로그인 오버레이 기본 숨김 + 세션 없을 때 `openNoLogin()` 로 바로 진입, 로그아웃 후 오버레이 재표시 제거, `/api/data` 401 시 "세션 만료/다시 로그인" 모달·토스트 제거(조용히 샘플 표시).
  · **영향**: 임베드된 실학생 데이터(실명·기숙사 배정)가 URL 아는 누구에게나 공개됨. `/api/*` 는 각자 세션 검사가 남아 있어 쓰기·라이브 조회는 계속 401(DB 자체도 다운). `/api/auth` 함수는 남겨둠.
  · **배포·검증**: `vercel deploy --prod` → `vercel alias set … smeag-bay.vercel.app`. 라이브 `/` 200, `/login` 307→`/`, 헤드리스 Chrome 에서 로그인 오버레이·authBox 미표시, 대시보드 바로 표시 확인.
  · **되돌리기**: `git checkout -- deploy/middleware.js deploy/vercel.json deploy/index.html` 후 재배포 + alias set.

- **2026-11-10** **신전산 사용·운용 총서 (나레이션 인포그래픽, 코드·DB 변경 0건)**:
  · **산출물**: `docs/operations-manual.html` → 아티팩트 https://claude.ai/artifact/3gVSinmusRzkANdYKWPRmc (비공개). 14장 — 시작하기 · 화면 구성(상단바 9요소 도해) · 9개 카테고리 지도 · 부서/권한(5부서×9카테고리, Lv8/Lv10) · 주간 리듬(목→수, FROM+6 자동) · 학생 관리 · 배치도 읽기 · 빈 방/방 이동(상태머신·⛔⚠❓) · 입퇴실/픽업/기타 · 재무/인보이스 · 안전장치 3겹 + 500행 칩 · **기숙사 데이터 이전(기존 아티팩트 ChKgHfFzQsfKCnQbQWsS2r 내용 통합)** · 현재 운영 상태(로그인 제거·DB 대기·쓰기 불가·PII 주의) · 단축키/FAQ/용어집.
  · **음성**: Hope · Natural 프리셋(브라우저 TTS, 문장 단위 하이라이트) + ElevenLabs Hope MP3 불러오기(파일명 숫자=장, _ko/_en). 피치(±6반음)·스피드(0.7~1.3×) — MP3는 리샘플(피치)+preservesPitch(스피드)로 **독립 조절**. "ElevenLabs 설정 복사"로 장별 대본 JSON 제공. **(v2) 실제 Hope 음원 내장** — 사용자 제공 API 키로 ElevenLabs REST 직접 호출(키는 파일·저장소에 미저장). voice `OYTbf65OHHFELVut7v2H` = "Hope - natural conversations"(professional, 여/미국식) 확인, eleven_multilingual_v2 · speed 0.95 · stability 0.5/similarity 0.75/style 0.15, 14장×한/영 = MP3 28개(16MB, 약 11,944자 소모, Creator 잔여 약 37k자). 아티팩트 `audio/chNN_{ko|en}.mp3` 로 게시, 재생 시 지연 로드 + 다음 장 프리페치, '브라우저 음성 사용' 체크로 TTS 폴백. 원본 사본 `artifacts/operations-manual-audio/audio/`(미추적, 아티팩트에서 회수).
  · **한영 전환**: 버튼 + 단축키 `한/영`(HangulMode/Lang1)·`L`·`ㅣ`, 선택 기억(om-lang). `Space` 재생, `←/→` 장 이동, `Esc` 정지.
  · 검증: 스크립트 구문 OK, 헤드리스 1280/400px 가로 넘침 0 · 콘솔 오류 0 · L 키 전환 동작.
  · **(v3) 메모·수정요청 입력** — 아티팩트 `db`+`user`(profile·email) 기능. 저장 경로 `notes/<uid>/items/<id>`(필드 kind memo|request · chapter · text · status open|doing|done|hold · author · createdAt · updatedAt). 규칙: `notes` read=view·write=admin, `notes/{self}` write=interact → **본인 글만 수정·삭제, 소유자/편집자만 상태 변경·정리**. 등록자 계정 ID 자동 기록, 화면엔 이름·이메일 표시. 등록 버튼 잠금 + 폼당 고정 문서 ID로 더블서밋 시 1건([[project_dedup_requirement]]). 각 장 제목 옆 ✎ 버튼 → 해당 장 선택. 비로그인·보기전용은 안내문만.
  · **팀 사용 전제**: 아티팩트는 비공개 — Share 에서 **Contributor 이상**으로 공유해야 등록 가능. 2026-11-24 기준 등록 0건.
  · ⚠ 사용자가 ElevenLabs API 키를 대화에 붙여넣음 → **키 교체(rotate) 권고**함.

- **2026-11-24** **운영 매뉴얼 (업무 중심, 나레이션 인포그래픽, 코드·DB 변경 0건)**:
  · **산출물**: `docs/ops-manual.html`(원본 내용 `docs/ops-manual-content.js`) → 아티팩트 https://claude.ai/artifact/RtnjJzA1uwk8fbQn9U9ydc (비공개). 기존 '운용 총서'(시스템 투어)와 별개로 **업무 SOP** 11장 — 시작 전(현재 상태·5원칙) · 운영 리듬(목→수 주간, 마닐라 시간 하루 SOP) · 기숙사 예약(구역→방→침대, 캠퍼스 코드, 방막기) · 방 정리(13:00 퇴실, 청소 60분, 보증금 ₱2,500/300/200, 이동 차단/경고) · 연장·재배정(A~D, 승인 전 불변, 무료체류표) · 수강등록(컬럼·필터·상태 5종) · 교육비(등록비 ₩100,000, 단기 45/65/85/100%, 현지비용, 통화 미정) · 인보이스(2판·회차·중복방지 4겹·커미션) · 변경/환불/홀딩과 안내(환불 공제표, 3가지 동시 처리, 학생·에이전시 안내 체크리스트=권장안) · 출국/졸업/센딩/미성년 · 총정리(체크리스트·권한·미정 목록). 미결정 규칙은 '미정' 배지.
  · **음성**: ElevenLabs MCP로 Hope - natural conversations(`OYTbf65OHHFELVut7v2H`) · eleven_multilingual_v2, 11장×한/영 = MP3 22개(17MB, 장당 40~59초). 한국어 대본의 'Lv' 는 '레벨' 로 읽도록 치환. 크레딧 약 24.4k 소모(기본 2테이크 생성 → 1번 테이크 채택). 원본 `artifacts/ops-manual/audio/`(미추적). 플로우: ElevenLabs flow WfRnOYCoTTbmZpVdZFEl.
  · **한영 전환**: 버튼 + `한/영`·`L`·`ㅣ` 단축키(저장 키 opm-lang). 플레이어 엔진은 총서에서 재사용(메모 기능 제외).
  · 검증: 시스템 Chrome 헤드리스 1280/390px 가로 넘침 0 · 콘솔 오류 0 · L 키 전환 동작 · 11장 렌더.
- **2026-11-24** **기획: 챗봇 콜로 예약·변경·취소 + 학생앱 전체 구현계획 (코드·DB 변경 0건)**:
  · **산출물**: `docs/기획_챗봇예약_학생앱_2026-11-24.md`. 핵심 = 챗봇·학생앱·메신저·음성 콜이 **단일 Edge Function `booking`**(→ 기존 `reservation_preflight`·`reserve_*`·`room_move_*`)만 사용, 쓰기는 **propose → 학생 확인(토큰=멱등키) → confirm** 2단계, LLM 에는 confirm tool 미노출.
  · 신규 설계: `app.booking_requests`(상태머신)·`booking_slots/holds`·`booking_policies`·`student_identities`·`chat_*`·`notify_outbox`. 단계 P0 기반 → P1 학생앱 버튼UI → P2 승인함·알림 → P3 앱내 챗봇 → P4 메신저 → P5 음성(선택), 약 10~13주.
  · 선결 🔴: 학생 로그인 부재(현 `auth` 는 g4_member 직원·유학원 전용) → OTP + 입학 시 초대 QR 안. 결정 필요 5건(1차 예약대상·로그인·정책·채널·PWA/앱스토어).
- **2026-11-27** **오프라인 모드(PWA) — 인터넷이 끊겨도 화면·조회·저장 동작 (DB 변경 0건)**:
  · **신규**: `deploy/sw.js`(서비스워커) · `deploy/offline.js`(등록+좌측하단 상태배지+자동동기화) · `deploy/manifest.webmanifest` · `deploy/icon.svg`. `index.html`·`m/index.html` 에 manifest·스크립트 1줄씩 추가.
  · **동작**: ① 화면 = 네트워크 우선(8초 시간초과)→캐시 ② GET `/api/*` = 네트워크 우선, 200 응답 캐시 → 오프라인 시 마지막 값(`X-SME-Offline`) ③ POST `/api/edit|moves|blocks` 중 **멱등키(idem) 있는 것만** IndexedDB 대기열 → 202 `{ok:true,queued:true}`, 온라인 복귀·1분 주기·Background Sync 로 순서대로 재전송(서버 idem 재생으로 중복 0). 서버 거절(4xx)은 '실패' 목록으로 → 배지 클릭 시 확인. idem 없는 작업(이동 확정/취소 등)·방막기 해제(비번 재확인)·`/api/auth` 는 대기열 금지(503 안내).
  · **인보이스 발행 오프라인 차단**(`publishInvoice` 진입부 `navigator.onLine` 검사) — 번호 중복 위험.
  · 검증: 로컬 스텁서버 Playwright(오프라인 재로드·캐시조회·대기열 저장·복귀 후 1회 전송·배지 소멸, 콘솔 오류 0) + 라이브 smeag-bay(배포 smeag-o2wjukyfz…, alias set) 오프라인 재로드 데스크톱·`/m/` 정상.
  · ⚠ 현재 라이브 `/api/data` 는 401(세션 없음 — 11-10 게이트 제거 이후 기존 상태) → 실데이터는 아직 캐시되지 않음. 로그인/DB 복구되면 자동으로 오프라인 캐시 대상.
  · ⚠ 학생 개인정보가 브라우저 캐시(Cache Storage)에 남음 → 공용 PC 사용 시 로그아웃 때 캐시 삭제 기능 필요(후속).
- **2026-11-30** **ElevenLabs API 키 교체 + 총서 메모 점검 (코드·DB 변경 0건)**:
  · 키 저장 위치는 `~/.zshrc` 81행 `ELEVENLABS_API_KEY` 1곳뿐(레포·아티팩트에는 키 없음) → 새 키로 교체, 구 키 흔적(백업 포함) 삭제. Hope 음성(`OYTbf65OHHFELVut7v2H`) 조회 200 으로 동작 확인. 기존 터미널은 `source ~/.zshrc` 필요. 구 키는 ElevenLabs 대시보드에서 폐기 권장.
  · 운용 총서(https://claude.ai/artifact/3gVSinmusRzkANdYKWPRmc) 메모·수정요청 등록 0건.
- **2026-11-30** **기숙사 배치도: 인실 배지 침대별 표시 + 방번호 세로 가운데 (레거시 room_stat3 형태)**:
  · `deploy/index.html` 배치도 렌더 — 인실(c2) 셀의 rowspan 병합 해제 → 침대 행마다 '3-person' 배지 표시, 방번호(c1)는 rowspan 유지 + `vertical-align:middle`. 엑셀 export는 원래 행별 인실이라 변경 없음.
  · 라이브 배포 + alias 재지정(smeag-bay.vercel.app) 후 Playwright 스크린샷으로 CAPITAL1 확인.
- **2026-12-01** **학생 인보이스: 발행 화면 = PDF 동일 출력 (DB 변경 0건)**:
  · 원인 ① 인쇄 시 브라우저가 배경색·배경이미지를 빼서 캠퍼스 칩(흰 글씨/남색·녹색 배경)·노란 형광·합계행 색·정보박스 배경이 PDF에서 사라짐 ② `@media print{#Content{width:auto}}` 로 690px 폭이 풀려 표 비율이 달라짐 ③ 내역표에 화면 DETAIL COST 의 ETC FEE·PRE PAY 가 없어 행 합(예 2,040) ≠ 합계(1,590).
  · 수정 `deploy/index.html`: `openLegacyDoc`·`openPdf` 에 `print-color-adjust:exact` + `@page A4 10mm`, 인쇄 폭 690px 고정. `docInvoice` 내역표에 ETC FEE(≠0)·PRE PAY(≠0, 음수) 행 추가 — 값은 모달 입력칸 라이브값(`smiDocData` numV). LOA·RECEIPT 문서도 같은 창을 써서 함께 개선.
  · 검증: Playwright 화면 스크린샷 vs `page.pdf()` 비교(칩·형광·합계행·폭 일치, 100+1,140+800−450=1,590) → 라이브 smeag-bay 배포(smeag-2saqxey6n…, alias set) 후 재확인.
- **2026-12-02** **로그아웃 시 오프라인 캐시(개인정보) 삭제 — 11-30 오프라인 모드 후속 ⚠ 해소**:
  · `sw.js` 메시지 `wipe`: 조회 캐시 `sme-data-*` 삭제, `queue:true`면 IndexedDB 대기열·실패함도 비움. 화면 셸 캐시는 공개 정적이라 유지(오프라인 열기용).
  · `offline.js` `SME_OFFLINE.beforeLogout()`: 온라인이면 대기열 먼저 전송(세션 살아있을 때) → 남은 미전송/실패 건 있으면 '삭제되어 서버 미반영' 확인창 → 취소 시 로그아웃 중단. 서비스워커 무응답 시 페이지에서 직접 Cache Storage 삭제.
  · 로그아웃 버튼(데스크톱 `#adminAuthLogout`, 모바일 `#mvLogoutBtn`)이 위 처리 후 서버 로그아웃. 세션 만료(401) 시엔 조회 캐시만 삭제(대기열은 재로그인 후 전송).
  · `api/auth.js` logout 응답에 `Clear-Site-Data: "cache"`(HTTP 캐시). "storage"는 언어·열폭 설정·SW까지 지우므로 미사용. localStorage 감사로그(smeag_admin_log)는 그대로.
  · 라이브 배포+alias 후 Playwright(오프라인 상태로 가짜 캐시1·대기열1 주입) 데스크톱·모바일 모두: 확인창 1회 → 조회캐시 0·대기열 0·실패 0·셸 유지. curl로 logout 헤더 확인.

- **2026-12-02** **운영 매뉴얼 v2 — 레거시 대비 변화 반영 (코드·DB 변경 0건)**:
  · **요청**: "뭐가 기존과 확 달라지는지를 반영해줘".
  · **신설 2장 "무엇이 확 달라지나: 레거시 → 신전산"**: 14개 영역 비교표(기존 / 신전산 / 상태). **구현됨 8** = 원본 읽기전용+app.* 오버레이·변경로그, 방 이동 상태머신(완료에서만 변경·충돌검사), 방막기(가짜 ROOM 학생 대체·해제 비번), 인보이스 4겹 중복방지, 삭제 시 비밀번호 재확인(5분 토큰), 권한(Lv7 57화면 → 쓰기 Lv8+·승인 Lv10·부서 메뉴), BACK-UP LOG 통합, 주간 FROM+6. **계획 6** = 연장 승인흐름, 출국 시각·센딩·추가숙박 판정, 미성년 자동 빨강, 단기 비율 자동계산, 변경·환불 폼, 하우스키핑. + "바꿔야 할 습관 5가지" · "그대로인 것" 목록.
  · **각 장 하단 '기존 → 신전산' 박스**(구현됨/계획 배지) 9개 장에 추가.
  · **음성**: 2장 한/영 Hope MP3 신규(72초/64초) — ElevenLabs 계정이 Starter로 바뀌어 이전 flow 접근 불가 → 새 flow TJxecwtSDG6z1ouRG9iL. 기존 ch02~11 파일은 ch03~12 로 재번호. 총 24개 19MB.
  · 아티팩트 같은 URL 재게시(Version 2). 검증: 헤드리스 1280/390px 넘침 0·콘솔 오류 0·12장·비교박스 9·표 14행·L 전환.

- 2026-12-02 모바일(/m/) 로그인 게이트 제거 — 세션 없으면 샘플 데이터로 바로 진입(데스크톱은 11-10 제거 완료). 커밋 cbe594c, 라이브 smeag-bay 배포·별칭·Playwright 확인. push는 권한(403)으로 실패.

## 2026-12-05 로그인 게이트 복구 대비 — 임시비밀번호 발급 목록 준비
- 학생 등록 불가 원인 진단: ①「신규 등록 신청」버튼은 데모 스텁(guard() 토스트만) ②/api/edit 에 학생 생성 op 없음 ③게이트 제거 후 /api/data·/api/edit 가 401 no_session.
- Supabase `bauhnnpioaephlwurxzg` 여전히 tenant not found(현 Supabase 계정 목록에도 없음) → DB 반영 보류.
- Lv7~10 스태프·관리자 31계정 임시비밀번호 생성: `credentials/`(git 제외, 평문 CSV + app.admin_users bcrypt upsert SQL, must_change=true). 유학원 1,870계정은 레거시 비밀번호 그대로 사용.
- 같은 날: 푸시 403 원인 = jitnet-gif 의 저장소 초대 미수락 → 수락 후 push 성공(075e1ce..8dfbb41). 라이브 smeag-bay 4파일 해시 로컬과 일치(재배포 불필요).
- 같은 날 추가: 사용자 지시로 공용 4자리 계정 4개 준비(master Lv10 / admin1 Lv9 / subadmin Lv8 / manager Lv7, must_change=false). SQL·목록은 `credentials/`(git 제외). DB 복구 후 적용 대기.

## 2026-12-05 학생 신규 등록 기능
- 수강등록관리 「🧾 신규 등록 신청」: 데모 스텁(guard 토스트) → 실제 입력 모달(openStudentNew). 레거시 student_modify.php 의 학생·과정·기숙사 칸(유학원·담당자/영문·현지 이름·성별·국적·나이·생년월일·연락처·주소/캠퍼스·코스·주수·시작/종료(시작+주수 자동)·출발·항공·인실/PRE PAY·납부방법·학생정보·코멘트). 요금/인보이스 칸은 제외.
- 저장: POST /api/edit {op:'student'} → app.student_create(migration/schema/student_create.sql). 멱등키(폼당 1개)·버튼 잠금·중복의심(영문이름+시작일)→확인 후 force·필수/날짜 검증(클라·API·DB 3중).
- s_idx 는 신전산 전용 대역 900,000,001~ (구전산 AUTO_INCREMENT 와 충돌 방지), app.student_created 에 발급 이력. change_log op='insert' 기록하되 export_daily_changes.py 는 update 만 내보내도록 필터 추가 → 구전산 MySQL 불변.
- 저장 실패(로그인 세션 없음 401·네트워크) 시 입력값을 브라우저(localStorage smeag-stunew-draft)에 보관, 다음에 열면 복원.
- 검증: Playwright(Chrome) — 필수값 안내·종료일 자동·중복확인→force(같은 멱등키 재사용)·성공 시 닫힘·401 시 보관/복원·390px 넘침 0·콘솔 오류 0. **DB 미적용**: Supabase 접속불가로 student_create.sql 미실행 + 로그인 게이트 없음 → 라이브에서는 아직 저장 불가(입력값 보관까지만 동작).

## 2026-12-05 DB 복구 → 학생 등록·공용 4자리 계정·로그인 게이트 라이브
- Supabase `bauhnnpioaephlwurxzg` = Pro 조직 smeag-new-admin 의 "jitnet-gif's Project"(일시정지 상태였음). 사용자가 Restore → 접속 복구(학생 90,524 · student_info max s_idx 101304). .env·Vercel env 변경 없음.
- 적용: `migration/schema/student_create.sql`, `credentials/` 의 공용 4자리 계정 SQL(Lv10/9/8/7 4계정, 비밀번호는 credentials/ 에만). 4계정 모두 app.member_authenticate 통과.
- DB 롤백 트랜잭션 테스트: 등록·멱등 재생·중복확인·force·change_log op=insert 정상. 시퀀스는 900000001 로 되돌림.
- 로그인 게이트 복구: 데스크톱 index.html(세션 없으면/로그아웃 시 로그인 오버레이, 401 시 window.adminShowLogin 으로 재표시), 모바일 /m/ 은 cbe594c 역적용(mvGate).
- 라이브 배포+alias, 해시 일치. Playwright 라이브: Lv10 공용계정 로그인 → 실데이터 조회 → 신규 등록 #900000001 성공 · 콘솔 오류 0 / 모바일 Lv7 공용계정 로그인 성공. 테스트 학생은 Supabase에서 삭제(student_info·student_created·change_log·write_audit)하고 시퀀스 원복 — 구전산 MySQL 무관.
- 참고: 첫 요청은 서버리스 콜드스타트로 로그인 응답이 3초 이상 걸릴 수 있음.
- 같은 날: 학생 신규 등록 인포그래픽 `deploy/student-register-infographic.html` — room-move-infographic 과 같은 디자인, 기본 영어 + EN/한 토글(smeag-lang). 8개 섹션(원칙·흐름·화면·검증 10가지·메모·레거시 대비·산출물·남은 결정). 1366/390px 넘침 0·오류 0. 라이브 https://smeag-bay.vercel.app/student-register-infographic (해시 일치).

## 2026-12-05 레거시 → 신전산 "바뀐 것만" 이관 도구 (접속정보 대기)
- 요청: "레거시에서 신전산으로 데이타 이전 해줘 바뀐것 만". 사용자 결정: 출처 = 레거시 MySQL 직접 접속(정보 제공 예정), 충돌 = **레거시로 덮어쓰기**.
- 신설 `migration/legacy_delta_sync.py` (기본 dry-run, `--apply` 시 반영, `--apply-deletes` 선택).
  · 레거시는 읽기 전용(세션 READ ONLY + SELECT/SHOW 화이트리스트), Threads_running>10 이면 중단, PK 키셋 청크 5천 건 + sleep.
  · A군(중소형, 7/13 덤프 기준 3자 비교): 레거시에서 바뀐/새 행만 upsert. 레거시 그대로인데 신전산에서만 고친 행은 보존. 레거시 삭제는 보고만. 신전산 전용 행(900,000,001~) 무관.
  · B군(대형 로그 10개): Supabase max(PK) 워터마크 이후 + room_elec/room_move/room_reserve 는 7/13 이후 갱신분 upsert.
  · 충돌(덮어쓴 행에 미역반영 app.change_log): 해당 로그를 synced_at=now(), sync_note='superseded_by_legacy_delta' 로 닫아 역동기화가 레거시 값을 되덮지 않게 함.
  · 보고서 `migration/reports/legacy_delta_{dry-run|apply}_*.json`.
- 검증(레거시 대신 7/13 덤프를 돌려주는 가짜 레거시, Supabase 쓰기 없음): 무변경 7개 테이블 0건 · student_info 변경1+신규1 정확 검출 · 신전산 단독 수정 1건 보존 분류 · 대형 워터마크 0건 · apply 경로(PK/무PK) 롤백 트랜잭션에서 정상.
- 대기: `.env` 에 MYSQL_HOST/PORT/USER/PASS(/DB) — 받으면 dry-run → 보고 → --apply.

## 2026-12-05 STUDENT LIST 에도 「🧾 신규 등록 신청」 버튼
- 요청: "student list에 학생 신규 등록이 있어야 한다". `R.stdlist` 에 수강등록관리와 같은 `extraBtn`(data-stunew) 추가 → 같은 openStudentNew 모달·/api/edit op:'student' 경로 재사용(멱등키·더블서밋 가드 동일).
- 라이브 배포 + alias set, 라이브 index.html 해시 = 로컬. Playwright(라이브): STUDENT LIST 화면에 버튼 렌더·모달 열림 · 오류 0.

## 2026-12-05 모바일(/m/)에도 학생 신규 등록
- 학생 화면(수강등록관리·STUDENT LIST 공용 M_students) 상단에 「🧾 신규 등록 신청 / New registration」 버튼 → 하단 시트 폼 `mvOpenStudentNew()`.
- 데스크톱과 같은 저장 경로(POST /api/edit op:'student' → app.student_create, 서버 Lv8+), 같은 멱등키·잠금·중복의심 확인(force)·필수/날짜 검증·시작일+주수→종료일 자동·실패 시 입력값 보관(같은 localStorage 키).
- 배포+alias, 라이브 /m/ 해시 일치. 로컬 Playwright(390px): 필수칸 검증·종료일 자동 확인 / 라이브(읽기 전용): 시트 열림·23칸·오류 0. 로그인 상태 실저장은 미검증(공용계정 접근 불가).

## 2026-12-06 변경·환불 신청서(A2) — 기존 등록 교육비·로컬비용·비자비용 기준 계산
- 요청: "환불신청 및 코스변경시 기존 등록된 교육비 및 로컬비용과 비자비용으로 반영해서 환불 및 코스 변경해야 한다."
- 기준선 `GET /api/edit?op=feebase&sidx=N`(Lv8+) — 서버가 조립, 줄마다 출처 표시:
  · 교육비(주통화 $/원, 입학금 100 vs 100,000 으로 판정): student_info.fee_regist1·fee_class1·fee_dorm1·fee_special1(할인,−)·fee_etc1·fee_prepay1(−). 학생칸이 비면 최신 student_info_invoice.
  · 로컬비용: fee_gac_local(인보이스 "LOCAL COSTS") + 지난 변경환불 접수 ETC 항목(info_etc_title/price 개행목록, 페소) + student_payment 현지납부칸(페소).
  · 비자비용: 같은 출처 중 SSP·VISA·I-CARD·ACR·CRTV·연장. 기록이 없어도 입력용 빈 줄 표시.
  · 실측: 2026년 학생 중 student_payment.pay_visa 기록 0건, fee_gac_local 306/6,034 → 대부분 비자·로컬은 직원 입력 필요.
- 화면: 변경·환불·홀딩 접수 헤더 「➕ 변경/환불 신청」(학생 선택) · 학생 상세 STUDENT CONDITION 줄 「↩ 환불 신청서」「↔ 코스변경 신청서」 · 접수 상세(View)에 계산 스냅샷 표시.
  · 환불 = 기존 − 공제. 제안값: 출국 전 = 레거시 환불규정 1·2항(입학금 공제, 14~4일 전 기숙사 2주, 3~0일 전 수업료 1주+기숙사 4주, 로컬·비자 0) / 출국 후 = 사용 주수 비례 + 로컬·비자 전액 공제.
  · 코스변경 = 신규 − 기존. 제안값: 수업료·기숙사·할인 = 기존÷기존주수×새주수, 입학금·로컬·비자 이월. 항목 추가(예: 비자연장 ₱5,130) 가능.
  · 통화별 합계(섞어 더하지 않음), 환율 입력 시 $ 합산 참고값. 직원이 고친 칸은 자동제안 중단.
- 저장 `POST /api/edit {op:'chgref_new'}` → `app.student_change_create`(migration/schema/change_refund.sql): legacy.student_change(Supabase 사본) 900,000,001~ 대역 + `app.student_change_fees` 줄별 스냅샷. 결과는 RPC 가 재계산, 멱등키, 같은 학생·같은 유형 미종결 건 있으면 need_confirm. change_log insert 기록(역방향 동기화는 UPDATE 전용 → 구전산 MySQL 에는 안 들어감).
- 검증: RPC 롤백 트랜잭션 테스트(환불·변경·재생·중복확인) · 라이브 Playwright: 기준선 3명, 환불(출국후 2/4주 → ₩1,045,000, 출국 10일 전 → ₩1,495,000)·변경(6주 → +₩1,045,000, 비자연장 +₱5,130) 계산, 학생 상세 버튼, 학생 선택→신청서, 실저장 1건 → 목록 반영·상세 스냅샷 확인 → 테스트 행 삭제. 페이지 오류 0.
- 남은 것: 출국 후 환불규정(홈페이지 규정) 확정 시 제안 규칙 교체 · 신청서 인쇄/PDF(A2-7) · 확정 시 학생 상태·기숙사 연동(A2-8) · 모바일 미적용 · 학생 상세 DETAIL COST 는 아직 고정 단가(285/295/450) 표시 → 실 등록금액으로 교체 필요.

## 2026-12-06 배치도 방배정·방변경 → 실데이터(Supabase) 저장 (시뮬레이션 폐지)
- 증상: "방이동·방배정이 안 된다". 원인 2가지.
  1. 배치도 셀 작업(방배정·입실·예약·퇴실·홀딩·빈방)과 ROOM REPLACEMENT 의 MOVE 버튼이 `DBCFG={url:''}` 때문에 전부 **로컬 시뮬레이션**이었다 — "처리 완료 · 시뮬" 토스트만 뜨고 DB 에는 0건(room_moves·room_assignments·room_blocks 모두 0).
  2. 이동 등록 폼은 침대 기본값이 항상 Bed 1 → 사람이 있는 침대가 골라져 OCCUPANT_NOT_LEFT 로 막힘(예: CAPITAL1 302→309 는 Bed 1·2 재실, Bed 3 만 빈 침대).
- 변경(deploy/index.html):
  · `rsRealAction()` — 방배정·입실·방변경 = `/api/moves` 등록 → 확정 → (이동일 ≤ 오늘이면) 완료까지 한 번에, 예약 = 등록만. 퇴실·홀딩·빈방은 서버 쓰기 경로가 없어 "미연동" 안내만(저장된 척 안 함).
  · `dbCall` 시뮬 경로 제거 → NOT_CONNECTED 오류 반환. `runWrite` 호출처 0.
  · 이동 폼: prefill(학생·구역·방·침대·날짜) 실제 적용, 침대 목록에 이동일 기준 점유자 표시(⛔/✅)·빈 침대 자동 선택, 신청 룸타입 비면 대상 방 인실로 제안, 「등록 후 바로 확정·완료」 체크(오늘/과거면 되돌릴 수 없음 확인창), 예정시각을 +08:00 로 전송(이전엔 UTC 로 읽혀 8시간 밀림), 저장 후 배치도 강제 재조회.
  · ROOM REPLACEMENT MOVE 의 이동일 = max(변경기간 시작, 오늘) — 과거 날짜로 완료돼 지난 재실이 잘리는 것 방지.
- 검증: 롤백 트랜잭션으로 YAMASHITA HARUYA 302 Bed3 → 309 Bed3 create(PLANNED)·confirm·complete 성공, 오버레이에 309 ACTIVE 배정 + 302 구간 12-05 종료 확인 → 롤백 후 room_moves 0건. 라이브 smeag-bay 배포·alias set·신규 코드 바이트 확인(_sim 경로 0).
- 남은 것: 퇴실·홀딩·빈방 실데이터 경로 · 모바일(/m/) 배치도 동일 적용 여부 확인 · 로그인 상태 라이브 클릭 E2E(공용계정 자동로그인은 권한상 미실시).

## 2026-12-06 변경·환불 신청서 인포그래픽 + 호프 나레이션
- `deploy/change-refund-infographic.html`(라이브 /change-refund-infographic) — 학생 등록 인포그래픽과 같은 디자인, 한/EN 토글, 7구간(소개·여는 곳·비용 출처·환불·코스변경·안전장치·결정사항).
- 나레이션: ElevenLabs Hope - Natural, Clear and Calm(`OYTbf65OHHFELVut7v2H`) · eleven_multilingual_v2, 한국어 2:11 / 영어 2:03 → `deploy/audio/chgref_hope_{ko,en}.mp3`. 재생 중 해당 섹션 강조·자막·자동 스크롤, 언어 바꾸면 같은 위치에서 이어 재생.
- 변경·환불·홀딩 접수 화면 헤더에 「📖 안내 (Hope)」 링크. 라이브 Playwright: 재생·구간 강조(55%→환불 섹션)·언어 전환 이어재생·오류 0. 스크롤 시 나레이션 바가 한/EN 버튼을 가리던 문제 수정.

## 2026-12-06 배치도 퇴실·홀딩·빈방 → 실데이터 연결
- DB(`migration/schema/room_cell_ops.sql`, Supabase 적용 완료): `app.bed_cell_events`(감사·멱등키) · `app.bed_checkout` · `app.bed_clear` (Lv8+, security definer, anon 회수).
  · 퇴실: 그 날짜를 포함하는 재실 구간을 퇴실일까지 자름(레거시 → assignment_terminations, 신전산 ACTIVE 배정 → COMPLETED) + student_stay_facts.actual_checkout_date 기록. 진행 중 이동이 남아 있으면 건수 반환.
  · 빈방: 지정일부터 침대를 비움(전날까지 재실). 시작일 이전이면 구간 전체 취소. 원본 room_reserve 불변.
- API `/api/moves`: `op:'checkout'` · `op:'clear'`(비밀번호 재확인 토큰 필수 — /api/blocks 와 같은 verifyConfirm). `/api/data`: 종료<시작으로 잘린 구간은 배치도에서 숨김.
- 화면 `rsRealAction`: 퇴실(날짜 확인창) · 홀딩(= 방막기 원장 reason HOLD, 기간·침대/방 범위·메모) · 빈방(재실자 → clear / 미확정 이동 → 이동 취소 / 방막기·홀딩 → 해제, 모두 기존 비밀번호 재확인). 셀 없이 열린 경우 학생의 현재 침대를 찾아 씀.
- 검증: 롤백 트랜잭션(퇴실 12-20 구간 절단·facts 기록·멱등 재생·Lv7 거부 / 빈방 12-08 → 12-07 종료 후 다른 학생 검증 통과 / 기록 없음 not_found) · 로컬 Playwright(API 스텁)로 4개 작업 요청 페이로드·비밀번호 창·페이지 오류 0 확인 · 라이브 배포·alias set·코드 바이트 확인, 무세션 401 확인.
- 이로써 배치도 셀 작업 7종(입실·퇴실·예약·방배정·방변경·홀딩·빈방) 모두 실데이터. 남은 것: 로그인 상태 라이브 클릭 E2E · 모바일 미적용.

## 2026-12-06 환불 규정(4주 단위·50% 이하) + 국가별 Wise 환율
- **출국 후 환불 규정 확정**: 사용 주수(기준일까지 시작한 주 포함)가 총 과정의 **50% 이하일 때만** 환불.
  환불 주수 = ⌊(총주수 − 사용주수) ÷ 4⌋ × 4 (4주 미만 자투리는 공제). 50% 초과 → 교육비 환불 0. 로컬·비자 전액 공제(기존 유지).
  출국 전 취소 규정(레거시 2항)은 변경 없음. 예) 12주 중 3주 사용 → 8주 환불, 8주 중 5주 → 0, 4주 과정은 출국 후 환불 0.
- **지급 통화·환율**: 학생 국적 `s_nation` kor → KRW, jap → JPY, 그 외 → USD.
  통화별($/원/엔/₱) 결과를 **Wise 실시간 환율**(`wise.com/rates/live`, 키 불필요, 10분 캐시)로 지급 통화 합산.
  - `GET /api/edit?op=fxrate&target=KRW&units=$,peso` (화면 표시용)
  - 저장(`chgref_new`) 시 **서버가 국적으로 통화를 정하고 Wise 환율을 다시 받아** `data.fx` 로 RPC 전달(화면 값 불신).
    Wise 장애 시에만 화면 수동 환율 사용(`source:'manual'` 기록).
  - `app.student_change_create`: fx 가 있으면 combined(지급 통화) 계산 → `info_refund_amount`/`change_gap_price` 에 저장,
    `student_change_fees.calc` 에 fx·combined·pay_currency 스냅샷. Supabase 적용 완료(롤백 테스트: ₩800,000 + ₱4,000×20.59 = ₩882,360 ✓).
- 화면: 「환율 $→₱」 칸 → 지급 통화·Wise 환율 줄 + 지급 통화 합계 KPI, 단위 선택에 yen 추가, 인포그래픽 규정 문구 갱신
  (나레이션 음성 mp3 는 구 규정 예시 포함 — 재생성 필요 시 별도).
- 배포: smeag-bay 프로덕션 + alias 갱신, 라이브 번들 반영 확인.

## 2026-12-06 변경·환불 학비 기준 연도 = 등록 연도 (27년 학비 적용 금지)
- **규정**: 방변경·환불·코스변경 시 26년에 등록한 학생은 **26년 학비 기준**으로 계산. 시작일이 27년이어도 27년 학비표 적용 금지.
- 데이터 확인: 신전산에는 연도별 학비표가 없음(`legacy.tution_fee`·`course_info.i_pay` 모두 연도 칸 없음, 계산에 미사용).
  계산은 학생 본인 등록 비용(`student_info.fee_*`) 기준. 다음 해 재발행 인보이스도 등록 연도 단가 유지 확인
  (예: #97354 12주 ₩417,000 → 8주 ₩278,000, 주당 ₩34,750 동일). 26년 등록·27년 시작 학생 622명.
- `/api/edit?op=feebase`: `price_year`(= s_regdate → s_date → s_sdate 연도)·`price_basis{year,reg_date,inv_date,warn}` 반환.
  인보이스로 대체했는데 발행 연도가 등록 연도보다 늦으면 `invoice_after_reg_year` 경고, 등록일 없으면 `no_regdate` 경고.
- 저장(`chgref_new`): 서버가 DB 등록일로 `calc.price_year`·`price_reg_date` 확정(화면 값 불신) → `student_change_fees.calc` 스냅샷.
- 화면: 신청서 상단 🔒「학비 기준: 2026년 학비 (등록 연도)」 배너 + 다음 해 학비표 사용 금지 안내 + 경고, 규칙 문구 앞 `[2026년 학비 기준]`,
  접수 상세 스냅샷에 연도 칩. 코스·방 변경 제안값 = 등록 단가 ÷ 기존주수 × 새 주수.
- 검증: 로컬 feeBase(#101286 등록 2026-07-13·시작 2027-01-17 → price_year 2026) · 배포+alias set · 로그인 상태 라이브 API 동일 결과 확인.

## 2026-12-06 변경·환불 인보이스 위치 이동 + 코스변경 확정 시 수강등록 코스 자동 변경
- **인보이스 → CHANGE·REFUND·HOLDING 칸으로 이동**: 변경환불홀딩 목록의 별도 INVOICE 열 삭제. 값이 있는 CHANGE/REFUND/HOLDING 칸 안에 🧾 버튼.
  유형별 발행: 금액 = 변경 차액(GAP) / 환불액 / 홀딩비, 대상키 `chgref:<접수#>:<change|refund|holding>`(유형별 1건, 멱등·중복 차단 유지).
  「선택 일괄 인보이스」도 행마다 해당 유형별로 발행.
- **코스 자동 변경**(`app.student_change_set`, admin_edits.sql): info_result 를 `collection`(수금완료)·`refund`(환급완료)로 확정하고
  그 접수가 코스변경(info_course_new_detail ≠ old)이면 같은 트랜잭션에서 `legacy.student_info` 갱신 —
  레거시가 확정 시 남긴 모양 그대로(실측 #27028·#27029·#27032): course_cate=코스 수, course_info=첫 코스,
  course_info_detail/course_info_week=신규 목록(복수면 끝 ','), s_period=주 합계, 주 합계가 바뀌면 s_edate=s_sdate+7×주−1.
  가드: 이미 새 코스면 건너뜀(already) · 학생 코스가 접수 당시와도 다르면 덮어쓰지 않음(student_course_differs) · 주수 형식 오류(bad_period).
  `app.log_change('student_info', …, 'admin_ui:chgref_confirm')` 기록. 결과는 응답 `course` 로 반환 → 화면 일괄확정 후 결과표 표시.
- 검증: 롤백 트랜잭션(#27045 단일 16→17, #27041 복수 26,27 / 3,3 → `26,27,`·`3,3,`·6주, already·differs·DUE만 수정 시 null) → 운영 Supabase 적용(함수 1개, MySQL 원본 무관).
- 배포: smeag-bay 프로덕션 + alias, 라이브 번들 반영·페이지 오류 0 확인. 남은 것: 로그인 상태 실클릭 E2E.

## 2026-12-06 신규 학생 등록 후 STUDENT LIST 맨 위 고정
- 요청: 「New registration application」으로 등록한 학생이 목록 맨 위에 보이게(기존엔 출발일 내림차순이라 묻히고 "새로고침하면 보입니다" 토스트만).
- `deploy/index.html`: 등록 성공 시 studentsFull 행(0~18, [18]=s_idx)을 만들어 `REAL.studentsFull.rows` 에 추가 + sessionStorage `smeag-stunew-pinned` 에 고정(최대 30).
  `stdFiltered()` 가 정렬 후 고정 행을 필터와 무관하게 맨 앞에 둔다(서버 행이 있으면 그 행 우선·중복 제거). 고정 행은 연한 강조 배경(`std-new`). 저장 직후 1페이지로 다시 그림.
  고정은 이 탭 세션 동안만 유지(탭 닫으면 원래 정렬).
- 배포: smeag-bay 프로덕션 + alias. 라이브 검증(Playwright, 가짜 고정 행 sessionStorage 주입 → 첫 행·강조 확인). 실제 학생 등록은 하지 않음.

## 2026-12-06 신규 학생 등록 폼 → 레거시 STUDENT MANAGEMENT INFORMATION 표 형식
- 요청: 「New student registration」 모달을 수정 화면(STUDENT MANAGEMENT INFORMATION)처럼.
- `deploy/index.html` `openStudentNew()`: 3열 카드 그리드 → 4열 라벨|입력 표(`.snf`, 스타일은 `.smi-t` 와 동일: 좌측정렬 라벨·보조설명·청록 섹션 띠).
  섹션 AGENCY INFORMATION / STUDENT INFORMATION. COUNTRY·SEX·PAY CHANNEL 은 라디오(숨은 필드 snNation/snGender/snPayCh 와 동기 → 저장·임시보관 로직 불변).
  PERIOD 한 줄(시작~종료 + 주 수), PERIOD CALC 버튼(출발일→시작일, 시작일+주→종료일), 유학원 ID 입력 시 이름 표시, Apply Date 오늘 표시(저장 시 자동).
- 배포: smeag-bay 프로덕션 + alias. 라이브 Playwright 검증(폼 렌더·라디오→숨은 값 F/jap 반영·페이지 오류 0). 실제 등록은 하지 않음.
- 2차(같은 날, "똑같이"): 모달 껍데기까지 수정 화면과 동일하게 — `.modal.smi` + `.smi-t` 표, 헤더 STUDENT MANAGEMENT INFORMATION + [New] 배지, 하단 고정 LIST/SUBMIT.
  행 순서도 수정 화면 그대로(AGENCY → STUDENT → COURSE/DORMITORY → PAY INFORMATION). BIRTHDAY/PASSPORT 분리(s_jumin 에 'YYYY-MM-DD / 여권' 결합 저장), 출발일 기준 만나이 자동,
  Medical History 없음/있음 → s_health, COURSE MODULE → course_module, PICKUP DATE=출발일 표시. BANK/Group/INVOICE FORMAT/PAY CHECK 는 당시 저장 칸이 없어 잠금 표시
  (세션 -36 이 student_create·edit.js 에 group_id·invoice_form·bank_* 등을 열어 실저장 연결을 이어받음). DORMITORY·DETAIL COST·COMMISSION·INVOICE 는 등록 후 수정 화면에서.
  배포+alias, 라이브 Playwright 검증(라디오·생일→나이·PERIOD CALC·건강·모듈 값 반영, 오류 0). 실제 등록은 안 함.

## 2026-12-06 신규 학생 등록 폼 — 레거시 lesson_form 과 동일하게(잠금 칸 실연결)
- 요청: 「똑같이 바꿔줘」 — 레거시 inv_student_modify.php 폼과 같은 칸·같은 저장 형식.
- DB `migration/schema/student_create.sql` (Supabase 사본에 적용, 구전산 MySQL 불변): 허용 칸에 group_id·invoice_form·course_info_detail·bank_name·bank_account·s_regdate 추가. s_regdate 는 올바른 날짜면 그 값, 아니면 오늘(마닐라).
- API `deploy/api/edit.js`: STUDENT_COLS 동일 확장 + s_regdate 형식검사. `GET /api/edit?op=stuform[&uhak=ID]`(Lv8) → 그룹 목록(legacy.student_group_info) + 그 유학원의 최근 입금계좌 + 최근 학생 5천 명이 쓰는 계좌 목록.
- 화면 `openStudentNew()`: BANK NAME/ACCOUNT(유학원 입력 시 자동, [계좌변경]으로 목록 선택), Group/University 실선택, Apply Date 수정 가능(주의 문구), DORMITORY/DORMITORY FEE 행(배정 전), CAMPUS CHOICE 2칸(s_campus + 노란 r_campus), INVOICE FORMAT 라디오(GAC1/GAC2 는 GAC 코스 선택 시에만), MULTI COURSE CHOICE ONE~SEVEN + COURSE CHOICE 7행(코스·주).
  저장 형식은 레거시 그대로: 1코스 course_info_detail "14"/course_info_week "4", 2코스 이상 "14,46,"/"4,4,"(끝 쉼표), course_cate=코스 수, course_info=첫 코스, s_period=PERIOD 주 수.
- 종료일 규칙은 유지(시작+주×7−1, 토요일): 2025년 이후 실데이터 최빈값(−1: 671건, −3: 336, 0: 112, −2: 103).
- 검증: 로컬 Chrome(오류 0, 임시보관 페이로드로 저장 형식 확인·복원 확인). 라이브 배포+alias, stuform 비로그인 401 확인, 쿼리는 DB 읽기 전용으로 확인(그룹 12, 계좌 3종). 실제 학생 등록은 하지 않음.

## 2026-12-06 모바일 신규 학생 등록도 데스크톱(STUDENT MANAGEMENT INFORMATION)과 동일하게
- `deploy/m/index.html` `mvOpenStudentNew()`: 데스크톱 openStudentNew 와 같은 섹션·행 순서·라벨·저장 칸(F 맵)·동기화 로직(계좌/그룹 stuform, MULTI COURSE 1~7, DORM CAMPUS, INVOICE FORMAT·GAC 잠금, 생일+여권→s_jumin, 만나이, 건강, PERIOD CALC, 임시보관).
  폰 폭이라 4칸 표 대신 (라벨|입력) 2칸 표로 한 쌍씩 펼침. 하단 고정 LIST/SUBMIT. EN 모드 자동번역 깨짐 방지로 한글 보조라벨은 T() 처리. AGENCY COMMENT=s_info, STAFF COMMENT=comment.
- 데스크톱 코멘트 칸 id 교정(세션 -36: AGENCY COMMENT→snInfo, STAFF COMMENT→snComment) 함께 커밋.
- 배포+alias, 390px 화면 Playwright 검증(라디오·나이·종료일·멀티코스 2행·가로 넘침 없음·오류 0). 실제 등록은 안 함.

## 2026-12-06 연도별 학비표 DB(app.tuition_price) + 변경 신청서 자동 조회
- 배경: 레거시 `course_info`/`room_info` 의 `i_pay*` 는 "현재" 주당 단가 1벌뿐(연도 없음) — 연도 바뀌면 덮어써짐.
  실제 학비 최빈값 확인: 2022~2024 와 2025~2026 단가가 다름(예: KOR ESL ₩200,000 → ₩210,000/주, JAP IELTS5.5 ¥35,750 → ¥37,750).
- 스키마 `migration/schema/tuition_price.sql` (Supabase 적용 완료):
  `app.tuition_price(year, kind course|dorm, item_key, label, campus, active, p_kor·p_jap·p_chi·p_twa·p_vtn·p_rus·p_sa·p_mgl·p_etc)` 주당 단가,
  `app.tuition_price_log`(변경 전후·작성자·멱등키), `tuition_price_of()`·`tuition_price_save()`(멱등)·`tuition_price_copy()`(빈 항목만).
  코스 = course_info.i_idx, 기숙사 = 정원(1~8인실). 통화 kor 원·jap 엔·그 외 $ (국적 칸 없으면 p_etc).
  시드: 2025·2026 = 레거시 현재 단가(실제 학비와 일치 확인), 코스 71·기숙사 7종. 2027 은 미시드(화면에서 복사 후 수정).
- API `/api/edit`: `GET op=prices&year=`(Lv8+), `POST op=price_save|price_copy`(Lv9+, 멱등키). feebase 에 `price_list`
  (등록 연도 학비표·현재 코스/정원 단가·국적 단가) 추가. 주통화를 국적 기준으로(jap=엔 — 기존엔 엔이 $/원으로 표기되던 문제 수정).
- 기숙사 구간: `room_info_detail`/`room_info_week` = 구간별 정원·주수(예 "2,3,"/"4,24," → 2인실 4주 + 3인실 24주, $240×4+$210×24=$6,000 ✓). 현재 방 = 마지막 구간.
- 신청서(코스·방 변경): 「새 코스」(학비표 단가 표시)·「새 방(정원)」 선택 → 바뀐 항목만 등록 연도 학비표로 계산:
  새 금액 = 기존 단가 × 적용일까지 사용 주 + 학비표 단가 × 남은 주. 안 바뀐 항목은 기존 단가 비례. 학비표 없으면 경고·수동 입력.
- 화면 「2.1.학비표 (연도별)」(Student 메뉴): 연도 선택·기숙사/코스 표 편집·판매중지 보기·「전년도 → 올해 복사」·저장(Lv9+).
- 검증: SQL 롤백 테스트(복사 78·저장·멱등 재전송 dup·2027 조회) · feeBase(JAP ¥151,000/4주=¥37,750 = 학비표 ✓, TWA $1,760/8주=$220 ✓)
  · 라이브 Playwright(학비표 화면 78항목·2027 없음 안내·복사 버튼 / #101286 4인실→1인실 $780→$1,180 = $295×4, 페이지 오류 0) · 배포+alias.

## 2026-12-07 2026·2027 공식 가격표(PDF) → 연도별 학비표 반영 스크립트 (미적용)
- 출처: 「(행정용)2026년 가격표(학비).pdf」·「2027_SMEAG_Tuition.pdf」(KOREA ₩ / JAPAN ¥ / CHINA·TAIWAN $ / INTERNATIONAL $). 단가 = 표의 1W 행(4주 ÷ 4).
- `migration/schema/tuition_price_2026_2027_pdf.sql`: 기숙사 1~5인실 2026·2027 = PDF 값(2027 인상 없음) · 2027 코스 = 2026 복사 후 2026 단가→2027 단가 대응표로 변환
  (KOR +₩20,000 · JAP +¥2,000, IELTS Pre ¥33,250→¥36,750 · CHI/TWA·INTL +$20). 2026 코스는 변경 안 함. 대응표에 없는 단가는 2027 값 유지. 재실행 안전(항상 2026 기준 계산), 바뀐 행만 tuition_price_log(actor pdf-2026-2027).
- `migration/schema/tuition_price_2026_2027_check.sql`: 판매중 코스 중 PDF 값에 없는 칸 목록(2026 = 레거시≠PDF, 2027 = 수동 입력 필요).
- **미적용·미실행**: 이 PC(Windows)에 .env·node·psql 없음. Mac 에서 `node exploration/live-data/apply_sql.mjs migration/schema/tuition_price_2026_2027_pdf.sql` 후 check 쿼리 실행 필요.
- 참고: PDF 의 1~3주 금액은 1W×주수보다 비쌈(단기 할증) — 변경 신청서 자동계산은 단가×주수라 단기 할증을 반영하지 않음(기존 방식 그대로).

## 2026-12-07 신규 학생 등록 — 예상 비용 + 1~3주 단기 요금 선택 (표시 전용)
- `deploy/index.html` openStudentNew: COURSE TUITION FEE(코스별)·DORMITORY FEE·「SHORT-TERM RATE」 체크(기본 켜짐)·「ESTIMATED COST」 칸.
  단가 = 신청일(Apply Date) 연도 app.tuition_price(GET op=prices) × 국적 칸(KOR ₩·JAP ¥·그 외 $). 단기: 기간 1·2·3주 = 4주 금액 × 45·65·85%(2026·2027 PDF 규칙과 일치). 입학금 ₩100,000/¥15,000/$100 고정.
  저장 안 함(student_create 화이트리스트 그대로) — 실제 금액은 등록 후 DETAIL COST.
- 검증: 로컬 headless Chrome + API 스텁(2027 KOR ESL ₩230,000·1인실 ₩297,500/주) — 2주 ₩598,000·₩773,500(=PDF), 6주 ₩1,380,000·₩1,785,000, 오류 0. 2027 학비표 DB 미반영이라 라이브에서 27년 신청은 "학비표 없음" 표시.

## 2026-12-06 모바일(/m/) 방배정 · 방이동 (실데이터)
- 기숙사현황 방 시트(ROOM REPLACEMENT): 침대마다 오늘 기준 버튼 — 재실 학생 [↔ 방이동], 빈 침대 [＋ 방배정]. 기존 "방 변경 (placeholder)" 버튼·메모칸 제거.
- 학생 상세 시트: [↔ 방이동 · 방배정] 버튼(s_idx 있는 학생).
- 이동 시트 `mvMoveOpen`: 학생(고정 또는 이름 검색) · 구역→방→침대(이동일 기준 ⛔재실자/✅빈 침대 표시, 빈 침대 자동 선택) · 이동일/시각(+08:00) · 신청 룸타입(대상 방 인실 제안) · 사유 · 서버 충돌검사(op=validate) · 경고 시 예외 사유 · 「바로 확정·완료」(오늘이면 확인창 후 실제 방 변경). 데스크톱과 같은 /api/moves 체인·멱등키, 401 이면 mvSessionExpired.
- 기존 버그 수정: 방 시트가 열릴 때마다 공용 시트 본문에 click 리스너가 쌓이던 것 → onclick 1개로.
- 검증: 로컬 Playwright(390×844, API 스텁) — 302 침대 버튼(Assign/Move), 방이동 시 309 Bed1 ⛔·Bed2 ✅ 자동선택·룸타입 3 제안, create→confirm→complete 페이로드, 빈 침대 방배정 대상 사전선택·학생 검색, 페이지 오류 0, 화면 캡처 확인. 라이브 배포·alias·/m/ 바이트 일치.
- 모바일 미적용: 퇴실·홀딩·빈방(데스크톱 전용).

## 2026-12-06 학생 등록 인포그래픽에 모바일 등록 추가
- `deploy/student-register-infographic.html`: 히어로 알약에 PC(수강등록관리·STUDENT LIST)/모바일(학생 화면) 진입 경로, 3번 화면 구성에 MOBILE FORM 행, 신설 4번 「모바일에서 등록」(PC 모달 ⇄ 모바일 하단 시트 비교 + 모바일도 같은 규칙: 저장 경로·중복방지·Lv8·입력 보관), 이후 섹션 5~9로 번호 이동, 산출물 UI에 모바일 시트 추가. EN/한 모두.
- 1366/390px × EN/한 넘침 0·오류 0. 라이브 배포+alias, 해시 일치(첫 요청은 엣지 캐시로 구버전 → 재요청 시 일치).
- **라이브 로그인 실클릭 E2E (2026-12-06)**: 사용자 직접 로그인(Lv10) 후 Playwright 로 테스트 전용 학생·접수(#990000777, 16/4주 → 16,17/2,3주, 홀딩 50) 검증.
  INVOICE 열 없음 · CHANGE·HOLDING 칸 🧾 → INV-…-000001/000002 발행, 재클릭 중복 차단 · 수금완료 일괄확정 → 결과표 ✅ 16→16,17 · 종료일 2027-01-09→01-16,
  DB student_info `16,17,`/`2,3,`/5주 + change_log(admin_ui:chgref_confirm) 확인 · 페이지 오류 0. 결과표 창이 좁아 잘려 폭 680px 로 수정·배포.
  정리: 테스트 학생·접수 행 삭제(감사기록 write_audit·change_log 2건은 보존 — 구전산에 없는 ID라 역동기화 영향 0건).
- **AGENCY ID → 유학원 이름 표시 (2026-12-06)**: STUDENT MANAGEMENT INFORMATION(수정·신규) AGENCY ID 칸에 `room` 입력 시 `.기숙사예약`(레거시 목록 표기 그대로) 표시.
  원인: 학생 화면은 유학원 목록(REAL.agencies)을 안 받고, 정적 DICT.uhak 에 room 없음 → 폼 열 때 `/api/data?parts=agencies` 1회 조회 + 대소문자 무시 매칭(room 13,195·ROOM 677·Room 391명).
  수정 폼 AGENCY ID 를 자동완성(datalist)+이름표시로 교체. 공용 헬퍼 stuAgencyName/Ensure/Wire. 모의 API Playwright 확인(room·ROOM→.기숙사예약) 후 라이브 배포+alias, 반영 확인.
- **모바일 신규 학생 등록에도 동일 적용 (2026-12-06)**: m/index.html AGENCY ID 에 room 입력 → `.기숙사예약` 표시. mvLiveSync 에 agencies 조각 추가(폼 열 때 1회 조회, REAL.agencies 저장), 대소문자 무시 매칭. 390px 모의 API Playwright 확인(오류 0) 후 라이브 배포.
- **인포그래픽 + Hope 나레이션 (2026-12-06)**: `deploy/chgref-invoice-course-infographic.html` — 유형별 🧾 인보이스(이전→지금 비교) · 확정 시 코스 자동 변경(student_info 전·후 표, 16(4주)→16,17(2+3주), 종료일 01-09→01-16) · 안전장치 3종 · 라이브 실클릭 검증 결과.
  음성: ElevenLabs Hope - Natural, Clear and Calm(`OYTbf65OHHFELVut7v2H`) · eleven_multilingual_v2, 한국어 1:58 / 영어 1:37 → `deploy/audio/chgref_invcourse_hope_{ko,en}.mp3` (크레딧 약 2,456, 각 1테이크).
  재생 시 섹션 강조·자막·자동 스크롤, 한/EN 전환 시 같은 위치 이어 재생(기존 인포그래픽과 동일 플레이어). 변경환불홀딩 화면 헤더에 「🧾 인보이스·코스 안내」 링크. 로컬 Playwright: 재생·50% 지점 섹션2 강조·언어전환 이어재생·오류 0.
- **학생 상세 인보이스 발행 이력 누적 (2026-12-07)**: STUDENT MANAGEMENT INFORMATION 의 INVOICE 표가 `1th` 1행 하드코딩이었고, 발행 원장 `app.invoice_publish` 는 대상당 1건이라 2회차 발행이 영구 "이미 발행" 차단됐다 → 레거시처럼 발행할 때마다 1th·2th·3th… 로 쌓이게 변경.
  DB: `app.invoice_publish_next` 추가(write_layer.sql, 멱등 DDL) — 같은 idem 은 최초 결과 재생, 대상별 advisory lock + UNIQUE(target_key,seq), detail 에 발행시점 TOTAL·COM·NET 스냅샷. 기존 `invoice_publish`(재무 목록 등 1회 발행)는 그대로.
  API: `GET /api/edit?op=invoices&sidx=N`(레거시 student_info_invoice + app.invoice_issue 'sidx:N' 합본) · `POST {op:'invoice',sidx,detail,idem}`.
  화면: 이력 행 자동 로드 + NEXT(미발행 미리보기) 행, 회차별 AGENCY/STUDENT 재출력은 그 회차 발행 금액으로. 기존 발행분이 있으면 "N+1th 추가 발행?" 확인, 발행 후 체크박스 해제(같은 SUBMIT 재클릭 추가발행 방지). file:// 미리보기만 브라우저 임시 기록(LOCAL 표시).
  검증: Edge 헤드리스(CDP) 로컬 — 2회 발행→1th/2th 누적, 회차별 금액 스냅샷, 재오픈 유지, JS 오류 0. **미검증: write_layer.sql 라이브 적용 + 레거시 이력 실데이터(합계·커미션 칸명) 확인 필요.**
- **AGENCY ID 대소문자 정규화 — ROOM → room(.기숙사예약) (2026-12-07)**: 이름 표시는 대소문자 무시였지만 저장은 입력값 그대로라 `ROOM`/`Room` 이 `room`(.기숙사예약)과 다른 유학원으로 저장됐다(기존 ROOM 677·Room 391명).
  화면(PC 신규·수정 / 모바일 신규): 유학원 목록 ID 와 대소문자만 다르면 입력 즉시 실제 ID 로 치환(stuAgencyId / agId). API `op:'student'`: `cms.g4_member.mb_id` 대소문자 무시 매칭으로 uhak_id 정규화. 입금계좌 자동입력(`op=stuform&uhak=`)도 대소문자 무시.
  미처리: 기존 ROOM/Room 학생 1,068명 일괄 정규화(결정 필요). 수정 폼 SUBMIT 은 AGENCY ID 미저장(기존 그대로).
- **환불 신청서 Local costs 1470 원인·수정 (2026-12-06)**: #101115 Huang Chen han 환불서에 `Local costs $1,470` → 환불 $3,090(과다).
  원인: `student_info.fee_gac_local` 은 레거시 인보이스 「GAC PRE-PAY」 칸(TEXT 600 / APPLICATION 2400 / LOCAL 1470, 원화 ×1000)의 **기본값**. 실측: 600/2400/1470 세트 4,085명(GAC 코스 2명), 원화 세트 254명(GAC 6명), 학생용·유학원용 인보이스 출력에 GAC 줄 0건 → 청구된 적 없음. (이전 기록의 "fee_gac_local=LOCAL COSTS 로컬비용" 해석은 틀렸음.)
  수정: `api/edit.js feeBase` — fee_gac_local 은 fee_class2 에 GAC 가 있을 때만 「GAC local costs」로 포함. 실데이터 확인: #101115 로컬 줄 없음(환불 $1,620), GAC #7709 ₩1,470,000 유지. 모바일엔 환불서 없음(해당 없음).
  인포그래픽 `deploy/local-cost-1470-infographic.html` + Hope 나레이션(`OYTbf65OHHFELVut7v2H`, eleven_multilingual_v2, 한 2:28 / 영 2:23, REST 각 1테이크) → `deploy/audio/local1470_hope_{ko,en}.mp3`. 변경환불 헤더에 「💡 로컬비용 1470」 링크, change-refund-infographic 로컬 출처 문구에 GAC 한정 표기.
- 2026-12-06 변경·환불 신청서: 결과(환불/차액) 금액 아래 계산식 표시(예: ¥417,000 ÷ 12주 × 8주(환불) = ¥278,000, 입학금 환불 불가, 로컬·비자 전액 공제, 직접입력 칸은 등록−공제). 비GAC 학생의 fee_gac_local 1470 제외(edit.js) 라이브 반영 — smeag-bay 배포+alias.
- **홍길동2 날짜 나눠 방배정 실패 원인·수정 (2026-12-06)**: #900000002 hong gil dong2(F, 2027-03-07~05-29). app.room_moves·room_assignments 0행, Vercel 로그상 /api/moves 는 GET(facts·validate)만 3회, 저장 POST 0회 → 서버 도달 전 클라이언트에서 끊김. validate 는 정상(막힘 없음).
  원인 ① 이동 등록 폼(mvOpenForm)이 배경 클릭으로 닫힘 — 입력칸에서 드래그해 바깥에서 놓아도 저장 없이 사라짐. ② MATCHING 의 FROM/TO·부분가능 끝날(data-to2)을 폼이 버리고 end_date 를 안 보냄 → 서버(validate·create 는 end_date 지원)는 항상 퇴실일까지 배정 시도.
  수정: 배경 클릭 닫기 제거(✕·취소만), 「배정 종료일」 칸 추가(비우면 퇴실일까지) → validate·create 에 end_date 전달, 종료<이동일 차단, 멱등키에 종료일 포함, MATCHING MOVE 가 가능구간 끝/TO 를 종료일로 프리필. 모바일 mvMoveOpen 에도 종료일 칸 동일 적용(배경 닫힘은 원래 막혀 있음).
  SQL 확인: validate(…, end 2027-04-15) → period 03-07~04-15. 라이브 배포+alias, mvEnd/mmEnd 반영 확인.
- 2026-12-06 환불 계산식 인포그래픽 `deploy/refund-formula-infographic.html` (#100181 HARADA KONOMI 사례: 60% 아님 → 8/12=66.7%, 4주 단위·50% 규칙, 12주 과정 환불률 표, 로컬 1470 제외) + Hope 나레이션(`OYTbf65OHHFELVut7v2H`, eleven_multilingual_v2, 한 2:43 / 영 2:25, 각 1테이크) → `deploy/audio/refund_formula_hope_{ko,en}.mp3`. 변경환불 헤더에 「🧮 환불 계산식」 링크. 로컬 Playwright: 오류 0·재생 시 섹션 강조 확인. smeag-bay 배포+alias.
  · 기존 접수건 점검(2026-12-06): 신규 신청서 저장 테이블 `app.student_change_fees` 0건(신청서로 저장된 접수 없음) → 1470 이 반영된 환불 접수 0건. 레거시 student_change(26,857건, 최신 #27046 2026-07-13)는 신청서와 무관, ETC 에 "local cost"/"GAC" 줄 0건. #101115 접수 없음(화면만 열고 저장 안 함). 접수 관련 쓰기 감사는 테스트 #990000777(삭제됨) 1건뿐.
  · GAC = Global Assessment Certificate — ACT 의 대학 진학 준비(파운데이션) 과정, SMEAG 이 필리핀 유일 공인 ACT GAC 교육센터(2014 SMEAG 블로그). 레거시 코스 GAC PREP · Level 1~3.
- 2026-12-06 기숙사현황(배치도) 방번호 셀 위아래 정중앙: rowspan+sticky 셀의 vertical-align:middle 이 일부 브라우저에서 무시돼 번호가 첫 침대행(상단)에 붙던 문제 → 번호를 `.rno-in`(position:absolute;inset:0;flex center)로 감싸 셀 높이 기준 정중앙 고정(🔒/❄ 차단 아이콘도 내부로). 모바일은 카드형이라 해당 없음. 로컬 측정 셀중앙=번호중앙(±1px), 라이브 배포+alias.

## 2026-12-06 도미토리 프리즈(❄) — 날짜·호실 범위를 클릭 IN → 클릭 OUT 으로 지정
- **요청**: 도미토리 프리즈 기능 — 월일(날짜) 프리즈 또는 호실 프리즈, 클릭 인 & 클릭 아웃 범위 설정.
- **저장소**: 기존 방막기 원장 `app.room_blocks` 재사용, 사유 `FREEZE` 추가(`migration/schema/room_blocks_freeze.sql` — CHECK 제약 교체 + `app.room_block_set` 재생성, app 스키마만). `/api/blocks` REASONS 에 FREEZE 추가.
  → DORM SEARCH·배정 추천·이동 검증이 기존 기간 블록과 똑같이 프리즈를 존중(추가 코드 없음).
- **데스크톱 배치도** `❄ 프리즈` 버튼(방막기와 상호배타). 드래그 없이 **클릭 IN → 클릭 OUT**:
  - 날짜머리(일) 또는 월머리(그 달 1일~말일) → 화면에 보이는 **전 호실 × 그 기간**
  - 방번호·구분·이름칸 → **호실 범위**(보이는 순서) → 기간 입력 또는 무기한(기본)
  - 날짜칸(간트) → **호실 범위 × 날짜 범위(사각형)**, 한 방이면 침대/방 전체 선택
  - IN 표식·마우스 따라 범위 미리보기, 하단 안내바, Esc = IN 취소. 확인창에서 기간·메모 수정 가능.
  - 막대 ❄ 표시(청록), 무기한 프리즈 방은 방번호에 ❄. 막대 클릭 → **같이 건 프리즈 묶음 전체 해제**(비밀번호 재확인).
- **모바일(/m/)** 기숙사현황: `❄ 프리즈` 토글 → 방 카드 **탭 IN → 탭 OUT** = 호실 범위, `📅 날짜만 프리즈` = 현재 목록 전체. 시트의 **달력에서 탭 IN → 탭 OUT** 으로 기간(또는 무기한). 카드 ❄ 배지, 방 시트에서 프리즈/방막기 목록·해제(비밀번호 재확인).
- **멱등**: 창(시트) 1회 열림 단위 키 → 더블클릭은 재생, 해제 후 같은 범위 재프리즈는 새로 저장(결정적 키라 재등록이 '이미 등록됨'으로 무시되던 문제를 프리즈에선 회피).
- **검증(라이브 smeag-bay, Playwright)**: 호실 범위 3실 저장 · 날짜머리 335실 확인창 · 사각형 4실 저장→막대 표시→묶음 해제 0건 · Esc 취소 · 모바일 탭 IN/OUT·달력 4일·배지·시트 해제. JS 오류 0. 테스트 레코드는 전부 해제(활성 FREEZE 0).
- 2026-12-07 기간 방막기 다이얼로그(blkPeriodDialog) 멱등키 버그 수정: 키가 (방·침대·기간·사유)로 고정돼, 해제 후 같은 방·기간을 다시 막으면 서버가 해제된 옛 요청을 재생 → 저장 0건인데 '이미 등록됨' 표시. 창 1회 열림 단위 키(`blkp:<nonce>:<bed>:<reason>`)로 변경 — 더블클릭은 버튼 잠금+재생으로 중복 0. 라이브 검증: 105-TEMP 2026-07-11~15 막기(id 34)→해제→같은 기간 재막기 = 새 id 35 저장, JS 오류 0, 테스트 레코드 해제. smeag-bay 배포+alias.
  · 같은 고정키 문제가 남은 경로: DORM LIST 선택 블로킹, 배치도 방 전체 드래그 막기, 셀 메뉴 홀딩(HOLD) — 미수정.
- **홍길동2 방배정 안 됨 — 2차 원인·수정 (2026-12-07)**: 재시도에도 room_moves 0행, 로그상 저장 POST 없음(충돌검사 ⛔로 저장버튼 꺼짐).
  원인 ① 배치도 중심월이 코드에 2026-07 고정(`roomCenter`) → ±6개월 창이 2026-01~2027-01 → 2027-03 입학생 기간 데이터가 화면에 없어 모든 침대가 "✅ 빈 침대"/MATCHING 전기간 가능으로 보이는데 서버는 실제 예약으로 ⛔. ② 「방배정」 버튼 경로는 이동일 기본값이 오늘(2026-12-07) → 현재 재실자와 겹쳐 ⛔. ③ 침대 목록이 이동 당일만 보고 판정 — 예: CAPITAL1 402 Bed1 은 03-07~05-08 만 비고 05-09~ YAMASHITA AMI.
  수정: 중심월 기본=이번 달(PH), rsCovers/rsEnsureCover — ROOM REPLACEMENT·이동 폼이 학생 기간이 창 밖이면 그 달로 roomstat 재조회 후 진행. 입학 전 학생은 이동일을 시작일로 자동 조정. 침대 목록 "◐ MM-DD 까지만 빈 침대" 표시(전기간 빈 침대 우선 선택) + 안내 박스 「배정 종료일을 MM-DD 로」 버튼. 모바일: 시작일 조정 + 창 밖이면 MV_RS_MONTH 로 재조회.
  검증: 로컬 하네스(실DB 읽기 + POST /api/moves 가로채기, 실제 쓰기 없음) Playwright — 시작일 03-07 자동, 402 Bed1 ◐05-08, 버튼→⛔해소·저장 활성, 전송 body end_date 2027-05-08 확인, 페이지 오류 0. 라이브 배포+alias 반영 확인.
  남은 확인: 「바로 확정」은 도착 예정 시각 미입력이면 "등록됨·확정 안 됨"(정상 규칙). /api/edit POST 500 3건(12-07 19:02~19:09) 별건 — 미조사.
- 2026-12-08 방 이동 「체류 확정정보」 설명 인포그래픽 `deploy/room-move-stayfacts-infographic.html` — 왜 있나(구전산 정형필드 부재 → REVIEW 잠금) · 4칸별 실효(룸타입만 실제 경고 원인: stay_facts 에서만 읽고 폴백 없음) · 2 입력해도 경고 남는 이유(검사는 저장값만) · 제안(섹션 제거·룸타입=현재 방 인실 폴백·도착시각 참고용). Hope 나레이션(`OYTbf65OHHFELVut7v2H`, eleven_multilingual_v2, 한 2:09 / 영 1:53, REST 각 1테이크) → `deploy/audio/room_stayfacts_hope_{ko,en}.mp3`. 링크: 데스크톱 이동 등록 모달 「체류 확정정보」 옆 📖 · ROOM MOVES 헤더 · 모바일 신청 룸타입 라벨 📖. 로컬 Chrome 확인(오류 0). **라이브 배포는 권한 거부로 미실행.** 제안 자체(섹션 제거·검사 변경)는 승인 대기.
- 2026-12-08 (이어서) 체류 확정정보 섹션 제거 — 사용자 승인. ① `deploy/index.html` 이동 등록 모달에서 4칸(mvFCo/Ct/Rt/Ar)·facts 전송 제거, 충돌검사 결과에 `notes`(ℹ 참고) 표시. ② `deploy/m/index.html` 신청 룸타입 칸(mmRt)·facts 전송 제거, notes 표시. ③ `migration/schema/room_validate.sql` V7: 신청 룸타입 비면 현재 방 인실로 비교, 다를 때만 ROOM_TYPE_MISMATCH 경고(확정 차단 info 아님), 기준 없으면 검사 생략. V3 도착시각: info_required → notes. **DB 적용·라이브 배포는 권한 거부로 미실행** — 순서: DB 먼저(안 그러면 룸타입 info 가 입력칸 없이 확정을 막음) → vercel deploy + alias set.

## 2026-12-08 주간 리포트·셋업·픽업 리스트 전산 직접 출력 — 기획 발표 (코딩 전)
- **요청**: weekly report(금주 졸업자 포함)·셋업(신입생 픽업·방정리)·픽업 리스트를 ROOM M-LIST 인쇄 없이 전산에서 바로 엑셀 출력. 학생웹앱 퇴실 신청 또는 6번 창구 수기 등록으로 퇴실정보·추가요금 반영. 방추가요금 반영 여부 확인. 코딩 금지.
- **확인 결과 (DB 읽기 전용, 2026-12-08)**: 방 추가요금 **미반영**. app 테이블 26개 중 `app.departures`·`app.fee_rules`·`app.departure_charges` 없음(08-18 기획서 설계만). `app.student_stay_facts` 존재·0행. `app.tuition_price` dorm 14행 = 주당가뿐(1박 단가 없음). 레거시 `fee_etc1` 수기 금액 21,586/90,527명(할인·추가 혼재). 학생웹앱(11-24 기획)·6번 창구(08-18 기획) 모두 미구축. 기존 주간 픽업 화면은 10열 CSV만.
- **발표 아티팩트**: `artifacts/weekly-setup-pickup-plan/` (index.html + narration.json + audio 22개) → https://claude.ai/artifact/TRSrGTAi319ezYhutxsmnu (비공개). 11장, Hope(`OYTbf65OHHFELVut7v2H`, eleven_multilingual_v2) 슬라이드별 한/영 클립(각 약 3분 50초, REST 각 1테이크), 키: ←→·Space·L(언어, 같은 위치 이어재생)·[ ](속도 0.75~2×)·C(자막). 로컬 Chrome 1366/390px 오류·넘침 0.
- **계획 요지**: 단일 출국 원장(app.departures, 출처 APP/MANUAL) + 규칙엔진(무료체류 금·토→금, 일→토 13:00 / 초과일+13시 이후 1박 / 등록연도 단가) → 엑셀 3종. 단계: ①원장·6번 창구·판정 ②엑셀 3종 ③금액·인보이스 ④학생웹앱(학생 로그인 선행). 데스크톱·모바일 동시.
- **결정 대기**: 월~목 입실 무료퇴실 기준 / 룸타입별 1박 단가 / 13시 이후 당일 요금 / 센딩비 요율 / 미성년 기준·색(한18·외17 빨강, 노랑 폐지).
- 2026-12-08 (이어서) 방 이동 「신청 룸타입이 확인되지 않았습니다」 계속 뜸(HARADA KONOMI, 신청서 2인실) 원인: ① 화면은 새 버전 배포됐으나 DB `room_validate`(V7 변경)가 **아직 미적용** → 옛 함수가 info_required 로 확정 차단. ② 새 V7 도 신청 룸타입을 stay_facts 에서만 읽어 구전산 신청서 값(`student_info.r_limit`, 이 학생=2)을 안 봄. 수정: `migration/schema/room_facts.sql` `v_student_stay.requested_room_type = coalesce(stay_facts, r_limit 1~12)`. 적용 순서: room_facts.sql(뷰) → room_validate.sql. DB 적용은 권한 거부로 미실행.
- 2026-12-08 (이어서) 위 룸타입 수정 **라이브 DB 적용 완료**(사용자가 터미널 psql 로 `migration/schema/apply_roomtype_20261208.sql` 실행 — v_student_stay 뷰 + room_move_validate 함수만). 검증: 함수 V7 반영·옛 문구 없음, 뷰 r_limit 폴백, HARADA KONOMI(100181) 신청 룸타입=2, 415 Bed2 충돌검사 confirmable=true·경고 0, 1인실 대상은 ROOM_TYPE_MISMATCH 경고(차단 아님). /api/moves 가 같은 DB 함수를 호출하므로 화면 재배포 불필요.
- 2026-12-08 (이어서) 「인보이스 발행 요청이 인보이스가 발행이 안 된다」 원인: 학생 상세 NEW INVOICE PUBLISH → POST /api/edit {op:'invoice'} → `app.invoice_publish_next` 호출인데, 이 함수가 **라이브 DB 에 없었음**(`function ... does not exist` → 500/발행 실패, invoice_issue 0행). `app.invoice_issue` 테이블·인덱스는 이미 있었고 함수만 미적용. 조치: `migration/schema/write_layer.sql` 580~618행(함수+권한)만 라이브 DB 적용. 검증(롤백 트랜잭션): 1회차 발행 ok·같은 멱등키 재요청 replay(회차 증가 없음)·새 키 2회차 → 잔여행 0. deploy/api 가 부르는 app.* 함수 전수 대조 — 그 외 누락 없음. 코드 변경 없음 → 재배포 불필요. (12-07 /api/edit POST 500 3건도 이 원인이었을 가능성 높음.)
- 2026-12-08 (이어서) 모바일 인보이스 발행 추가 — 확인 결과 모바일(`deploy/m/index.html`)에는 인보이스 발행 기능 자체가 없었음. 학생 상세 시트에 「🧾 인보이스 발행 · 이력」 버튼 → `mvOpenInvoice`: 이력(GET op=invoices, 구전산+신전산 1th·2th…) + NEW INVOICE PUBLISH(TOTAL·COMMISSION 기본값 = 마지막 인보이스, 없으면 feebase 등록 비용 합계 · NET 자동) → 데스크톱과 같은 POST {op:'invoice'} → app.invoice_publish_next. 중복 방지: 발행 중 잠금 + 시트당 멱등키(성공 후에만 새 키) + 확인창. 데스크톱의 세부 커미션 규칙 자동계산·PDF 출력은 모바일 미포함(금액은 직원 확인·수정). 검증: 로컬 Chrome 390px, API 모킹(실제 발행 없음) — 이력·기본값·POST body·회차 증가 확인, 페이지 오류 0.
- 2026-12-08 (이어서) 방배정(날짜 나눠 배정) 라이브 동작 확인: 라이브 데스크톱·모바일에 rsEnsureCover·배정 종료일(mvEnd/mmEnd) 반영, 체류 확정정보 입력칸(mvFCo) 제거 확인. DB `app.room_move_validate` V7(notes·ROOM_TYPE_MISMATCH 경고) 적용 확인. 실사용: 12-08 kenneth 가 OBA HIDEKA(95140) CAPITAL1 417 Bed2 2028-02-27~03-25 배정 생성·CONFIRMED(종료일 포함, 먼 미래 월도 정상). 읽기 전용 검증: MARUME JIMPEI(100182) 03-14~04-10 분할 → 기간 처리 정상, GENDER_RULE(여자 전용 구역)만 차단(정상 규칙). 홍길동2 레코드는 DB에서 찾지 못해 해당 학생으로 직접 재현은 미실시.

- **2026-12-09** **운영 매뉴얼 v3 — 12월 신규 기능 + 학생앱(SMEAG Campus) 연동 (코드·DB 변경 0건)**:
  · **요청**: "새로 추가된 것까지 업데이트 해줘 그리고 학생웹앱과의 연동부분도 https://smeag-estore.vercel.app/campus".
  · **고쳐 쓴 장**: 1장 상태(DB 12/5 복구·로그인 재개·주소·공용계정 비번 비기재·주의 3건) · 2장 비교표 17행(구현 13/계획 4 — 신규 등록·배치도 셀 작업·학비표·LIVE FX·인보이스 회차/영문·변경환불 A2·모바일·학생앱 추가, 습관 6가지) · 7장 수강신청·신규 등록 · 8장 교육비(연도별 학비표, 등록 연도 규칙·622명, 단기 45/65/85, 2027 미적용, LIVE FX, GURANTEE EXTENSION, ETC FEE 2, 현지비용 표기 불일치=미정).
  · **추가 박스**: 4장 방 배정·셀 작업 7종·날짜 나눠 배정·❄동결 / 5장 방 이동 등록 변경 / 9장 회차·영문 서식·해외 송금 계좌·모바일 발행 / 10장 신청서 A2(출국 후 50%·4주 단위 환불, Wise 지급 통화, 확정 시 코스·종료일 자동) / 13장 12월 체크.
  · **신설 12장 「학생앱 SMEAG Campus 연동」**: 출처 = smeag-mart `PUSAN MART/docs/CAMPUS_APP.md`·`SMEADMIN_REFUND.md`·`api/src/campus.mjs`. 학번+PIN(4~6) 로그인, 안드로이드 카드 태그/사무실 6자리 코드(3일), PIN 5회→15분 잠금, 요청 11종 → `/campus-admin/` 접수→검토→승인→완료, 승인 시 이머니 1회 차감. **학생앱·이머니 DB(nbph…) ≠ smeag-bay DB → 자동 연동 없음**: 요청별 smeag-bay 수동 입력표 제공. SME REFUND(레거시 smeadmin 읽기 전용, student allowance 환불 카드 지급). 자동 연동·통합 승인함은 계획(기획 11-24).
  · **음원**: ElevenLabs 커넥터가 이 세션에서 끊겨 새 녹음 불가 → 내용 바뀐 1·2·7·8·12장은 브라우저 음성으로 읽음(옛 음원은 `artifacts/ops-manual/audio_old_v2/` 보관), 총정리 음원은 ch12→ch13 재번호. 재녹음 대본 `artifacts/ops-manual/narration_todo.json`(10파일).
  · 아티팩트 같은 URL Version 3. 검증: 헤드리스 1280/390px 넘침 0·콘솔 오류 0·13장·비교박스 10·비교표 17행·L 전환.
  · 같은 날: 사용자 지시 "진행사항을 한글로 항상 보여주기" → 메모리 feedback_show_todos 갱신.
  · **(v4, 같은 날)** 요청 "음성 호프 나레이터로 변경 · 스피드도 영어와 한글 나레이터 · 영한키": 플레이어에 **「⇄ 한/영 L」 버튼** 추가, **한국어·영어 나레이터 스피드 따로 저장**(opm-speed, 언어 전환 시 각자 값 복원) + 빠른 선택 0.85/0.95/1.05/1.15. 빌드 스크립트 `docs/build-ops-manual.py` 신설. 검증: KO 1.15·EN 0.85 각각 유지, L키·버튼 전환, 새로고침 후 유지, 390px 넘침 0, 오류 0. Version 4. **Hope 재녹음(1·2·7·8·12장 10파일)은 ElevenLabs 커넥터 미연결로 대기.**
  · **(v5, 같은 날)** 총 재생시간 표시: 플레이어 「총 ≈13:10 (13장)」(현재 스피드 기준) + 장 제목 옆 ⏱. 음원은 afinfo 실측(빌드 시), 없는 5개 장은 Hope 실측 속도(KO 6.62·EN 16.21 글자/초)로 추정해 ≈ 표시. 1.0× 기준 KO 12:31 · EN 11:23. Version 5.
  · **(v6, 같은 날)** 학생앱 실제 화면 7장 12장에 수록(`artifacts/ops-manual/img/campus_*.png`): 로그인·처음 사용·campus-admin 은 라이브 그대로, 홈·신청·픽업·지갑은 라이브 앱 코드 + Playwright 로 API 응답만 샘플 데이터로 대체(실학생 정보 없음, 라이브 쓰기 0건). **라이브 config 실측 = 그룹 생활/퇴실/학업, 신청 11종에 공항 드롭 없음·픽업은 퇴실 탭**(로컬 소스와 다름) → 12장 표 수정, 센딩은 창구 접수(미정). Version 6.

## 2026-12-09 운영 매뉴얼 v7 — 프레젠테이션 레이아웃
- 기본 화면을 슬라이드형으로 변경: 표지 1장 + 장(13)마다 슬라이드 1장, 하단 슬라이드 바(◆·01~13, 제목, ◀▶, ⛶ 전체화면).
- 조작: ←/→·PageUp/Down·스와이프 넘김, Home 표지, End 마지막, F 전체화면, P 문서 보기↔슬라이드 전환(opm-mode 저장), Space 나레이션(전체 듣기 시 슬라이드 자동 넘김).
- 슬라이드 모드에서 플레이어 축소(음성 안내 줄·음성 설정 숨김, 모바일은 피치·스피드 칩·한/영 토글 숨김).
- 구현: docs/build-ops-manual.py 에 PRES_CSS/PRES_JS 추가(render·mark 래핑). 데스크톱 1440·모바일 390 헤드리스 확인, 오류 0.
- 아티팩트 Version 7 게시. 호프 미녹음 5개 장(1·2·7·8·12)은 일레븐랩스 커넥터 재연결 대기.
- **2026-12-10 2일 연장 방배정 시나리오 테스트(롤백)**: 실제 학생 #98937(F, CAPITAL3 518 Bed4, 퇴실 12-26; 같은 침대에 #100675 가 12-27 입실)로 12-28까지 2일 연장 가정. 라이브 DB에서 `room_move_validate/create/confirm/complete`·`bed_timeline` 를 한 트랜잭션으로 실행 후 ROLLBACK(종료 후 room_moves·room_assignments 0행 확인, 구전산 무관).
  · 결과: 원래 침대 Bed4 = OCCUPANT_NOT_LEFT 로 차단·저장 거부 / 같은 방 Bed1 = 저장(PLANNED, 배정 PENDING 12-27~28) / 같은 멱등키 재전송 = replayed(중복 없음) / 12-27 13:30 완료 = Bed1 ACTIVE [12-27,12-29). → 임시방(레코드룸) 경유 없이 연장분만 날짜 지정 배정됨.
  · ⚠ 발견: 예정일(12-27) 전에 complete 하면 배정 시작이 완료 시각(12-10)으로 당겨져 12-10~12-26 동안 1인 2침대로 보임. 개선 후보 = 예정일 전 완료 차단/경고.
  · 인포그래픽(평면도+침대×날짜): artifacts/extension-2day-dorm.html → https://claude.ai/artifact/2u5CdJoaJNzU6dYaNwVS9h (비공개)
- **2026-12-10 (이어서) 뒤에 신입 없는 2일 연장 + 구전산 임시방 관행 확인**: #101116(F, CAPITAL4 530 Bed4, 퇴실 12-18, 12-19~23 공실)로 같은 침대 12-19~12-20 연장 롤백 테스트 → 차단·경고 없음, 확정·완료 정상, 타임라인 = 원예약(~12-18) + 연장(12-19~20) 같은 침대. 롤백 후 0행.
  · 구전산 데이터: legacy.room_move 의 TEMPORARY/RECORD ROOM 경유는 2017년 285건 정점 → 2020년 12 → 2021~25년 거의 0 → 2026년 2건(둘 다 방막기용 가짜 학생: Johnny_single_use, Male Room Blocking ID). 실제 연장 사례 SHANG BOWEN(98597→연장 레코드 100134, now_status=extend)은 임시방 없이 337 Bed4(06-14~20)·Bed1(06-21~27)로 바로 예약. 구전산 PHP 소스는 저장소에 없고 삭제된 예약은 흔적이 남지 않아 '임시방→방삭제→재설정' 절차 자체는 데이터로 확인 불가.
- **2026-12-10 (이어서) 구전산 임시방 사용 시기·용도 분석 + 인포그래픽 갱신**: 임시방 4종 111침대(TEMPORARY 88·SPARTA RECORD 13·CLASSIC RECORD 5·CAPITAL RECORD 5). legacy.room_move 임시방 입실 488건: 2015 20 → 2016 75 → **2017 285(정점)** → 2018 50 → 2019 30 → 2020 12 → 2021~25 거의 0 → 2026 2(방막기 가짜 학생). 기간 기록 311건 중 퇴실 쪽 끝부분 260(84%, 그중 퇴실일 당일 1박 163), 중간 41, 앞부분 10. 학생 상태 extend 는 433명 중 29명뿐 → 연장 전용이 아니라 '퇴실일 하루를 비워 같은 날 교대' 용도로 추정(구전산은 퇴실일도 예약일). 입실 488건 중 401건이 ±15분 내 다른 학생 이동과 동반. 현재 임시방 예약 33일분만 남음 → 사후 삭제. 2022년 이전 room_reserve 없음 → 재설정 단계는 검증 불가.
  · 인포그래픽에 B안(뒤에 신입 없음 → 같은 침대 연장, 530 Bed4)과 임시방 연도별·용도별 분석 섹션 추가, 재배포(같은 URL).
- 2026-12-11 신규등록 예상비용 — 단기 요금(1~3주) 미적용 수정: 1코스일 때 기준 주 수를 PERIOD(snWeeks)보다 코스 주 수(snCw0) 우선으로 변경(PERIOD 가 4주 이상으로 남아 있으면 코스 3주여도 ₩210,000×3 으로 나오던 문제 → 4주 금액×85%). 단기 요금 설명에 "4주 이상 수강생과의 형평성 때문에 주당 단가를 그대로 곱하지 않음" 문구 추가(KO/EN). 모바일엔 예상비용 화면 없음(해당 없음). **라이브 배포는 권한 거부로 미실행** — `cd deploy && vercel deploy --prod --yes` + `vercel alias set <url> smeag-bay.vercel.app` 필요.
- 2026-12-09 학생 I-CARD(목테스트 점수) — 학생 액션 메뉴에 「I-CARD」: 학생 카드 + 목테스트 점수표(수동 입력/수정/삭제, IELTS e-Test·TOEFL 모의고사 자동 동기화, 동기화 행 숨김/복원, 이름 별칭 매칭 ±14일). API `deploy/api/icard.js`, DB `migration/schema/student_mock_score.sql`(app.student_mock_score·app.student_exam_alias). Vercel env IELTS_DATABASE_URL·MOCKTEST_SERVICE_KEY 설정됨(12-09). (12-11 기록 보충 — 라이브 DB 테이블 적용 여부는 이 세션에서 DB 조회 권한이 없어 미확인)
- 2026-12-11 외부호텔 요금·커미션 규칙 정리(팀 손글씨 메모): 외부호텔 주당 KOR 60,000원·JAP 10,000¥·그 외 국가 $60(커미션 없음) / 일본 에이전시 중 커미션 원하는 곳은 22,000¥/주 + 기숙사비 커미션 지급. Payment 체크 → 인보이스 반영, 위치는 "PRE PAY(수수료제외)" 줄 요청. 신전산엔 ETC FEE 2 · HOTEL STAY 로 이미 대부분 구현됨. 미정: PRE PAY 는 TOTAL 에서 빼는 값이라 호텔비 반영 방식(별도 가산 줄?) · 22,000¥ 커미션 범위(호텔 할증 포함 여부) · 0/30/35% 직접 선택 여부 · 한국 커미션 옵션 · 모바일 호텔 섹션 없음. 인포그래픽: https://claude.ai/artifact/WwtcRw2uQQSE9iLGxCJZWK (비공개). 코드 변경 없음.
- 2026-12-11 커밋·푸시·배포: 단기 요금 수정 + 운영 매뉴얼 v3~v7 + I-CARD 를 함께 라이브 배포.
- 2026-12-17 레거시 메뉴 대비 미구현 점검: 메뉴 누락 0(7월 누락 9개 전부 메뉴 추가됨). 빈 골격 9(업무 5: AGENCY ADDR·AGENCY OUT·MC Report 1·3.수금관리·Update Rooms(new) / CMS 4) + 조회 전용 단순표 다수 + 수강등록 문서버튼 4종 placeholder. 정리: docs/MENU_GAP_2026-12-17.md
- 2026-12-17 **기숙사 > 2.1.미배정 학생 (방배정 대기)** 신규 화면(데스크톱 `R.unassigned` + 모바일 `M_unassigned`, 라이브 배포·검증). 레거시에는 수강등록관리의 「기숙사 미배정」 체크박스(`room_check`)만 있고 전용 화면은 없었음.
  · 대상: 상태 normal·checking·extend·holdinguse + 체류 미종료(END ≥ 오늘[마닐라], END 없으면 DEPA ≥ 오늘). 미배정 = 서버 HAS_ROOM false + 배치도 예약구간·신규배정(moveIn)에도 SID 없음(이름 매칭 미사용). 유학원 ID `room`(팀·직원·가족방 확보용 가상 계정 16건)은 기본 제외(데스크톱 체크박스로 포함 가능).
  · 화면: 입국일 순 D-DAY, KPI(합계·이미 입국·7일 이내·8~30일·31일+ — 클릭 필터), 캠퍼스·국적·성별·검색, 신청 객실(fee_dorm2)·인보이스 발행 여부, [방배정]→ROOM REPLACEMENT(모바일은 mvMoveOpen), 엑셀.
  · 서버 수정(`deploy/api/data.js`): HAS_ROOM = 레거시 room_reserve ∪ **app.room_assignments(PENDING·CONFIRMED·ACTIVE)** — 신전산에서 배정한 학생이 미배정으로 남던 문제 수정. students 캐시 스탬프에 room_assignments max(id)/updated_at 추가.
  · 라이브 결과(12-17): 미배정 61명(이미 입국 2 · 7일 이내 0 · 8~30일 41 · 31일+ 18), room 계정 포함 시 77. 데스크톱·모바일 동일 수치, 페이지 오류 0. 방배정 모달 열림까지 확인(저장은 하지 않음).
- 2026-12-17 레거시 빈 화면 5개 실구현·라이브 배포(smeag-bay → smeag-m5cy0w6yk): ①3.수금관리(student_list_pay) — studentsFull 납부칸(23~30)으로 필터(시작일·유학원·국적·상태·납부상태·수금방법·1/2코스·이름·기숙사미배정)+집계칩+엑셀, 수정=학생상세 PAY INFORMATION(기존 centerpay 저장) ②1.2 MC Report 1 — studentsFull 에 COURSE_DETAIL/WEEKS(33·34) 추가, 코스 구간별 시작일 기준(기본 오늘) ③AGENCY ADDR — 거래중 유학원 WEIGHT(학생수) 순 주소록(mb_addr1+2), ✎=유학원폼 ④AGENCY OUT — 레거시 규칙 mb_open=2(58곳)·제외일=mb_3 ⑤Update Rooms(new) — 위: 연도별 학비표 dorm 줄 편집(Lv9+, price_save), 아래: legacy.room_info 1,127실(/api/data parts=rooms 신설) + 올해 학비표와 다른 칸 노란색. 모바일 m/ 은 M_table 카드표로 같은 데이터(mvLg5Table). 레거시 원본 무수정. 로컬 핸들러(실DB)·헤드리스(데스크톱/모바일) 오류 0. 라이브 로그인 상태 API 확인은 미실시. 미커밋.

## 2026-12-17 junabeth 전용 화면(Weekly Report·Pick-up·Setup) — 시안만 (코드·DB 변경 0건)
- **요청**: junabeth 아이디 로그인 + Weekly Report / Pick-up Schedule / Setup Schedule 3개만 쓰는 별도 화면. "코딩하지 말고 브라우저로 먼저".
- **시안**: 스크래치패드 `junabeth-mock/index.html`(로컬 서버 127.0.0.1:8765, 가짜 샘플 데이터). 양식은 사용자 제공 엑셀 그대로: OneDrive `2026.11.23 WEEKLY REPORT.xlsx`(Students' status·graduate list·extend·ROOM CHANGE), `Downloads/Capital setup 2026Dec17.xlsx`(남색 헤더·NEW/Emergency/EXTEND/TRANSFER/ROOM CHANGE), `Downloads/pick up Capital Dec04 1.xlsx`(노란 헤더·도착일/항공편 병합·extension·HOLIDAY STAFF 표).
- **결정**: ① Search 버튼 = 업데이트(최신 smeadmin 재조회 + 직전 명단 대비 변경 표시 + 마지막 업데이트 시각), 별도 Update 버튼 없음. ② 항공 실시간 = **AviationStack 무료 플랜, 픽업 당일(PH) 도착편만** 조회(기존 `/api/flight` 프록시·Vercel `AVIATIONSTACK_KEY` 재사용), 다른 날은 "픽업 당일 조회" 표시, smeadmin 원본은 수정 안 함.
- **미정**: Weekly Report DEP. TIME 색(빨강/파랑/검정) 기준, 미성년 표시(엑셀=18 미만 노랑), Teams 메시지 2건 내용(로그인 필요로 미확인), junabeth 계정 실생성·서버 권한 차단 방식, 실제 구현·배포 승인.
- 2026-12-17 (이어서) **CAPITAL 주간 명단 1시간 변경 감지 알림** 설정: Claude Code 세션 예약(매시 :07, 세션 종료 시 소멸·30일 만료). 사용자 Chrome(smeadmin 로그인)에서 ROOM M-LIST(IN/MOVE)·student_tution_fee_list3/4(CAPITAL 객실) GET 읽기 → 직전 명단(브라우저 localStorage `claude_capital_watch_<목요일>`)과 비교 → 바뀌면 Claude Code 알림(PushNotification). 기준 12-17~12-23 39줄(M-LIST 19). 스크립트 scratchpad `alert/check.js`. 카카오톡은 사용자 카카오 개발자 앱·토큰 설정 전이라 미연결.
- 2026-12-17 (이어서) **카카오톡 알림 연결 완료**: 사용자 Kakao Developers 앱(talk_message 동의) → "나에게 보내기" 시험 메시지 200 OK. 키·토큰은 저장소 밖 `~/.config/smeag-alert/kakao.env`(600)에만, 화면 출력 없음. 전송 `~/.config/smeag-alert/kakao_send.py`(401 시 refresh 자동). 시간별 예약을 새로 걸어 CHANGED/ERROR 때 Claude Code 알림 + 카카오톡 동시 전송(매시 :07, 세션 한정·30일 만료). 12:2x 실행 결과 변경 없음(39줄).
- 2026-12-17 (이어서) **junabeth 전용 화면 실제 적용·라이브 배포**: ① DB `migration/schema/member_role.sql` 라이브 적용 — `app.member_role`(신전산 소유, 레거시 g4_member 불변) + `app.member_role_of`, junabeth=ops_schedule. junabeth 는 기존 구전산 계정·비밀번호 그대로 로그인. ② `api/auth.js` 세션에 role 포함(로그인·비번변경), ③ `api/data.js` 새 조각 `schedule`(legacy.room_move IN/MOVE/OUT 기준 CAPITAL 계열: newIn·checking·extend·roomChange·transfer·graduates·토요일 주차 status·dataAsOf), ops_schedule 은 schedule·pickup 만·회원 단건 403, ④ `api/edit|moves|blocks|icard` ops_schedule 403, ⑤ 신규 `deploy/ops/index.html`(Weekly Report·Pick-up·Setup, 엑셀 양식 재현, Search·Update=재조회+직전 명단 비교, 오늘 도착편만 /api/flight, .xls 내보내기·인쇄, EN/한, 모바일 반응형), ⑥ 데스크톱·모바일 로그인 시 role=ops_schedule → /ops/ 이동. 로컬 검증(실DB 읽기, 7월 주간): 신입 94·연장 7·방이동 12·이동 1·졸업(연장자 제외) / 학생·회원 조각 거부. 배포 dpl_4adHZ42… + alias smeag-bay 확인.
  · ⚠ **데이터 최신성**: 신전산 legacy 사본 = room_move·reserve_info 2026-07-13 덤프, student_info 등록 12-11까지 → 현재 주간 명단 비어 있음. 화면에 "데이터 최신 아님" 경고 표시. 해결 = 사용자가 .env 에 MYSQL_* (읽기 전용) 제공 → `migration/legacy_delta_sync.py --apply` 시간별 실행(대기).
  · 미완: LINE 담당자 알림(공식계정·담당자 시트 대기), DEP. TIME·sending 은 전산 필드 없음(수기).
- 2026-12-17 (이어서) **변경감지·카카오 알림 서버 이전(준비 완료, smeadmin 계정 대기)**: `deploy/api/watch.js`(smeadmin GET 읽기 → app.watch_snapshot 비교 → 바뀌면 카카오 나에게 보내기, 오류는 상태 바뀔 때 1회, 토큰 refresh 후 DB 저장, x-watch-secret 필수) + `migration/schema/watch_notify.sql`(watch_snapshot·notify_kakao·watch_log, RLS) 적용 + 카카오 토큰 DB 이관 + Vercel env WATCH_SECRET + Supabase pg_cron `smeag-watch-capital`(매시 07분, pg_net → /api/watch, `watch_cron.sql`). 배포·alias 완료, 호출 시험 = 비밀값 없으면 401, 있으면 NO_SMEADMIN_ACCOUNT. 남은 것: 사용자가 `vercel env add SMEADMIN_ID/SMEADMIN_PW production` → 재배포 → 실데이터 확인 후 로컬 예약 종료. MySQL: .env 의 MYSQL_HOST 가 웹(phpMyAdmin) 주소라 접속 불가 — 사용자 재확인 중(카페24 아님).
- 2026-12-17 (이어서) 신규 Lv10 계정 3개(accounting_kenneth·accounting_key·admin_choi) app.admin_users 생성(bcrypt, 최초 로그인 시 비번 변경 강제). 임시비밀번호는 git 제외 credentials/신규계정_임시비밀번호_20261217.csv 에만.
- 2026-12-17 (이어서) **학비 기준 연도 규정 변경 → 라이브 배포**: 사용자 규정 "2020 등록·2027 입교 → 코스변경은 2027 학비 금액차이, 환불은 2020 금액". ① `deploy/api/edit.js` feebase: 등록 연도 `price_list` + 입교(s_sdate) 연도 `entry_year`/`entry_list` 함께 반환, 저장(chgref_new) 시 서버가 `calc.entry_year`·`price_rule`(change/refund 별) 기록. ② `deploy/index.html` 변경·환불 신청서: 환불 = 등록 연도(기존 등록 금액) 그대로, 코스·방 변경 = 기존 ÷ 주 × 새 주 + (입교 연도 학비표 새 단가 − 기존 단가) × 남은 주. 🔒 배너·규칙·계산식·접수 기록 칩·학비표 화면 안내문 갱신. 모바일은 변경 신청서 없음(해당 없음). ③ 라이브 검증: #98381(2026 등록·2027 입교) → entry_year 2027, 2027 학비표 없음 경고; #97461(2025 등록·2026 입교) → entry_list 2026 단가 정상.
  · ⚠ 2027 학비표(app.tuition_price) 미입력 → 2027 입교자 코스변경 차액은 직원 직접 입력 필요. 첨부된 2019 학비표 PDF 4종(중국·대만/International/한국/일본)은 아직 미입력.
  · 확인 필요: 방(인실) 변경도 입교 연도 차액으로 구현함(규정 문구엔 코스변경만).
- 2026-12-17 (이어서) **계정 권한 조정**: 로그인 함수 `app.member_authenticate` 에 (b2) 분기 추가(신전산 임시비번 must_change 계정 → 로그인 후 비번변경 화면, 원본 백업 member_authenticate_live_backup_20261217.sql) — 사용자 승인 후 적용, accounting_kenneth·admin_choi 확인(accounting_key 는 실패 누적 15분 잠금). `member_levels_20261217.sql`: accounting_key Lv9·admin_choi Lv8(admin_users), Junabeth(레거시 아이디 대문자 J, Lv1) 오버라이드 Lv3, accounting_key·admin_choi·junabeth = ops_schedule(Weekly·Pick-up·Setup 전용). accounting_kenneth Lv10 전체 메뉴. 이관·동기화 버튼 = Lv10 전용(html.ops-lv10). 배포·alias 확인.
- 2026-12-17 (이어서) accounting_key: 스케줄 전용 역할 해제 → Lv9 전체 메뉴(이관·동기화 버튼 없음).
- 2026-12-17 (이어서) **서버 smeadmin 읽기 가동**: SMEADMIN_ID/PW 재입력 후 로그인 성공. 구전산 HTML 이 DOM 파서(node-html-parser)에서 끊겨 0줄 → 행/칸 직접 절단 파서로 교체(의존성 제거), 브라우저 방식과 39/39 일치 확인. pg_cron `smeag-watch-capital` 20:07(PH) 첫 실행 succeeded → /api/watch 200 NOCHANGE(39). 로컬 Claude 예약(abfa7b4e) 삭제 — 알림은 서버만.
- 2026-12-17 (이어서) **/ops/ 실데이터 연결**: `POST /api/watch?mode=live&from&to`(세션: 스케줄 역할 또는 Lv8+) → smeadmin M-LIST 4주·등록/연장 통합 실시간 읽기로 newIn·extend·roomChange·transfer·graduates·status 구성(미배정 등록자 추가, 방 없음·관리 → 메모). /ops/ Search·Update 1순위 smeadmin, 실패 시 DB 사본. 12-17~12-23 결과: 신입 12·연장 4·이동 3·졸업 42, 메모 Lee Eunchae. 과정명(course)은 smeadmin 목록에 없어 빈칸.
- 2026-12-17 (이어서) **2019 학비표 입력**: 사용자 지시로 PDF 4종(한국 ₩→p_kor, 일본 ¥→p_jap, 중국·대만 $→p_chi·p_twa, International $→p_vtn·p_rus·p_sa·p_mgl·p_etc)을 app.tuition_price year=2019 에 35행 upsert (`migration/seed/tuition_price_2019.mjs`, 재실행 가능). 주당 단가 = 4주 금액 ÷ 4 (1~3주 단기 요금 제외). 기숙사 1~5인실, ESL(14·169)/ESL-CAE(34)/ESL2·Speaking Master(46·71·170)/패밀리(58·60 child, 59 parents)/IELTS·PTE·TOEFL(Pre 16·43·48, 본과정 12개)/TOEIC(Pre 42, 600~900)/Business(52). 라벨은 2026 학비표에서 복사. 라이브 API op=prices&year=2019 확인.
- 2026-12-17 (이어서) **/ops/ 과정명(COURSE)·기간 채움**: smeadmin 수강등록관리(student_list.php) 출발일 범위+CAPITAL 재학생 목록 → 이름(영문/한글)으로 매칭, 남은 학생은 이름 검색 보완(최대 12명). 머리행 HTML 주석(<!-- 성적표 -->) 속 <td> 로 칸 수가 어긋나던 문제 → 주석 제거 후 파싱. 페이지 4개씩 동시 읽기. 12-17~12-23: 신입 12/12·연장 4/4·이동 3/3·졸업 42/42 과정명 채움, 응답 약 12초. 1시간 확인 NOCHANGE(39) 유지.

## 2026-12-17 /ops/ 이름 클릭 → 학생 수강정보 팝업 (Weekly Report · Pick-up · Setup)
- 요청: 졸업생 명단에서 이름을 누르면 수강정보를 보게 + 픽업·셋업도 동일하게.
- `deploy/ops/index.html`: 세 화면의 모든 이름 칸(졸업·연장·방변경 / 셋업 NEW·EXTEND·TRANSFER·ROOM CHANGE / 픽업 신입·연장·방변경·캠퍼스이동, 한글이름 칸 포함)을 클릭 가능(`.stu`)하게. 클릭 시 모달: 기본정보(국적·나이/성별·유학원·캠퍼스·객실) + 등록 내역(연수코스·시작~종료·주수·상태·납부·항공, 현재 수강 행 노란색) + 객실 이력.
- 데이터: 기존 `GET /api/data?stucourse=<이름>&sidx=` (읽기 전용, 직원 Lv8+ 또는 ops_schedule 역할). DB 변경 0건. 인쇄 시 링크 스타일 제거, ESC/바깥 클릭으로 닫기.
- 배포: smeag-bay 프로덕션 + `vercel alias set` 완료, 라이브 /ops/ 에 코드 반영 확인(비로그인 API 401 정상).
- 2026-12-17 (이어서) /ops/ 모바일 확인(390px 틀): 넘침 없음·표는 칸 안 가로스크롤·콘솔 오류 0. 수정: 상단 한 줄(부제 숨김·로그아웃 줄바꿈 방지), 메뉴 3칸 그리드. 이름·상태 숫자 클릭 팝업은 다른 세션 커밋 e2703f6 기능(유지). 배포·alias.

## 2026-12-17 /ops/ Weekly Report "Students' status" 숫자 클릭 → 명단 → 학생 수강정보
- 요청: New·Extension·Graduation 숫자를 누르면 해당 학생을 표로, 학생을 누르면 수강정보.
- 서버: `api/watch.js`(smeadmin 실시간)·`api/data.js`(DB 사본) 둘 다 status 각 주에 `from` + `lists{new,extension,graduation}` 추가 — 숫자와 같은 필터라 개수 일치(라이브 24/5/38·10/3/28·4/0/11·23/0/2 = 명단 길이 확인). data.js 응답 스키마 s6→s7.
- 학생 수강정보: `GET /api/watch?mode=stu&name=` 신설(세션: ops_schedule 또는 Lv8+) — smeadmin 수강등록관리(student_list stx) + ROOM M-LIST(stx, 2020~2030) 읽기만, 연락처·여권·생년·메모·상담/진단서 칸 제외. 실패/없음 → `/api/data?stucourse=` (DB 사본) 폴백.
  · 이유: 라이브 명단 144명 중 106명이 DB 사본(legacy.student_info)에 없음(동기화 지연) → DB만으로는 대부분 "없음".
- 화면(`ops/index.html`): 숫자 = 밑줄 버튼 → 모달 표(NO·Date·Nat·Name·Age·Sex·Room·Course·Period·Weeks·Agency) → 이름 클릭 → 기본정보 + 등록 내역(전체 이력) + 방 이력(IN/OUT 은 방, MOVE 는 이전→이후) · "명단으로" 뒤로가기 · ESC/바깥 클릭 닫기.
  · 다른 세션의 이름 클릭 팝업(`openStu`, .stu)과 함수명이 겹쳐 덮어쓰던 문제 → 이 기능은 `openDrillStu` 로 분리.
- 배포: smeag-bay 프로덕션 + alias. Playwright 라이브 검증: 12-19 New 클릭 → 24행 → 학생 클릭 → 등록 3건·방 이력 7건(smeadmin) → 뒤로 24행.
- 2026-12-17 (이어서) **1/2 주 신입 4명 표시 오류 수정**: ① smeadmin 페이지 번호가 '2~11, 19' 로 중간 생략 → 서버가 12~18쪽 누락. 최대 번호까지 빠짐없이 읽고 새로 보이는 번호로 확장(상한 80쪽). ② Students' status 주차를 (토-6, 토] → 그 토요일이 든 픽업 주간(목~수)으로(토·일·월 도착 신입 포함). data.js DB 경로도 동일. 결과: 12-19 주 12/4/42, 12-26 주 3/0/25, 01-02 주 92/1/8, 01-09 주 90/4/26. 12-31~01-06 조회: 신입 110(미배정 등록 포함)·과정명 92 채움, 응답 36초. 1시간 확인 NOCHANGE(39) 유지.
- 2026-12-17 (이어서) 사용자 지시 '신전산 데이터 참고 금지·구전산 데이터로만': /ops/ 명단·학생 팝업 2곳에서 /api/data(신전산 DB) 폴백 제거 → smeadmin 실시간(/api/watch mode=live·stu)만. 실패 시 오류 표시(DB 대체 없음). 서버 DB 사용은 알림 기록·카카오 토큰만.
- 2026-12-17 (이어서) **/ops/ 캠퍼스 선택**: 전체/CAPITAL/ENCANTO(smeadmin 값 SPARTA)/CLASSIC. 서버 liveSchedule(campus) — M-LIST s_campus·student_list campus_condition·방 판정 정규식 캠퍼스별, '전체'는 3캠퍼스 동시 조회 합산. 화면: 선택 저장(smeag-ops-campus), Setup 제목·Pick-up CAMPUS 칸·엑셀 파일명 캠퍼스 반영, 비교 기록 캠퍼스별. 12-31~01-06: CAPITAL 신입110·ENCANTO 117·CLASSIC 0·전체 227, 응답 11~21초. 1시간 알림은 CAPITAL 유지. 또: /ops/ 신전산 DB 폴백 제거(구전산 데이터만).
- 2026-12-17 (이어서) 이름 클릭 팝업 smeadmin 우선 확인: 이미 다른 세션 커밋 9abdf0d 로 smeadmin 실시간만 읽음(라이브 반영). 추가로 숫자 클릭 팝업과 맞춤 — 방 이력 BEFORE/AFTER → ROOM 한 칸(IN/OUT=방, MOVE=이전 → 이후, 구전산 IN 행은 방이 BEFORE 칸에 있어 AFTER 가 '-' 로 보이던 문제), 등록=시작일·방 이력=D-DAY 순 정렬. 작업트리의 다른 세션 미완성 엑셀 내보내기 변경은 빼고 HEAD+이 수정만 배포(alias). Playwright: LEE JUNGGIL 등록 2건·방 이력 4건 정상.
- 2026-12-17 (이어서) **/ops/ 엑셀 = 화면 그대로(.xlsx)**: HTML→.xls 방식은 엑셀이 '형식/확장자 불일치' 확인창을 띄우고 CSS 색·글꼴을 대부분 무시 → 화면 계산 스타일(글꼴·크기·굵기·기울임·글자색·배경·정렬·테두리)·병합칸·열폭을 옮기는 OOXML+무압축 ZIP 생성기로 교체(외부 라이브러리 없음). 화면 전용 항공 실시간 문구 제외, 제목 줄 가로 병합, 날짜는 글자 서식. 로컬에서 3종 내보내기→zip/openpyxl 검증·Quick Look 미리보기로 색 확인 후 배포.
- 2026-12-17 (이어서) **Weekly Report CHECK OUT 가져오기**: 'Next Week's Graduates' 양식(NO·NAT·NAME·ROOM·CHECK OUT [+메모]) .xlsx/.csv 업로드(📥 버튼, 브라우저 내장 압축해제로 xlsx 읽기) → 이름 매칭으로 졸업자 DEP. TIME 채움, will review 등 메모 빨강, 명단에 없는 이름 별도 표시. 저장 app.ops_checkout(주·캠퍼스 단위 교체, migration/schema/ops_checkout.sql 라이브 적용) · API /api/watch?mode=checkout(GET/POST, 세션). 로컬 시험 10줄 중 8 매칭 확인 후 시험 행 삭제. 배포.
- 2026-12-17 (이어서) **/ops/ 방 클릭 → 구전산 기숙사 현황판**: Weekly(졸업 Room·연장 Room/After·ROOM CHANGE)·Setup(BEFORE/AFTER)·Pick-up(ROOM·연장·방변경·캠퍼스이동)·숫자 클릭 명단의 방 번호를 클릭하면 새 탭으로 `smeadmin.com/gnuboard4/adm/room_stat3.php?year&month(그 행 날짜의 월)&center_gubun=all&gender=all&room_gubun=<g_idx>`.
  · g_idx 는 `GET /api/watch?mode=roomcats` 가 smeadmin 현황판 '방구분' 드롭다운을 읽어 1시간 캐시(구전산 데이터만). 같은 건물이 남/여로 나뉨(CAPITAL1/남자=68·/여자=71) → 학생 성별로 선택, 없으면 공용·첫 번째, 못 찾으면 전체 리스트 + 안내.
  · 표시: 점선 밑줄(인쇄 시 없음), 엑셀 내보내기는 칸 스타일만 써서 영향 없음. 새 탭은 그 브라우저에 smeadmin 로그인이 돼 있어야 열림.
  · 검증: 라이브 방 링크 46개, CAPITAL4·M·2026-12-18 → room_gubun=73 → 실제 Chrome 에서 '기숙사 현황 2026년 12월 CAPITAL4 425~' 표시 확인.
- 2026-12-17 (이어서) **방 클릭 → 학생 마지막 블록에 커서·드래그 선택**: 구전산 탭(다른 도메인)은 스크립트로 커서·선택을 줄 수 없어서, 방 클릭 시 **구전산 기숙사 현황판을 화면 안에 그대로** 띄움.
  · 서버 `GET /api/watch?mode=board&g=<g_idx>&y&m` — smeadmin room_stat3.php(그 건물·그 달, 1일~다음달 10일) 읽기만 → 줄마다 구분·방번호·인실(성별색)·이름(s_idx)·날짜칸(S 입실/E 퇴실/R 이동/I 사용, reserve_idx·room_idx).
  · 화면: 같은 방 번호 + 학생 이름(영문/한글) 줄에서 날짜로 블록 선택(퇴실·이전 방 = 그날 끝나는 블록, 입실·이후 방 = 그날 시작하는 블록). 블록이 창 끝까지 이어지면 다음 달로 넘어가 진짜 마지막 블록(최대 6개월). 블록 전체를 실제 선택 영역(드래그한 것처럼)+파란 음영, 마지막 칸에 포커스(커서)·가운데로 스크롤.
  · X 클릭 = 구전산 reserve_move.php 팝업, 이름 클릭 = student_room.php 팝업(기존 현황판과 같은 동작, 그 브라우저 smeadmin 로그인 필요). ◀ ▶ 달 이동, 'smeadmin에서 열기 ↗' 원본 탭.
  · 검증(Playwright 라이브): 졸업 X-101 이정길 → 12월 18칸 선택·마지막 12-18 E 포커스 / 신입 424 LIU XINYI(12-20 입실) → 2027-01 로 넘어가 01-16 E 포커스·16칸 선택.
- 2026-12-17 (이어서) **학생 팝업 방 이력도 클릭**: 이름 클릭 팝업·숫자 명단 학생 팝업의 '방 이력' ROOM 칸 → 같은 현황판(학생 블록 선택·마지막 칸 커서). M-LIST 규칙대로 IN=그 방 그날 시작 블록, OUT=그날 끝나는 블록, MOVE=이전 방(끝)·이후 방(시작) 링크 2개. 현황판을 팝업 위(z 60)로, ESC 는 맨 위 현황판만 닫음(아래 팝업 유지).
  · 검증(라이브): 이정길 방 이력 4줄 모두 → 12월 12-18 E(18칸)/2027-01 01-29 E(26칸) 포커스, ESC 후 이름 팝업 유지 / 숫자 명단 학생 → Amethyst(AM)_M 2027-01-30 E.
- 2026-12-17 (이어서) CHECK OUT 가져오기에 **PDF 지원**(pdf.js 4.10.38 Apache-2.0 을 deploy/ops/vendor/pdfjs 에 포함, PDF 고를 때만 로드) — 머리행 NAME·ROOM·CHECK OUT x위치로 칸 구분·y 근접 글자 한 줄. 사용자 PDF 42줄 전부 정확히 읽음, 졸업자 37명 DEP. TIME 채움(5명 명단 외 표시). 시험 행 삭제. **항공편명 클릭 → Flightradar24 항공편 페이지(새 탭)**: Pick-up·Setup PICKUP 칸, no need·TBA 제외. 배포.
- 2026-12-17 (이어서) **엑셀 셀 링크**: 내보낸 .xlsx 의 학생 이름 → https://smeag-bay.vercel.app/ops/#stu=이름 (로그인 후 수강정보 조회창, 읽기 전용·수정 칸 없음), 항공편명 → Flightradar24. OOXML hyperlinks + sheet rels. 로컬 검증 Weekly 46·Pick-up 42·Setup 26 링크, #stu= 진입 시 조회창 열림. 배포.

## 2026-12-17 신규 학생 등록: 재등록·나라별 조건 자동 대입 + 직원 가이드
- 요청: 등록 시 재등록 학생·나라별 조건을 가져와 한꺼번에 계산하거나 팝업으로 확인(재등록 → 입학금 10만원 면제, 일본인 환율 0.4), 운영하면서 직원이 배우도록 가이드 표시.
- 0.4 해석: DB 기록상 일본 학생 EXCHANGE RATE = 0.38(¥→₱), 그 외 $→₱ 55~61 → **일본 ¥→₱ 0.4 고정**으로 적용.
- 데스크톱 `openStudentNew`: RE-REGISTRATION 행(체크·🔎 지난 등록 찾기). 영문/한글 이름 입력(change) 시 `/api/data?stucourse=` 로 지난 등록 조회(cancel·paycancel 제외) → 있으면 팝업(지난 등록 표 + 직원 가이드) [같은 학생 — 입학금 면제] / [다른 사람]. 예상 비용 REGIST 취소선 → 0, 일본은 센터 납부 ≈ ₱(×0.4) 표시. 하단 「📘 적용 조건 가이드(직원용)」: 통화·학비표 연도·입학금(재등록)·단기 요금·센터 환율을 이유와 함께.
- 저장: 계산값을 함께 저장 — fee_regist1(재등록 0)·fee_class1·fee_dorm1·exchange_rate(일본 0.4), 재등록이면 STAFF COMMENT 에 `RE-REGISTRATION (prev #idx): registration fee waived`. 서버 STUDENT_COLS + `app.student_create` 허용칸 추가(migration/schema/student_create.sql, 라이브 적용).
- 수정 화면 CENTER PAY INFO: 일본 학생은 환율 비어 있으면 0.4, 단위 표기 ¥ → ₱ + 가이드 배지.
- 모바일 `mvOpenStudentNew`: 같은 재등록 조회(시트 안 확인 박스)·가이드·입학금/환율 저장.
- 배포 smeag-bay + alias. Playwright 라이브: JAP 'Hirose Keigo' → 팝업 3건 → 면제 → REGIST ¥15,000→0, TUITION ¥108,000, DORM ¥116,000, ₱89,600(×0.4), 가이드 정상, 콘솔 오류 0. (실제 저장은 실데이터 생성이라 시험 안 함.)
- 2026-12-18 학생 목록 DORM 칸: 방배정했는데 '방배정' 버튼만 보이던 문제 — 레거시 s_room 이 거의 비어 있고 신전산 배정(app.room_assignments)은 '있음' 판정에만 쓰였음. loadStudents ROOM(칸13)을 s_room → 신전산 배정(ACTIVE 우선·최근 시작) → 구전산 reserve_info 최근 순으로 채움(표시 전용, 원본 불변). 데스크톱·모바일 동일 칸 사용. 로컬 검증: 캡처 6명 모두 방 표시(hong seul CAPITAL3/518 등), 12,394명 중 9,907명 방 표시, 응답 약 2.9초. 배포.
- 2026-12-18 HOTEL STAY 커미션 규칙 수정(사용자 지시): 호텔 추가비용은 PRE PAY 성격(커미션 제외) → 호텔 금액 별도 커미션(호텔×정율%) 제거. 10,000¥(정상금액) = 입학금+수업료만 커미션, 22,000¥(w commission) = 입학금+수업료+기숙사비 커미션(commBase 에 dormTot 포함 유지). 안내 문구 KO/EN 갱신. 모바일엔 HOTEL STAY 화면 없음(해당 없음). HEAD+이 수정만 배포(다른 세션 data.js 제외)·alias·라이브 문구 확인.
- 2026-12-18 (이어서) PRE PAY 칸에 HOTEL STAY 금액 자동 표시(사용자 지시 '호텔 금액 더하기'): PRE PAY 입력칸(선불금 차감)은 그대로 두고, 그 아래 '+ HOTEL' 읽기전용 칸에 ETC FEE 2 호텔 금액 자동 채움 — TOTAL 에 더함·커미션 제외. 배포·alias. Playwright 라이브: JAP SHIMIZU ANO 22,000¥×16주 → + HOTEL 352,000, TOTAL 1,455,000¥(=15,000+556,000+532,000+352,000), 커미션 기준 학비+기숙사 1,088,000, 콘솔 오류 0.
- 2026-12-18 인보이스 수업료 상세가 '4 weeks-17'처럼 코스 ID로 나오던 문제: 신규 등록분은 fee_class2(코스 문구)가 비어 course_info(코스 ID) 로 폴백됨 → courseNameOf()로 코스명 변환(인보이스 courseTxt·LOA course·ROOM REPLACEMENT 코스칸). 모바일엔 인보이스 렌더 없음(해당 없음). 배포·alias·라이브 HTML 반영 확인.
- 2026-12-18 신규 학생 등록 PERIOD 양방향 자동계산(사용자 지시): 시작일+주수→종료일(시작+주×7−1), 시작일+종료일→주수(반올림, 1~52), 종료일+주수→시작일. 종료일 직접 수정 시 자동계산이 멈추던 endAuto 제거. 데스크톱·모바일 동일 적용, 배포·alias·라이브 반영 확인(12-20~01-02 = 2주).
- 2026-12-18 학생 정보 수정 화면(openStudentEdit) PERIOD 도 양방향 자동계산(사용자 지시): 주 수 텍스트 → 1~52 선택칸(smiWk), 시작/종료(smiSd/smiEd) 변경 시 신규 등록과 같은 규칙. 1코스면 코스 주 수(smiCw0)도 맞춰 비용 재계산. 모바일엔 학생 수정 화면 없음(해당 없음). 배포·alias·라이브 반영 확인.
- 2026-12-18 학생 정보 수정 화면 PERIOD 실제 저장 연결(사용자 지시): 신규 RPC app.student_period_set(migration/schema/student_period_set.sql, Supabase 적용) — legacy.student_info(Supabase 사본) s_sdate·s_edate·s_period(+1코스면 course_info_week) 갱신, app.change_log 기록(admin_ui:student_edit), write_audit 멱등. /api/edit op:'student_period'. SUBMIT 시 PERIOD 가 바뀐 경우만 저장·버튼 잠금·목록 행 즉시 반영, 날짜 변경 시 '기숙사 재설정 필요' 안내(기숙사 예약은 자동 변경 안 함). 구전산 MySQL 불변. 트랜잭션 롤백 테스트(갱신·로그·재요청 replayed) 통과, 배포·alias·라이브 확인.
- 2026-12-18 신규 계정 **recording_junabeth** 생성(app.admin_users bcrypt, Lv3, must_change=true) + app.member_role=ops_schedule(Weekly·Pick-up·Setup 전용). 임시비밀번호는 git 제외 credentials/신규계정_임시비밀번호_20261217.csv 에만. 운영 로그인 테스트 ok(must_change·Lv3). SQL: migration/schema/account_recording_junabeth_20261218.sql(비번은 psql 변수 주입).
- 2026-12-18 RECEIPT OF TUITION FEE 에 **PAYMENT RECEIVED 도장 항상 표시**(사용자 지시 "stamp 반영"): docReceipt 의 `d.paid?` 조건 제거 → 레거시 receipt_fee.html 과 동일하게 무조건 날인(2026-07-30 의 "완납일 때만" 의도적 이탈 철회). deploy/index.html·docs/design-admin/prototype.html 동일 적용(모바일엔 영수증 출력 없음). 라이브 smeag-bay 배포·alias set, 라이브 HTML 에 도장 마크업 확인.
- 2026-12-18 **테스트 모드: 과거 데이터 조회 전용**(사용자 지시 "과거 데이터 mysql에는 적용이 안 돼야 한다 · 단순히 조회만"): 점검 결과 운영 MySQL은 원래 미연결(deploy/api 의존성 pg 뿐, 레거시 PHP POST 없음). Supabase 사본 legacy.* 31개 테이블에 INSERT/UPDATE/DELETE/TRUNCATE 차단 트리거(app.legacy_readonly_guard / app.legacy_readonly(true|false), migration/schema/legacy_readonly.sql) 적용·차단 검증. 영향: student_period_set·student_create·student_change_set·student_change_create·center_pay_set 저장은 전부 롤백되고 /api/edit 가 423 "테스트 모드: 과거 데이터는 조회만 가능" 안내. 재이관만 `set local smeag.legacy_write='on'` 으로 우회. 운영 전환 시 `select app.legacy_readonly(false)`. cms.*·public.dorm_* 확장은 승인 대기. 배포·alias 완료.
- 2026-12-18 인포그래픽 **현재 데이터베이스 처리 관계**(deploy/db-flow-infographic.html, EN/한): 구전산 MySQL(쓰기 0·1회성 이관·watch 화면읽기) ↔ Supabase(app=저장, legacy=잠금, cms·dorm=조회·잠금 대기) ↔ /api 8개 ↔ 외부(모의고사DB·카카오·AviationStack), 저장 기능별 행선지 표·차단 흐름. 라이브 배포·alias 확인.
- 2026-12-18 **Pick-up Schedule 표기 정리**(사용자 지시, deploy/ops/index.html): ①CAMPUS 칸 ENCANTO=초록(#00b050, CAPITAL 은 빨강 유지) ②"No need" 도 항공편과 같은 초록(전 캠퍼스, Outsider 만 빨강) ③미성년자 나이 빨간색 구분 제거(픽업·셋업) ④ENCANTO 는 emergency room 남녀 통합 1칸(M · F, 셋업 "Emergency room : TBA"), Landline 칸 encanto ⑤PICKUP 칸 뒤에 붙은 에이전트 메모 중 "with husband pick up" 만 항공편 아래 표시(_add bed 등 나머지 숨김, 묶음 칸이면 해당 학생 이름 괄호). 모바일엔 이 화면 없음. 배포·alias·라이브(ENCANTO 12-17~23) 확인.
- 2026-12-18 Pick-up Schedule **Room change 표 COURSE 칸 삭제**(사용자 지시, 전 캠퍼스 공통 렌더): NO·Name·Before·After 만. 배포·alias·라이브 확인.

- 2026-12-19 **구전산 MySQL 직접 접속 점검**: `.env` MYSQL_HOST 를 phpMyAdmin URL → `smeadmin.com`(211.41.79.97) 으로 정정. 3306 포트 외부 개방 확인(nc OK). 로그인 시도 결과 `ERROR 1130 Host '112.208.65.74' is not allowed` — 계정(sunjae2117)이 접속 허용 호스트 제한. 해결 = 호스팅/서버 관리자에게 112.208.65.74 허용(또는 읽기 전용 계정 `'계정'@'%'`/특정IP 발급) 요청. 허용 후 `legacy_delta_sync.py` dry-run → 보고 → --apply.
- 2026-12-19 (이어서) phpMyAdmin 3.2.5 로그인 성공 → 서버 = MySQL 5.1.45, 호스트명 `hpdm-small-p5-0014.cafe24.com` (**카페24 호스팅 확인** — 12-17 '카페24 아님' 정정). 권한 = `sunjae2117@localhost` 만, DB 단위 ALL + 전역 USAGE(GRANT OPTION 없음). 사용자 승인 하에 `GRANT SELECT … TO 'sunjae2117'@'112.208.65.74'` 1회 시도 → `#1044 Access denied`(변경 없음). 해결 경로 = 카페24 호스팅 관리 화면의 DB 외부 IP 접속 허용 설정 또는 카페24 고객센터 요청.
- 2026-12-19 **기숙사현황 프리즈(❄) 기능 감춤**(사용자 지시, 추후 재사용 예정): 데스크톱 ❄ 프리즈 버튼·방막기 사유 FREEZE 옵션, 모바일 배치도 ❄ 버튼 숨김. 코드·기존 FREEZE 블록 표시/해제는 그대로 — `window.SMEAG_FREEZE=true` 로 재노출. 배포·alias·라이브 확인.
- 2026-12-19 **방정리·방이동 가족 보호 + 가족 함께 이동(가까운 방 추천)**(사용자 지시): `migration/schema/room_family_20261219.sql` 작성(Postgres 파서 문법검사 통과) — ① 가족 판별 `app.student_family`(명시 `app.family_groups/family_members` + 가족 구역 방에 함께 온 학생: 입학일 3일 이내·같은 유학원; TEMPORARY·RECORD·Commercial 은 가족 구역 아님) ② `app.room_move_validate` 를 래퍼로 바꿔(본문은 `_base` 로 이름 변경) **FAMILY_PROTECTED ⛔**(가족이 지내는 방에 가족 아닌 학생 금지) · **FAMILY_SPLIT ⚠**(가족 한 명만 떼어 이동) 추가, 가족끼리면 FAMILY_ROOM_MIXED 는 참고로 ③ `app.room_family_suggest` 같은 구역→같은 건물→같은 권역·층·방번호 차이 순 추천 ④ `app.room_family_move_create` 구성원 일괄 등록(하나라도 막히면 전부 취소, 가족 묶음 자동 등록). API `/api/moves` op `family_suggest`·`family_create`, 데스크톱 이동 모달·모바일 방이동 시트에 👪 패널. 프론트 배포·alias·라이브 확인. **DB 적용은 대기**(이 세션 DB 접속 권한 거부 — 적용 전까지 👪 패널은 안 뜨고 기존 동작 그대로).
- 2026-12-19 **방 이동: 중간 구간만 다른 방 → 원래 방 복귀**(사용자 요청 "한달이라도 중간 부분도 다른 방으로"). 이동 등록 모달에 「↩ 중간 구간만 이동 — 종료일 다음날 원래 방으로 복귀」 체크(데스크톱·모바일). 저장 시 서버가 나가는 이동(X→Y, 이동일~종료일)과 복귀 이동(Y→X, 종료일+1~퇴실일, depends_on=나가는 이동)을 **한 트랜잭션**으로 생성 — 어느 구간이든 막히면 아무것도 저장 안 됨. DB(app 전용, 라이브 적용): `app.room_moves.return_of_move_id` 추가, `room_move_validate(+p_from_override)`(복귀 구간 출발지=Y로 보정, 짝은 DUPLICATE_FUTURE 제외, 원래 가족실 복귀 시 FAMILY_ROOM_MIXED 는 참고로), `room_move_create`(return_to_origin/return_at), `confirm`(출발지 보정), `cancel`(나가는 이동 취소 → 복귀 연쇄 취소), `complete`(이미 조기종료된 레거시 구간 재연장 방지), COMPLETED 배정(이동해 나간 방에 머문 기간)을 student_current_bed·V2 겹침·bed_timeline·roomstat_overlay 에 포함(중간 구간 기록 유지). 적용 SQL: migration/schema/room_move_return_20261219.sql, room_move_return2_20261219.sql, room_move_return3_20261219.sql(정본 room_moves/room_validate/room_move_rpc.sql 동시 수정). 검증: 트랜잭션+롤백 DB 시나리오(X ~D+4 → Y D+5~15 → X D+16~퇴실, 복귀는 선행 완료 전 dependency_open, 취소 연쇄 OK), 로컬 실핸들러+실DB 화면 E2E(등록 2건·목록 ↩ 표시, 테스트 행 정리 완료). 배포·alias set·라이브 HTML 반영 확인(공용 계정 비밀번호 변경으로 라이브 로그인 화면검증은 미실시).
- 2026-12-19 (이어서) 방 이동 인포그래픽(deploy/room-move-infographic.html)에 **9. ↩ 복귀 이동** 섹션 추가(사용자 지시): X→Y→X 구간 막대(예 1/1·1/10·1/21~1/31), 나가는 이동①/돌아오는 이동②(depends_on·return_of_move_id), 규칙 4개(둘 다 통과해야 저장·순서 강제·연쇄 취소·중간 기록 보존), 원본 불가침 각주. 상단 pill·5번 메모에도 한 줄. 모바일 폭 레이아웃 확인, 배포·alias·라이브 반영 확인.
- 2026-12-21 **Ops 주간 리포트 기간 자동 전환**(사용자 지시): `deploy/ops/index.html` weekOf() — 목~수 주간에서 그 주 토요일이 지나면(일·월·화·수) 다음 주 목~수로 표시(예 12-21 월 → 24/Dec~30/Dec). 목·금·토는 이번 주 유지. 배포·alias·라이브 바이트 확인.

- 2026-12-21 **Weekly Report 졸업 누락 수정(연장생 최종 퇴실)**(직원 제보: 12/24–01/06 에 GE CHEN BO·NGUYEN ANH THU·ZHANG XIONGJIE·ZHAO XI CHENG 누락). 원인: 연장 등록분의 마지막 퇴실(OUT) 줄 COND 가 `EXTEND(연장)` → 졸업 판정이 연장으로 보고 제외. 수정(`deploy/api/watch.js`·`deploy/api/data.js`): 졸업 = OUT 후 3일 안에 같은 이름 입실이 없고 이후 연장 입실(IN·EXTEND)도 없는 경우(OUT 줄의 EXTEND 표시는 무시), M-LIST 조회 끝 +3일. 라이브 검증: 졸업 33→37, 정확히 4명 추가·기존 누락 0, WANG TINGLIN(12-26 퇴실→관리→01-03 연장 입실)은 졸업 아님 유지. 배포·alias 확인.
- 2026-12-21 **Weekly Report 졸업 = 수강 종료일 기준 + 퇴실일 교차확인**(사용자 지시). `deploy/api/watch.js` liveSchedule: 후보 = 재학생(CAPITAL) + 출발일 범위[오늘/기간시작 ~ 끝+14일] 등록(객실로 캠퍼스 판정) → 종료일이 기간 안이고 7일 안에 이어지는 등록·이후 연장 등록이 없으면 졸업(관리·보류·홀딩·취소·합방 표기 제외). 구전산 Period 검색은 시작일 기준이라 사용 불가 확인. 퇴실(OUT)과 교차: 날짜 다름 ⚠퇴실 MM-DD, OUT 없음 ⚠, 등록 못 찾음(과거 주) ⚠종료일?(퇴실 기준으로 포함·이름조회 최대 8명). 퇴실은 있으나 종료일 기준 졸업 아님 → 표 아래 빨간 안내. 라이브 검증: 12/24주 37명(퇴실 기준과 완전 일치·⚠0), 01/07주 46명 ⚠0, 01/21주 108명(⚠ Zhu Rui juan 퇴실 01-29 vs 종료 01-30), 12/10주 75명(LEE JUNGGIL 등 12-18 종료 후 01-04 재등록 3명은 졸업으로 맞게 포함). `ops/index.html` 표 ⚠ 표시·안내문(EN/한).
- 2026-12-21 **Weekly Report CHECK OUT 가져오기 보강**(직원 문의: 31명 전원 '졸업자 명단에 없음'·DEP. TIME 빈칸 → 원인 = 11/07 졸업자 파일을 12/24 주로 두 번 가져옴, 기능 고장 아님). ① 가져올 때 졸업자 명단과 대조, 일치 50% 미만이면 '다른 주 파일 같습니다' 경고, 저장 주 = 일치한 졸업자의 졸업일이 속한 목요일 ② 새 테이블 `app.ops_checkout_import`(파일별 기록: 주·파일명·줄·일치·올린 사람·시각) + 화면 📂 가져온 기록(보기·다시 적용·삭제, 적용 중 파일 삭제 시 직전 파일로 복귀), 기존 31줄은 기록 id 1로 이관(0/31 ⚠) ③ 조회를 from~to 기간 전체 주로(`mode=checkout&from&to`). 코드는 a98e3ab 에 같이 포함·배포됨, 라이브 확인(기록 목록·기간 조회 31줄·안내문).
- 2026-12-21 **Weekly Report 기간 고정 · CHECK OUT 기존 파일 계속 사용 체크박스**(사용자 지시). `deploy/ops/index.html`: ① 기간 옆 📌 기간 고정(localStorage smeag-ops-period-lock) — 켜면 새로고침·토요일 자동 전환에도 그 기간 유지, 검색·캠퍼스 변경 시 고정값 갱신, 이번 주와 다르면 노란 안내+[이번 주로] ② CHECK OUT 가져오기 옆 🔒 기존 파일 계속 사용(캠퍼스별 smeag-ops-cokeep:*) — 체크 시 적용 중 최신 파일 id 고정, 기간이 바뀌어도 그 파일 값으로 DEP. TIME 채움(이 기간 파일이 있으면 그 값 우선), 고정 파일 이름·주·채운 수 표시, 파일 삭제 시 경고. 라이브 배포(smeag-bay alias).
- 2026-12-21 **Weekly Report smeadmin 조회 부하 절감**(사용자 지시 — 같은 날 smeadmin 이 Cafe24 트래픽 초과(overTraffic 503)로 한때 차단됨, 대량 대조 조회가 원인 중 하나). `deploy/api/watch.js`: ① 결과 캐시(서버 메모리, 캠퍼스|기간 키) — 화면 열기 15분·검색·업데이트(fresh=1) 2분 안 결과 재사용, 같은 조건 조회 진행 중이면 그 결과를 같이 기다림 ② 한 번의 검색 = 로그인 1회 + 같은 화면 주소는 한 번만 읽기(캠퍼스 간 공유: 등록·연장 목록, 출발일 범위 수강등록, 이름 조회) ③ ALL 캠퍼스는 동시 3배 대신 차례로. `ops/index.html`: 버튼 검색만 fresh=1, 캐시 결과면 토스트에 조회 시각 표시(EN/한). Supabase 공유 캐시 테이블은 권한 문제로 미적용.
- 2026-12-21 **smeadmin Cafe24 봇 차단(CUPID 자바스크립트 쿠키 검사) 감지**. 트래픽 초과 뒤 smeadmin 이 모든 화면 대신 봇 검사 페이지를 돌려줘 Weekly Report 가 조용히 0명으로 나옴(11/07·12/12 주 대조 중 발견). 우회하지 않고 `deploy/api/watch.js` getPage·login 에서 검사 페이지면 `SMEADMIN_BOT_CHECK` 오류로 멈춤(빈 결과 캐시·빈 명단 변경알림 방지), `ops/index.html` 은 "호스팅 차단 상태, 잠시 뒤 다시" 안내(EN/한). 남은 수기 대조(11/07·12/12·12/19·01/02)는 차단 해제 뒤 진행.
- 2026-12-21 **CHECK OUT 가져오기: 여러 주가 든 PDF 를 주별로 나눔 + 지난 주 줄 숨김**(사용자 지시 "기간이 지난 것은 보이지 말고"). WEEKLY REPORT 26.pdf(6주치 169줄)가 12-24 주 하나로 저장돼 '졸업자 명단에 없음 133' 이 뜨던 문제. `deploy/ops/index.html`: ① PDF 페이지 제목 “Next Week's Graduates (YYYY-MM-DD)” 로 그 페이지 줄의 주(목요일) 결정 — 졸업자 대조보다 우선, 이런 파일은 '다른 주 파일' 경고 없음 ② 페이지마다 반복되는 머리행(NAME·ROOM…)·이름 앞 번호 제거 ③ '졸업자 명단에 없음'은 화면 기간 안 주의 줄만 표시(지난·다음 주 줄 숨김). 로컬 pdf.js 4.10.38 로 실제 PDF 검증: 169줄 = 11-07 31 · 12-05 28 · 12-12 28 · 12-19 42 · 12-26 29 · 01-02 11. 기존 저장분(12-24 주에 전부 들어간 기록 id 4)은 PDF 를 다시 가져와야 주별로 나뉨.
- 2026-12-21 **Ops 엑셀 내보내기 하이퍼링크 삭제**(사용자 지시). `deploy/ops/index.html` buildXlsx(Weekly Report·픽업·셋업 공통): 학생 이름(→ /ops/#stu=)·항공편 셀 하이퍼링크를 더 이상 넣지 않음(시트 rels·<hyperlinks> 생략). 글자·서식은 그대로.
- 2026-12-21 **Cafe24 봇 차단 해제 확인(사용자 설정) → 수기 졸업명단 4주 대조 완료**(WEEKLY REPORT 26.pdf vs smeadmin 종료일 기준, 주당 1회·2분 간격). 11/07 31명 중 27 일치(수기만: 연장 3·YU HWISEONG — 11-07 퇴실 후 11-15 연장 입실이라 졸업 아님 / 시스템만 7: 사우디 4명·ERI YAMASHITA·GONG CHENGFENG·WANG ZIQI) · 12/12 28명 중 24(수기만: 연장 3·ENKHBAYAR — 12-05 종료 / 시스템만: LEE SANGHEON·Masaki SHIMAMURA·MEGURO TAKASHI) · 12/19 42명 중 41(수기만: OMAR 연장 / 시스템만 7: LEE 가족 3·Kristina Votchal·Matvei Tepaikin·MORI REINA·SHIGEHISA ANDO) · 01/02 11명 중 9(수기만: HATOYAMA 형제 — smeadmin 등록 취소).
- 2026-12-21 **비자 안내(여행·공휴일) 신규 + 인포그래픽**(사용자 지시: 4주 학생 입교 전/졸업 후 여행 시 비자 안내, 필리핀 공휴일 겹침 확인, "인포그래픽으로 안내"). 실측: 입국일(DEPA)=수업 시작일(주로 일), 종료일 주로 토 → 4주 = 28일 체류, 무비자 30일 대비 여유 2일. ① 공용 로직 `deploy/visa-guide.js`: 국적별 무비자(한·일·태·러 30, 베 21, 대만 14⚠, 중국 14 연장불가, 몽골 비자확인 — 참고값), 총 체류일 판정(불필요/1차 연장/59일 초과 연장+I-Card/사전 비자), 연장 마감 = 무비자 만료일이 토·일·국가 공휴일(이민국 휴무)이면 직전 영업일, 여권 접수 권장 = 영업일 5일 전, 공휴일 = 2026-12 + 2027 Proclamation No. 1427(이드 2건은 추정·미공포) + 2027 CAPITAL 포스터(휴강·특별수업), 한/영 학생 안내문 생성 ② 데스크톱 STUDENT'S › **1.6 비자 안내** (KPI·필터·판정표·✈ 여행·안내 모달: 실제 입·출국일/메모 입력, 안내문 복사, 인포그래픽 열기) ③ 모바일 m/ 동일 화면(카드·시트) ④ `deploy/visa-infographic.html`(EN/한): 사례 3개 타임라인, 처리 4단계, 국적표, 연장 규칙, 2027 달력(이민국 휴무 vs 학교 휴일) + 공휴일표, 계산기(쿼리로 학생 값 채움) ⑤ `deploy/api/visa.js` + `migration/schema/student_visa_travel_20261221.sql`(app.student_visa_travel) — **테이블 생성은 권한 승인 대기**: 그 전까지 API 503 table_missing → 여행 일정은 브라우저 localStorage 저장(화면에 표시). 라이브 배포·alias·Playwright 검증(콘솔 오류 0, 대상 482·조치 필요 39·1차 연장 32, 모바일 카드 표시, 인포그래픽 33일→연장 판정).

### 2026-12-21 (추가) 비자 여행 일정 서버 공유 저장 개통
- 사용자 승인 후 `app.student_visa_travel` 테이블 생성(migration/schema/student_visa_travel_20261221.sql, anon·authenticated 권한 회수).
- /api/visa 라이브 검증: 저장→목록→역순 날짜 400(bad_range)→빈 값 저장 시 삭제 정상. 테스트 행은 삭제함.
- visa-guide.js: 서버 목록을 기준으로 사용(다른 직원의 삭제 반영), 테이블 생성 전 브라우저에만 저장했던 항목은 1회 서버로 올리고 로컬 사본 삭제. 서버 저장 성공 시 로컬 사본 남기지 않음.
- 배포 smeag-q2e5iqakq → smeag-bay alias. 브라우저 확인: 1.6 화면 칩 "Travel dates: shared on server", 페이지 오류 없음.

### 2026-12-21 (추가) 비자 안내 = 운영팀 전용으로 잠금
- 결정: 학생 상세에는 비자 버튼을 넣지 않는다. 열람 = 관리자 Lv8+ 와 Ops 계정(ops_schedule 4개). 저장·학생 목록 = Lv8+ 만.
- 시뮬레이터 /visa-infographic: 정적 파일 제거 → 원본 pages-src/visa-infographic.html, `node pages-src/build-visa-page.mjs` 로 deploy/api/_visa-page.js 생성,
  vercel.json rewrite(/visa-infographic, /visa-infographic.html → /api/visa?op=page)에서 세션·권한 확인 후에만 HTML 반환. 비로그인 401, 권한 없음 403 안내 페이지.
- /api/visa: 조회 기준 Lv7 → Lv8 로 상향, Ops 계정은 page 만 허용(list·save 403).
- 데스크톱/모바일 메뉴 1.6: lv:8 속성으로 Lv8 미만에서 숨김·직접 진입 시 "접근 권한 없음". /ops/ 사이드 메뉴에 "Visa Guide (simulator) ↗" 추가.
- 검증(라이브): 비로그인 /visa-infographic·.html 401, api 하위 경로 404 · master(Lv10) 페이지 200·메뉴 표시(데스크톱·모바일) · manager(Lv7) 페이지 403·메뉴 숨김 · Ops/유학원은 로컬 핸들러 테스트(Ops 페이지 200·list/save 403, 유학원 403).

### 2026-12-21 (추가) 변경·환불 신규 접수 → 별도 테이블 저장
- 증상: hong seul(#900000005, 12-18 신규 등록)의 변경/환불이 「변경·환불·홀딩 접수」에 안 나옴. 원인 = 12-18 테스트 모드 잠금 후 신청서 저장이 legacy.student_change INSERT 에서 막혀 아예 저장되지 않았음(목록 버그 아님).
- 사용자 결정: 신전산 접수는 별도 테이블에 저장. `migration/schema/change_refund_app_table.sql` 적용:
  app.student_change(legacy 와 같은 모양, 900,000,001~) + 뷰 app.v_student_change(legacy ∪ app).
  student_change_create → app 테이블 INSERT · 중복확인은 뷰. student_change_set → 행이 app 쪽이면 app UPDATE(과거 행은 계속 잠금).
  확정 시 코스 자동 변경(legacy.student_info)은 잠금이면 건너뛰고 확정만 저장(course.reason=legacy_readonly, 화면 안내 문구 추가).
- API: data.js(목록·스탬프)·edit.js(지난 접수 ETC 이력)가 뷰를 읽음. 모바일엔 해당 화면 없음.
- 검증: DB 트랜잭션(롤백) 안에서 hong seul 접수 생성→뷰 표시→수금완료 확정(코스 건너뜀) 정상. 라이브 배포 smeag-c1kf8o53u → smeag-bay alias, 로그인 후 /api/data?parts=chgref 2,248행 정상.
- 남은 점: 신규 학생 등록(student_create)도 legacy.student_info 에 쓰므로 현재 잠금으로 막힘 — 같은 방식 전환 필요 여부 미정.

### 2026-12-21 (추가) 신규 학생 등록 → 별도 테이블 저장
- 사용자 결정: 변경·환불과 같은 방식. `migration/schema/student_info_app_table.sql` 적용:
  app.student_info(legacy 와 같은 모양, 900,000,001~) + 뷰 app.v_student_info(legacy ∪ app) + 뷰 INSTEAD OF UPDATE 트리거
  (행이 app 쪽이면 app, 아니면 legacy UPDATE → 과거 학생은 계속 LEGACY_READONLY).
  student_create → app.student_info INSERT. 함수 8개(bed_timeline·center_pay_set·room_move_validate·roomstat_overlay·student_change_create/set·student_create·student_period_set)와
  뷰 4개(masked.student_info·public.v_students·app.v_student_stay·app.v_room_moves)가 모두 합친 뷰를 읽음.
- API: data.js 20곳·edit.js 5곳·icard.js 1곳 legacy.student_info → app.v_student_info (student_info_invoice 는 그대로).
- 검증(DB 롤백 트랜잭션): 신규 등록(app 쪽 저장)→기간 변경→센터수납→코스변경 접수→수금완료 확정 시 코스 자동 변경까지 정상. 과거 학생 기간 변경은 여전히 LEGACY_READONLY.
  라이브 배포 smeag-bvqahtmxq → smeag-bay alias, 로그인 후 students(12,394명, 웜 2.5~3초)·chgref·roomstat·pickup·deposits 200.
- 12-18 이전 신규 학생(900000001~5, hong seul 포함)은 legacy 사본에 그대로 남아 있어 수정은 잠금 대상.

### 2026-12-22 새 데이터 저장 방식 인포그래픽(호프 나레이션)
- `deploy/new-data-space-infographic.html` (EN/한, 기존 인포그래픽 템플릿): 왜 바꿨나(12-18 잠금 → 저장 실패, Hong Seul) · 동작 방식(과거 데이터 잠금 + 신전산 새 공간, 화면은 합쳐서) · 신규/과거 학생별 가능 작업표 · 기억할 점(12-18 전 테스트 학생 5명) · 검증.
- 나레이션 ElevenLabs Hope(Natural, Clear and Calm, eleven_multilingual_v2): audio/new_data_space_hope_ko.mp3(1:42) · _en.mp3(1:36).
- 「변경·환불·홀딩 접수」 헤더에 「🗄 새 데이터 저장 안내」 버튼 추가. 로컬 Chrome 렌더 확인(오류 0).

### 2026-12-22 방배정 후 자동 새로고침
- 원인: 저장 후 `mvRefreshBoard()`가 배치도(roomstat)만 재조회 → 미배정 목록·수강등록 화면(학생 데이터의 객실·HAS_ROOM 판정 사용)은 ↻ 전까지 그대로였음.
- 데스크톱: `mvRefreshBoard()`가 roomstat + students + 현재 화면 조각을 강제 재조회 후 renderMain. 배치도 [이동 등록] 콜백도 같은 함수로 통일. 미배정 화면 안내문 "저장 직후 자동 새로고침"으로 수정.
- 모바일: `mmRefresh()`에 현재 화면 조각 재조회 추가(기존에도 roomstat+students는 재조회).
- 배포: smeag-a2909kipn → smeag-bay alias 설정, 라이브 데스크톱·모바일 반영 확인.

### 2026-12-22 입학금 커미션 = 커미션 비율 적용
- 요청: 입학금도 커미션 비율 반영. 학생 인보이스에는 비노출, 유학원(에이전시) 인보이스에만 표시.
- `COMM_DEFAULT.regist` = 전 국가 `'rate'`(학비와 같은 정율%·유학원 계약율). 예) KOR 12% → ₩100,000×12% = 12,000 · JAP 30% → 4,500¥ · CHN 10% → $10. 유학원 입학금 정액(ACHIEVE GOAL 10,000¥)은 계속 우선.
- 규칙 v3 승격: 브라우저 저장본의 구 기본값(KOR 100 · 그 외 30)만 'rate' 로 변경, 직접 바꾼 값은 유지. COMMISSION RULES 화면 안내문·예시 갱신.
- 인보이스: 입학금 커미션·커미션·유학원 합계 줄은 기존대로 유학원용에만(`if(ag)`), 학생용은 비용·합계만 — 코드 확인(수정 불필요).
- 배포: smeag-bay alias 설정, 라이브에서 새 규칙 반영 확인.

### 2026-12-22 그 외(다른 에이전시) 입학금 커미션 0·30·35% 빠른 선택
- 요청: 다른 에이전시(그 외) 입학금 커미션 옆에 0%·30%·35% 반영.
- COMMISSION RULES → 🎫 입학금 커미션 표의 "그 외 (다른 에이전시)" 행에 칩 버튼 추가: `0% → $0` · `30% → $30` · `35% → $35` · `나라 정율%`(rate).
- 칩 클릭 → 입력값 설정 + 예시 계산 즉시 갱신, **저장**으로 확정. 현재 값 칩은 강조 표시. 계산 로직(calcComm)은 그대로(0 → 커미션 0 확인).
- 모바일(m/)에는 COMMISSION RULES 화면이 없어 대응 없음.

### 2026-12-22 SME 등록(유학원 ID sme) = 커미션 0
- 요청: SME 에이전시로 등록한 건은 커미션 계산 반영 안 함 → 대상 계정은 `sme`(SME 등록) 하나로 확정.
- `COMM_DEFAULT.noComm=['sme']` 추가(브라우저 저장본에 없으면 기본값 보강). `calcComm`이 유학원 ID가 noComm에 있으면 학비 정율·코스·빌딩·입학금 커미션을 모두 0으로 반환(`noComm:true`).
- 학생 COMMISSION INFO에 "[SME 등록 — 커미션 없음]" 표시, COMMISSION RULES 안내문에 규칙 명시. ETC 커미션(수동 입력)은 입력값 그대로.
- 검증: sme/SME → 0, smeag 등 다른 계정은 기존대로 계산.
- 모바일(m/)에는 커미션 계산이 없어 대응 없음.

### 2026-12-22 준원장님 교육(12/22) 요구사항 완료보고서
- 병렬 감사(7) + 교차 검증(7) 워크플로로 요구사항 8건·세부 29개 판정. 보고서: docs/2026-12-22_준원장님교육_요구사항_완료보고서.md
- 결과: 완료 3 · 일부 15 · 미착수 11. 신규 1(센터 생성)·2(코스별 캠퍼스)·4(클래식 숨김) 미착수, 3·5·6·7 일부, 8 커미션은 12-22 기본값(전 국가 정율%)이 교육 문서(한국 입학금 전액·30%)와 달라 결정 필요.
- 공통 원인: 코스·방·센터 원본이 legacy.*(12-18 조회 전용) → app.centers/dorm_sections/rooms/course_centers 새 테이블 + 합친 뷰 필요.
- 한계: 운영 Supabase DB 직접 SELECT 불가(MCP에 smeag-mocktest만 보임) → 코드·스키마 기준 판정.

### 2026-12-22 신전산 반영 항목(교육 녹음 정리본 11개 장, 75개 항목) 완료보고서
- 병렬 감사 7 + 교차 검증 6 워크플로로 판정. 보고서: docs/COMPLETION_REPORT_2026-12-22.md
- 결과: 완료 9 · 부분 완료 23 · 미착수 24 · 원장님 확인 필요 10 · 신전산 밖 9.
- 완료: 1.5 상단 메뉴 유지, 3.6 Parent Agreement 없음, 3.7 등록번호 연도 자동, 4.4 보기·다운로드 동일, 4.K2 커미션은 에이전시용에만, 6.6 Period 검색 기준, 7.1 변경환불 영문 검색, 7.2 서류 자동 계산, 9.1 환경설정 메뉴 정리.
- 우선 6건: 권한(2.x) 미착수·부분 완료, 통계(6.3·6.4) 부분 완료·미착수, 인보이스 4.1 부분 완료(feebase 로딩 전 발행 가드 필요), 방막기 5.1 부분 완료·성별 색 5.2 미착수, 캠퍼스별 코스 3.1 미착수, 현지납부 미납 4.2 미착수.

### 2026-12-22 우선 6건 병렬 구현·배포 (브랜치 integ/1222-top6 → smeag-bay)
- 워크플로: 6건을 git 워크트리로 병렬 구현하고 건별 리뷰. 통합 후 리뷰에서 나온 문제를 고침. 메인 폴더에 다른 세션의 센터 관리 작업(커밋 전)이 있어 별도 워크트리에서 통합·배포.
- 권한: COMMISSION·COMMISSION RULES·EACH NATIONALITY·DORM LIST는 Lv10만. 기숙사현황은 Lv7 이상. 유학원 계정(Lv1~5)은 로그인하면 MY PAGE로만 감(모바일은 /?pc=1). 유학원 목록(agencies)은 Lv7에게 열되 계좌·커미션 칸은 Lv8 미만에게 빈값.
- 통계: 공통 enrolledToday(오늘 재학 + NORMAL·EXTEND·HOLDING·HOLDINGUSE, 방막기 행 제외)로 POPULATION·POPULATION2·STDNT STATUS 숫자가 같아짐. STDNT Fullsize·Encanto·Capital을 실제 데이터로 만듦. Classic 메뉴는 숨김. 라이브 12-22 기준 재학 185명(ENCANTO 131, CAPITAL 54).
- 인보이스: feebase 조회가 끝나기 전·실패 시 발행과 PDF 출력을 잠그고, 발행 직전에 recalc. 권한이 없는(Lv7) 경우는 예전처럼 화면값으로 출력. 등록 비용이 없으면 확인을 한 번만 받음.
- 방막기: app.room_blocks.use_per(2인실용·3인실용) 추가(migration/schema/room_blocks_use_per_20261222.sql, 적용 완료). 가짜 학생 판별: uhak_id ^rooms?, 또는 이름 패턴(_twin/_triple/_single/_quad use, BLOCK, 방막기). 이 행은 통계에서 빼고 이름을 검정으로 표시. 이름 색은 남 파랑·여 빨강.
- 코스: 캠퍼스를 고르면 그 캠퍼스 코스만 보임(유학원 신청 폼, 관리자·모바일 신규 등록 폼). 실제 등록 기준으로 캠퍼스 태그를 보정(56=공통, 93·167·171=ENCANTO, 169·170=CAPITAL). 여러 캠퍼스 등록 시 코멘트에 적어 달라는 안내 문구 추가.
- 현지납부비: LOCAL FEE UNPAID 목록(연장 시작 전·납부 기록 없음, Lv8 이상)과 학생 상세 배지. pay_* 입력이 2020년 이후 0건이라 판정 기준은 원장님 확인이 필요함.
- 라이브 검증(Playwright): master·admin1·subadmin·manager 네 계정 모두 메뉴가 레벨대로 보였고, Lv7의 commission·localfee 요청은 403, 페이지 오류 0건. 배포 smeag-a1nmadnwk → 별칭 smeag-bay.

### 2026-12-22 센터·구역·방 신전산 테이블 (요구 1·4·7) — 병렬 구현
- DB(라이브 적용, migration/schema/centers_rooms_app_20261222.sql): app.centers(E CAPITAL·S ENCANTO 활성 / C CLASSIC·F SPARTA·P PREMIUM 숨김),
  신규분 app.room_category/room_info/room_list(900,000,001~), 과거분 덮어쓰기 app.room_*_ovr, 합친 뷰 app.v_room_category/v_room_info/v_room_list,
  app.v_bed·v_room_moves 가 합친 뷰를 읽도록 교체. RPC center_save·section_save·room_create(4주÷4 또는 학비표 단가, 침대 자동 생성)·room_set_state(배정 있으면 ROOM_OCCUPIED). 멱등키 + app.room_admin_log.
  롤백 시험(베이드림→구역→B101 4인실→과거 방 NO) 후 적용, 과거 침대 2,797개 동일 확인.
- API(edit.js): GET op=centers·rooms_admin(Lv8), POST center_save·section_save·room_create·room_state(Lv9). data.js legacy.room_* 23곳 → app.v_room_*, 센터 이름 app.centers 조회, room_admin_log 를 캐시 스탬프에 포함.
- 데스크톱: 새 메뉴 「Centers & Rooms」(Update Rooms 아래) — 센터 추가·이름/순서·숨김 토글, 구역(이름/성별 M·F·공용, 순서, 표시), 방 생성, Update Rooms CHECK 칸 YES/NO(배정 있으면 화면 내 [그래도 NO 로]).
  센터 선택지 DB화: 입력용(등록·에이전시·학생 수정)은 활성 센터만, 조회 필터는 전체(숨김 표시). POPULATION·에이전시 통계에 새 센터 열.
- 모바일: 센터 목록 로더 + 신규 등록 캠퍼스(활성만)·배치도 센터 필터(전체).
- integ/1222-top6(다른 세션: 메뉴 권한·통계·인보이스·방막기·캠퍼스별 코스 필터·현지납부비) 병합, 충돌 8곳은 양쪽 합침(방막기 제외 + 새 센터 열, 코스 필터 + centerOpts).
- 남은 점: 비활성 센터에 구역·방 생성은 서버에서 막지 않음(화면만 숨김) · 새 센터는 코스-캠퍼스 태그가 없어 등록 시 코스가 안 나옴(요구 2 코스 편집 필요) · data.js CL_CAMPUSES·CAP_RE 고정 목록 · 센터 이름 변경 시 과거 학생 s_campus(이름 문자열)와 불일치.
- 배포: smeag-5h3qmex6j → smeag-bay alias. 라이브 확인: centersadmin·loadCenters(데스크톱)·mvCampusOpts(모바일) 반영, 다른 세션의 COURSE_CAMPUS_FIX·enrolledToday 유지, 비로그인 /api/edit?op=centers 401.

### 2026-12-23 나머지 항목 병렬 구현·배포 (main 9102189 → smeag-gaq0dhbw8 → smeag-bay)
- 워크플로: 6개 묶음을 워크트리로 병렬 구현하고 묶음별로 리뷰. 통합 후 리뷰에서 나온 문제를 고침. 다른 세션과 범위를 나눔: 그쪽이 코스 생성·단가, 룸 가격, 커미션 규칙, 센터 관리를 맡음.
- 공통: 연도 자동 생성(yearRange), 영어 월 이름 전체 표기(monFullEn), 남은 CLASSIC/PREMIUM/SPARTA를 centerList/centerOpts로 대체, 기숙사 현황 '(All)' 병기, 멀티 수강관리 CAMPUS 열과 영어/한글 병기, 유학원 화면 Score 숨김(AG_SHOW_SCORE), 유학원 계정은 항공편 조회만.
- 유학원 등록: 기숙사 타입 필수(기본값 없음), 구글 드라이브 링크(app.student_docs), How to Register Students 안내, 여권번호 저장(app.student_passport), 검색 기준(등록일/시작일).
- 인보이스: 현지납부 입력(app.local_fee_payments, 명단에 있는 학생만, CSV 행 단위 멱등키, 미납 판정에 반영), 계좌는 SMEAG 캠퍼스 계좌 하나, 엔칸토 ESL RESORT FEE 입력 행(DB에 금액 원천이 없어 수동 입력).
  - 유학원 회원 mb_4/mb_5 는 유학원 자기 계좌(커미션 지급용)라 청구서에는 쓰지 않음. 쓸지는 원장님 확인 후 DOC_USE_AGENCY_BANK 로 결정.
- 기숙사: 이성 재실 방은 경고 후 확인하면 진행(gender_ack, 남녀 공용 구역만. 성별 전용 구역 불일치는 계속 차단), 단체 이동(family_groups.group_type), 수강등록관리 일괄 Cancel/Pay cancel(과거 학생은 legacy 잠금이라 실제 상태 변경 안 됨), 로그인 시 미배정 학생 팝업, BACK-UP LOG에 신전산 방 처리 기록 합침.
  - 라이브 DB에 가족 이동 함수가 없어 그전에는 500 오류가 났음 → 이번에 새로 만듦.
- 통계: EACH NATIONALITY 신규/연장/합계와 국적·캠퍼스·유학원 보기, MC Report 코스별 인원, 입학 가능일 입력(app.admission_dates, legacy.room_date 초기값) + 공개 GET /api/admission?op=public.
- 속도: roomstat 예약 구간을 MV(app.mv_room_reserve_seg)로, index.html 의 1.1MB REAL 스냅샷 제거. 아카데믹 팀 조사 결과는 docs/ACADEMIC_TEAM_PAGES_2026-12-23.md (Lv6 계정은 jeff 하나, 2023-07 이후 로그인 없음).
- 라이브 검증(Playwright): master·admin1·subadmin·manager 계정으로 허용 메뉴(81/77/77/75)를 전부 열어 봄. 렌더 오류·페이지 오류 0건, 모바일 오류 0건, Lv8 이상은 로그인 시 미배정 학생 팝업이 뜸.
  - Lv7 manager 는 학생 데이터 권한이 없어 팝업이 뜨지 않음.

### 2026-12-23 코스 관리(요구 2·3·6) + 커미션 교육 문서 기준 — 병렬 구현
- DB(라이브 적용, migration/schema/courses_app_20261223.sql): app.course_info(신규 900,000,001~)·course_info_ovr(과거 코스 이름·순서·YES/NO 덮어쓰기)·합친 뷰 app.v_course_info,
  app.course_centers(코스↔센터 N:M, 시드 = legacy s_campus + 12-22 보정 6건; 코스 글자 C=CAPITAL ≠ 센터 코드 C=CLASSIC 주의), RPC app.course_save(생성·수정·캠퍼스·연도별 국가 단가, YES/NO 는 학비표 active 동기화).
- API: GET op=courses_admin(Lv8), POST op=course_save(Lv9). data.js legacy.course_info → app.v_course_info, courses 행에 centers 배열, 스키마 :s9. price_save 는 빠진 키를 현재 값으로 채움(일괄 단가가 다른 칸·active 를 덮지 않게).
- 데스크톱: COURSE LIST = 관리 화면(＋코스 추가·수정 폼, 캠퍼스 체크, YES/NO 토글, 순서 ▲▼, 국가별 1주 단가, 일괄 % 인상/더하기/맞춤 → price_save 1회, NO 코스 기본 숨김). 등록·수정·변경환불 코스 선택에서 NO 숨김, 학생 기존 코스는 이름으로 표시. 캠퍼스별 코스 필터 = course_centers 기준(없으면 COURSE_CAMPUS_FIX 폴백).
- 모바일: 신규 등록 코스 필터 centers 기준·NO 숨김·옛 폴백 목록 정리.
- 커미션(사용자 결정 12-23): COMM_DEFAULT v4 = 나라 정율 30% · 입학금 한국 100%/그 외 30% · 기준액 수업료+기숙사비(호텔 10,000¥ 커미션 없음은 기숙사 제외). 계약율 35%·정액·SME 0 유지. 저장본은 v4 로 일괄 교체.
- 남은 점: 커미션 규칙 DB 저장(현재 브라우저별) · 학비표 화면 active 와 코스 YES/NO 수동 불일치 가능 · ▲▼ 순서 교환은 2회 저장(비트랜잭션).
- 배포(12-23): 다른 세션이 main(f91cf37, 코스 관리·커미션 포함)을 smeag-bay 에 배포. 라이브 = main 데스크톱·모바일 바이트 동일, courses_admin·commBaseOf·centersadmin 반영, 비로그인 courses_admin 401.

### 2026-12-23 테스트 데이터 정리 (교육 11.2·11.3) — main f91cf37 → smeag-91m5ksciy → smeag-bay
- 구전산 smeadmin 을 조회만 해서 확인(수강등록관리에서 홍길동·hong·등록일 12-19~23 검색): 2028년 홍길동은 이미 취소 → 11.2 끝남.
- 구전산에 남은 것: E407 방막기 "홍길동테스트_triple use", 302호 연장 "홍길동2", 테스트 유학원 계정 test777. 사용자 결정 "직원 처리용 목록만" → docs/TEST_DATA_CLEANUP_2026-12-23.md (원본 불가침 유지).
- 신전산: 사용자 결정 "통계·목록에서만 제외". 데이터는 그대로 두고 isTestRow(테스트 유학원 14개·#900000001/002/004·홍길동/gil dong)와 isStatExcluded 로 학생 수·통계·미배정 팝업에서 뺌. 학생 목록에는 TEST 표시. 데스크톱·모바일 모두.
- 라이브 확인: 테스트 행 13건(정상·연장 9건)이 제외되고 오늘 재학생이 185 → 183명. 페이지 오류 0건. 완료보고서 페이지 갱신(48/75).

### 2026-12-23 룸 가격(요구 5) + 커미션 규칙 DB 공유 저장 — 병렬 구현
- 룸 가격 DB(라이브 적용, migration/schema/room_price_apply_20261223.sql): app.room_price_apply(year, actor, idem, dry) — 기숙사 단가표를 모든 방(YES/NO 무관)에 한 트랜잭션으로 적용, 결과 {total, changed, unchanged, missing 목록, beds}.
  과거 방은 app.room_info_ovr/room_list_ovr 금액 칸, 신규 방은 app 테이블. v_room_info/v_room_list 가 금액 덮어쓰기 반영. 롤백 시험: 1,127실 중 변경 44 · 같음 1,076 · 누락 7(8인실 VIP 3 등 단가표 없음), 재실행 변경 0.
- 새해 자동 적용(migration/schema/room_price_newyear_cron_20261223.sql): pg_cron 'smeag-room-price-newyear' 매년 12/31 16:05 UTC(마닐라 1/1 00:05) app.room_price_newyear() — 그해 단가표 없으면 건너뜀 기록.
- API: POST op=room_price_apply(Lv9, dry 는 멱등키 없어도 됨). 지난 연도 잠금 PAST_YEAR_LOCKED(price_save·price_copy·course_save 단가) — Lv10 + unlock_past 만 허용. GET prices 에 locked_before·can_unlock.
- 데스크톱 Update Rooms: 1~6인실 행 항상, [모든 방에 적용] → 미리보기(변경·같음·누락 목록) → [적용 실행] → 결과 패널 + 방 목록 새로고침. 다음 해는 비활성 + '1월 1일부터 자동 적용' 안내. 지난 연도 🔒 배지·읽기 전용(룸·학비표·코스 관리 단가), Lv10 [잠금 해제].
- 커미션 규칙 DB(라이브 적용, migration/schema/commission_rules_20261223.sql): app.commission_rules(id=1, rules, version) + log + app.commission_rules_save(버전 충돌 VERSION_CONFLICT). 시드 = v4 교육 문서 기준.
  API GET op=commrules(Lv7+), POST commrules_save(Lv10, version 필수). 프런트: 로그인 시 loadCommRules → 모든 직원 같은 규칙, 실패 시 브라우저 사본→기본값. 규칙 화면 '공유 규칙 v·저장자·시각', 충돌 시 [새로 불러오기].
  worktree 브랜치(feat/1223-commrules-r)에서 구현·검토 후 main 병합(fd00fc9), 충돌 7곳 양쪽 합침.
- 남은 점: 유학원(Lv1~5)은 공유 규칙 조회 불가(계약대로 403) — 유학원 화면 커미션 표시가 필요하면 정책 결정 · 8인실 단가 미입력 · 연도별 학비표 화면 기본 연도는 최신 연도.
- 배포(12-23): smeag-4jx6s2m2w → smeag-bay alias. 라이브 = main(7671c4e) 데스크톱 동일, rpApplyRun·loadCommRules 반영, 다른 세션 토큰 유지, 비로그인 commrules·courses_admin 401.

### 2026-12-23 배치도 방막기 막대 — 적요(메모) 클릭 수정 + 이름열 겹침 오류
- 오류: 가로 스크롤 시 기간 블록 막대(🔒 BLOCK · 기타, z-index 4)가 고정 이름열(sticky z-index 1) 위로 올라와 학생 이름을 가림 → `td.dlane` 에 z-index:0(쌓임 맥락)으로 막대·→IN·→OUT 표식을 날짜 영역 안에 가둠.
- 적요: 막대 클릭 모달 = '방막기 · 적요' — 사유(공사/청소/보류/기타) + 적요 입력·[적요 저장](Enter 가능) + 기존 용도 인원·해제. 저장 후 막대 라벨이 `🔒 BLOCK · 기타 · <적요>` 로 바로 바뀜(툴팁도).
- API /api/blocks POST {op:'memo', ids, memo, reason?} — 활성·비 FREEZE 블록만, 같은 값 재요청 결과 동일(멱등), 버튼 잠금(더블서밋 가드). 유니크 키(방·침대·기간 / idem)와 무관.
- 모바일 /m/ 룸 시트 블록 목록에 [✏ 적요] 버튼 → 입력·저장(같은 API).
- 12-23 라이브 로그인 화면 검증(Playwright, 조회·미리보기만 — 저장 없음): master Lv10·admin1 Lv9·manager Lv7·모바일, 44/44 통과(스크립트 /private/tmp/claude-501/s/024199509281/scratchpad/live_verify.mjs).
  센터 표·센터 추가·방 생성 폼, 코스 관리(＋추가·NO 토글), Update Rooms 1~6인실·[모든 방에 적용] 미리보기(1,127실 중 변경 44·같음 1,076·누락 7, dry 요청만), 2025 🔒(Lv10 잠금 해제/Lv9 없음), 공유 커미션 규칙 v1(교육 문서 기준·Lv10 저장·Lv9 읽기·Lv7 메뉴 숨김), 등록 캠퍼스=활성 센터·캠퍼스별 코스 필터·NO 코스 제외, 모바일 캠퍼스 선택지, 페이지 오류 0.
  검증 중 발견·수정: 커미션 규칙 화면 3열 넘침·국가 순서 섞임(jsonb)·영문 '%%' → 75881ac 배포(smeag-dpm5hecsg). 새 배포 직후 첫 요청은 콜드스타트로 화면 로딩이 수 초 걸림.
- 12-23 라이브 [모든 방에 적용] 실행(2026, master): 1,127실 중 변경 44실·침대 176개, 같음 1,076, 누락 7(0·8·10·40인실 — 8인실 VIP 3실 YES). 적용 후 미리보기 변경 0, 단가표와 다른 방 0. 과거 원본(legacy)은 그대로, 금액은 app.room_info_ovr/room_list_ovr.
- 배포(12-22): smeag-8q9a7qp48 → smeag-bay alias. 라이브에 blkSetMemo·op:'memo'·dlane z-index:0·모바일 data-blkmemo 확인, 다른 세션 토큰(rpApplyRun·loadCommRules) 유지, 비로그인 op:'memo' → no_session 거부.

### 2026-12-22 모달 닫기(✕) 버튼 색 — #FB1C18
- 데스크톱 `.modal-x`(모든 모달 공통): 빨강 #FB1C18 배경·흰 ✕·굵게, hover #d91410. 모바일 `.mv-sheet-x`(시트 닫기)도 같은 색.
- 배포: smeag-8q9a7qp48 → smeag-bay alias. 라이브 / · /m/ 에서 background:#FB1C18 확인.

### 2026-12-22 배치도 상태 색 — 입실 #FF0000 · 퇴실 #CC99FF(연보라) · 예약/방변경 #008000
- 데스크톱 배치도 막대 `.dcap.bin/.bout/.brsv`, 같은 날 퇴실+입실 대각선(`.boutin`), 상단 범례(입실·퇴실·방변경) 색 교체.
- 모바일 /m/ 배치도 `segColor`(S/E/R)·범례(입실·퇴실·예약) 같은 색.
- 배포: smeag-i0a96jr8w → smeag-bay alias. 라이브 / 막대 3색·/m/ segColor 3색 확인, 다른 세션 토큰(blkSetMemo·rpApplyRun) 유지.

### 2026-12-23 준원장님 교육 요구사항 완료보고서 최종본
- docs/2026-12-22_준원장님교육_요구사항_완료보고서.md 를 최종본으로 다시 씀: 요구 1~8 모두 ✅, 세부 29개 중 28개 완료(남은 1 = 코스 변경 정산 60%+500, 개발 요청 아님·확인 필요).
- 근거: 라이브 로그인 검증 44/44 · [모든 방에 적용] 실행 결과(변경 44실·침대 176, 같음 1,076, 누락 7) · 커미션 교육 문서 기준·DB 공유 저장.
- 운영 유의 5개(8인실 VIP 단가, 유학원 커미션 표시 정책, 센터 이름 변경, 숨긴 센터 방 생성 서버 미차단, 관리 화면 데스크톱 전용)와 준원장님 확인 질문 7개 정리.

## 2026-12-23 — 4.K1 커미션 방식 발행 시 선택 (main a0ed269 → smeag-9ywgi25ue, smeag-bay 라이브)
- 학생 수정 화면 COMMISSION INFO 에 **COMMISSION METHOD** 추가: PERCENT(정율% — 기존 규칙) / **4주 기준 금액**(4주당 금액 × 주수 ÷ 4).
- 기본값 = 유학원 회원 설정 mb_8(percent|amount)·mb_9(값) — 구전산 실측: percent 1,104 · amount 613(예 ₩450,000/4주). AGENCY ID 바꾸면 다시 기본값.
- 4주 금액은 정율 부분만 대체 — 코스·빌딩 정액, 입학금 커미션, ETC·HOTEL 은 그대로 합산. SME 등록·보장 연장은 0 유지.
- 발행 스냅샷 detail.cm = {mode, pct, amt4w, wk} 저장(api/edit.js op=invoice). 모바일은 인보이스 발행 화면이 없어 해당 없음.
- 12-23 공유용 문서(Claude Docs) 발행: https://claude.ai/artifact/VcDfFukdLMRHko2gpxg7Zg — 위 최종본과 같은 내용(요약표·1~8 체크리스트·운영 유의 5·확인 질문 7). 비공개 상태로 시작, 공유는 사용자가 결정.
- 다른 세션 4.K1(커미션 방식 선택, feat/1223-commmode) main 병합 동의. 확인 시점 main=a0ed269, 라이브에는 아직 미배포(COMMISSION METHOD 토큰 없음), 내 기능 토큰(rpApplyRun·loadCommRules·centersadmin·courses_admin·blkSetMemo) 라이브 유지.
- 발행 가드: 4주 금액 비면 발행 금지 · $ 학생에 5,000 이상이면 확인.
- 라이브 검증(master): juuhak(₩500,000/4주) 2주 학생 → 기본 4주 금액, COM 250,020 ₩ / PERCENT 전환 304,520 ₩ · 정율 유학원 학생 → 기본 PERCENT · 화면 오류 0. 다른 세션 토큰(rpApplyRun·loadCommRules·centersadmin·courses_admin·blkSetMemo) 유지 확인.
- 남은 확인(원장님): 4주 금액이 정율 부분만 대체(코스·빌딩 정액·입학금 커미션은 추가) 맞는지. 빌딩·코스 정액($)이 ₩·¥ 학생에도 같은 숫자로 더해지는 통화 혼합은 규칙 쪽 기존 문제.

### 2026-12-23 배치도 이름·기간 ON → X 숨김 (OFF → 전체 X)
- 데스크톱 배치도 `🏷 이름·기간` 켜면 막대 X 무늬(.dbar 배경 글자)·입/퇴실/예약 캡 X 글자(.dcap) 숨김 — 날짜 격자선·상태 색은 유지. 끄면 이전처럼 전체 칸 X.
- CSS 3줄(`.gantt.rs-dlab .dbar/.dcap`), 재렌더 없음. 모바일 /m/ 은 이 토글이 없어 해당 없음.
- 배포: smeag-gb3tmispc → smeag-bay alias. 라이브 소스에 `rs-dlab .dcap{color:transparent}` 확인(화면 클릭 확인은 안 함).
- 배포 유의: Vercel CLI 54.x 는 deploy 결과를 JSON 으로 출력(`tail -1` = `}`) → 주소는 message 줄에서 읽기. 반드시 deploy/ 안에서 실행.
- 12-23 후속: 퇴실(연보라 #CC99FF) 칸 X 글자 흰색 → 진한 보라 #3b0764(막대·범례). 이름·기간 ON 시 X 숨김은 유지. 배포 smeag-mdqggbb80 → smeag-bay alias, 라이브 확인.
- 12-23 추가: 이름·기간 ON 이면 날짜 세로 줄칸(td.dlane 격자 배경·.dbar 줄)도 숨김 → 이름만 깔끔히 보이게. 방막기(rs-blocked) 행 배경색은 그대로.
- 12-23 수정(사용자: "해당 외에는 X가 보여야"): 전체 숨김 → **라벨 글자가 덮는 칸만** 가림 (배포 smeag-5n3qewhyy → smeag-bay, 라이브 확인)(.dlab 불투명 배경·글자폭 auto, 투명도는 글자색에만). 그 밖의 재실 칸 X·줄칸, 입실/퇴실 캡(색+X)은 그대로 — 라벨은 입실 캡 다음 칸에서 시작, 퇴실 캡 앞에서 끝.
- 12-23 확인: 배치도 X 는 재실 무늬·입/퇴실/방변경 캡·범례 모두 이미 대문자 X(코드 안 소문자 'x' 는 재실 상태 값이라 화면에 안 나옴) → 변경 없음.
- 12-23 재실 X(막대 무늬 SVG) 입실 X처럼 크고 굵게: 11px·700·#888 → 12px·900·#666 (배포 smeag-1h7i5cwsg → smeag-bay, 라이브 확인). 모바일 /m/ 은 재실 X 를 그리지 않아 해당 없음.
- 12-23 방막기 기간 블록(.dblk: BLOCK·Hold·Other·Freeze 등) 빗금(135deg 줄무늬) 제거 → 각 사유 원색 단색만(--blkc). 모바일 /m/ 은 기간 블록 막대가 없어 해당 없음.
- 12-23 배치도 이름칸: 학생 이름 뒤에 그 침대 방막기를 ` - 적요` 로 붙임(사용자: "이름 뒤에 BLOCK 붙여서, block 대신 적요"). 적요 없으면 사유 라벨(Hold/Other 등)로 대체. 빈 침대 이름칸은 기존 'BLOCK nP' 유지. 모바일 /m/ 방 카드 침대줄도 동일(해당 월과 겹치는 방막기). 배포 smeag-fldml7lup → smeag-bay, 라이브 확인(304 "김대희(family) - Hold" 등 5건).
- 12-23 후속: 배치도 이름·기간 라벨이 **가로 스크롤을 따라 이동** — 라벨이 그 구간 중 화면에 보이는 부분의 가운데에 위치(오른쪽 스크롤 → 구간 안에서 오른쪽, 왼쪽 → 왼쪽), 구간 밖으로는 안 나감. `rsCenterDlabs(tw)`(화면에 걸린 tbody만 계산, rAF 스크롤 핸들러·토글 apply 에서 호출), 라벨에 data-a/data-w. 모바일 /m/ 에는 간트 라벨(dlab)이 없어 해당 없음.
- 12-23 방막기 용도 인원(Use as)에 **Single use (BLOCK 1P)** 추가 — 방막기 적요 모달·방 목록 일괄·배치도 방막기 폼 3곳(blkUseOpts, rsUse). API(usePerOf 1~9)·DB 제약(1~9) 이미 허용이라 서버 변경 없음. 모바일 /m/ 은 표시만(useLb → 'BLOCK 1P' 자동).
- 2026-12-23 방막기 사유에 **Isolation(격리, ISOL)** 추가: 새 방막기 창·방막기 상세 사유 수정 select, 배치도 색(#7c3aed→12-23 주황 #ea580c), 모바일 라벨, /api/blocks 허용 목록. DB: migration/schema/room_blocks_isolation_20261223.sql(제약) + room_blocks.sql 의 app.room_block_set 허용 목록 갱신. 라이브 DB 적용 완료(제약에 ISOL·함수 허용 목록 확인). 배포는 승인 대기.
- 배포: smeag-iqwaxuwrd → smeag-bay alias. 라이브 HTML 에 rsCenterDlabs 반영 확인(화면 스크롤 확인은 안 함).
- 12-23 모바일 /m/ 방 시트 방막기 줄: [✏ 적요] → [✏ 적요·용도] — 펼친 칸에 **용도 인원 선택(None·Single 1P·2P·3P)** 추가, 저장 시 op:'memo' 후 용도가 바뀐 때만 op:'use'(멱등). 버튼 잠금 더블서밋 가드 유지.
- 12-23 빈 침대 이름칸 방막기도 'BLOCK nP' → 적요(없으면 사유 Hold/Other 등)로 통일(데스크톱·모바일 /m/). 배포 smeag-ani128g45 → smeag-bay, 라이브 확인(307 빈 침대 "Other", 306 적요 "kato twin us").
- 12-23 배치도 이름칸 방막기 라벨에 용도 인원 덧붙임: `적요(없으면 사유) + nP` (예: 304 "김대희(family) - Hold 2P"), 데스크톱 학생 뒤·빈 침대 둘 다, 모바일 /m/ 동일. 배포 smeag-2cluvdtox → smeag-bay, 라이브 확인.
- 12-23 배치도 월 경계 굵은 선: 각 달 1일 왼쪽에 2px 진한 선(첫 달 제외). 본문은 레인(.dlanein::after) 위 그라데이션 1장(--monln, DOM 추가 없음, 막대 위·방막기/예정 라벨 아래), 머리글 월·일 칸은 .ms inset 선. 색 --monc(텍스트색 70%, 다크모드 대응). 모바일 /m/ 은 일자 격자가 없어 해당 없음.
- 12-23 후속: 배치도 이름·기간 라벨 글자 진하게 — font-weight 800, 농도 = 66.7%+슬라이더×33.3%(기본 50% → 약 83%, 100% → 진한 검정). 모바일 해당 없음.
- 배포: smeag-85z3m48ui → smeag-bay alias. 라이브 화면에서 라벨 글자 농도 83%·굵기 800 확인.
- 12-23 두 줄 높이 행(이름 줄바꿈)에서 X 가 위에 붙던 문제: 재실 X 무늬 background-position 50%(줄칸은 별도 그라데이션 레이어로 행 전체 높이), 입/퇴실 캡 flex 세로 가운데, 이름·기간 라벨도 가운데. 캡 X 를 재실 X 와 같은 12px·900·Helvetica + text-transform:uppercase(대문자 보장). 로컬 렌더(Chrome)로 확인.

### 2026-12-23 나이 = 항상 오늘 기준 만나이
- 사용자: "나이는 항상 오늘날짜 기준으로 업데이트, 만나이로". 이전 기준(출발일·오늘 중 나중) 폐기 → `ageRef()` 가 항상 오늘 반환.
- 데스크톱: manAge(목록·상세·D-DAY 표·엑셀), AGE FROM/TO 필터(저장나이 r[4] → manAge), 학생 목록 엑셀 AGE, 유학원 엑셀 AGE, 등록신청·신규등록·학생수정 폼 자동계산 모두 오늘 기준. 미성년 빨강 툴팁 "오늘 기준".
- 생년월일 없는 학생: 저장나이(등록 당시) + 등록일 이후 지난 햇수로 근사(≈ 표시 유지).
- 모바일 /m/: 신규등록 폼 자동계산 오늘 기준, student_list3 표 AGE 를 mvAge(같은 규칙)로 계산.
- 배포: smeag-7iw1ck42m → smeag-bay alias. 라이브 소스에 데스크톱 ageRef(오늘)·모바일 mvAge 확인(화면 클릭 확인은 안 함).

## 2026-12-23 배치도 방막기(BLOCK) 색상 범례 추가
- 사용자: "블락별 색상에 대한 설명을 화면에 반영".
- 데스크톱 배치도: 상태 범례(입실/퇴실…) 아래에 `🔒 BLOCK 색상` 줄 — 공사 #e11d48 · 청소 #0284c7 · 보류 #ca8a04 · 격리 #ea580c · 기타 #64748b · (프리즈 활성 시) ❄ 프리즈 #0891b2. 막대 CSS 색과 동일값.
- 모바일 /m/: 범례에 같은 BLOCK 색상 줄 추가 + 블록 이름칩 왼쪽에 사유색 띠(mv-blk-사유). 빈방 블록 라벨에 ISOL→Isolation 누락 보완.
- 배포: smeag-qkr7cmwlq → smeag-bay alias. 라이브 소스에 데스크톱 BLOCK 범례·모바일 mv-blk-ISOL 확인(화면 클릭 확인은 안 함).

## 2026-12-23 배치도 휠(가운데) 클릭 = 방 선택
- 사용자: "마우스 휠로 누르면 방이 선택되도록". 휠 버튼을 **드래그 없이**(4px 이하) 누르면 그 침대 행 선택: 행 위아래 테두리·날짜칸 옅은 강조(.rs-mpick) + 방블록 왼쪽 강조, 누른 날짜의 점유자(이름칸이면 그 학생)를 rsHighlight 로 함께 강조. 모달 안 열림. 같은 행 다시 휠클릭 → 해제, Esc·좌클릭 강조로도 해제. 휠 드래그 = 기존 패닝 그대로.
- 모바일 /m/ 은 휠 버튼이 없어 해당 없음.
- 12-24 수정(사용자: "왜 빈방까지 선택이 되지?"): 휠클릭 선택은 **학생이 있는 칸만** — 빈 침대 이름칸·빈 날짜칸을 휠클릭하면 선택하지 않고 기존 선택만 해제. 이름 여러 명 묶인 칸은 행 선택 유지. rsClearHl(Esc·좌클릭 강조)이 휠 선택 테두리(.rs-mpick)도 함께 지우도록 보완(이전엔 테두리가 남음).
- 12-24 수정(사용자: "휠로 이름을 클릭하면 그것만, 호실 공간을 누르면 호실 해당 칸이 선택"): 휠클릭을 칸별로 분리 — **이름** → 그 학생 이름칩(+점유구간 강조)만, 행 배경·테두리 없음 · **호실칸**(호실번호·n-person) → 그 호실 전체 침대 행 옅은 강조 + 호실 테두리(.rs-mpick-room) · **날짜칸** → 그 날짜 점유자+그 침대 행(빈 날은 해제만). 같은 대상 다시 휠클릭 → 해제, Esc 로도 해제.
- 12-24 모바일 /m/ 방 선택(사용자: "모바일에도 같은 방 선택 기능"): 휠이 없어 **길게 누르기(0.5초)** 로 대응 — 방 번호·카드 빈 곳 → 그 호실 카드 전체 선택(테두리+옅은 배경, .mv-pick) · 학생 이름 → 그 학생 이름만 강조(목록 전체에서 같은 이름, .mv-pick-nm). 같은 대상 다시 길게 → 해제. 길게 누른 뒤 손 떼도 방 시트 안 열림, 짧은 탭은 기존대로 방 시트. 프리즈 모드 중에는 동작 안 함. 선택은 재렌더(필터·월 이동)에도 유지.

## 2026-12-24 Ops 픽업 스케줄: 픽업일정 글자 전부 표시(UM·domestic·한글 메모)
- 사용자: "위클리 픽업 셋업에서 픽업일정에 있는 모든 내용을 다 반영 — UM 정보 등이 빠져 있어, 무조건 다 반영(한국어 등)".
- 원인: /ops/ Pick-up 화면이 PICKUP 칸을 `(NNday)` 까지만 잘라 보여 주고, 그 뒤 메모는 "with husband pick up" 만 남기고 숨겼음(12-18 규칙). 구전산 실데이터 확인: `LJ669 00:40am(10day)UM Joon`(JUN JI MIN) → 화면에 "UM Joon" 누락, `PR2845 06:25am(10day) domestic` → "domestic" 누락.
- 수정(deploy/ops/index.html): `(NNday)` 뒤 메모를 **글자 그대로 모두** 항공편 아래 초록 굵은 줄로 표시(UM·domestic·한글·_add bed 등 숨김 없음). 같은 항공편으로 묶인 칸(n p)은 메모가 있는 학생마다 "이름: 메모" 한 줄씩. 엑셀 내보내기에도 같은 글자 포함. Setup 화면은 이미 원문 전체 표시라 변경 없음.

## 2026-12-24 매일 20:30 자동 백업(Supabase + 로컬)
- 사용자: "백업은 하고 있나?" → 점검 결과 자동 백업 없음(구전산 덤프 7/11 1개뿐, Supabase 운영 DB 자동백업 여부 미확인). "수파베이스 및 자체 로컬 백업해줘 저녁 8시30분에".
- 스크립트 migration/scripts/nightly_backup.sh + launchd `com.smeag.nightly-backup`(~/Library/LaunchAgents, 매일 20:30). 보관 ~/SMEAG_Backups/YYYY-MM-DD/, 14일 보관 후 자동 삭제, 로그 ~/SMEAG_Backups/backup.log, 실패 시 맥 알림.
  - Supabase 운영 DB(bauhnnpioaephlwurxzg) 전체 pg_dump(-Fc, 읽기 전용) ≈ 85MB — app 52·legacy 31·public 31·auth 27·cms 25·storage 10 테이블 데이터 포함 확인.
  - 로컬: smeag-old-system-analysis(.git 포함, worktree·node_modules·정적 sql 제외) ≈ 670MB, smeag system plan(.venv 제외) ≈ 12MB, Claude 메모리.
  - 정적 대용량(sql/, sql.zip, backup/ ≈ 1.4GB)은 static/ 에 최초 1회만 복사.
- 검증: launchd kickstart 실제 실행 → 실패 0, last exit code 0. 같은 디스크 안 백업이라 디스크 고장 대비는 안 됨(외장/클라우드 복사는 미설정).

## 2026-12-24 구전산 12-22·12-23 변경자료 조회(읽기만)
- 사용자: "구전산 데이타베이스 22일과 23일 변경된 자료 찾아줘". 구전산 MySQL 직접 접속 **성공**(12-19 의 IP 차단 풀림, 서버 5.1.45 — READ ONLY 세션 미지원이라 SELECT/SHOW 만 실행).
- 결과: 신규등록 69명(57/12) · 내용 확인된 수정 학생 188명 · 내용불명 30명 · 방배정 162 · 방배정 변경·삭제 이력 155 · 입퇴실·이동 344 · 변경환불 접수 23 · 인보이스 115 · 현지비용 68 · 유학원 커미션 3. 엑셀 `구전산_변경자료_2026-12-22_23.xlsx`(PII, git 제외).
- ⚠ 12-23 21:55:15(KST) g4_member 1,796개 비밀번호가 한 번에 변경됨(7월 덤프와 일치 0). 실행자·사유 미확인.
- 시각 유의: student_info_history.sdate 는 필리핀 시각, timestamp·ri_date 등은 서버(KST) = +1시간. 이력은 수정 직전 스냅샷.
- 신전산(Supabase) 반영은 하지 않음.

## 2026-12-24 구전산 → 신전산 데이터 복사(1차: 삭제가 필요 없는 테이블)
- 사용자: "구전산에서 신전산으로 데이타베이스 이전하자" → "복사하자는 거야". 구전산은 SELECT/SHOW 만 실행(원본 변경 없음). 반영 전 백업 = ~/SMEAG_Backups/2026-12-24/supabase_2026-12-24_1334.dump.
- 도구 보완(migration/legacy_delta_sync.py): MySQL 5.1 READ ONLY 미지원 허용 · 반영 트랜잭션에서만 smeag.legacy_write='on' · 9억번대(신전산 전용)를 워터마크에서 제외 · room_move/student_info_invoice/student_change/room_reserve 를 3자 비교로 변경 · 기준 덤프 중복(room_reserve_old) 수정 · g4_member 비밀번호 미복사, 기존 계정 mb_level 미덮어쓰기.
- ✅ 복사: student_info 신규 3,093·변경 2,731 / student_change 930·16 / student_info_invoice 5,958 / student_payment 3,141 / course_info 1·3 / room_info 6·4 / room_list 15·13 / uhak_agency_com 69·7 / student_counsel 1 / g4_member 54·1,801 / 이력·로그(student_info_history 21,797, room_change_log 22,225, reserve_info_history 7,411, room_elec 51,001, g4_point 5,208, g4_visit 38,058) / g4_write_office_* 4. 건수 대조 일치(student_info 는 구전산에서 삭제된 2명이 신전산에 남아 +2).
- ⏳ 보류(사본 행 삭제가 필요 → 사용자 확인 대기): reserve_info 신규 4,993·변경 221·삭제 2,054 / room_move 8,321·608·3,325 / room_reserve 175,279·25·86,834 / room_date 31행 교체. 반영 후 `select app.refresh_room_reserve_seg(); select app.refresh_dashboard_mvs();` 필요. 삭제 대상 중 1건(ri_idx 225112)은 app.assignment_terminations 가 참조.
- 미복사: g4_auth(권한 1건)·g4_config, 새 칸 student_info.s_nation_etc_unit(값 있는 행 32), 새 테이블 g4_local_fee(19행), 구전산 백업용 사본 테이블들, g4_score 는 이 도구 대상 아님.
- 신규 계정 54개는 비밀번호가 비어 있어 신전산 로그인 불가.

## 2026-12-24 행정매니저 업무 매뉴얼 통합 정리 + Hope 나레이션 발표본
- 사용자: 첨부 2건(`17.02.14 행정길라잡이-JOON manager.pdf` 17쪽, `행정매니저_업무_매뉴얼.docx`) "내용 잘 정리 + 나레이터 호프 반영 + 속도 반영".
- PDF 는 pdftotext/pypdf 미설치 → 레포 내 파이썬으로 Flate 스트림 해제 + ToUnicode CMap 파싱해 17쪽 전문 추출(`/tmp/pdf.txt`). docx 는 document.xml 직접 파싱.
- ✅ 정리본 `docs/admin-manager-manual.md` — 14절. 현행 docx(요일별 루틴·시스템 입력) + 2017 길라잡이(이유·예외 규정)를 합치고 🟢현행 / 🟡2017(금액·담당자 재확인) / ⚠️실수지점 으로 출처 표기. 마지막에 "자주 나오는 실수 10가지" 표 신설.
- ✅ 발표본 `artifacts/admin-manager-manual/` (index.html + narration.json + audio 28개) → https://claude.ai/code/artifact/ba2748ea-529a-4490-ad32-05d66176814d (비공개). 14장, 가로 스냅 덱, 기본 언어 한국어.
  · **음성**: ElevenLabs Hope - Natural, Clear and Calm(`OYTbf65OHHFELVut7v2H`) · eleven_multilingual_v2 · REST 각 1테이크, 슬라이드별 한/영 = MP3 28개(18MB). 1.0× 기준 **KO 9:39 / EN 9:00**. 소모 약 13,950자(Creator 잔여 약 73k → 약 59k).
  · **속도**: 0.75 / 1 / 1.25 / 1.5 / 2× 버튼 + `[` `]` 키, `smeag-admin-speed` 로 유지. 언어 전환(`L`·버튼)은 같은 위치에서 이어재생, `smeag-lang` 공유. CC 자막 토글.
  · 디자인: 카본지 영수증 컨셉(온기 있는 종이 #FAF6EE · 카본블루 #20457A=현행 · 마닐라 #E3D2B0=2017 · 스탬프레드 #B5342A=경고), 시스템 필드명은 모노. 라이트/다크 3상태 토큰(`--on-accent` 포함).
  · 로컬 검증: `.claude/launch.json` 의 admin-manual(utf-8 charset 정적 서버, :8778) + Chrome — 1280/390px 가로 넘침 0, 콘솔 오류 0, 오디오 200, 언어·속도·자막 동작 확인.
- 참고: 2017 자료의 금액·커미션율(중국/대만 26%, 베트남 등 24%)·담당자 이름은 현행 규정 확인 후 사용해야 함.

## 2026-12-24 구전산 → 신전산 데이터 복사(2차: 방배정 4개 테이블) 완료
- 사용자 승인: "방배정 기록을 보관 후 삭제하고, room_date 31행을 교체한 다음, 구전산의 최신 방배정을 복사해".
- 신설 `migration/legacy_room_sync.py`(기본 시험 실행=롤백, --apply 반영, 한 트랜잭션, 삭제 한도 초과 시 중단, 끝에 app.refresh_room_reserve_seg()).
- ✅ reserve_info 삭제 2,054·변경 221·신규 4,998 → 72,294 / room_move 3,325·608·8,333 → 153,862 / room_reserve 86,834·25·175,564 → 715,904 / room_date 31 교체 → 41. 네 테이블 모두 구전산과 행·내용 일치.
- 삭제한 92,244행은 `app.legacy_deleted_archive`(table_name·row_pk·row_data jsonb, 외부 접근 차단)에 보관. app.assignment_terminations 는 그대로.
- 검증: 12-24 재실 390명 = 구전산 390명, API(학생·배치도·픽업·입금·변경이력) 200, legacy 잠금 트리거 31개 유지.

## 2026-12-24 Ops 위클리·픽업·셋업: 엔칸토 등록 + 캐피탈 투숙 학생을 캐피탈 명단에 반영
- 사용자: "위클리,픽업,셋업에서 엔칸토로 등록이 되어 있어도, 해당기간에 캐피탈에 머물면 스케쥴,픽업,셋업에 다 반영하자".
- 원인: 구전산 M-LIST 의 s_campus 조회는 **등록 캠퍼스** 기준 → 엔칸토 등록·캐피탈 방 학생이 캐피탈 화면에서 빠짐.
- 수정(deploy/api/watch.js): 캐피탈 조회 때 엔칸토 M-LIST 도 읽어 캐피탈 방(CAPITAL·Amethyst·S hotel·Canberry·Citadines·Nap hostel)이 걸린 입실·이동·퇴실만 합침. 임시방(X-)·미배정은 제외. 엔칸토 ↔ 캐피탈 이동은 양쪽 화면 모두 TRANSFER CAMPUS. '전체'는 같은 학생 1번만.
- 수정(deploy/ops/index.html): Weekly ROOM CHANGE 에 캠퍼스 이동도 표시. CAMPUS 칸은 등록 캠퍼스(ENCANTO) 그대로.
- 로컬 비교(구전산 DB SELECT, 4개 주 × 3개 화면): 캐피탈에 12-13 입실 3명(407호)·12-11 이동 1명·12-19 이동 3명·01-02 이동 2명(E220→420)·02-05 졸업 1명 추가, 전체 화면 합계 변화 없음.
- 미변경: 카카오 1시간 알림(CAPITAL 등록 기준), 반대 방향(캐피탈 등록·엔칸토 투숙).
- 배포: ✅ smeag-1wla0b7qq → smeag-bay alias. 라이브 API 확인: 캐피탈 12-10주 신입 20→23·이동 0→1, 12-17주 이동 0→3, 12-31주 이동 0→2(E220→420), 전체(12-31주) 합계 동일. 응답 19~28초.

## 2026-12-24 구전산 → 신전산 매일 22:00 자동 복사 설정
- 사용자: "구 전산에서 신전산으로 밤 10시에 매일". 맥 시간(필리핀) 22:00 = 한국 23:00.
- `migration/legacy_nightly_sync.py`(기본 시험=롤백, --apply 반영) + `migration/scripts/nightly_legacy_sync.sh` + launchd `com.smeag.nightly-legacy-sync`. 로그 ~/SMEAG_Backups/legacy_sync.log, 실패 시 5분 뒤 1회 재시도 후 맥 알림.
- 구전산은 SELECT/SHOW 만. 묶음별 트랜잭션(업무 14 → 방배정 4 → 이력 6). 방배정에서 없어진 행만 app.legacy_deleted_archive 에 보관 후 삭제, 그 외 없어진 행은 보고만.
- 자동 중단: 구전산 행이 사본의 95% 미만 · 변경 20% 초과 · 하루 삭제 한도(예약 300 / 이동 500 / 날짜별 10,000) 초과. 비밀번호·기존 계정 권한은 복사 안 함.
- 검증: launchd kickstart 실제 반영 1회 성공(코드 0, 약 4분 반) — 학생 신규 2·변경 10, 인보이스 11, 결제 2.
- 구전산 계정 관련 확인 필요 사항 있음(공개 저장소라 상세는 미기재, 로컬 메모리 참고).

## 2026-12-24 Ops 위클리·픽업·셋업: 반대 방향(캐피탈 등록 + 엔칸토 투숙)도 엔칸토 명단에 반영
- 사용자: "반대로 캐피탈 등록 학생이 엔칸토에 머무는 경우도 반영하자".
- 수정(deploy/api/watch.js): 엔칸토 조회 때 캐피탈 M-LIST 도 읽어 엔칸토 방(ENCANTO·SPARTA·Casablu·Mark pension)이 걸린 입실·이동·퇴실을 합침. Amethyst 등 이름에 CAPITAL 이 없는 캐피탈 방 → 엔칸토도 캠퍼스 이동으로 판정. 한 캠퍼스 안에서만 옮긴 것은 방변경. '관리' 자리표시(_twin use·쇼룸)의 퇴실·이동은 합치지 않음.
- 로컬 비교(구전산 DB SELECT, 7개 주 × 3개 화면): 엔칸토에 01-17 연장 2명(E418)·02-13 이동 2명(Amethyst→E205) 추가, 전체 화면 신입·연장·졸업 합계 변화 없음.
- 속도: 첫 배포 뒤 여러 조회가 겹칠 때 56~66초(한도 60초) → 졸업 확인용 등록 목록을 앞 조회와 겹쳐 읽게 변경(요청 수 동일, 로컬 21개 화면 결과 동일). 라이브 단독 조회 17~20초.
- 배포: ✅ smeag-r2zaxqzl5 → smeag-bay alias. 라이브 API 확인: 엔칸토 01-14주 연장 2, 02-11주 이동 2, 캐피탈 12-31주 이동 2 유지.

## 2026-12-24 카카오톡 변경 알림에도 엔칸토 등록 + 캐피탈 투숙 학생 반영
- 사용자: "카카오톡 변경 알림에도 똑같이 반영하자".
- 수정(deploy/api/watch.js snapshot): 매시 07분 알림이 엔칸토 M-LIST 도 읽어 캐피탈 방 입실·이동 줄을 감시 대상에 더함(/ops/ 와 같은 방 기준). '관리' 자리표시의 이동은 제외. 알림은 원래 CAPITAL 만 감시하므로 엔칸토 쪽 알림은 없음(그대로).
- 로컬 비교(신전산 legacy 사본, 6개 주): 기존 줄 빠짐 0, 추가 = 12-10주 4·12-17주 3·12-31주 2(E220→420)·02-04주 1. 이번 주(12-24)는 7→7 이라 배포로 인한 헛알림 없음.
- 배포: ✅ smeag-nh7t1p6e3 → smeag-bay alias. 배포 뒤 첫 자동 실행(22:07) 정상 — NOCHANGE, 7줄(헛알림 없음).
- ⚠ 21:10 구전산 MySQL 이 이 컴퓨터 IP 접속을 다시 거부(1130 not allowed) → 22시 자동 복사 1차 시도 실패(22:10, 이때 이 맥의 공인 IP 는 124.217.27.100 — 21:10 의 112.208.65.74 와 다름, 둘 다 거부).
