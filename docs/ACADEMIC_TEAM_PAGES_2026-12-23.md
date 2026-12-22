# 아카데믹 팀(Lv6 후보) 실제 사용 페이지 조사 — 2026-12-23

감사 항목 **2.5**(레벨6로 줄이기 전에 아카데믹 팀이 쓰는 페이지 전수 확인)에 대한 조사 결과입니다.
조회만 했고(SELECT, 읽기 전용 트랜잭션) 권한 코드는 바꾸지 않았습니다. 계정은 **아이디만** 적었고, 이름·연락처 같은 개인정보는 넣지 않았습니다.

## 1. 결론 요약

1. **지금 Lv6인 계정은 1개(`jeff`)뿐이고, 2023-07-04 이후 로그인 기록이 없습니다.** 그래서 "현재 Lv6이 쓰는 페이지"를 알려 줄 데이터는 없습니다.
   필리핀 어드민·슈퍼바이저는 레거시에서 모두 **Lv7**(24개 계정)입니다. 그래서 이 조사는 Lv7 계정을 대상으로 했습니다.
2. **신전산에는 메뉴 조회 로그가 사실상 없습니다.** `app.admin_activity_log` 252건 가운데 화면 조회(`menu_view`)는 1건뿐입니다(2026-07-16, `roomstat`).
   원인은 클라이언트 `logRead()` → `adminAuthLog()`가 Supabase anon RPC(`supaReady()`)가 준비됐을 때만 서버에 쓰기 때문입니다. 지금 배포에서는 그 경로가 꺼져 있어 로컬에만 남습니다.
   신전산 쓰기 감사(`app.write_audit`, 최근 90일)에도 Lv6·7 후보 계정은 없습니다. `kenneth`(Lv10으로 승격됨)와 회계 계정의 테스트성 저장만 있습니다.
3. 그래서 **레거시 원장(2026-07-13 덤프)의 "누가 무엇을 저장했나" 흔적**을 화면 사용의 대리 지표로 썼습니다(아래 2절). 기간은 덤프 마지막 날 기준 최근 90일인 **2026-04-14 ~ 2026-07-13**입니다.
4. 결과를 보면 Lv7 계정은 뚜렷하게 **두 무리**로 나뉩니다.
   - **행정·등록 실무**(저장 흔적이 많음): `doris`, `tammy`, `anna`, `miku`, `recordingofficer`, `felixvietnam`, `mido`
     → 학생 등록·수정, 인보이스, 방 배정·이동(`room_change_log`), 변경·환불을 매일 처리합니다. **Lv6로 내리면 업무가 멈춥니다.**
     특히 `recordingofficer`는 90일 동안 방 변경 3,163건, 변경·환불 168건을 처리했습니다. 레거시 접속 위치 스냅샷도 "기숙사 현황"이었습니다. 2.3 규칙("Lv6는 기숙사 현황 숨김")과 정면으로 부딪힙니다.
   - **조회 위주**(로그인은 잦은데 저장 흔적이 0): `capital1`, `supervisor`, `danielencanto`, `encanto1`, `dana`, `kitchenmanager`, `omar`, `johnny`, `choi`, `joy`, `Joseph`, `jenny`
     → **아카데믹 팀·캠퍼스 슈퍼바이저로 보이는 Lv6 후보군**입니다. 다만 레거시에는 조회 로그가 없어서, **어떤 화면을 열어 봤는지는 데이터로 확정할 수 없습니다.**
5. 그래서 아래 4절의 **Lv6 허용 메뉴는 '제안'** 입니다(가장 보수적: 조회 전용, 학생·코스 확인 중심). 원장님이 확인하신 뒤 코드에 반영하는 것을 권합니다.

## 2. 데이터 출처와 한계

| 출처 | 무엇을 보여 주나 | 대응 화면(레거시 → 신전산 메뉴) | 한계 |
|---|---|---|---|
| `cms.g4_member` | 계정 레벨, 마지막 로그인 | — | 레벨은 레거시 기준. 신전산 보정은 `app.member_level_override`(kenneth→10, Junabeth→3) |
| `cms.g4_point` '첫로그인' | 하루 첫 로그인(로그인한 날 수) | — | 로그인만 알 수 있고 화면은 모름 |
| `legacy.student_info.maker_id` | 학생 신규 등록 | `student_write` → STUDENT LIST·1.수강등록관리 | |
| `legacy.student_info_history.maker_id` | 학생 정보 수정 | 학생 상세 수정 → STUDENT LIST·1.5 HISTORY | |
| `legacy.student_info_invoice.maker_id` | 인보이스 발행 | 학생등록통합관리(FINANCIAL) | |
| `legacy.student_change.apply_sme_manager_id` | 변경·환불·홀딩 접수 | 2.변경환불홀딩 | |
| `legacy.room_change_log.apply_sme_manager_id` | 방 배정·이동·퇴실 | 1.기숙사현황·2.기숙사이동관리·BACK-UP LOG | |
| `cms.g4_write_office_*` · `legacy.uhak_day_info` · `legacy.smeag_sched_info` · `legacy.smeag_dayoff` | 게시판 글·방문·스케줄·휴무 | BOARD·VISIT·DAYOFF/Scheduler | 대상 계정의 90일 기록 **없음** |
| `cms.g4_login` | 덤프 순간 접속 위치 | — | 스냅샷 2건뿐(`recordingofficer`=기숙사 현황, `tammy`=Application List) |
| `cms.g4_auth` | 계정별 관리자 메뉴 권한 | — | 1건(`test7`)뿐. 레거시는 레벨로 메뉴를 통제했음 |
| `app.admin_activity_log` | 신전산 로그인·조회 | — | `menu_view` 1건. 사용 패턴 분석 불가 |
| `app.write_audit` · `app.change_log` · `app.room_*` | 신전산 저장 | — | 최근 90일에 Lv6·7 후보 계정 기록 없음 |

## 3. 계정별 집계 (레거시 Lv6·7, 2026-04-14 ~ 2026-07-13)

숫자는 건수입니다. "로그인일"은 그 90일 가운데 로그인한 날 수입니다.

| 아이디 | 레거시 Lv | 로그인일 | 학생 등록 | 학생 수정 | 인보이스 | 변경·환불 | 방 배정·이동 | 분류 |
|---|---|---|---|---|---|---|---|---|
| doris | 7 | 89 | 29 | 556 | 568 | 0 | 1,506 | 행정·등록 실무 |
| tammy | 7 | 84 | 17 | 327 | 244 | 0 | 685 | 행정·등록 실무 |
| anna | 7 | 81 | 41 | 349 | 79 | 0 | 151 | 행정·등록 실무 |
| recordingofficer | 7 | 74 | 31 | 212 | 28 | 168 | 3,163 | 행정·기숙사 실무 |
| felixvietnam | 7 | 54 | 9 | 44 | 10 | 0 | 70 | 행정·등록 실무 |
| miku | 7 | 36 | 106 | 172 | 633 | 0 | 1,025 | 행정·등록 실무 |
| mido | 7 | 25 | 13 | 70 | 0 | 0 | 0 | 등록 실무(방 작업 없음) |
| capital1 | 7 | 81 | 0 | 0 | 0 | 0 | 0 | 조회 위주 → Lv6 후보 |
| supervisor | 7 | 67 | 0 | 0 | 0 | 0 | 0 | 조회 위주 → Lv6 후보 |
| danielencanto | 7 | 66 | 0 | 0 | 0 | 0 | 0 | 조회 위주 → Lv6 후보 |
| encanto1 | 7 | 62 | 0 | 0 | 0 | 0 | 0 (마지막 방 작업 2025-09) | 조회 위주 → Lv6 후보 |
| dana | 7 | 59 | 0 | 0 | 0 | 0 | 0 | 조회 위주 → Lv6 후보 |
| kitchenmanager | 7 | 36 | 0 | 0 | 0 | 0 | 0 | 조회 위주 → Lv6 후보(직무상 별도 검토) |
| omar | 7 | 31 | 0 | 0 | 0 | 0 | 0 | 조회 위주 → Lv6 후보 |
| johnny | 7 | 29 | 0 | 0 | 0 | 0 | 0 | 조회 위주 → Lv6 후보 |
| choi | 7 | 28 | 0 | 0 | 0 | 0 | 0 | 조회 위주 → Lv6 후보 |
| joy | 7 | 23 | 0 | 0 | 0 | 0 | 0 | 조회 위주 → Lv6 후보 |
| Joseph | 7 | 20 | 0 | 0 | 0 | 0 | 0 | 조회 위주 → Lv6 후보 |
| jenny | 7 | 7 | 0 | 0 | 0 | 0 | 0 | 조회 위주(가끔) |
| kenneth | 7→**10**(신전산 보정) | 2 | 신전산 4 | — | — | 신전산 1 | — | 관리자(대상 아님) |
| test7 | 7 | 2 | 1 | 0 | 0 | 0 | 0 | 테스트 계정 |
| judedesigner | 7 | 0 | 0 | 0 | 0 | 0 | 0 | 미사용(마지막 2025-08) |
| encantoadmin1 | 7 | 0 | 0 | 0 | 0 | 0 | 0 | 미사용(마지막 2024-11) |
| encantoadmin2 | 7 | 0 | 0 | 0 | 0 | 0 | 0 | 미사용(마지막 2026-02) |
| jeff | **6** | 0 | 0 | 0 | 0 | 0 | 0 | 미사용(마지막 2023-07) |

참고(신전산 `app.admin_users` 공용 계정): `manager`(Lv7, 최근 로그인 12-22)와 `kenneth`(Lv7 행, 오버라이드 10)만 Lv7입니다. **Lv6 계정은 없습니다.**
`recordingofficer`는 신전산에서도 12-18까지 16번 로그인했습니다(레거시 계정 로그인).

## 4. Lv6 허용 메뉴 제안 (원장님 확인 필요 · 코드 미반영)

원칙: **조회 전용**, "학생 검색·코스 확인 등만"(감사 2.3), **기숙사 현황 숨김**, 돈·유학원 조건·개인정보 관리 화면은 숨김.

| 구분 | 허용(제안) | 숨김(제안) |
|---|---|---|
| RECORD | 대시보드 | 권한설정 |
| STUDENT'S | STUDENT LIST(조회만, 수정·변경·방배정 버튼 숨김), 1.수강등록관리(조회), 1.1 멀티수강관리, 1.2 MC Report 1, 1.3 MC Report 2, 1.4 Graduate, 1.APPLY LIST, POPULATION·POPULATION2, STDNT STATUS·Fullsize·Encanto·Capital, REGISTER STATS | 1.5 HISTORY(수정 이력·작성자 ID), 1.6 비자 안내(Lv8+ 유지), 2.변경환불홀딩·CHG-REF-HOLD, 2.1 학비표, 3.수금관리, 3.1 현지납부비, 4.DEPOSIT·4.1, 5.FARM & GYM 3종(커미션 칸), AGENCY PAGE |
| DORMITORY | Admission Date(조회), DAYOFF / Scheduler, 주간 픽업 리스트(조회) | 1.기숙사현황·1.DORM STATUS, 2.기숙사이동관리·ROOM M-LIST·ROOM MOVES, 2.1 미배정, 3.일별 입실&퇴실·DAY IN&OUT, DORM SEARCH, ELEC&WATER, VISIT 2종, DORM LIST, BACK-UP LOG, Update Rooms, 센터·구역·방 관리 |
| FINANCIAL | COURSE LIST(조회) | 등록현황 5종, TUITION FEE |
| BOARD | GAC BOARD, Campus Holding Info, SME_BOARD(조회) | — |
| AGENCY · MEMBER'S · CASH · SETTING | — | 전부 |

원장님 결정이 필요한 점:
1. **누구를 Lv6로 내릴지.** 위 "조회 위주" 12개 아이디가 아카데믹 팀·슈퍼바이저가 맞는지 확인이 필요합니다. 부서 정보가 DB에 없어서 활동 패턴만으로 분류했습니다.
   `recordingofficer`·`doris`·`tammy`·`anna`·`miku`·`felixvietnam`·`mido`는 Lv7 이상을 유지해야 합니다.
2. **STUDENT LIST에서 Lv6에게 보일 칸.** 레거시 학생 목록에는 생년월일·연락처·여권 같은 칸이 있습니다. 아카데믹 용도라면 이름·국적·캠퍼스·코스·기간·상태만으로 충분해 보입니다.
3. **서버 권한.** 지금 `/api/data`는 Lv8 미만(유학원 스코프 제외)에게 학생·배치도 조각을 주지 않습니다(`partAllowed`). 그래서 메뉴만 열어서는 Lv6가 빈 화면을 봅니다.
   Lv6용 '조회 전용 학생·코스 스코프'(칸 축소)를 서버에 따로 둬야 합니다.
4. **주방(`kitchenmanager`)** 은 학생 수·식수 확인만 필요할 수 있습니다. STDNT STATUS·POPULATION만 주는 별도 묶음도 검토해 볼 만합니다.

## 5. 다음 단계 권장

1. **신전산 화면 조회 로그를 서버로 보내기.** 지금 `menu_view`는 anon RPC가 꺼져 있어 서버에 남지 않습니다.
   기존 `/api/auth` 같은 세션 쿠키 경로로 `app.admin_activity_log`에 기록하게 바꾸고, Lv6 전환 **전에 2주 정도** 실제 조회 화면을 모으면 4절의 제안을 데이터로 확정할 수 있습니다.
2. 1번 결과와 원장님 확인을 받은 뒤, 메뉴 `lv` 속성과 `menuAllowed()`/서버 `partAllowed`에 Lv6 묶음을 반영합니다(감사 2.3).

---
조회 SQL은 모두 `begin read only` 트랜잭션 안에서 실행했습니다(대상: `cms.g4_member`, `cms.g4_point`, `cms.g4_login`, `cms.g4_auth`, `legacy.student_info`·`student_info_history`·`student_info_invoice`·`student_change`·`room_change_log`·`smeag_sched_info`·`smeag_dayoff`·`uhak_day_info`, `cms.g4_write_office_*`, `app.admin_users`·`admin_activity_log`·`write_audit`·`change_log`·`room_moves`·`room_move_events`·`room_assignments`·`student_created`·`student_change`·`member_level_override`·`member_role`).
