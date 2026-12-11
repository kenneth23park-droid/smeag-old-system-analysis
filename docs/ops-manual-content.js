const T={
 ko:{play:"▶ 전체 듣기",pause:"❚❚ 일시정지",resume:"▶ 이어서",stop:"■ 정지",pitch:"피치",speed:"스피드",preset:"Hope · Natural 기본값",
  adv:"음성 설정 (ElevenLabs Hope · 브라우저 보이스)",sysvoice:"브라우저 보이스",mp3:"다른 MP3로 교체",usetts:"ElevenLabs 대신 브라우저 음성 사용",copycfg:"ElevenLabs 설정 복사",copied:"복사됨",
  mp3hint:"파일 이름의 숫자가 장 번호입니다 (예: ch01_ko.mp3, ch02_en.mp3). _ko / _en 으로 언어를 구분합니다. 피치·스피드는 MP3에도 적용되며, 스피드를 바꿔도 목소리 높이는 유지됩니다.",
  toc:"목차",eyebrow:"SMEAG ADMIN · 운영 매뉴얼",h1:"SMEAG 운영 매뉴얼",
  hlead:"기존 레거시와 확 달라지는 점(2장), 기숙사 예약과 방 정리, 수강신청·신규 등록, 학생앱 연동(12장), 교육비와 인보이스, 변경·환불 안내까지 매일 하는 운영 업무를 순서대로 정리했습니다. 각 장의 ▶ 듣기를 누르면 Hope가 읽어 줍니다. ‘미정’ 표시는 아직 팀 결정이 필요한 규칙입니다.",
  listen:"▶ 듣기",ch:"장",
  voiceTTS:v=>`나레이터: <b>Hope · Natural 프리셋</b> (현재 브라우저 음성: ${v}). 단축키 <span class="kbd">한/영</span> 또는 <span class="kbd">L</span> 언어 전환 · <span class="kbd">Space</span> 재생/일시정지 · <span class="kbd">←</span><span class="kbd">→</span> 이전/다음 장`,
  voiceMP3:n=>`나레이터: <b>ElevenLabs Hope (natural conversations)</b> · 한/영 음원 내장 (음원이 없는 장은 브라우저 음성으로 읽음). 단축키 <span class="kbd">한/영</span> 또는 <span class="kbd">L</span> 언어 전환 · <span class="kbd">Space</span> 재생/일시정지 · <span class="kbd">←</span><span class="kbd">→</span> 이전/다음 장`,
  foot:"기준일 2026년 12월 9일. 출처: 신전산 소스(deploy/index.html), 기획서(방이동관리·현업요구·출국정보 주간리포트), 관리팀 요청서, 레거시 실측 기록, 기숙사 연장 인포그래픽. 금액은 레거시 안내문과 기획서에 적힌 값이며, ‘미정’ 항목은 확정 전까지 사람이 직접 확인하세요."},
 en:{play:"▶ Play all",pause:"❚❚ Pause",resume:"▶ Resume",stop:"■ Stop",pitch:"Pitch",speed:"Speed",preset:"Hope · Natural default",
  adv:"Voice settings (ElevenLabs Hope · browser voice)",sysvoice:"Browser voice",mp3:"Replace with other MP3s",usetts:"Use the browser voice instead of ElevenLabs",copycfg:"Copy ElevenLabs settings",copied:"Copied",
  mp3hint:"The number in each file name is the chapter (e.g. ch01_ko.mp3, ch02_en.mp3); _ko / _en marks the language. Pitch and speed apply to MP3s too, and changing speed keeps the voice at the same height.",
  toc:"Contents",eyebrow:"SMEAG ADMIN · Operations manual",h1:"SMEAG Operations Manual",
  hlead:"What changes sharply from the legacy system (ch. 2), the student app link (ch. 12), then the daily operating work in order: dorm booking and room turnover, course registration, fees and invoices, and what to tell people when something changes. Press ▶ Listen on any chapter and Hope reads it to you. Items marked ‘Open’ still need a team decision.",
  listen:"▶ Listen",ch:"Ch.",
  voiceTTS:v=>`Narrator: <b>Hope · Natural preset</b> (current browser voice: ${v}). Shortcuts <span class="kbd">Han/Eng</span> or <span class="kbd">L</span> switch language · <span class="kbd">Space</span> play/pause · <span class="kbd">←</span><span class="kbd">→</span> previous/next chapter`,
  voiceMP3:n=>`Narrator: <b>ElevenLabs Hope (natural conversations)</b> · Korean and English recordings (chapters without one use the browser voice). Shortcuts <span class="kbd">Han/Eng</span> or <span class="kbd">L</span> switch language · <span class="kbd">Space</span> play/pause · <span class="kbd">←</span><span class="kbd">→</span> previous/next chapter`,
  foot:"As of 9 December 2026. Sources: the new admin source (deploy/index.html), planning docs (room moves, field requirements, departure weekly report), the admin-team request list, legacy site measurements and the dorm-extension infographics. Amounts are those written in the legacy notices and planning docs; check any ‘Open’ item by hand until it is decided."}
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
(function(){const st=document.createElement("style");st.textContent=`.shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;margin-top:10px}
.shots figure{margin:0;display:grid;gap:6px;align-content:start}.shots img{width:100%;height:auto;border:1px solid var(--line);border-radius:14px;background:#f3efe8}
.shots figure.wide{grid-column:1/-1}.shots figure.wide img{border-radius:10px;max-width:720px}.shots figcaption{font-size:12.5px;color:var(--muted);line-height:1.45}`;document.head.appendChild(st);})();
const STAT=(t,s)=>s==="built"?`<span class="pill built">${t("구현됨","Built")}</span>`:`<span class="pill plan">${t("계획","Planned")}</span>`;
const CHG=(t,rows)=>`<div class="chg"><div class="ct">${t("기존(레거시) → 신전산","Legacy → new system")}</div>${rows.map(r=>`<div class="row"><span class="bf">${t(r[0],r[1])}</span><span class="ar">→</span><span class="af">${t(r[2],r[3])}</span>${STAT(t,r[4])}</div>`).join("")}</div>`;
const CH=[
{id:"status",
 ko:{h:"시작 전에: 지금 상태와 다섯 가지 원칙",say:"먼저 지금 상태입니다. 12월 5일 데이터베이스가 복구되었고, 로그인도 다시 켜졌습니다. 데스크톱은 smeag-bay, 모바일은 그 주소 뒤에 슬래시 m 이고, 개인 계정이나 팀 공용 계정으로 로그인합니다. 첫 로그인은 3초쯤 걸릴 수 있습니다. 이제 저장, 신규 등록, 방 배정과 이동, 인보이스 발행, 변경 환불 신청이 실제로 동작합니다. 로그아웃하면 이 기기에 남은 조회 기록이 지워집니다. 원칙은 그대로입니다. 레거시 원본은 고치지 않습니다. 발행 버튼은 한 번만 누릅니다. 방은 완료를 눌러야만 바뀝니다. 금액은 화면이 계산하고 사람이 확인합니다. 미정 규칙은 추측하지 말고 담당자에게 묻습니다."},
 en:{h:"Before you start: current status and five rules",say:"First, where things stand. The database was restored on December fifth, and the login is back on. The desktop is smeag-bay, the mobile version is the same address with slash m, and you sign in with your own account or a shared team account. The first sign-in can take about three seconds. Saving, new registrations, room assignments and moves, invoice publishing and change and refund requests now really work. Signing out wipes the lookup data left on that device. The rules stay the same. Never edit the legacy original data. Press a publish button only once. A room changes only when you press Complete. The screen calculates amounts, and a person checks them. And when a rule is still open, don't guess; ask the person in charge."},
 body:t=>`
 <div class="badgerow"><span class="lb ok">● DB ${t("정상 (12/5 복구)","online (restored 12/5)")}</span><span class="lb ok">${t("로그인 필요 · 개인/공용 계정 Lv7~10","Sign-in required · personal/shared accounts Lv7–10")}</span><span class="lb wait">${t("쓰기·등록 Lv8+","Writes & registration Lv8+")}</span><span class="lb wait">${t("로그아웃 = 기기 캐시 삭제","Sign-out wipes the device cache")}</span></div>
 <div class="cols2">
  <div class="box"><h3>${t("주소","Addresses")}</h3><dl class="gl"><dt>${t("관리자 데스크톱","Admin desktop")}</dt><dd class="mono">smeag-bay.vercel.app</dd><dt>${t("관리자 모바일","Admin mobile")}</dt><dd class="mono">smeag-bay.vercel.app/m/</dd><dt>${t("학생앱","Student app")}</dt><dd class="mono">smeag-estore.vercel.app/campus</dd><dt>${t("학생앱 직원 화면","Student-app staff")}</dt><dd class="mono">…/campus-admin/</dd></dl><p class="note" style="margin-top:6px">${t("공용 계정 비밀번호는 관리자에게 직접 받으세요. 이 매뉴얼에는 적지 않습니다.","Get shared-account passwords from your manager in person; they are never written in this manual.")}</p></div>
  <div class="box"><h3>${t("아직 주의할 것","Still watch out")}</h3><ul>
   <li>${t("신규 등록 학생은 신전산에만 있고 레거시에는 들어가지 않습니다 ","New students exist only in the new system, not in legacy ")}${OPEN(t)}</li>
   <li>${t("2027년 학비표는 아직 적용 전 — 2027 신청은 ‘학비표 없음’으로 보일 수 있음","The 2027 price table isn't applied yet — 2027 applications may show ‘no price table’")}</li>
   <li>${t("레거시 → 신전산 변경분 동기화는 레거시 접속 정보 대기 중","Legacy → new delta sync is waiting for legacy credentials")}</li>
  </ul></div>
 </div>
 <div class="layers">
  <div class="layer"><span class="ln">1</span><div><b>${t("원본 불가침","Legacy is read-only")}</b><p class="note">${t("레거시 MySQL은 읽기만. 새 데이터는 별도 app.* 테이블에 쌓입니다.","Legacy MySQL is read only. New data goes into separate app.* tables.")}</p></div></div>
  <div class="layer"><span class="ln">2</span><div><b>${t("발행은 한 번","Publish once")}</b><p class="note">${t("두 번 눌러도 1건만 생기지만, 다시 누르지 말고 이력 표를 보세요.","A double press still makes one record, but check the history instead of pressing again.")}</p></div></div>
  <div class="layer"><span class="ln">3</span><div><b>${t("방은 ‘완료’에서만 바뀜","Rooms change only on Complete")}</b><p class="note">${t("4. 금액은 화면 계산 + 사람 확인 · 5. 미정 규칙은 묻기 ","4. Screen calculates, a person checks · 5. Ask about open rules ")}${OPEN(t)}</p></div></div>
 </div>`},

{id:"diff",
 ko:{h:"무엇이 확 달라지나: 레거시 → 신전산",say:"이번 장은 기존 레거시와 무엇이 확 달라지는지 정리합니다. 가장 큰 변화는 원본을 직접 고치지 않는다는 점입니다. 레거시 원본은 읽기 전용으로 두고, 모든 변경은 따로 기록됩니다. 방 이동은 검토, 예정, 확정, 완료 단계를 거치고, 완료를 눌러야만 실제 방이 바뀝니다. 배치도에서 바로 입실, 퇴실, 배정, 방 비우기까지 할 수 있고, 날짜를 나눠 배정할 수도 있습니다. 침대는 가짜 학생 대신 방막기로 막고, 삭제할 때는 비밀번호를 다시 묻습니다. 12월에는 신규 학생 등록, 연도별 학비표, 실시간 환율, 인보이스 회차와 영문 서식, 변경 환불 신청서가 새로 들어왔습니다. 학생들은 SMEAG Campus 앱으로 신청을 보냅니다. 권한은 쓰기가 레벨 8 이상, 예외 승인이 레벨 10 입니다. 아직 계획 단계인 것은 연장 승인 흐름, 출국 시각과 센딩, 미성년 자동 표시, 하우스키핑, 그리고 학생앱과 관리자 전산의 자동 연동입니다."},
 en:{h:"What changes: legacy → new system",say:"This chapter sums up what changes sharply compared with the legacy system. The biggest change is that nobody edits the original data directly. The legacy original stays read-only, and every change is recorded separately. Room moves go through Review, Planned, Confirmed and Completed, and the room only changes when you press Complete. On the layout map you can now check students in and out, assign beds and clear rooms directly, and split an assignment by dates. Beds are held with room blocks instead of fake students, and deleting asks for your password again. December brought new student registration, the yearly price table, live exchange rates, invoice rounds with an English format, and the change and refund form. Students send their requests through the SMEAG Campus app. Writing needs Level eight or above, and exception approval needs Level ten. Still planned are the extension approval flow, departure times and sending, automatic minor highlighting, housekeeping, and an automatic link between the student app and the admin system."},
 body:t=>`
 <div class="stats">
  <div class="stat"><div class="n">13</div><div class="l">${t("구현된 변화 (지금 사용 가능)","Changes built (in use now)")}</div></div>
  <div class="stat"><div class="n">4</div><div class="l">${t("계획 중 — 그전까지 지금 방식 유지","Planned — keep the current way until then")}</div></div>
 </div>
 <div class="tscroll"><table class="diff"><thead><tr><th>${t("영역","Area")}</th><th>${t("기존 (레거시)","Before (legacy)")}</th><th>${t("신전산","New system")}</th><th>${t("상태","Status")}</th></tr></thead><tbody><tr><th>${t("원본 데이터","Source data")}</th><td class="b">${t("화면에서 원본 테이블을 바로 고침","Screens edit the original tables directly")}</td><td class="a">${t("원본은 읽기 전용, 변경은 별도 기록(app.*) + 변경 로그","Original is read-only; changes go to app.* records + change log")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("신규 학생 등록","New students")}</th><td class="b">${t("student_modify 폼 · 중복 확인 없음","student_modify form · no duplicate check")}</td><td class="a">${t("신규 등록 모달(학생 상세와 같은 표) · 유학원 자동 채움 · 중복 의심 확인 · 멀티코스 1~7","Registration dialog (same layout as student detail) · agency auto-fill · duplicate check · 1–7 courses")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("방 이동","Room moves")}</th><td class="b">${t("저장 즉시 예약이 덮어써짐 · 배치도 보고 판단","Saving overwrites the booking · decided by eye")}</td><td class="a">${t("검토→예정→확정→완료 · ‘완료’에서만 변경 · 실시간 충돌검사 ⛔⚠❓","Review→Planned→Confirmed→Completed · changes only on Complete · live conflict check")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("배치도 작업","Layout-map actions")}</th><td class="b">${t("배치도는 보기용","The map is view-only")}</td><td class="a">${t("셀에서 입실·퇴실·예약·배정·방이동·홀드·방비우기 7종 · 날짜 나눠 배정 · ❄ 동결","7 cell actions (in, out, reserve, assign, move, hold, clear) · split-date assignment · ❄ freeze")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("침대 막기","Holding beds")}</th><td class="b">${t("가짜 ‘ROOM’ 학생 등록","Fake ‘ROOM’ students")}</td><td class="a">${t("방막기 기록(기간·사유·작업자) · 해제는 비밀번호 재확인","Room block record · password to release")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("학비","Tuition")}</th><td class="b">${t("PRE PAY 칸에 금액 수기 고정","Amount fixed by hand in PRE PAY")}</td><td class="a">${t("연도별 학비표 · 등록 연도 학비 적용 · 단기 45/65/85%","Yearly price table · registration-year prices · short course 45/65/85%")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("환율","Exchange rate")}</th><td class="b">${t("직원이 찾아서 직접 입력","Looked up and typed by staff")}</td><td class="a">${t("LIVE FX (Wise 실시간) · 버튼으로 환율 칸 채움","LIVE FX (Wise live) · one button fills the rate")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("인보이스","Invoices")}</th><td class="b">${t("SUBMIT 할 때마다 한 장씩 더 생성","Every SUBMIT adds another invoice")}</td><td class="a">${t("회차(1th·2th…) 스냅샷 · 4겹 중복 방지 · 외국 학생 영문 서식 · 해외 송금 계좌","Rounds (1th, 2th…) with snapshots · 4 duplicate guards · English format · overseas bank details")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("변경·환불","Changes & refunds")}</th><td class="b">${t("레거시 폼에서 개별 수정","Edited piece by piece on legacy")}</td><td class="a">${t("신청서(A2) · 출국 후 4주 단위 환불 · Wise 지급 통화 · 확정 시 코스·종료일 자동","Form A2 · post-departure 4-week refund · Wise payout currency · course & end date updated on confirm")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("삭제","Deleting")}</th><td class="b">${t("확인 없이 삭제","Deleted without confirmation")}</td><td class="a">${t("로그인 비밀번호 재확인 후에만","Only after re-entering the password")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("권한","Permissions")}</th><td class="b">${t("Lv7 직원도 관리자 화면 57개 전부","Lv7 staff open all 57 admin screens")}</td><td class="a">${t("쓰기 Lv8+ · 학비표 Lv9+ · 예외 승인 Lv10 · 부서별 메뉴","Writes Lv8+ · price table Lv9+ · exception approval Lv10 · menus by department")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("학생 신청","Student requests")}</th><td class="b">${t("종이·카톡·구두","Paper, chat, word of mouth")}</td><td class="a">${t("학생앱 SMEAG Campus 요청 11종 → campus-admin 처리 (smeag-bay 자동 연동은 계획)","SMEAG Campus app, 11 request types → campus-admin (auto link to smeag-bay planned)")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("모바일","Mobile")}</th><td class="b">${t("없음","None")}</td><td class="a">${t("/m/ 에서 등록 · 방 배정/이동 · 동결 · 인보이스 발행","Registration · room assign/move · freeze · invoice publish on /m/")}</td><td>${STAT(t,"built")}</td></tr><tr><th>${t("연장","Extensions")}</th><td class="b">${t("배치도 보며 수동 조정","Adjusted by hand")}</td><td class="a">${t("승인 전 불변 · 대체방 자동 검토 · 일괄 반영","Nothing before approval · auto alternatives · applied together")}</td><td>${STAT(t,"plan")}</td></tr><tr><th>${t("출국 정보","Departure info")}</th><td class="b">${t("날짜만, 시각은 엑셀 자유 텍스트","Date only; time as free text")}</td><td class="a">${t("24시간 시각·센딩·졸업식 · 추가 숙박 자동 판정","24h time · sending · ceremony · extra-night check")}</td><td>${STAT(t,"plan")}</td></tr><tr><th>${t("미성년 표시","Minor highlight")}</th><td class="b">${t("엑셀 노란색 수작업","Yellow by hand in Excel")}</td><td class="a">${t("출국일 기준 자동 빨강 (한국 18 / 외국 17 미만)","Automatic red at departure age (KR <18 / others <17)")}</td><td>${STAT(t,"plan")}</td></tr><tr><th>${t("하우스키핑","Housekeeping")}</th><td class="b">${t("시스템 밖","Outside the system")}</td><td class="a">${t("대리 입력 + 완료 사진 (학생앱 방청소 신청과 연결 예정)","Entered on behalf + photo (to link with app cleaning requests)")}</td><td>${STAT(t,"plan")}</td></tr></tbody></table></div>
 <div class="cols2">
  <div class="box"><h3>${t("바꿔야 할 습관 6가지","Six habits to change")}</h3><ol class="habits">
   <li><div>${t("이동은 ‘저장’이 끝이 아닙니다 — <b>완료</b>까지 눌러야 방이 바뀝니다.","Saving a move isn't the end — the room changes only at <b>Complete</b>.")}</div></li>
   <li><div>${t("침대를 막을 때 가짜 학생 대신 <b>방막기·❄ 동결</b>을 씁니다.","Hold beds with a <b>room block or ❄ freeze</b>, not a fake student.")}</div></li>
   <li><div>${t("발행 버튼을 다시 누르지 말고 <b>회차 이력</b>을 봅니다.","Don't press publish again — check the <b>round history</b>.")}</div></li>
   <li><div>${t("학비는 <b>등록한 해</b> 기준 — 시작 연도가 아닙니다.","Prices follow the <b>registration year</b>, not the start year.")}</div></li>
   <li><div>${t("학생앱에서 승인한 건은 <b>smeag-bay 에도 같은 날 입력</b>합니다.","Anything approved in the student app is <b>entered in smeag-bay the same day</b>.")}</div></li>
   <li><div>${t("경고(⚠)는 무시하지 말고 <b>사유를 적어 승인</b>받습니다.","Don't skip a warning (⚠) — <b>write a reason and get approval</b>.")}</div></li>
  </ol></div>
  <div class="box"><h3>${t("그대로인 것","What stays the same")}</h3><ul>
   <li>${t("수강등록 표의 칸 순서 (레거시 student_list 그대로)","Course registration column order (same as legacy)")}</li>
   <li>${t("배치도 색 — 남 파랑 · 여 빨강 · 가족 노랑","Layout colours — male blue · female red · family yellow")}</li>
   <li>${t("AGENCY / STUDENT 두 가지 인보이스","AGENCY / STUDENT invoice copies")}</li>
   <li>${t("출국 전 취소 환불 규정 · 현지 비용 금액","Pre-departure refund rules · local fee amounts")}</li>
   <li>${t("레거시 데이터 — 지우거나 고치지 않고 보존","Legacy data — kept as is, never edited")}</li>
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
 ko:{h:"수강신청 · 신규 학생 등록",say:"수강등록은 Student's 메뉴의 수강등록관리에서 합니다. 표의 칸 순서는 레거시와 같습니다. 새 학생은 신규 등록 신청 버튼으로 입력하는데, 수강등록관리와 STUDENT LIST, 모바일 학생 화면에 있습니다. 입력 화면은 학생 상세와 같은 표 형식입니다. 유학원 아이디를 넣으면 유학원 이름과 계좌가 자동으로 채워지고, 시작일과 주 수를 넣으면 종료일이 계산됩니다. 코스는 일곱 개까지 넣을 수 있습니다. 영문 이름과 시작일이 같은 학생이 있으면 중복 의심으로 한 번 더 확인합니다. 저장은 레벨 8 이상이고, 실패해도 입력한 내용은 브라우저에 남습니다. 아래쪽 예상 비용은 등록 연도 학비표로 계산한 표시용이고 저장되지 않습니다. 생년월일은 꼭 정확히 넣어 주세요. 미성년 표시와 출국 판정이 여기에 달려 있습니다. 새로 등록한 학생은 아직 신전산에만 있습니다."},
 en:{h:"Course registration · new students",say:"Course registration lives under Student's, in Course Registration, and the columns follow the legacy order. To add a new student, use the New registration button, which you'll find on Course Registration, on the student list, and on the mobile student screen. The form has the same layout as the student detail page. Type the agency ID and the agency name and bank account fill in on their own, and enter the start date and the number of weeks to get the end date. You can add up to seven courses. If a student with the same English name and start date already exists, you're asked to confirm it isn't a duplicate. Saving needs Level eight or above, and if saving fails, what you typed stays in the browser. The estimated cost at the bottom comes from the registration year's price table; it's for display only and isn't saved. Please enter the birth date accurately, because the minor highlight and the departure checks depend on it. Newly registered students exist only in the new system for now."},
 body:t=>`
 <div class="tscroll"><table><thead><tr>${["AGENCY","NAT","NAME(EN)","KOR","BIRTH","AGE","SEX","APPLY","DEPA","BEGIN","PICKUP","END","PERI","STATUS","COURSE","ROOM","ACTION"].map(c=>`<th class="mono">${c}</th>`).join("")}</tr></thead></table></div>
 <div class="cols2">
  <div class="box"><h3>${t("🧾 신규 등록 순서","🧾 Registering a new student")}</h3><ol class="steps">
   <li><div>${t("수강등록관리 · STUDENT LIST · 모바일 학생 화면 → <b>신규 등록 신청</b>","Course Registration · STUDENT LIST · mobile Students → <b>New registration</b>")}</div></li>
   <li><div>${t("AGENCY ID 입력 → 유학원 이름·은행·계좌 자동 (ROOM/Room → room 으로 저장)","Type AGENCY ID → agency name, bank and account fill in (ROOM/Room saved as room)")}</div></li>
   <li><div>${t("이름·국적·성별·<b>생년월일</b>·연락처 · Group · Apply Date · INVOICE FORMAT","Name, nationality, gender, <b>birth date</b>, contact · Group · Apply Date · INVOICE FORMAT")}</div></li>
   <li><div>${t("캠퍼스 · MULTI COURSE 1~7 · 시작일 + 주수 → 종료일 = 시작 + 주×7 − 1","Campus · MULTI COURSE 1–7 · start + weeks → end = start + weeks×7 − 1")}</div></li>
   <li><div>${t("인실 · 출발·항공 · 예상 비용 확인(표시 전용)","Room size · departure/flight · check the estimate (display only)")}</div></li>
   <li><div>${t("저장 (Lv8+) → 중복 의심이면 확인 → 목록 맨 위에 표시","Save (Lv8+) → confirm if flagged as duplicate → shown at the top of the list")}</div></li>
  </ol></div>
  <div class="box"><h3>${t("알아둘 것","Good to know")}</h3><ul>
   <li>${t("새 학번은 900,000,001부터","New IDs start at 900,000,001")}</li>
   <li>${t("중복 의심 = 영문 이름 + 시작일 같음","Duplicate = same English name + start date")}</li>
   <li>${t("저장 실패해도 입력값은 브라우저에 보관","Input is kept in the browser if saving fails")}</li>
   <li>${t("상태: NOMAL · EXTEND · REFUND · HOLDING · OUT","Statuses: NOMAL · EXTEND · REFUND · HOLDING · OUT")}</li>
   <li>${t("학생 상세 COURSE CHOICE 줄마다 COURSE TUITION FEE = 등록 연도 주당 단가 × 주","Each COURSE CHOICE line on student detail shows COURSE TUITION FEE = registration-year weekly price × weeks")}</li>
   <li>${t("레거시에도 넣을지(이중 입력)는 ","Whether to also copy into legacy is ")}${OPEN(t)}</li>
  </ul></div>
 </div>`},

{id:"fees",
 ko:{h:"교육비: 연도별 학비표와 계산",say:"교육비는 등록비, 수업료, 기숙사비, 기타 비용으로 나뉩니다. 이제 금액은 연도별 학비표에서 나옵니다. 학비표 화면에서 연도별 코스와 기숙사 단가를 관리하고, 수정은 레벨 9 이상입니다. 통화는 한국 학생 원화, 일본 학생 엔화, 그 밖에는 달러입니다. 가장 중요한 규칙은, 변경과 환불과 코스 변경은 등록한 해의 학비를 쓴다는 것입니다. 2026년에 등록했다면 2027년에 시작해도 2026년 학비입니다. 2027년 학비표는 아직 적용 전이니 재무에 확인하세요. 1주에서 3주 단기는 4주 가격의 45, 65, 85퍼센트입니다. 등록비는 10만 원, 1만 5천 엔, 100달러로 고정이고 환불되지 않습니다. 외부 호텔 숙박은 ETC FEE 2 로 주당 받고 커미션이 없습니다. 아이엘츠 토익 보장반 연장은 기숙사비만 받습니다. 학생 상세의 LIVE FX 는 Wise 실시간 환율을 보여주고, 버튼 하나로 환율 칸을 채웁니다. 현지에서 내는 비용 안내도 잊지 마세요."},
 en:{h:"Fees: yearly price table and calculation",say:"Fees split into the registration fee, tuition, the dormitory fee and other costs. Amounts now come from the yearly price table. The price table screen holds course and dorm prices for each year, and editing it needs Level nine or above. The currency is won for Korean students, yen for Japanese students, and dollars for everyone else. The most important rule: changes, refunds and course changes use the prices of the year the student registered. Someone who registered in 2026 pays 2026 prices even if they start in 2027. The 2027 table isn't applied yet, so check with finance. Short courses of one to three weeks cost forty-five, sixty-five and eighty-five percent of the four-week price. The registration fee is fixed at one hundred thousand won, fifteen thousand yen or one hundred dollars, and it is not refundable. A stay at an outside hotel is charged weekly as ETC FEE 2, with no commission. The IELTS and TOEIC guarantee extension charges the dorm fee only. On the student detail page, LIVE FX shows the Wise live rate, and one button fills in the exchange rate. And don't forget to explain the fees paid locally."},
 body:t=>`
 <div class="flow">
  <div class="st"><b>REGIST FEE</b>₩100,000 · ¥15,000 · $100</div><span class="ar">+</span>
  <div class="st"><b>TUITION FEE</b>${t("등록 연도 주당 단가 × 주","registration-year weekly price × weeks")}</div><span class="ar">+</span>
  <div class="st"><b>DORMITORY FEE</b>${t("인실 단가 × 주","room price × weeks")}</div><span class="ar">+</span>
  <div class="st"><b>ETC FEE · ETC FEE 2</b>${t("픽업 등 · 외부 호텔(주당, 커미션 없음)","pickup etc. · outside hotel (weekly, no commission)")}</div><span class="ar">=</span>
  <div class="st"><b>TOTAL</b>${t("출국 2주 전 완납","paid 2 weeks before departure")}</div>
 </div>
 <div class="cols2">
  <div class="box"><h3>${t("연도별 학비표 (2.1.학비표)","Yearly price table (2.1)")}</h3><ul>
   <li>${t("코스 71개 + 기숙사 7종 · 2025·2026 입력됨","71 courses + 7 dorm types · 2025 and 2026 loaded")}</li>
   <li>${t("수정 Lv9+ · ‘전년도 복사’ 버튼","Edit Lv9+ · ‘copy previous year’ button")}</li>
   <li>${t("통화: 한국 ₩ · 일본 ¥ · 그 외 $","Currency: Korea ₩ · Japan ¥ · others $")}</li>
   <li>${t("2027 (공식 PDF): 한국 +₩20,000 · 일본 +¥2,000 · 그 외 +$20 · 기숙사 동결 — ","2027 (official PDF): KR +₩20,000 · JP +¥2,000 · others +$20 · dorm unchanged — ")}<b>${t("아직 미적용","not applied yet")}</b></li>
  </ul></div>
  <div class="box"><h3>${t("등록 연도 규칙","Registration-year rule")}</h3><p>${t("변경 · 환불 · 코스 변경 = <b>등록한 해</b>의 학비.","Changes · refunds · course changes = prices of the <b>registration year</b>.")}</p><p class="note" style="margin-top:6px">${t("예) 2026년 등록 · 2027년 시작 → 2026 학비 (해당 학생 622명). 27년 학비 적용 금지.","E.g. registered 2026, starting 2027 → 2026 prices (622 such students). Never use 2027 prices for them.")}</p>
   <div class="tscroll" style="margin-top:8px"><table style="min-width:0"><thead><tr><th>${t("단기","Short")}</th><th>1${t("주","w")}</th><th>2${t("주","w")}</th><th>3${t("주","w")}</th><th>4${t("주","w")}</th></tr></thead><tbody><tr><th>${t("4주가 대비","of 4-week")}</th><td class="mono">45%</td><td class="mono">65%</td><td class="mono">85%</td><td class="mono">100%</td></tr></tbody></table></div>
   <p class="note" style="margin-top:6px">${t("신규 등록 예상 비용에 표시. 변경 신청서 계산에는 단기 가산이 빠져 있음.","Shown in the registration estimate. The change form does not add the short-course surcharge.")}</p></div>
 </div>
 <div class="cols3">
  <div class="box"><h3>LIVE FX (Wise)</h3><p>${t("학생 상세 STAFF COMMENT 옆. 일본 ¥ · 중국 CNY · 한국 ₩ · 그 외 $ → ₱, 10분 캐시. [EXCHANGE RATE 에 넣기] = USD→PHP + 오늘 날짜. 납부 채널이 ACCOUNT 면 잠김.","Next to STAFF COMMENT. JP ¥ · CN CNY · KR ₩ · others $ → ₱, 10-min cache. [Fill EXCHANGE RATE] = USD→PHP + today. Locked when the channel is ACCOUNT.")}</p></div>
  <div class="box"><h3>IELTS&TOEIC GURANTEE EXTENSION</h3><p>${t("AGENCY ID 아래 체크. 12주 보장반 연장 — 등록비·수업료·커미션 0, 기숙사비만.","Checkbox under AGENCY ID. 12-week guarantee extension — registration, tuition and commission 0; dorm fee only.")}</p></div>
  <div class="box"><h3>ETC FEE 2 · HOTEL STAY</h3><p>${t("주당 기본 ₩60,000 · ¥10,000 · $60. 통화 선택(₩/¥/$). 청구 통화와 다르면 TOTAL 에 합산 안 됨. 커미션은 수업비만.","Weekly default ₩60,000 · ¥10,000 · $60. Currency selectable. Not added to TOTAL if it differs from the billing currency. Commission is on tuition only.")}</p></div>
 </div>
 <div class="box"><h3>${t("현지 납부 비용 (페소)","Paid locally (pesos)")}</h3><dl class="gl">
   <dt>SSP</dt><dd>₱7,800 (${t("최대 6개월","up to 6 months")})</dd><dt>I-CARD</dt><dd>₱4,300 / ${t("년","year")}</dd>
   <dt>${t("전기 · 시설","Power · facility")}</dt><dd>₱2,400 · ₱2,000 / 4${t("주","w")}</dd><dt>${t("수도 · 픽업","Water · pickup")}</dt><dd>₱10/${t("일","day")} · ₱1,200</dd></dl>
   <p class="note" style="margin-top:6px">${t("영문 인보이스 ‘Payment in School’ 표기(SSP ₱7,800 · I-card ₱4,500 · Deposit ₱2,000)와 레거시 안내문 금액이 다르니, 학생 안내 전 재무에 확인하세요 ","The English invoice ‘Payment in School’ (SSP ₱7,800 · I-card ₱4,500 · Deposit ₱2,000) differs from the legacy notice amounts — check with finance before telling students ")}${OPEN(t)}</p></div>`},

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

{id:"campus",
 ko:{h:"학생앱 SMEAG Campus 연동",say:"학생들은 SMEAG Campus 앱에서 직접 신청합니다. 주소는 smeag-estore 의 campus 이고, 학번과 4에서 6자리 핀으로 로그인합니다. 처음에는 안드로이드는 학생증을 휴대폰 뒤에 대고, 아이폰이거나 핀을 잊었으면 사무실이 6자리 코드를 발급해 줍니다. 코드는 3일 동안 유효합니다. 앱에서는 이머니 잔액, 공지, 시험 성적, 챗봇, 그리고 열한 가지 신청을 할 수 있습니다. 직원은 campus-admin 화면에서 접수, 검토, 승인, 완료 순서로 처리하고, 반려할 때는 사유를 적습니다. 요금은 신청할 때가 아니라 승인할 때 이머니에서 한 번만 빠집니다. 가장 중요한 점은, 학생앱은 이머니 시스템과 같은 데이터베이스를 쓰고, 관리자 전산 smeag-bay 와는 아직 자동으로 연결되지 않는다는 것입니다. 그래서 앱에서 방 이동, 퇴실 시간, 픽업, 교육과정 변경을 승인했다면, smeag-bay 에도 같은 날 방 이동 등록, 출국 정보, 변경 신청서와 인보이스를 직접 입력하세요. 자동 연동과 통합 승인함은 계획 단계입니다."},
 en:{h:"Student app: SMEAG Campus",say:"Students send their requests themselves in the SMEAG Campus app. The address is smeag-estore slash campus, and they sign in with their student ID and a four to six digit PIN. The first time, Android users tap their student card on the back of the phone; on an iPhone, or if they forget the PIN, the office issues a six-digit code that stays valid for three days. In the app they see their e-money balance, notices, test scores and a chatbot, and they can send eleven kinds of requests. Staff handle them in the campus-admin screen, moving each one from Sent to Reviewing, Approved and Done, and writing a reason when they reject one. Fees are not taken when the student sends a request; they come out of e-money once, when staff approve. The most important point: the student app shares its database with the e-money system, and it is not yet linked automatically to the admin system, smeag-bay. So when you approve a room change, a checkout time, a pickup or a course change in the app, enter the matching room move, departure details, change form and invoice in smeag-bay on the same day. An automatic link and a shared approval inbox are still planned."},
 body:t=>`
 <div class="flow">
  <div class="st"><b>📱 ${t("학생 · SMEAG Campus","Student · SMEAG Campus")}</b><span class="mono">smeag-estore.vercel.app/campus</span><br>${t("학번 + PIN 4~6자리","student ID + 4–6 digit PIN")}</div><span class="ar">→</span>
  <div class="st"><b>🗂 ${t("직원 · campus-admin","Staff · campus-admin")}</b>${t("접수 → 검토 → 승인 → 완료 / 반려(사유)","Sent → Reviewing → Approved → Done / Rejected (reason)")}</div><span class="ar">→</span>
  <div class="st"><b>💳 ${t("승인 시 이머니 1회 차감","E-money charged once on approval")}</b>${t("잔액 부족이면 승인 거절","refused if balance is short")}</div><span class="ar">→</span>
  <div class="st"><b>🖥 smeag-bay</b>${t("<b>같은 날 직접 입력</b> (자동 연동 없음)","<b>enter it the same day</b> (no auto link)")}</div>
 </div>
 <div class="box"><h3>${t("실제 학생앱 화면","The real student app")}</h3><p class="note">${t("2026-12-09 smeag-estore.vercel.app/campus 캡처. 로그인 전 화면은 실제 그대로, 로그인 후 화면은 <b>실제 앱 코드에 샘플 데이터</b>를 넣어 찍은 것입니다(실제 학생 정보 아님).","Captured 2026-12-09 from smeag-estore.vercel.app/campus. Sign-in screens are live as is; signed-in screens are the <b>real app code with sample data</b> (no real student).")}</p>
  <div class="shots">
   <figure><img src="img/campus_login.png" alt="" loading="lazy"><figcaption>${t("① 로그인 — 학번 + PIN · 8개 언어","① Sign in — student ID + PIN · 8 languages")}</figcaption></figure>
   <figure><img src="img/campus_first.png" alt="" loading="lazy"><figcaption>${t("② 처음 사용 — 카드 태그 또는 사무실 6자리 코드 → PIN 설정","② First time — card tap or office 6-digit code → set PIN")}</figcaption></figure>
   <figure><img src="img/campus_home.png" alt="" loading="lazy"><figcaption>${t("③ 홈 — 이머니 잔액·사용 가능·신청 대기 금액, 바로 신청, 처리 대기 (샘플)","③ Home — balance, available, held, quick requests, pending (sample)")}</figcaption></figure>
   <figure><img src="img/campus_requests.png" alt="" loading="lazy"><figcaption>${t("④ 신청 — 생활 · 퇴실 · 학업 탭, 내 신청 상태·오피스 메모 (샘플)","④ Requests — Life · Departure · Academic tabs, status & office note (sample)")}</figcaption></figure>
   <figure><img src="img/campus_pickup.png" alt="" loading="lazy"><figcaption>${t("⑤ 픽업 요청 — 옵션별 요금, 날짜·시간·항공편·인원·짐 (샘플)","⑤ Pickup — fee per option, date, time, flight, people, bags (sample)")}</figcaption></figure>
   <figure><img src="img/campus_wallet.png" alt="" loading="lazy"><figcaption>${t("⑥ 지갑 — 30일 충전/사용, 내역, 카드 정지 (샘플)","⑥ Wallet — 30-day top-ups/spend, history, freeze card (sample)")}</figcaption></figure>
   <figure class="wide"><img src="img/campus_admin.png" alt="" loading="lazy"><figcaption>${t("⑦ 직원용 SMEAG Campus Office (/campus-admin/) — 오피스 계정(Admin, 캠퍼스 매니저)만","⑦ Staff SMEAG Campus Office (/campus-admin/) — office accounts only (Admin, campus Managers)")}</figcaption></figure>
  </div></div>
 <div class="tscroll"><table><thead><tr><th>${t("학생앱 신청","App request")}</th><th>${t("구분","Group")}</th><th>${t("smeag-bay 에서 할 일","What to do in smeag-bay")}</th></tr></thead><tbody>
  <tr><td><b>${t("방 이동","Room change")}</b></td><td>${t("생활","Life")}</td><td>${t("2.ROOM MOVES 등록 → 충돌검사 → 확정 → 완료 (원하는 인실·날짜·사유 참고)","Register in 2.ROOM MOVES → conflict check → confirm → complete (use requested type, date, reason)")}</td></tr>
  <tr><td><b>${t("방청소","Room cleaning")}</b></td><td>${t("생활","Life")}</td><td>${t("하우스키핑 지시 (시스템 밖) · 오전 9–12 / 오후 1–5","Housekeeping order (outside the system) · 9–12 / 1–5")}</td></tr>
  <tr><td><b>${t("외박","Overnight leave")}</b></td><td>${t("생활","Life")}</td><td>${t("앱에서 처리. 외출 금지 학생은 앱이 자동 거절","Handled in the app; students under a no-leave rule are refused automatically")}</td></tr>
  <tr><td><b>${t("클리닉 · 액티비티","Clinic · activity")}</b></td><td>${t("생활","Life")}</td><td>${t("앱에서 처리 (액티비티는 정원·시작 전 마감)","Handled in the app (activity seats capped, closes at start)")}</td></tr>
  <tr><td><b>${t("픽업 요청","Pickup")}</b></td><td>${t("퇴실 탭","Departure tab")}</td><td>${t("주간 픽업 리스트 · 학생 도착 일시·항공편 확인","Weekly pickup list · check arrival time & flight")}</td></tr>
  <tr><td><b>${t("졸업 확인 → 퇴실 시간","Graduation check → checkout time")}</b></td><td>${t("퇴실","Departure")}</td><td>${t("출국 정보 · 13:00 넘으면 추가 숙박 확인 (퇴실 시간은 졸업 확인 승인 뒤에만 신청 가능)","Departure details · after 13:00 check the extra night (checkout time only after graduation is approved)")}</td></tr>
  <tr><td><b>${t("차량 렌탈","Car rental")}</b></td><td>${t("퇴실","Departure")}</td><td>${t("앱에서 처리 (일 단위 요금). 공항 센딩은 앱 신청 종류에 없음 → 지금처럼 창구 접수 ","Handled in the app (charged per day). Airport sending is not an app request type → take it at the desk as now ")}${OPEN(t)}</td></tr>
  <tr><td><b>${t("잔액 환불","Balance refund")}</b></td><td>${t("퇴실","Departure")}</td><td>${t("이머니 오피스에서 현금 지급 (smeag-bay 작업 없음)","Cash paid in the e-money office (nothing in smeag-bay)")}</td></tr>
  <tr><td><b>${t("교육과정 변경·결제","Course change & payment")}</b></td><td>${t("학업","Academic")}</td><td>${t("변경·환불 신청서(A2) + 새 회차 인보이스 · 등록 연도 학비 · 앱 결제분 표기","Change form A2 + new invoice round · registration-year prices · note what was paid in the app")}</td></tr>
 </tbody></table></div>
 <div class="cols3">
  <div class="box"><h3>${t("학생 로그인 지원","Helping students sign in")}</h3><ul>
   <li>${t("처음: 안드로이드 = 학생증 태그 → PIN 설정","First time: Android = tap card → set PIN")}</li>
   <li>${t("아이폰·PIN 분실: campus-admin › Students › <b>Issue sign-in code</b> (6자리, 3일, 기존 PIN 초기화)","iPhone / lost PIN: campus-admin › Students › <b>Issue sign-in code</b> (6 digits, 3 days, clears the old PIN)")}</li>
   <li>${t("PIN 5회 오류 → 15분 잠금 · <b>Unfreeze / unlock</b> 로 즉시 해제","5 wrong PINs → 15-min lock · <b>Unfreeze / unlock</b> clears it")}</li>
   <li>${t("개인 QR 은 잔액·내역 <b>조회 전용</b>","Personal QR = balance & history <b>view only</b>")}</li>
  </ul></div>
  <div class="box"><h3>${t("돈 규칙","Money rules")}</h3><ul>
   <li>${t("신청 시 무과금 — ‘사용 가능 잔액’에서 보류만","Nothing charged on request — only held from ‘available’")}</li>
   <li>${t("승인 때 1회 차감 · 렌탈은 일 단위 · 코스는 주 단위","Charged once on approval · rental per day · course per week")}</li>
   <li>${t("반려·취소 = 무과금 · 승인 후 환불은 오피스 프로그램","Rejected/cancelled = no charge · refunds after approval in the office program")}</li>
   <li>${t("더블탭해도 신청 1건","A double tap makes one request")}</li>
  </ul></div>
  <div class="box"><h3>${t("campus-admin 에서 관리","Managed in campus-admin")}</h3><ul>
   <li>${t("가격·옵션: 픽업 노선, 렌탈 차량, 액티비티, 코스 요금","Prices & options: pickup routes, cars, activities, course fees")}</li>
   <li>${t("공지 (캠퍼스별 · 고정)","Notices (per campus · pinned)")}</li>
   <li>${t("챗봇 FAQ (한국어 키워드 추가)","Bot FAQ (add Korean keywords)")}</li>
   <li>${t("TOEFL / IELTS 모의고사 성적 업로드","Upload TOEFL / IELTS mock scores")}</li>
  </ul></div>
 </div>
 <div class="box"><h3>${t("이머니 오피스 SME REFUND — 레거시 환불과의 연결","E-money office SME REFUND — link to legacy refunds")}</h3><p>${t("레거시(smeadmin) 변경환불홀딩의 <b>student allowance</b> 환불(Alipay·WeChat·e-money)을 학생 카드로 지급하는 탭입니다. smeadmin 은 <b>읽기만</b> 하고, ① 신청 입력과 ③ 환급완료 처리는 지금처럼 smeadmin 에서 합니다. 같은 건은 두 번 지급되지 않습니다.","An office tab that pays legacy (smeadmin) <b>student allowance</b> refunds (Alipay, WeChat, e-money) onto the student's card. It only <b>reads</b> smeadmin; ① entering the request and ③ marking it refunded are still done in smeadmin. The same request can never be paid twice.")}</p></div>
 <div class="warnbox"><b>${t("연동 현황","Integration status")}</b> · ${t("학생앱·이머니 = 같은 DB, smeag-bay = 별도 DB. 학번으로 같은 학생을 찾습니다. 학생앱 → smeag-bay 자동 반영, smeag-bay 통합 승인함, 배치도·픽업 보드에 📱 출처 배지는 ","Student app + e-money share one database; smeag-bay has its own. Match students by student ID. Automatic sync to smeag-bay, a shared approval inbox and a 📱 source badge on the map and pickup board are ")}<span class="pill plan">${t("계획","Planned")}</span>${t(" (기획서 2026-11-24). 그전까지는 위 표대로 직원이 두 곳에 입력합니다."," (plan of 2026-11-24). Until then, staff enter things in both places as in the table above.")}</div>`},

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
  <li>${t("커미션 정본 · NET 정의 · 2027 학비표 적용 시점","Master commission rules · NET definition · when to apply the 2027 table")}</li>
  <li>${t("변경 신청서의 비자·현지 비용 입력 방식 · 신규 학생 레거시 이중 입력 여부","How visa/local costs go into the change form · whether new students are copied to legacy")}</li><li>${t("학생앱 ↔ smeag-bay 자동 연동 범위","Scope of the student app ↔ smeag-bay link")}</li>
  <li>${t("센딩비 요율 · Lv7 직원 권한 정책","Sending fee rate · Lv7 staff permission policy")}</li></ul></div>`}
];
const CHGMAP={"campus":[["종이·카톡·구두 신청","Paper / chat / verbal requests","학생앱 요청 11종 · 승인 시 이머니 차감","11 app request types · e-money charged on approval","built"],["관리자 전산에 자동 반영","Shows up in the admin system","smeag-bay 자동 연동 · 통합 승인함","Auto sync to smeag-bay · shared approval inbox","plan"]],"rhythm": [["날짜를 매번 직접 입력", "Dates typed every time", "목→수 기본 · 시작일 바꾸면 끝일 자동(+6)", "Thu→Wed default · end date follows (+6)", "built"], ["이동 일정은 구두·메신저", "Move schedule by word of mouth", "보드에서 오늘 이동·승인 대기 확인", "Today's moves & pending approvals on the board", "built"]], "booking": [["가짜 ‘ROOM’ 학생으로 침대 막기", "Fake ‘ROOM’ students hold beds", "방막기 기록 · 해제 시 비밀번호", "Room block record · password to release", "built"], ["판매 유형 = 실제 방", "Sold type = actual room", "판매 유형과 실제 방 분리", "Sold type separated from actual room", "plan"]], "turnover": [["저장 즉시 방이 덮어써짐", "Saving overwrites the room at once", "‘완료’에서만 변경 · 충돌검사 ⛔⚠❓", "Changes only on Complete · conflict check ⛔⚠❓", "built"], ["청소 간격 확인 없음", "No cleaning-gap check", "청소 60분 미만이면 경고", "Warning if cleaning gap < 60 min", "built"], ["하우스키핑 시스템 밖", "Housekeeping outside the system", "대리 입력 + 완료 사진", "Entered on behalf + photo", "plan"]], "extension": [["배치도 보며 수동 조정", "Adjusted by hand from the map", "승인 전 불변 · 대체방 자동 검토 · 일괄 반영", "Nothing before approval · auto alternatives · applied together", "plan"]], "course": [["코스 2개 고정 · 생년월일 형식 제각각", "2 courses max · birth dates in mixed formats", "신규 등록 모달 · 코스 1~7개 · 중복 의심 확인", "Registration dialog · 1–7 courses · duplicate check", "built"]], "fees": [["PRE PAY 칸에 금액 수기 고정", "Amount fixed by hand in PRE PAY", "연도별 학비표 · 등록 연도 학비 · LIVE FX 환율", "Yearly price table · registration-year prices · LIVE FX", "built"]], "invoice": [["SUBMIT 할 때마다 한 장씩 더 생성", "Every SUBMIT adds another invoice", "4겹 중복 방지 · 같은 요청 = 1건", "4 guards · same request = one invoice", "built"], ["회차 구분 없음 · 한글 서식뿐", "No rounds · Korean format only", "회차 스냅샷 · 외국 학생 영문 서식 · 해외 송금 계좌", "Round snapshots · English format · overseas bank details", "built"]], "changes": [["레거시 폼에서 개별 수정", "Edited piece by piece on legacy", "신청서 A2 · 차액·Wise 환율 · 확정 시 코스·종료일 자동", "Form A2 · difference & Wise rate · course & end date on confirm", "built"], ["확인 없이 삭제", "Deleted without confirmation", "삭제 전 비밀번호 재확인", "Password before delete", "built"]], "departure": [["출국 시각은 엑셀 자유 텍스트", "Departure time as free text in Excel", "24시간 시각 · 추가 숙박 자동 판정", "24h time · extra night auto-check", "plan"], ["미성년 노란색 수작업", "Minors marked yellow by hand", "출국일 기준 자동 빨강", "Automatic red at departure age", "plan"]]};
CH.forEach(c=>{const r=CHGMAP[c.id]; if(r){const b=c.body; c.body=t=>b(t)+CHG(t,r);}});
const EXTRA={
"booking":t=>`<div class="box"><h3>${t("12월 신규: 방 배정 · 배치도 셀 작업","New in December: assignment & map cell actions")}</h3><div class="cols2"><ul>
  <li>${t("셀 작업 7종이 실제 저장: 입실 · 퇴실 · 예약 · 배정 · 방이동 · 홀드 · 방비우기","7 cell actions really save: check-in · check-out · reserve · assign · move · hold · clear room")}</li>
  <li>${t("방비우기 · 블록 해제 = 비밀번호 재확인","Clear room · release block = password again")}</li>
  <li>${t("❄ 동결: IN 클릭 → OUT 클릭 (날짜 헤더·방 범위·사각형). 사유 FREEZE 로 방막기 기록","❄ Freeze: click IN → click OUT (date header, room range or box); saved as a FREEZE room block")}</li></ul><ul>
  <li>${t("<b>날짜 나눠 배정</b>: ‘배정 종료일’을 비우면 퇴실일까지, 넣으면 그날까지만. 빈 침대는 ‘◐ MM-DD까지 빈 침대’","<b>Split-date assignment</b>: leave ‘assignment end’ blank = until checkout, or set a date. Beds show ‘◐ free until MM-DD’")}</li>
  <li>${t("입학 전 학생은 이동일이 시작일로 맞춰짐 · 학생 날짜가 화면 밖이면 자동 재조회","Before start, the move date snaps to the start date · map reloads if dates are off-screen")}</li>
  <li>${t("모바일: 배정 · 이동 · 동결 가능 / 퇴실 · 홀드 · 방비우기는 데스크톱만","Mobile: assign · move · freeze / check-out, hold, clear room are desktop only")}</li></ul></div></div>`,
"turnover":t=>`<div class="box"><h3>${t("12월 변경: 방 이동 등록","December: registering a move")}</h3><ul>
  <li>${t("‘퇴실일과 동일’ 체크 → 배정 종료일에 학생 퇴실일 자동","Tick ‘same as checkout’ → assignment end = the student's checkout date")}</li>
  <li>${t("신청 인실은 레거시 신청서(r_limit)에서 읽음 · 불일치는 차단이 아니라 ⚠ 경고(ROOM_TYPE_MISMATCH)","Requested room type comes from the legacy application (r_limit) · a mismatch is a ⚠ warning, not a block")}</li>
  <li>${t("도착 시각은 참고 안내만 · ‘체류 확정정보’ 칸은 없어짐","Arrival time is a note only · the ‘stay facts’ section was removed")}</li>
  <li>${t("학생앱 ‘방 이동 신청’을 승인했다면 여기서 등록 (12장)","If you approved an app ‘room change’ request, register it here (ch. 12)")}</li></ul></div>`,
"invoice":t=>`<div class="box"><h3>${t("12월 신규","New in December")}</h3><div class="cols2"><ul>
  <li>${t("<b>회차 누적</b>: 발행마다 1th · 2th · 3th… 새 회차, 회차별 TOTAL·COM·NET 스냅샷. 재출력은 그 회차 금액 그대로","<b>Rounds</b>: each publish adds 1th, 2th, 3th…, with a TOTAL/COM/NET snapshot; reprints keep that round's amounts")}</li>
  <li>${t("발행 실패 창에 서버 원인 표시 → 그대로 개발 담당에게 전달","A failed publish shows the server reason — pass it to the developer as is")}</li>
  <li>${t("화면 = PDF 동일 출력","Screen and PDF print the same")}</li>
  <li>${t("모바일 ‘🧾 인보이스 발행 · 이력’ 시트 (같은 경로, 커미션 자동계산·PDF 없음)","Mobile ‘🧾 Invoice publish · history’ sheet (same path; no auto commission, no PDF)")}</li></ul><ul>
  <li>${t("<b>한국 외 국적 = 영문 서식</b>: List/Details/Amount · Payment in School · Refund Rules · School Address","<b>Non-Korean students = English format</b>: List/Details/Amount · Payment in School · Refund Rules · School Address")}</li>
  <li>${t("BANK DETAILS FOR PAYMENT: Capital = CHINABANK (SWIFT CHBKPHMM) · Encanto = BDO (SWIFT BNORPHMM)","BANK DETAILS FOR PAYMENT: Capital = CHINABANK (SWIFT CHBKPHMM) · Encanto = BDO (SWIFT BNORPHMM)")}</li>
  <li>${t("외부 호텔은 ‘ETC Fee 2’ · 엔화는 ‘¥ 15,000’ 표기 ","Outside hotel shows as ‘ETC Fee 2’ · yen as ‘¥ 15,000’ ")}${OPEN(t)}</li></ul></div></div>`,
"changes":t=>`<div class="box"><h3>${t("변경·환불 신청서 A2 (12월 신규)","Change/refund form A2 (new in December)")}</h3>
  <p class="note">${t("열기: 변경환불홀딩 화면 「➕ 변경/환불 신청」 또는 학생 상세의 환불·코스 변경 버튼. 기준 = 등록 연도 학비 + 현지 비용 + 비자 비용.","Open it from 「➕ Change/refund」 on the change/refund screen, or the refund / course-change buttons on student detail. Basis = registration-year prices + local + visa costs.")}</p>
  <div class="tscroll" style="margin-top:8px"><table style="min-width:0"><thead><tr><th>${t("출국 후 환불","Refund after departure")}</th><th>${t("규칙","Rule")}</th></tr></thead><tbody>
   <tr><td>${t("조건","Condition")}</td><td>${t("사용 주수가 과정의 50% 이하일 때만","Only if used weeks ≤ 50% of the course")}</td></tr>
   <tr><td>${t("환불 주수","Weeks refunded")}</td><td class="mono">⌊(${t("총","total")} − ${t("사용","used")}) ÷ 4⌋ × 4</td></tr>
   <tr><td>${t("예시","Examples")}</td><td>${t("12주 중 3주 사용 → 8주 · 8주 중 5주 → 0 · 4주 과정 → 0","12 wks, 3 used → 8 · 8 wks, 5 used → 0 · 4-week course → 0")}</td></tr>
   <tr><td>${t("공제","Deducted")}</td><td>${t("현지 비용 · 비자 비용 전액 (현지비 1470 은 GAC 학생만)","Local and visa costs in full (local cost 1470 for GAC students only)")}</td></tr>
   <tr><td>${t("지급 통화","Payout currency")}</td><td>${t("한국 KRW · 일본 JPY · 그 외 USD — 저장 때 Wise 환율 재조회 (실패 시만 수동)","Korea KRW · Japan JPY · others USD — Wise rate re-fetched on save (manual only if it fails)")}</td></tr>
  </tbody></table></div>
  <ul style="margin-top:8px">
   <li>${t("인보이스는 유형별: CHANGE / REFUND / HOLDING 칸 안의 🧾 버튼 (별도 INVOICE 칸 없어짐)","Invoices per type: the 🧾 button inside the CHANGE / REFUND / HOLDING cell (the separate INVOICE column is gone)")}</li>
   <li>${t("수금완료·환급완료 확정 → 학생 코스·주수·종료일 자동 변경","Confirming collected/refunded → the student's course, weeks and end date update automatically")}</li>
   <li>${t("아직 없음: 신청서 출력/PDF · 확정 시 상태·기숙사 자동 · 모바일 신청서 · 비자/현지 비용 입력 방식 ","Not yet: form print/PDF · status & dorm on confirm · mobile form · how visa/local costs are entered ")}${OPEN(t)}</li>
  </ul></div>`,
"summary":t=>`<div class="box"><h3>${t("12월 추가 체크","December additions")}</h3><ul>
  <li>${t("신규 등록: 생년월일 · AGENCY ID · 코스 · 시작일+주수 확인 후 저장","New registration: check birth date, AGENCY ID, courses, start + weeks before saving")}</li>
  <li>${t("학비는 등록 연도 기준 · 2027 학비표 적용 전","Prices by registration year · 2027 table not applied yet")}</li>
  <li>${t("학생앱 승인 건은 smeag-bay 에 같은 날 입력","Enter app approvals in smeag-bay the same day")}</li>
  <li>${t("학생 로그인 문제는 campus-admin › Students 에서 코드 발급 · 잠금 해제","Student sign-in problems: campus-admin › Students → code or unlock")}</li></ul></div>`
};
CH.forEach(c=>{const x=EXTRA[c.id]; if(x){const b=c.body; c.body=t=>b(t)+x(t);}});
