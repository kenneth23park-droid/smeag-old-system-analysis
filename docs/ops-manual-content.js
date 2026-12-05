const T={
 ko:{play:"▶ 전체 듣기",pause:"❚❚ 일시정지",resume:"▶ 이어서",stop:"■ 정지",pitch:"피치",speed:"스피드",preset:"Hope · Natural 기본값",
  adv:"음성 설정 (ElevenLabs Hope · 브라우저 보이스)",sysvoice:"브라우저 보이스",mp3:"다른 MP3로 교체",usetts:"ElevenLabs 대신 브라우저 음성 사용",copycfg:"ElevenLabs 설정 복사",copied:"복사됨",
  mp3hint:"파일 이름의 숫자가 장 번호입니다 (예: ch01_ko.mp3, ch02_en.mp3). _ko / _en 으로 언어를 구분합니다. 피치·스피드는 MP3에도 적용되며, 스피드를 바꿔도 목소리 높이는 유지됩니다.",
  toc:"목차",eyebrow:"SMEAG ADMIN · 운영 매뉴얼",h1:"SMEAG 운영 매뉴얼",
  hlead:"기존 레거시와 확 달라지는 점(2장), 기숙사 예약과 방 정리, 수강신청, 교육비와 인보이스, 변경·환불 안내까지 매일 하는 운영 업무를 순서대로 정리했습니다. 각 장의 ▶ 듣기를 누르면 Hope가 읽어 줍니다. ‘미정’ 표시는 아직 팀 결정이 필요한 규칙입니다.",
  listen:"▶ 듣기",ch:"장",
  voiceTTS:v=>`나레이터: <b>Hope · Natural 프리셋</b> (현재 브라우저 음성: ${v}). 단축키 <span class="kbd">한/영</span> 또는 <span class="kbd">L</span> 언어 전환 · <span class="kbd">Space</span> 재생/일시정지 · <span class="kbd">←</span><span class="kbd">→</span> 이전/다음 장`,
  voiceMP3:n=>`나레이터: <b>ElevenLabs Hope (natural conversations)</b> · 전 ${n}장 한/영 음원 내장. 단축키 <span class="kbd">한/영</span> 또는 <span class="kbd">L</span> 언어 전환 · <span class="kbd">Space</span> 재생/일시정지 · <span class="kbd">←</span><span class="kbd">→</span> 이전/다음 장`,
  foot:"기준일 2026년 11월 24일. 출처: 신전산 소스(deploy/index.html), 기획서(방이동관리·현업요구·출국정보 주간리포트), 관리팀 요청서, 레거시 실측 기록, 기숙사 연장 인포그래픽. 금액은 레거시 안내문과 기획서에 적힌 값이며, ‘미정’ 항목은 확정 전까지 사람이 직접 확인하세요."},
 en:{play:"▶ Play all",pause:"❚❚ Pause",resume:"▶ Resume",stop:"■ Stop",pitch:"Pitch",speed:"Speed",preset:"Hope · Natural default",
  adv:"Voice settings (ElevenLabs Hope · browser voice)",sysvoice:"Browser voice",mp3:"Replace with other MP3s",usetts:"Use the browser voice instead of ElevenLabs",copycfg:"Copy ElevenLabs settings",copied:"Copied",
  mp3hint:"The number in each file name is the chapter (e.g. ch01_ko.mp3, ch02_en.mp3); _ko / _en marks the language. Pitch and speed apply to MP3s too, and changing speed keeps the voice at the same height.",
  toc:"Contents",eyebrow:"SMEAG ADMIN · Operations manual",h1:"SMEAG Operations Manual",
  hlead:"What changes sharply from the legacy system (ch. 2), then the daily operating work in order: dorm booking and room turnover, course registration, fees and invoices, and what to tell people when something changes. Press ▶ Listen on any chapter and Hope reads it to you. Items marked ‘Open’ still need a team decision.",
  listen:"▶ Listen",ch:"Ch.",
  voiceTTS:v=>`Narrator: <b>Hope · Natural preset</b> (current browser voice: ${v}). Shortcuts <span class="kbd">Han/Eng</span> or <span class="kbd">L</span> switch language · <span class="kbd">Space</span> play/pause · <span class="kbd">←</span><span class="kbd">→</span> previous/next chapter`,
  voiceMP3:n=>`Narrator: <b>ElevenLabs Hope (natural conversations)</b> · all ${n} chapters recorded in Korean and English. Shortcuts <span class="kbd">Han/Eng</span> or <span class="kbd">L</span> switch language · <span class="kbd">Space</span> play/pause · <span class="kbd">←</span><span class="kbd">→</span> previous/next chapter`,
  foot:"As of 24 November 2026. Sources: the new admin source (deploy/index.html), planning docs (room moves, field requirements, departure weekly report), the admin-team request list, legacy site measurements and the dorm-extension infographics. Amounts are those written in the legacy notices and planning docs; check any ‘Open’ item by hand until it is decided."}
};
const OPEN=t=>`<span class="pill low">${t("미정","Open")}</span>`;

(function(){const st=document.createElement("style");st.textContent=`
.chg{background:var(--surface);border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:10px;padding:12px 14px;display:grid;gap:8px}
.chg .ct{font-family:var(--f-mono);font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--accent);font-weight:600}
.chg .row{display:grid;grid-template-columns:minmax(0,1fr) 22px minmax(0,1fr) auto;gap:8px;align-items:start;font-size:14px}
.chg .bf{color:var(--muted);text-decoration:line-through;text-decoration-color:color-mix(in srgb,var(--bad) 60%,transparent)}
.chg .ar{color:var(--accent);font-family:var(--f-mono);text-align:center}
.chg .af{font-weight:600}
@media (max-width:640px){.chg .row{grid-template-columns:minmax(0,1fr) auto}.chg .row .ar{display:none}.chg .row .af{grid-column:1}}
.pill.built{background:var(--good);color:var(--surface)} .pill.plan{background:transparent;color:var(--warn);border:1px solid var(--warn)}
.diff td.b{color:var(--muted)} .diff td.a{font-weight:600}
.habits{counter-reset:h;display:grid;gap:8px;margin:0;padding:0;list-style:none}
.habits li{display:grid;grid-template-columns:30px 1fr;gap:10px;align-items:start;background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:10px 12px;font-size:14px}
.habits li::before{counter-increment:h;content:counter(h);font-family:var(--f-mono);font-weight:700;color:var(--surface);background:var(--accent);border-radius:50%;width:24px;height:24px;display:grid;place-items:center;font-size:12px}
`;document.head.appendChild(st);})();
const STAT=(t,s)=>s==="built"?`<span class="pill built">${t("구현됨","Built")}</span>`:`<span class="pill plan">${t("계획","Planned")}</span>`;
const CHG=(t,rows)=>`<div class="chg"><div class="ct">${t("기존(레거시) → 신전산","Legacy → new system")}</div>${rows.map(r=>`<div class="row"><span class="bf">${t(r[0],r[1])}</span><span class="ar">→</span><span class="af">${t(r[2],r[3])}</span>${STAT(t,r[4])}</div>`).join("")}</div>`;
const CH=[
{id:"status",
 ko:{h:"시작 전에: 지금 상태와 다섯 가지 원칙",say:"먼저 지금 상태부터 알려드릴게요. 11월 10일부터 데이터베이스에 연결되지 않아서, 상단 배지가 DB 대기로 보이고 화면에는 앱에 들어 있는 데이터가 표시됩니다. 저장, 인보이스 발행, 방 이동 같은 쓰기 작업은 지금 동작하지 않으니, 그동안은 레거시 화면에서 처리하세요. 로그인이 없어서 주소만 알면 실명과 방 배정이 보이니, 링크를 밖으로 공유하지 마세요. 그리고 다섯 가지 원칙이 있습니다. 레거시 원본은 절대 고치거나 지우지 않습니다. 발행 버튼은 한 번만 누릅니다. 방은 완료를 눌러야만 바뀝니다. 금액은 화면이 계산하고 사람이 확인합니다. 미정 규칙은 추측하지 말고 담당자에게 묻습니다."},
 en:{h:"Before you start: current status and five rules",say:"Let's start with where things stand. Since November tenth the database has been unreachable, so the top badge reads DB wait and the screens show the data built into the app. Saving, publishing invoices and moving rooms do not work right now, so keep doing those on the legacy site for the time being. There is no login, which means anyone with the address can see real names and room assignments, so please don't share the link outside the team. Then there are five rules. Never edit or delete the legacy original data. Press a publish button only once. A room changes only when you press Complete. The screen calculates amounts, and a person checks them. And when a rule is still open, don't guess; ask the person in charge."},
 body:t=>`
 <div class="badgerow"><span class="lb err">○ DB ${t("대기","wait")}</span><span class="lb err">${t("쓰기 불가 (저장·발행·이동)","No writes (save · publish · move)")}</span><span class="lb wait">${t("로그인 없음 · 링크 공유 금지","No login · don't share the link")}</span><span class="lb wait">${t("KPI는 예시값","KPIs are samples")}</span></div>
 <div class="layers">
  <div class="layer"><span class="ln">1</span><div><b>${t("원본 불가침","Legacy is read-only")}</b><p class="note">${t("레거시 MySQL은 읽기만. 새 데이터는 별도 app.* 테이블에 쌓입니다.","Legacy MySQL is read only. New data goes into separate app.* tables.")}</p></div></div>
  <div class="layer"><span class="ln">2</span><div><b>${t("발행은 한 번","Publish once")}</b><p class="note">${t("두 번 눌러도 1건만 생기도록 막혀 있지만, 습관적으로 다시 누르지 마세요.","A double press still makes one record, but don't make a habit of pressing again.")}</p></div></div>
  <div class="layer"><span class="ln">3</span><div><b>${t("방은 ‘완료’에서만 바뀜","Rooms change only on Complete")}</b><p class="note">${t("등록·확정 단계에서는 현재 방이 그대로입니다.","Registering or confirming leaves the current room as it is.")}</p></div></div>
 </div>
 <div class="cols2">
  <div class="box"><h3>${t("4. 금액은 화면 계산 + 사람 확인","4. Screen calculates, a person checks")}</h3><p>${t("판정값(추가요금·연장 가능·미성년)은 저장하지 않고 매번 계산합니다. 확정은 인보이스로만 남습니다.","Derived values (extra charge, extension possible, minor) are recalculated every time. Only the invoice records a final amount.")}</p></div>
  <div class="box"><h3>${t("5. 미정 규칙은 묻기","5. Ask about open rules")}</h3><p>${t("이 매뉴얼의 ","Anything marked ")}${OPEN(t)}${t(" 표시는 팀 결정 전입니다. 그 경우 화면은 회색 ‘수동 확인’ 배지를 보여 줍니다."," is not decided yet. In those cases the screen shows a grey ‘manual check’ badge.")}</p></div>
 </div>`},

{id:"diff",
 ko:{h:"무엇이 확 달라지나: 레거시 → 신전산",say:"이번 장은 기존 레거시와 무엇이 확 달라지는지 정리합니다. 가장 큰 변화는 원본을 직접 고치지 않는다는 점입니다. 레거시 원본은 읽기 전용으로 두고, 모든 변경은 따로 기록되어 누가 언제 무엇을 바꿨는지 남습니다. 방 이동은 저장하는 순간 덮어쓰던 방식에서 검토, 예정, 확정, 완료 단계로 바뀌었고, 완료를 눌러야만 실제 방이 바뀝니다. 등록할 때 충돌도 바로 검사합니다. 침대를 막을 때 가짜 학생을 만들던 방식은 방막기 기록으로 바뀌었고, 풀거나 삭제할 때는 비밀번호를 다시 묻습니다. 인보이스는 제출할 때마다 한 장씩 더 생기던 문제가 사라지고, 같은 요청은 한 건만 만들어집니다. 권한도 바뀝니다. 예전에는 레벨 7 직원도 모든 화면을 열 수 있었지만, 이제 쓰기는 레벨 8 이상, 예외 승인은 레벨 10 입니다. 연장 승인, 출국 시각과 센딩, 미성년 자동 표시, 단기 과정 자동 계산, 변경 환불 폼은 아직 계획 단계이니, 그전까지는 지금 방식대로 처리하세요."},
 en:{h:"What changes: legacy → new system",say:"This chapter sums up what changes sharply compared with the legacy system. The biggest change is that nobody edits the original data directly anymore. The legacy original stays read-only, and every change is recorded separately, so you can see who changed what and when. Room moves used to overwrite the booking the moment you saved; now they go through Review, Planned, Confirmed and Completed, and the room only changes when you press Complete. Conflicts are checked as soon as you register. Holding a bed used to mean creating a fake student; now it is a room block record, and releasing or deleting anything asks for your password again. The old problem of every submit adding another invoice is gone, and the same request creates only one. Permissions change too. Before, even Level seven staff could open every screen; now writing needs Level eight or above, and exception approval needs Level ten. Extension approval, departure times and sending, automatic minor highlighting, short-course calculation and the change and refund form are still planned, so until then, keep handling them the current way."},
 body:t=>`
 <div class="stats">
  <div class="stat"><div class="n">8</div><div class="l">${t("이미 구현된 변화 (DB 복구 후 바로 사용)","Changes already built (usable once the DB is back)")}</div></div>
  <div class="stat"><div class="n">6</div><div class="l">${t("계획 중 — 그전까지 지금 방식 유지","Planned — keep the current way until then")}</div></div>
 </div>
 <div class="tscroll"><table class="diff"><thead><tr><th>${t("영역","Area")}</th><th>${t("기존 (레거시)","Before (legacy)")}</th><th>${t("신전산","New system")}</th><th>${t("상태","Status")}</th></tr></thead><tbody><tr><th>${t("원본 데이터","Source data")}</th><td class="b">${t("화면에서 원본 테이블을 바로 고침","Screens edit the original tables directly")}</td><td class="a">${t("원본은 읽기 전용, 변경은 별도 기록(app.*) + 변경 로그","Original is read-only; changes go to separate app.* records + change log")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("방 이동","Room moves")}</th><td class="b">${t("저장 즉시 예약이 덮어써짐 · 배치도 보고 판단","Saving overwrites the booking at once · decided by eye on the map")}</td><td class="a">${t("검토→예정→확정→완료, ‘완료’에서만 변경 · 등록 시 실시간 충돌검사 ⛔⚠❓ · 취소도 이력","Review→Planned→Confirmed→Completed, changes only on Complete · live conflict check ⛔⚠❓ · cancellations kept")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("침대 막기","Holding beds")}</th><td class="b">${t("가짜 ‘ROOM’ 학생 등록","Fake ‘ROOM’ students")}</td><td class="a">${t("방막기 기록(기간·사유·작업자) · 해제는 비밀번호 재확인","Room block record (period · reason · staff) · release asks for password")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("인보이스","Invoices")}</th><td class="b">${t("체크 켠 채 SUBMIT 할 때마다 한 장씩 더 생성","Every SUBMIT with the box ticked adds another invoice")}</td><td class="a">${t("4겹 중복 방지 · 같은 요청 = 1건","4 duplicate guards · same request = one invoice")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("삭제","Deleting")}</th><td class="b">${t("확인 없이 삭제","Deleted without confirmation")}</td><td class="a">${t("로그인 비밀번호 재확인(5분 유효) 후에만","Only after re-entering the login password (valid 5 min)")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("권한","Permissions")}</th><td class="b">${t("Lv7 직원도 관리자 화면 57개 전부","Lv7 staff open all 57 admin screens")}</td><td class="a">${t("쓰기 Lv8+ · 예외 승인 Lv10 · 부서별 메뉴","Writes Lv8+ · exception approval Lv10 · menus by department")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("변경 기록 조회","Change history")}</th><td class="b">${t("BACK-UP LOG = 레거시 로그만","BACK-UP LOG = legacy log only")}</td><td class="a">${t("레거시 로그 + 신전산 감사로그 통합 · 10개 조건 검색","Legacy log + new audit log in one view · 10 search fields")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("주간 기간","Weekly range")}</th><td class="b">${t("날짜를 매번 직접 입력","Dates typed every time")}</td><td class="a">${t("목→수 기본 · 시작일 바꾸면 끝일 자동(+6)","Thu→Wed by default · end date follows (+6)")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("연장","Extensions")}</th><td class="b">${t("담당자가 배치도 보며 수동 조정","Adjusted by hand from the map")}</td><td class="a">${t("승인 전 불변 · 충돌·대체방 자동 검토 · 승인 시 일괄 반영","Nothing before approval · auto conflict/alternative check · applied together")}</td><td>${STAT(t,"plan")}</td></tr><tr><th>${t("출국 정보","Departure info")}</th><td class="b">${t("날짜만 저장, 시각은 엑셀 자유 텍스트","Date only; time as free text in Excel")}</td><td class="a">${t("24시간 시각·항공편·센딩·졸업식 입력 · 추가 숙박·연장 가능 자동 판정","24h time · flight · sending · ceremony · extra night & extension auto-check")}</td><td>${STAT(t,"plan")}</td></tr><tr><th>${t("미성년 표시","Minor highlight")}</th><td class="b">${t("엑셀 노란색 수작업 (국적 무관 18세 미만)","Yellow by hand in Excel (under 18, any nationality)")}</td><td class="a">${t("출국일 기준 자동 빨강 (한국 18 / 외국 17 미만)","Automatic red at departure age (Korean <18 / foreign <17)")}</td><td>${STAT(t,"plan")}</td></tr><tr><th>${t("교육비","Fees")}</th><td class="b">${t("PRE PAY 칸에 금액 수기 고정","Amount fixed by hand in PRE PAY")}</td><td class="a">${t("단기 비율 자동 계산 (45/65/85/100%)","Short-course rates calculated (45/65/85/100%)")}</td><td>${STAT(t,"plan")}</td></tr><tr><th>${t("변경·환불","Changes & refunds")}</th><td class="b">${t("레거시 폼에서 개별 수정","Edited piece by piece on the legacy form")}</td><td class="a">${t("현재↔변경 비교 · 차액·환율 · 확정 시 상태·기숙사·인보이스 동시 갱신","Current vs change · difference & rate · status, dorm, invoice updated together")}</td><td>${STAT(t,"plan")}</td></tr><tr><th>${t("하우스키핑","Housekeeping")}</th><td class="b">${t("시스템 밖 (구두·메신저)","Outside the system (word of mouth, chat)")}</td><td class="a">${t("기숙사 사무실 대리 입력 + 완료 사진","Dorm office enters it + completion photo")}</td><td>${STAT(t,"plan")}</td></tr></tbody></table></div>
 <div class="cols2">
  <div class="box"><h3>${t("바꿔야 할 습관 5가지","Five habits to change")}</h3><ol class="habits">
   <li><div>${t("이동은 ‘저장’이 끝이 아닙니다 — <b>완료</b>까지 눌러야 방이 바뀝니다.","Saving a move isn't the end — the room changes only at <b>Complete</b>.")}</div></li>
   <li><div>${t("침대를 막을 때 가짜 학생을 만들지 말고 <b>방막기</b>를 씁니다.","Hold beds with a <b>room block</b>, not a fake student.")}</div></li>
   <li><div>${t("발행 버튼을 다시 누르지 말고 <b>이력 표</b>를 봅니다.","Don't press publish again — check the <b>history table</b>.")}</div></li>
   <li><div>${t("삭제·해제 전에 <b>비밀번호</b>를 다시 넣는 것이 정상입니다.","Re-entering your <b>password</b> before delete/release is expected.")}</div></li>
   <li><div>${t("경고(⚠)는 무시하지 말고 <b>사유를 적어 승인</b>받습니다.","Don't skip a warning (⚠) — <b>write a reason and get approval</b>.")}</div></li>
  </ol></div>
  <div class="box"><h3>${t("그대로인 것","What stays the same")}</h3><ul>
   <li>${t("수강등록 표의 칸 순서 (레거시 student_list 그대로)","Course registration column order (same as legacy student_list)")}</li>
   <li>${t("배치도 색 — 남 파랑 · 여 빨강 · 가족 노랑 (새 색표는 토글)","Layout colours — male blue · female red · family yellow (new palette is a toggle)")}</li>
   <li>${t("AGENCY / STUDENT 두 가지 인보이스와 회차 누적","AGENCY / STUDENT invoice copies and rounds")}</li>
   <li>${t("환불 규정 · 등록비 · 현지 비용 금액","Refund rules · registration fee · local fee amounts")}</li>
   <li>${t("레거시 데이터 — 지우거나 고치지 않고 그대로 보존","Legacy data — kept as is, never edited or deleted")}</li>
  </ul></div>
 </div>`},

{id:"rhythm",
 ko:{h:"운영 리듬: 한 주와 하루",say:"업무 주간은 이번 주 목요일부터 다음 주 수요일까지입니다. 수강등록과 일별 입퇴실 화면의 기본 기간이 이렇게 잡히고, 시작일을 바꾸면 끝나는 날이 자동으로 엿새 뒤로 맞춰집니다. 주간 리포트는 토요일 입실을 기준으로 주차를 세고, 졸업은 금요일입니다. 하루 일정은 마닐라 시간으로 이렇게 갑니다. 아침 여덟 시에 오늘 이동 목록을 확인하고, 아홉 시까지승인되지 않은 이동은 오늘 일정에서 뺍니다. 열 시에 프런트가 퇴실을 확인하고, 열 시 반에 청소를 지시합니다. 오전 이동은 열한 시 반, 청소 완료 입력은 한 시 반, 오후 이동은 두 시입니다. 다섯 시에 마감 점검을 합니다."},
 en:{h:"Operating rhythm: the week and the day",say:"The working week runs from this Thursday to next Wednesday. Course registration and daily in and out open on that range, and when you change the start date, the end date moves to six days later on its own. The weekly report counts weeks from the Saturday check-in, and graduation is on Friday. The day runs like this, in Manila time. At eight, check today's move list, and any move not approved by nine comes off today's schedule. At ten the front desk confirms check-outs, and at ten thirty the cleaning order goes out. Morning moves happen at eleven thirty, cleaning completion is entered at one thirty, and afternoon moves start at two. At five there is a closing check."},
 body:t=>`
 <div class="week">
  <div class="day edge"><b>${t("목","Thu")}</b>${t("주간 시작","week starts")}</div><div class="day"><b>${t("금","Fri")}</b>${t("졸업 · 신입","graduation · arrivals")}</div><div class="day"><b>${t("토","Sat")}</b>${t("리포트 주차 기준","report week basis")}</div><div class="day"><b>${t("일","Sun")}</b></div><div class="day"><b>${t("월","Mon")}</b></div><div class="day"><b>${t("화","Tue")}</b></div><div class="day edge"><b>${t("수","Wed")}</b>${t("주간 끝 (FROM+6)","week ends (FROM+6)")}</div>
 </div>
 <div class="tscroll"><table><thead><tr><th>${t("시각 (마닐라)","Time (Manila)")}</th><th>${t("할 일","Task")}</th><th>${t("담당","Owner")}</th></tr></thead><tbody>
  <tr><td class="mono">08:00</td><td>${t("오늘 이동 목록 확인","Confirm today's move list")}</td><td>${t("기숙사","Dorm")}</td></tr>
  <tr><td class="mono">08:10</td><td>${t("승인 대기 건 독촉 · 09:00까지 미승인 → 오늘 일정 제외","Chase pending approvals · not approved by 09:00 → off today")}</td><td>${t("기숙사 → Lv10","Dorm → Lv10")}</td></tr>
  <tr><td class="mono">10:00</td><td>${t("퇴실 확인","Confirm check-outs")}</td><td>${t("프런트","Front")}</td></tr>
  <tr><td class="mono">10:30</td><td>${t("청소 지시","Cleaning order")}</td><td>${t("기숙사 → 하우스키핑","Dorm → Housekeeping")}</td></tr>
  <tr><td class="mono">11:30</td><td>${t("오전 이동","Morning moves")}</td><td>${t("기숙사","Dorm")}</td></tr>
  <tr><td class="mono">13:30</td><td>${t("청소 완료 입력 (사진 1장)","Enter cleaning done (one photo)")}</td><td>${t("기숙사(대리 입력)","Dorm (on behalf)")}</td></tr>
  <tr><td class="mono">14:00</td><td>${t("오후 이동","Afternoon moves")}</td><td>${t("기숙사","Dorm")}</td></tr>
  <tr><td class="mono">17:00</td><td>${t("마감 4점 점검: 이동 완료 · 빈 방 · 미처리 승인 · 내일 목록","Closing 4-point check: moves done · vacant rooms · open approvals · tomorrow's list")}</td><td>${t("기숙사","Dorm")}</td></tr>
 </tbody></table></div>
 <p class="note">${t("월=졸업생 퇴실, 목·금=신입 입실 요일 고정 여부는 ","Whether Monday = graduates out and Thu/Fri = arrivals stays fixed is ")}${OPEN(t)}</p>`},

{id:"booking",
 ko:{h:"기숙사 예약: 침대가 잡히는 방식",say:"기숙사 예약은 구역, 방, 침대 세 단계입니다. 구역은 남자, 여자, 가족으로 나뉘고, 배치도에서 남자는 파랑, 여자는 빨강, 가족은 노랑으로 보입니다. 방은 1인실부터 4인실, 그리고 가족실이 있습니다. 예약 기간을 넣으면 침대마다 하루씩 줄이 만들어지고, 그 마지막 날이 실제 퇴실일입니다. 빈 침대는 DORM SEARCH 에서 구역, 방번호, 인실, 성별, 센터로 찾습니다. 침대를 잠깐 막아야 할 때는 가짜 학생을 만들지 말고 방막기를 쓰세요. 기간과 사유와 작업자가 남고, 풀 때는 비밀번호를 다시 확인합니다. 엔칸토 방은 실제로는 4인실이지만 2인실로 판매하니, 판매 유형을 꼭 확인하세요."},
 en:{h:"Dorm booking: how a bed gets reserved",say:"A dorm booking has three levels: area, room and bed. Areas are male, female and family, and on the layout map male shows in blue, female in red and family in yellow. Rooms go from single to four-bed, plus family rooms. When you enter a booking period, the system makes one row per bed per day, and the last day is the actual check-out date. Find a free bed in DORM SEARCH by area, room number, room size, gender and center. When you need to hold a bed for a while, don't create a fake student; use a room block. It records the period, the reason and who did it, and releasing it asks for your password again. Encanto rooms are physically four-bed but sold as two-bed, so always check the room type that was sold."},
 body:t=>`
 <div class="flow">
  <div class="st"><b>${t("① 구역","① Area")}</b>${t("남 M · 여 F · 가족 C","Male M · Female F · Family C")}</div><span class="ar">→</span>
  <div class="st"><b>${t("② 방","② Room")}</b>${t("1~4인실 · 가족실 (정원 i_limit)","1–4 beds · family (capacity i_limit)")}</div><span class="ar">→</span>
  <div class="st"><b>${t("③ 침대","③ Bed")}</b>${t("기간 → 침대×일 단위 줄 생성","period → one row per bed per day")}</div><span class="ar">→</span>
  <div class="st"><b>${t("④ 마지막 날 = 퇴실일","④ Last day = check-out")}</b><span class="mono">room_reserve</span></div>
 </div>
 <div class="legend"><span><i class="sw" style="background:var(--male)"></i>${t("남자","Male")}</span><span><i class="sw" style="background:var(--female)"></i>${t("여자","Female")}</span><span><i class="sw" style="background:var(--family)"></i>${t("가족·공용","Family / shared")}</span><span><i class="sw" style="background:var(--in)"></i>IN</span><span><i class="sw" style="background:var(--out)"></i>OUT</span></div>
 <div class="cols2">
  <div class="box"><h3>${t("캠퍼스 코드","Campus codes")}</h3><dl class="gl"><dt>C</dt><dd>CLASSIC</dd><dt>E</dt><dd>CAPITAL · CAPITAL1~4, CAPITAL(4)_FAMILY, TEMPORARY</dd><dt>S</dt><dd>ENCANTO · ENCANTO2/3/4, VIP, Casablu</dd><dt>F / P</dt><dd>SPARTA / SPARTA PREMIUM</dd><dt>${t("외부","External")}</dt><dd>S hotel · Canberry · Citadines · Amethyst</dd></dl></div>
  <div class="box"><h3>${t("방막기 (Room block)","Room block")}</h3><ul><li>${t("방 전체 또는 침대 1개 · 기간 · 사유 · 작업자 기록","Whole room or one bed · period · reason · staff")}</li><li>${t("사유: 가족 2인 전용 · 3인 전용 · 싱글/트윈/트리플 사용 · 수리 · 관리 예약 · 기타","Reasons: family-of-2 / family-of-3 only · single/twin/triple use · maintenance · admin hold · other")}</li><li>${t("해제 시 비밀번호 재확인","Releasing asks for your password again")}</li><li>${t("❌ 가짜 ‘ROOM’ 학생으로 막기 금지","❌ No fake ‘ROOM’ students")}</li></ul></div>
 </div>
 <div class="warnbox"><b>${t("주의","Watch out")}</b> · ${t("ENCANTO는 물리 4인실을 2인실로 판매합니다(판매 유형 ≠ 실제 방, ","ENCANTO sells physical 4-bed rooms as 2-bed (sold type ≠ actual room, ")}${OPEN(t)}${t("). Admission Date 화면은 아직 예시 데이터이므로 입학 가능일은 기숙사 담당에게 확인하세요."," ). The Admission Date screen still shows sample data, so confirm start dates with the dorm team.")}</div>`},

{id:"turnover",
 ko:{h:"방 정리: 퇴실, 청소, 방 이동",say:"방 정리의 기준 시각은 오후 한 시 체크아웃입니다. 한 시를 넘겨 나가면 그날도 하루 숙박으로 계산됩니다. 퇴실 후 다음 입실까지는 청소 시간을 최소 60분 둡니다. 예를 들어 한 시 퇴실, 한 시 반 입실이면 경고가 뜹니다. 하우스키핑 업무는 아직 시스템 밖이라, 1단계에서는 기숙사 사무실이 대신 입력하고 완료 사진을 한 장 남깁니다. 퇴실 때는 보증금을 확인하세요. 기숙사 보증금 2,500페소, 열쇠 300페소, 비상카드 200페소입니다. 방 이동은 검토, 예정, 확정, 완료 순서로 진행합니다. 빨간 차단은 진행할 수 없고, 노란 경고는 사유를 적고 레벨 10 승인을 받습니다. 레거시 배치도만 보고 이동을 결정하지 마세요."},
 en:{h:"Room turnover: check-out, cleaning, moves",say:"Room turnover is built around a one p.m. check-out. If a student leaves after one, that day counts as another night. Between a check-out and the next check-in, allow at least sixty minutes for cleaning. For example, out at one and in at one thirty raises a warning. Housekeeping isn't in the system yet, so in phase one the dorm office enters it on their behalf and keeps one completion photo. At check-out, check the deposits: two thousand five hundred pesos for the dorm, three hundred for the key, and two hundred for the emergency card. A room move goes through Review, Planned, Confirmed and Completed. A red block cannot go ahead, and a yellow warning needs a reason and Level ten approval. Don't decide a move from the legacy layout map alone."},
 body:t=>`
 <div class="stats">
  <div class="stat"><div class="n">13:00</div><div class="l">${t("체크아웃 기준 · 넘기면 +1박","Check-out · later = +1 night")}</div></div>
  <div class="stat"><div class="n">60${t("분","min")}</div><div class="l">${t("최소 청소 시간 (Lv10 조정)","Minimum cleaning time (Lv10 can change)")}</div></div>
  <div class="stat"><div class="n">₱2,500</div><div class="l">${t("기숙사 보증금","Dorm deposit")}</div></div>
  <div class="stat"><div class="n">₱300 · ₱200</div><div class="l">${t("열쇠 · 비상카드 보증금","Key · emergency card deposit")}</div></div>
 </div>
 <div class="sm"><div class="smrow">
  <div class="state s1"><b>${t("검토","Review")}</b>${t("경고·정보 부족","warnings / missing info")}</div><span class="ar">→</span>
  <div class="state s2"><b>${t("예정","Planned")}</b>${t("방은 그대로","room unchanged")}</div><span class="ar">→</span>
  <div class="state s3"><b>${t("확정","Confirmed")}</b>${t("날짜·침대 확정","date & bed fixed")}</div><span class="ar">→</span>
  <div class="state s4"><b>${t("완료","Completed")}</b>${t("여기서만 실제 변경","only here it changes")}</div>
  <div class="state x"><b>${t("취소","Cancelled")}</b>${t("사유 필수 · 삭제 없음","reason required · never deleted")}</div>
 </div></div>
 <div class="checks">
  <div class="chk b"><div class="h">⛔ ${t("차단 (무시 불가)","Block (no override)")}</div>${t("같은 침대 겹침 · 전 입실자 미퇴실 · 성별 규칙 위반 · 잠긴/전용 침대 · 앞선 이동 미완료","Same-bed overlap · previous occupant not out · gender rule · locked/exclusive bed · earlier move not complete")}</div>
  <div class="chk w"><div class="h">⚠ ${t("경고 (Lv10 승인)","Warning (Lv10 approves)")}</div>${t("방 유형 불일치 · 청소 60분 미만 · 입퇴실 시각 없음 · 호텔 픽업 시각 미정 · 가족 연결 없음 · 미래 중복 배정","Room-type mismatch · cleaning under 60 min · missing in/out time · hotel pickup unknown · family link missing · duplicate future assignment")}</div>
  <div class="chk q"><div class="h">🧹 ${t("하우스키핑","Housekeeping")}</div>${t("1단계: 기숙사 사무실이 대리 입력 + 완료 사진 1장. 객실 점검·보증금 환급 절차는 문서화 전 — 현행 방식대로.","Phase 1: the dorm office enters it on their behalf + one completion photo. Room inspection and deposit refund steps aren't documented yet — keep the current practice.")}</div>
 </div>`},

{id:"extension",
 ko:{h:"연장과 재배정",say:"연장 신청이 들어오면, 연장하는 학생이 지금 방을 먼저 지킵니다. 그 방에 들어올 신입과 겹치지 않으면 그대로 연장합니다. 겹치는데 다른 빈 방이 있으면, 신입에게 다른 방을 추천하고 관리자가승인합니다. 대체할 방이 없으면 자동으로 바꾸지 않고 사람이 검토합니다. 수리나 안전 문제로 막힌 방은 따로 재배정을 검토합니다. 대체 방을 찾는 순서는 같은 방의 다른 침대, 같은 건물의 같은 성별 구역, 그다음 외부 호텔입니다. 가장 중요한 점은, 관리자승인 전에는 아무것도 바뀌지 않는다는 것입니다.승인되면 연장, 재배정, 청소, 배치도가 한꺼번에 갱신됩니다."},
 en:{h:"Extensions and reallocation",say:"When an extension request comes in, the extending student keeps the current room first. If no incoming student conflicts with that room, the extension simply goes ahead. If there is a conflict and another room is free, the incoming student is offered the other room, and a manager approves it. If there is no alternative room, nothing changes automatically, and a person reviews it. A room blocked for maintenance or safety gets a separate reallocation review. Look for alternatives in this order: another bed in the same room, the same-gender area in the same building, and then an external hotel. Most important of all, nothing changes before the manager approves. Once approved, the extension, the reallocation, the cleaning and the layout map are all updated together."},
 body:t=>`
 <div class="tiles">
  <div class="tile hot"><div class="th"><span class="ic">A</span>${t("충돌 없음","No conflict")}</div><p class="note">${t("같은 방 그대로 연장","Extend in the same room")}</p></div>
  <div class="tile"><div class="th"><span class="ic">B</span>${t("신입 충돌 + 빈 방 있음","Incoming conflict + free room")}</div><p class="note">${t("신입에게 대체 방 추천 → 관리자 승인","Offer the incoming student another room → manager approves")}</p></div>
  <div class="tile"><div class="th"><span class="ic">C</span>${t("대체 방 없음","No alternative")}</div><p class="note">${t("자동 변경 없음 → 수동 검토","No automatic change → manual review")}</p></div>
  <div class="tile"><div class="th"><span class="ic">D</span>${t("수리·안전 막힘","Maintenance / safety block")}</div><p class="note">${t("별도 재배정 검토","Separate reallocation review")}</p></div>
 </div>
 <div class="flow">
  <div class="st"><b>${t("연장 신청","Request")}</b></div><span class="ar">→</span>
  <div class="st"><b>${t("막힘 확인","Block check")}</b></div><span class="ar">→</span>
  <div class="st"><b>${t("신입 충돌 확인","Incoming conflict")}</b></div><span class="ar">→</span>
  <div class="st"><b>${t("대체 방 검색","Find alternative")}</b>${t("같은 방 → 같은 건물·성별 → 외부 호텔","same room → same building & gender → hotel")}</div><span class="ar">→</span>
  <div class="st"><b>${t("관리자 승인","Manager approval")}</b>${t("승인 전 변경 없음","nothing changes before")}</div><span class="ar">→</span>
  <div class="st"><b>${t("일괄 반영","Apply together")}</b>${t("연장·재배정·청소·배치도","extension · reallocation · cleaning · map")}</div>
 </div>
 <div class="box"><h3>${t("무료 체류 기한 (13:00 기준)","Free stay deadline (13:00)")}</h3><div class="tscroll"><table style="min-width:0"><thead><tr><th>${t("입실 요일","Check-in day")}</th><th>${t("무료 퇴실 기한","Free check-out by")}</th></tr></thead><tbody>
  <tr><td>${t("금","Fri")}</td><td>${t("졸업 주 금요일 13:00","Graduation-week Fri 13:00")}</td></tr>
  <tr><td>${t("토","Sat")}</td><td>${t("졸업 주 금요일 13:00","Graduation-week Fri 13:00")}</td></tr>
  <tr><td>${t("일","Sun")}</td><td>${t("졸업 주 토요일 13:00","Graduation-week Sat 13:00")}</td></tr>
  <tr><td>${t("월~목","Mon–Thu")}</td><td>${OPEN(t)} ${t("회색 ‘수동 확인’ 배지","grey ‘manual check’ badge")}</td></tr>
 </tbody></table></div><p class="note">${t("추가 1박 요금(방 유형별)과 늦은 퇴실 요금 구분도 ","Extra-night price per room type and late check-out handling are also ")}${OPEN(t)}</p></div>`},

{id:"course",
 ko:{h:"수강신청과 수강등록 관리",say:"수강등록은 Student's 메뉴의 1번, 수강등록관리에서 합니다. 표는 에이전시, 국적, 영문 이름, 한글 이름, 생년월일, 나이, 성별, 신청일, 출국일, 시작일, 픽업, 종료일, 기간, 상태, 코스, 방 순서로 나옵니다. 방이 비어 있으면 배정 버튼으로 바로 방을 잡을 수 있습니다. 검색은 등록일, 출국일, 시작일, 종료일 기준으로 하고, 성별, 나이, 캠퍼스, 코스, 기숙사 미배정으로 거를 수 있습니다. 상태는 정상, 연장, 환불, 홀딩, 퇴소 다섯 가지입니다. 코스는 코스 목록의 71개 중에서 고르는데, 지금은 한 학생에 두 개까지만 넣을 수 있습니다. 생년월일은 꼭 정확히 넣어 주세요. 미성년 표시와 출국 판정이 여기에 달려 있습니다."},
 en:{h:"Course registration",say:"Course registration lives in the Student's menu, item one, Course Registration. The table runs agency, nationality, English name, Korean name, birth date, age, gender, apply date, departure, start, pickup, end, period, status, course and room. If the room is empty, the Assign button lets you book one right away. Search by registration, departure, start or end date, and filter by gender, age, campus, course, or no dorm assigned. There are five statuses: normal, extend, refund, holding and out. Courses come from the seventy-one in the course list, and for now one student can have only two. Please enter the birth date accurately. The minor highlight and the departure checks depend on it."},
 body:t=>`
 <div class="tscroll"><table><thead><tr>${["AGENCY","NAT","NAME(EN)","KOR","BIRTH","AGE","SEX","APPLY","DEPA","BEGIN","PICKUP","END","PERI","STATUS","COURSE","ROOM","ACTION"].map(c=>`<th class="mono">${c}</th>`).join("")}</tr></thead></table></div>
 <p class="note">${t("ACTION: Edit · Move · Extend · Consult · Brief. ROOM이 비어 있으면 [Assign] → ROOM REPLACEMENT.","ACTION: Edit · Move · Extend · Consult · Brief. An empty ROOM shows [Assign] → ROOM REPLACEMENT.")}</p>
 <div class="cols2">
  <div class="box"><h3>${t("등록 순서","Registration steps")}</h3><ol class="steps">
   <li><div>${t("기간 확인 (기본 목→수)","Check the period (Thu→Wed by default)")}</div></li>
   <li><div>${t("학생 정보: 영문·한글 이름, 국적, 성별, <b>생년월일</b>","Student details: English/Korean name, nationality, gender, <b>birth date</b>")}</div></li>
   <li><div>${t("코스 선택 (COURSE LIST 71개, 현재 최대 2개)","Pick courses (71 in COURSE LIST, max 2 for now)")}</div></li>
   <li><div>${t("시작·종료·출국·픽업 날짜","Start, end, departure, pickup dates")}</div></li>
   <li><div>${t("ROOM [Assign] 으로 침대 배정","Book a bed with ROOM [Assign]")}</div></li>
   <li><div>${t("교육비 확인 → 인보이스 발행 (7·8장)","Check fees → publish invoice (ch. 7–8)")}</div></li>
  </ol></div>
  <div class="box"><h3>${t("상태와 필터","Statuses and filters")}</h3><div class="chips"><span class="chip k">NOMAL</span><span class="chip">EXTEND</span><span class="chip">REFUND</span><span class="chip">HOLDING</span><span class="chip">OUT</span></div>
   <p class="note" style="margin-top:8px">${t("검색 기준: 등록일 · 출국일 · 시작일 · 종료일. 필터: 성별 · 나이 · 캠퍼스 · FIRST/SECOND COURSE · 방번호 · 이름 · 기숙사 미배정.","Search by: registration · departure · start · end. Filters: gender · age · campus · FIRST/SECOND COURSE · room · name · no dorm.")}</p>
   <p class="note">${t("코스 1~7개 입력, 7개 상태 체계, 관리자 대리 등록은 ","Up to 7 courses, a 7-status set and admin registering on an agency's behalf are ")}${OPEN(t)}</p></div>
 </div>`},

{id:"fees",
 ko:{h:"교육비 구성과 계산",say:"교육비는 등록비, 수업료, 기숙사비, 기타 비용으로 나뉩니다. 등록비는 10만 원이고 환불되지 않습니다. 수업료와 기숙사비는 출국 2주 전까지 완납해야 합니다. 4주 미만 단기 과정은 1주 45퍼센트, 2주 65퍼센트, 3주 85퍼센트, 4주 100퍼센트를 수업료와 기숙사비에 적용하고, 등록비는 전액 받는 방식이 계획되어 있습니다. 지금은 PRE PAY 칸에 금액을 직접 넣어 고정하는데, 이 방식은 없앨 예정입니다. 현지에서 내는 비용도 안내해야 합니다. SSP 7,800페소, 아이카드 4,300페소, 전기 4주 2,400페소, 시설비 4주 2,000페소, 수도 하루 10페소, 픽업 1,200페소입니다. 인보이스 통화가 원화인지 달러인지는 아직 미정이니, 단위를 꼭 확인하세요."},
 en:{h:"Fee structure and calculation",say:"Fees split into the registration fee, tuition, the dormitory fee and other costs. The registration fee is one hundred thousand won and is not refundable. Tuition and the dorm fee must be paid in full two weeks before departure. For short courses under four weeks, the plan is to apply forty-five percent for one week, sixty-five for two, eighty-five for three and one hundred for four, to tuition and dorm, while the registration fee is charged in full. Today the amount is fixed by typing it into the PRE PAY field, and that method is going away. You also need to explain the fees paid locally: SSP seven thousand eight hundred pesos, the I-card four thousand three hundred, electricity two thousand four hundred per four weeks, a facility fee of two thousand per four weeks, water ten pesos a day, and pickup one thousand two hundred. Whether invoices are in won or in dollars is still open, so always check the currency."},
 body:t=>`
 <div class="flow">
  <div class="st"><b>REGIST FEE</b>${t("등록비 ₩100,000 · 환불 불가","₩100,000 · non-refundable")}</div><span class="ar">+</span>
  <div class="st"><b>TUITION FEE</b>${t("코스 × 주차","course × weeks")}</div><span class="ar">+</span>
  <div class="st"><b>DORMITORY FEE</b>${t("인실 × 주차","room size × weeks")}</div><span class="ar">+</span>
  <div class="st"><b>ETC FEE</b>${t("픽업·기타","pickup · other")}</div><span class="ar">=</span>
  <div class="st"><b>TOTAL</b>${t("출국 2주 전 완납","paid in full 2 weeks before departure")}</div>
 </div>
 <div class="cols2">
  <div class="box"><h3>${t("단기 과정 비율 (계획)","Short-course rates (planned)")}</h3><div class="tscroll"><table style="min-width:0"><thead><tr><th>${t("기간","Length")}</th><th>1${t("주","w")}</th><th>2${t("주","w")}</th><th>3${t("주","w")}</th><th>4${t("주","w")}</th></tr></thead><tbody><tr><th>${t("4주가 대비","of 4-week price")}</th><td class="mono">45%</td><td class="mono">65%</td><td class="mono">85%</td><td class="mono">100%</td></tr></tbody></table></div>
   <p class="note" style="margin-top:6px">${t("수업료·기숙사비에 적용, 등록비는 전액. 예) 3주 = 100,000 + 714,000 + 756,500. 반올림 규칙·4주 초과 계산은 ","Applies to tuition and dorm; registration in full. E.g. 3 weeks = 100,000 + 714,000 + 756,500. Rounding and courses over 4 weeks are ")}${OPEN(t)}</p></div>
  <div class="box"><h3>${t("현지 납부 비용 (페소)","Paid locally (pesos)")}</h3><dl class="gl">
   <dt>SSP</dt><dd>₱7,800 (${t("최대 6개월","up to 6 months")})</dd><dt>I-CARD</dt><dd>₱4,300 / ${t("년 (SSP·VISA 각각)","year (SSP and VISA each)")}</dd>
   <dt>${t("비자 연장","Visa ext.")}</dt><dd>${t("회당 약 ₩80,000~140,000","about ₩80,000–140,000 each")}</dd>
   <dt>${t("전기 · 시설","Power · facility")}</dt><dd>₱2,400 · ₱2,000 / 4${t("주","w")}</dd><dt>${t("수도","Water")}</dt><dd>₱10 / ${t("일","day")}</dd>
   <dt>${t("픽업 · 교재","Pickup · books")}</dt><dd>₱1,200 · ${t("권당 ₱200~700","₱200–700 each")}</dd></dl></div>
 </div>
 <div class="warnbox"><b>${t("통화 확인","Check the currency")}</b> · ${t("센터 수납 단위는 peso · won · usd. 환율은 $→₱ 로 입력합니다(예: $720 × 61 = ₱43,920). 인보이스를 원화로 낼지 달러로 낼지는 ","Center payments use peso · won · usd. Enter the rate as $→₱ (e.g. $720 × 61 = ₱43,920). Whether invoices are in KRW or USD is ")}${OPEN(t)}${t(" — 1,000배 차이가 나므로 발행 전 단위를 꼭 봅니다."," — a 1,000× difference, so look at the unit before publishing.")}</div>`},

{id:"invoice",
 ko:{h:"인보이스 발행",say:"인보이스는 학생 상세 화면 아래에서 발행합니다. 새 인보이스 발행에 체크하고 제출하면, 에이전시용 PDF가 자동으로 열립니다. 인보이스는 두 가지입니다. 에이전시용에는 계좌 안내와 커미션, NET 금액이 나오고, 학생용에는 총액만 나옵니다. 발행할 때마다 1차, 2차처럼 회차가 쌓이고, 지난 회차는 지우지 않습니다. 버튼을 두 번 눌러도 한 건만 만들어지도록 네 겹으로 막혀 있습니다. 이미 발행되었다는 메시지가 나오면 다시 누르지 말고 이력 표를 확인하세요. 커미션은 에이전시 계약 회차를 기준으로 하고, 등록비는 커미션에서 제외됩니다. 커미션 규칙의 정본이 어디인지는 아직 정해지지 않았으니, 금액은 재무 담당이 확인합니다."},
 en:{h:"Publishing invoices",say:"Invoices are published at the bottom of the student detail screen. Tick New Invoice Publish and submit, and the agency PDF opens on its own. There are two copies. The agency copy shows the bank account notice, the commission and the NET amount, and the student copy shows only the total. Each publish adds a round, first, second and so on, and earlier rounds are never deleted. Four layers make sure that pressing twice still creates just one invoice. If you see a message saying it is already published, don't press again; check the history table. Commission follows the agency's contract round, and the registration fee is excluded from commission. Where the master commission rules live is not decided yet, so finance checks the amounts."},
 body:t=>`
 <div class="flow">
  <div class="st"><b>${t("① 금액 확인","① Check amounts")}</b>${t("등록비·수업료·기숙사비·ETC · 통화","fees · currency")}</div><span class="ar">→</span>
  <div class="st"><b>${t("② NEW INVOICE PUBLISH 체크","② Tick NEW INVOICE PUBLISH")}</b></div><span class="ar">→</span>
  <div class="st"><b>${t("③ SUBMIT (1회)","③ SUBMIT (once)")}</b>${t("멱등키·DB 유니크로 중복 차단","idempotency key · DB unique")}</div><span class="ar">→</span>
  <div class="st"><b>${t("④ 회차 누적","④ Round added")}</b>1th · 2th … TOTAL · COM · NET</div>
 </div>
 <div class="cols2">
  <div class="box"><h3>${t("두 가지 판","Two copies")}</h3><div class="tscroll"><table style="min-width:0"><thead><tr><th></th><th>AGENCY</th><th>STUDENT</th></tr></thead><tbody>
   <tr><th>TOTAL</th><td class="mono">15,300</td><td class="mono">15,300</td></tr><tr><th>COMMISSION</th><td class="mono">4,830</td><td class="no">–</td></tr><tr><th>NET</th><td class="mono">10,470</td><td class="no">–</td></tr><tr><th>${t("계좌 안내","Bank notice")}</th><td class="yes">✓</td><td class="no">–</td></tr></tbody></table></div>
   <p class="note" style="margin-top:6px">${t("레거시 실측 예시값.","Example measured on the legacy site.")}</p></div>
  <div class="box"><h3>${t("중복 방지 4겹","Four duplicate guards")}</h3><ol class="steps"><li><div>${t("화면 버튼 잠금","Button locks on the screen")}</div></li><li><div>${t("멱등키 (같은 요청 = 같은 키)","Idempotency key (same request = same key)")}</div></li><li><div>${t("DB 유니크 제약","DB unique constraint")}</div></li><li><div>${t("‘이미 발행되었습니다’ · ‘이미 실행 중입니다’ 안내","‘Already published’ · ‘already running’ messages")}</div></li></ol></div>
 </div>
 <div class="warnbox"><b>${t("커미션","Commission")}</b> · ${t("유학원 계약 회차(% 또는 정액) 기준, COMMISSION[EXCLUDE APPLY FEE] = 등록비 제외. 비자·이민국·현지 납부는 커미션 제외 비용. 정본 규칙과 NET 정의는 ","Based on the agency's contract round (% or fixed); COMMISSION[EXCLUDE APPLY FEE] excludes the registration fee. Visa, immigration and local payments are outside commission. The master rules and the NET definition are ")}${OPEN(t)}${t(" — 금액 확정은 Lv10 또는 재무."," — amounts are confirmed by Lv10 or Finance.")} ${t("그룹·가족 합산 인보이스와 수정 재발행(버전)은 아직 없습니다.","Group/family combined invoices and versioned re-issue are not built yet.")}</div>`},

{id:"changes",
 ko:{h:"변경 · 환불 · 홀딩과 안내",say:"코스 변경, 연장, 환불, 홀딩은 변경환불홀딩 목록에서 관리합니다. 한 건마다 변경, 추가 코스, 기타 비용, 환불, 홀딩, 인보이스, 결과, 완료 칸이 있고, 결과는 센터 수납 미처리, 계좌 수납 미처리, 수금 완료, 환급 완료, 홀딩 확정, 취소 중 하나로 남깁니다. 환불 규정은 이렇습니다. 출국 14일에서 4일 전 취소는 기숙사비 2주분을 빼고 환불합니다. 3일 전부터 당일 취소는 수업료 1주분과 기숙사비 4주분을 뺍니다. 환불은 한국 사무실에서 3주 안에 지급합니다. 무엇이든 바뀌면 세 가지를 같이 처리하세요. 학생 상태, 기숙사 예약, 그리고 새 회차 인보이스입니다. 그리고 학생과 에이전시에게 바뀐 날짜와 금액, 납부 기한을 함께 알려 주세요."},
 en:{h:"Changes, refunds, holds — and telling people",say:"Course changes, extensions, refunds and holds are managed in the change, refund and hold list. Each case has columns for change, added course, other fees, refund, hold, invoice, result and complete, and the result is recorded as one of: center payment pending, account payment pending, collected, refunded, hold confirmed, or cancelled. The refund rules are these. Cancelling fourteen to four days before departure is refunded minus two weeks of dorm fees. Cancelling from three days before up to the day itself is refunded minus one week of tuition and four weeks of dorm fees. Refunds are paid by the Korea office within three weeks. Whenever something changes, handle three things together: the student's status, the dorm booking, and a new invoice round. Then tell both the student and the agency the new dates, the amounts and the payment deadline."},
 body:t=>`
 <div class="tscroll"><table><thead><tr>${["AGENCY","NAME","APPLY DATE","CENTER","CHANGE","ADD COURSE","ETC FEE","REFUND","HOLDING","INVOICE","RESULT","COMPLETE"].map(c=>`<th class="mono">${c}</th>`).join("")}</tr></thead></table></div>
 <div class="chips"><span class="chip">${t("센터수납미처리","Center payment pending")}</span><span class="chip">${t("계좌수납미처리","Account payment pending")}</span><span class="chip k">${t("수금완료","Collected")}</span><span class="chip k">${t("환급완료","Refunded")}</span><span class="chip">${t("홀딩확정","Hold confirmed")}</span><span class="chip">${t("취소","Cancelled")}</span></div>
 <div class="cols2">
  <div class="box"><h3>${t("환불 규정","Refund rules")}</h3><div class="tscroll"><table style="min-width:0"><thead><tr><th>${t("취소 시점 (출국 기준)","Cancelled (before departure)")}</th><th>${t("공제","Deducted")}</th></tr></thead><tbody>
   <tr><td>${t("등록비","Registration fee")}</td><td>${t("환불 불가 (₩100,000)","non-refundable (₩100,000)")}</td></tr>
   <tr><td>${t("14~4일 전","14–4 days")}</td><td>${t("기숙사비 2주","2 weeks of dorm")}</td></tr>
   <tr><td>${t("3~0일 전","3–0 days")}</td><td>${t("수업료 1주 + 기숙사비 4주","1 week tuition + 4 weeks dorm")}</td></tr>
  </tbody></table></div><p class="note" style="margin-top:6px">${t("지급: 한국 사무실, 3주 이내. ENCANTO 가족캠프 보증금 1인 ₩1,000,000.","Paid by the Korea office within 3 weeks. ENCANTO family camp deposit ₩1,000,000 per person.")}</p></div>
  <div class="box"><h3>${t("변경 시 함께 처리할 3가지","Three things to update together")}</h3><ol class="steps"><li><div>${t("학생 상태 (EXTEND · REFUND · HOLDING …)","Student status (EXTEND · REFUND · HOLDING …)")}</div></li><li><div>${t("기숙사 예약 (연장·이동·퇴실일)","Dorm booking (extension · move · check-out)")}</div></li><li><div>${t("새 회차 인보이스 (차액 · 환율일)","New invoice round (difference · rate date)")}</div></li></ol>
   <p class="note" style="margin-top:6px">${t("결제 상태: N 미납 · X 부분 · Y 완납 · R 환불","Payment status: N unpaid · X partial · Y paid · R refunded")}</p></div>
 </div>
 <div class="box"><h3>${t("안내 체크리스트 (권장)","Notification checklist (recommended)")}</h3><div class="cols2">
  <div><b>${t("학생에게","To the student")}</b><ul><li>${t("바뀐 코스·기간·방","New course · dates · room")}</li><li>${t("추가 금액 또는 환불액, 납부·지급 기한","Extra amount or refund, and the deadline")}</li><li>${t("현지 납부 비용 변화 (전기·SSP·비자 연장)","Changes in local fees (power · SSP · visa extension)")}</li><li>${t("퇴실 13:00 · 보증금 반환","Check-out 13:00 · deposit return")}</li></ul></div>
  <div><b>${t("에이전시에게","To the agency")}</b><ul><li>${t("에이전시용 새 회차 인보이스 (COM · NET)","New agency invoice round (COM · NET)")}</li><li>${t("환불 공제 근거 (취소 시점)","Basis for refund deductions (cancellation timing)")}</li><li>${t("입금 계좌 · 기한 · 통화","Bank account · deadline · currency")}</li></ul></div>
 </div><p class="note">${t("변경 안내 규칙은 문서로 정해진 것이 없어 이 목록은 권장안입니다. STAFF COMMENT 는 영어로만 적습니다.","No written rule covers change notices yet, so this list is a recommendation. Write STAFF COMMENT in English only.")}</p></div>
 <div class="warnbox"><b>${t("아직 없는 것","Not built yet")}</b> · ${t("변경·환불 입력 폼(CHANGE / REFUND / ADD COURSE / HOLDING 탭, 현재↔변경 비교, 차액·환율)은 신전산에 아직 없습니다. 차액 계산·환율 기준일·승인 단계는 ","The change/refund form (CHANGE / REFUND / ADD COURSE / HOLDING tabs, current vs change, difference and rate) is not in the new system yet. Difference calculation, rate date and approval steps are ")}${OPEN(t)}${t(" — 레거시에서 처리합니다."," — handle these on the legacy site.")}</div>`},

{id:"departure",
 ko:{h:"출국 · 졸업 · 센딩 · 미성년",say:"졸업식은 금요일입니다. 출국 정보에는 날짜, 24시간제 시각, 항공편, 센딩 요청 여부와 시각, 인원, 목적지를 넣습니다. 목적지 기본값은 막탄 공항입니다. 출국일 버튼은 졸업일, 하루 뒤, 이틀 뒤가 있고, 졸업식 전에 떠나면 경고가 뜹니다. 출국 시각이 한 시를 넘으면 추가 숙박 여부를 확인하세요. 센딩을 요청한 행은 초록색, 미성년 학생은 이름과 나이 칸이 빨간색으로 표시됩니다. 미성년 기준은 한국 학생 만 18세 미만, 외국 학생 만 17세 미만이고, 출국일 기준 나이로 계산합니다. 그래서 생년월일이 꼭 필요합니다. 센딩비 요율은 아직 정해지지 않았으니 재무에 확인하세요."},
 en:{h:"Departure, graduation, sending, minors",say:"Graduation is on Friday. Departure details include the date, the time in twenty-four-hour format, the flight, whether sending is requested and at what time, the number of people, and the destination, which defaults to Mactan airport. The departure-date buttons offer graduation day, one day later and two days later, and leaving before the ceremony raises a warning. If the departure time is after one p.m., check whether an extra night applies. Rows with a sending request show in green, and for minors the name and age cells turn red. A minor means a Korean student under eighteen or a foreign student under seventeen, using their age on the departure date. That's why the birth date is essential. The sending fee rate isn't decided yet, so check with finance."},
 body:t=>`
 <div class="cols2">
  <div class="box"><h3>${t("출국 입력 항목","Departure fields")}</h3><ul><li>${t("출국 날짜 [졸업일] [+1] [+2]","Departure date [graduation] [+1] [+2]")}</li><li>${t("시각 (24시간제) · 항공편","Time (24-hour) · flight")}</li><li>${t("센딩 Y/N · 시각 · 인원 · 목적지 (기본 MCIA)","Sending Y/N · time · pax · destination (MCIA default)")}</li><li>${t("졸업식 참석 / 불참 / 해당 없음","Ceremony attend / absent / n.a.")}</li><li>${t("13:00 이후 출발 → 추가 1박 확인","Leaving after 13:00 → check extra night")}</li></ul></div>
  <div class="box"><h3>${t("표시 색","Highlight colours")}</h3>
   <div class="tscroll"><table style="min-width:0"><tbody>
    <tr><td style="background:#FF4D4D;color:#fff;font-weight:700">${t("이름 · 나이","Name · age")}</td><td>${t("미성년: 한국 만18 미만 · 외국 만17 미만 (출국일 기준)","Minor: Korean under 18 · foreign under 17 (age at departure)")}</td></tr>
    <tr><td style="background:#92D050;color:#13211f;font-weight:700">${t("행 전체","Whole row")}</td><td>${t("센딩 요청","Sending requested")}</td></tr>
   </tbody></table></div>
   <p class="note" style="margin-top:6px">${t("센딩비 요율 · 국적 예외 · 생년월일 입력 담당은 ","Sending fee rate · nationality exceptions · who enters birth dates are ")}${OPEN(t)}</p></div>
 </div>`},

{id:"summary",
 ko:{h:"총정리: 체크리스트와 권한",say:"마지막으로 정리하겠습니다. 매일 아침 이동 목록과승인 대기 건을 보고, 한 시 퇴실과 60분 청소 시간을 지킵니다. 예약은 방막기로 막고 가짜 학생을 만들지 않습니다. 연장은 관리자승인 전에는 아무것도 바꾸지 않습니다. 수강등록에서는 생년월일과 코스와 방을 빠짐없이 넣습니다. 교육비는 통화 단위를 먼저 보고, 인보이스는 한 번만 발행합니다. 변경이 생기면 상태, 기숙사, 인보이스를 함께 고치고, 학생과 에이전시에 알립니다. 권한은 쓰기 작업이 레벨 8 이상, 예외 승인과 정책 값 변경은 레벨 10 입니다. 직원 대부분이 레벨 7 이라 지금은 쓸 수 없으니, 권한 정책이 정해질 때까지 담당 관리자에게 요청하세요."},
 en:{h:"Summary: checklist and permissions",say:"Let's wrap up. Every morning, look at the move list and pending approvals, and keep to the one p.m. check-out and the sixty-minute cleaning window. Hold beds with room blocks, never with fake students. With extensions, nothing changes before a manager approves. In course registration, always fill in the birth date, the course and the room. For fees, look at the currency first, and publish an invoice only once. When something changes, update the status, the dorm and the invoice together, and tell the student and the agency. As for permissions, writing needs Level eight or above, and approving exceptions or changing policy values needs Level ten. Most staff are Level seven and can't write yet, so ask your manager until the permission policy is settled."},
 body:t=>`
 <div class="tiles">
  <div class="tile hot"><div class="th"><span class="ic">🛏</span>${t("기숙사","Dorm")}</div><ul><li><span class="dot d"></span>${t("08:00 이동 목록 · 09:00 승인 마감","08:00 move list · 09:00 approval cut-off")}</li><li><span class="dot d"></span>${t("13:00 퇴실 · 청소 60분","13:00 check-out · 60-min cleaning")}</li><li><span class="dot d"></span>${t("방막기 사용, 가짜 학생 금지","Room blocks, no fake students")}</li><li><span class="dot d"></span>${t("연장 = 승인 전 변경 없음","Extension = nothing before approval")}</li><li><span class="dot d"></span>${t("퇴실 시 보증금 ₱2,500/300/200","Deposits at check-out ₱2,500/300/200")}</li></ul></div>
  <div class="tile hot"><div class="th"><span class="ic">📋</span>${t("수강·교육비","Courses · fees")}</div><ul><li><span class="dot d"></span>${t("생년월일 · 코스 · 방 필수","Birth date · course · room required")}</li><li><span class="dot d"></span>${t("통화 단위 먼저 확인","Check the currency first")}</li><li><span class="dot d"></span>${t("출국 2주 전 완납","Paid in full 2 weeks before")}</li><li><span class="dot d"></span>${t("현지 비용 안내","Explain local fees")}</li></ul></div>
  <div class="tile hot"><div class="th"><span class="ic">🧾</span>${t("인보이스·변경","Invoices · changes")}</div><ul><li><span class="dot d"></span>${t("발행 1회 · 회차 누적","Publish once · rounds add up")}</li><li><span class="dot d"></span>${t("변경 = 상태 + 기숙사 + 인보이스","Change = status + dorm + invoice")}</li><li><span class="dot d"></span>${t("학생 · 에이전시 모두 안내","Tell student and agency")}</li><li><span class="dot d"></span>${t("환불 14~4일 / 3~0일 규정","Refund rules 14–4 / 3–0 days")}</li></ul></div>
 </div>
 <div class="tscroll"><table><thead><tr><th>${t("권한","Level")}</th><th>${t("할 수 있는 일","Can do")}</th><th>${t("인원 (레거시)","People (legacy)")}</th></tr></thead><tbody>
  <tr><td class="mono">Lv7</td><td>${t("조회만 (신전산 쓰기 불가)","View only (no writes in new system)")}</td><td class="mono">24</td></tr>
  <tr><td class="mono">Lv8+</td><td>${t("업무 데이터 쓰기 · 등록 · 이동 등록","Write business data · register · register moves")}</td><td class="mono">1</td></tr>
  <tr><td class="mono">Lv10</td><td>${t("예외 승인/반려 · 정책 값(청소 시간 등) · 인보이스 금액 확정(또는 재무)","Approve/reject exceptions · policy values (cleaning time…) · confirm invoice amounts (or Finance)")}</td><td class="mono">5</td></tr>
 </tbody></table></div>
 <div class="box"><h3>${t("팀 결정이 필요한 항목","Waiting on a team decision")}</h3><ul>
  <li>${t("월~목 입실의 무료 체류 기한 · 추가 1박 요금 · 늦은 퇴실 요금","Free-stay deadline for Mon–Thu check-ins · extra-night price · late check-out fee")}</li>
  <li>${t("단기 과정 반올림 · 4주 초과 계산","Short-course rounding · courses over 4 weeks")}</li>
  <li>${t("인보이스 통화 (KRW/USD) · 커미션 정본 · NET 정의","Invoice currency (KRW/USD) · master commission rules · NET definition")}</li>
  <li>${t("변경·환불 차액 계산 · 환율 기준일 · 승인 단계","Change/refund difference · rate date · approval steps")}</li>
  <li>${t("센딩비 요율 · Lv7 직원 권한 정책","Sending fee rate · Lv7 staff permission policy")}</li></ul></div>`}
];
const CHGMAP={"rhythm": [["날짜를 매번 직접 입력", "Dates typed every time", "목→수 기본 · 시작일 바꾸면 끝일 자동(+6)", "Thu→Wed default · end date follows (+6)", "built"], ["이동 일정은 구두·메신저", "Move schedule by word of mouth", "보드에서 오늘 이동·승인 대기 확인", "Today's moves & pending approvals on the board", "built"]], "booking": [["가짜 ‘ROOM’ 학생으로 침대 막기", "Fake ‘ROOM’ students hold beds", "방막기 기록 · 해제 시 비밀번호", "Room block record · password to release", "built"], ["판매 유형 = 실제 방", "Sold type = actual room", "판매 유형과 실제 방 분리", "Sold type separated from actual room", "plan"]], "turnover": [["저장 즉시 방이 덮어써짐", "Saving overwrites the room at once", "‘완료’에서만 변경 · 충돌검사 ⛔⚠❓", "Changes only on Complete · conflict check ⛔⚠❓", "built"], ["청소 간격 확인 없음", "No cleaning-gap check", "청소 60분 미만이면 경고", "Warning if cleaning gap < 60 min", "built"], ["하우스키핑 시스템 밖", "Housekeeping outside the system", "대리 입력 + 완료 사진", "Entered on behalf + photo", "plan"]], "extension": [["배치도 보며 수동 조정", "Adjusted by hand from the map", "승인 전 불변 · 대체방 자동 검토 · 일괄 반영", "Nothing before approval · auto alternatives · applied together", "plan"]], "course": [["코스 2개 고정 · 생년월일 형식 제각각", "2 courses max · birth dates in mixed formats", "코스 1~7개 · 생년월일 필수(미성년·출국 판정용)", "1–7 courses · birth date required (minor & departure checks)", "plan"]], "fees": [["PRE PAY 칸에 금액 수기 고정", "Amount fixed by hand in PRE PAY", "단기 비율 자동 계산 · 커미션 대상/제외 비용 구분", "Short-course rates calculated · commissionable vs excluded costs", "plan"]], "invoice": [["SUBMIT 할 때마다 한 장씩 더 생성", "Every SUBMIT adds another invoice", "4겹 중복 방지 · 같은 요청 = 1건", "4 guards · same request = one invoice", "built"], ["커미션 규칙은 계약 회차표", "Commission from contract rounds", "국적%·코스·건물 규칙 (정본 미정)", "Rules by nationality %, course, building (master copy open)", "built"]], "changes": [["레거시 폼에서 개별 수정", "Edited piece by piece on legacy", "현재↔변경 비교 · 차액·환율 · 동시 갱신", "Current vs change · difference & rate · updated together", "plan"], ["확인 없이 삭제", "Deleted without confirmation", "삭제 전 비밀번호 재확인", "Password before delete", "built"]], "departure": [["출국 시각은 엑셀 자유 텍스트", "Departure time as free text in Excel", "24시간 시각 · 추가 숙박 자동 판정", "24h time · extra night auto-check", "plan"], ["미성년 노란색 수작업", "Minors marked yellow by hand", "출국일 기준 자동 빨강", "Automatic red at departure age", "plan"]]};
CH.forEach(c=>{const r=CHGMAP[c.id]; if(r){const b=c.body; c.body=t=>b(t)+CHG(t,r);}});
