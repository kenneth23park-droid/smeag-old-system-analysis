// ============================================================================
// /api/watch — CAPITAL 주간 명단 변경감지 + 카카오톡 알림 (서버 실행, 2026-12-17)
// · 호출자: Supabase pg_cron(매시 07분) → POST /api/watch  (헤더 x-watch-secret = env WATCH_SECRET)
// · smeadmin(구전산) 화면을 **읽기(GET)만** 한다. 로그인 계정 = env SMEADMIN_ID / SMEADMIN_PW.
// · 읽는 화면: ROOM M-LIST(IN/MOVE · 캐피탈 등록 전체 + 엔칸토 등록 중 캐피탈 방) · 학생등록통합관리 · 연장학생통합관리 (이번 주 목~수, 필리핀 시간)
// · 직전 명단 = app.watch_snapshot, 카카오 토큰 = app.notify_kakao (만료 시 refresh 후 저장)
// · 바뀌면 카카오톡 "나에게 보내기" 1회. 로그인 실패 등 오류는 상태가 바뀔 때만 1회 알림(매시간 반복 방지).
// ============================================================================
import pg from "pg";
import crypto from "node:crypto";

export const maxDuration = 60;   // 화면 실시간 조회는 페이지 수가 많아 동시 4페이지로 읽는다
const BASE = "http://smeadmin.com/gnuboard4";
let ROOMCATS = null;   // 기숙사 현황판 방구분(g_idx) 목록 캐시(1시간)
// Weekly Report 실시간 조회 결과 캐시(12-21: smeadmin Cafe24 트래픽 초과 차단 뒤 부하 절감)
//  · 화면 열기 = 15분 안 결과 재사용 · 검색·업데이트(fresh) = 2분 안 결과 재사용(연타·여러 직원 동시 검색)
//  · 같은 조건 조회가 진행 중이면 새로 읽지 않고 그 결과를 같이 기다린다
const LIVE = new Map(), LIVE_RUN = new Map();
const LIVE_TTL = 15 * 60e3, LIVE_TTL_FRESH = 2 * 60e3;
const PG = {
  host: process.env.PG_HOST, port: Number(process.env.PG_PORT || 5432), database: process.env.PG_DB || "postgres",
  user: process.env.PG_USER, password: process.env.PG_PASS, ssl: { rejectUnauthorized: false },
};

// ── smeadmin 세션(쿠키) ─────────────────────────────────────────────────────
function mergeCookies(jar, res) {
  const raw = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("set-cookie") || ""];
  for (const c of raw) { const m = String(c).match(/^\s*([^=;]+)=([^;]*)/); if (m) jar[m[1]] = m[2]; }
}
const cookieStr = (jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
async function decode(res) {
  const buf = Buffer.from(await res.arrayBuffer());
  let txt = new TextDecoder("utf-8").decode(buf);
  const m = txt.match(/charset=["']?([\w-]+)/i) || String(res.headers.get("content-type") || "").match(/charset=([\w-]+)/i);
  if (m && !/utf-?8/i.test(m[1])) { try { txt = new TextDecoder(m[1].toLowerCase()).decode(buf); } catch (_) {} }
  return txt;
}
const DIAG = [];
async function login(jar) {
  const id = process.env.SMEADMIN_ID, pw = process.env.SMEADMIN_PW;
  if (!id || !pw) throw new Error("NO_SMEADMIN_ACCOUNT");
  const r0 = await fetch(`${BASE}/bbs/login.php`, { redirect: "manual" }); mergeCookies(jar, r0);
  const body = new URLSearchParams({ mb_id: id, mb_password: pw, url: "/gnuboard4/adm/room_move_list2.php" });
  const r = await fetch(`${BASE}/bbs/login_check.php`, { method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookieStr(jar), Referer: `${BASE}/bbs/login.php` }, body });
  mergeCookies(jar, r);
  const lt = await decode(r).catch(() => "");
  if (/slowAES|CUPID=/.test(lt)) throw new Error("SMEADMIN_BOT_CHECK");   // Cafe24 봇 차단 페이지(우회하지 않음)
  DIAG.push({ step: "login", r0: r0.status, status: r.status, location: r.headers.get("location"), cookies: Object.keys(jar),
    alert: (lt.match(/alert\((['"])(.*?)\1/) || [])[2] || "", replace: ((lt.match(/location\.(?:replace|href)\s*[=(]\s*['"]([^'"]+)/) || [])[1] || "").split("?")[0], len: lt.length });
}
async function getPage(jar, path) {
  const r = await fetch(BASE + path, { headers: { Cookie: cookieStr(jar) }, redirect: "manual" });
  mergeCookies(jar, r);
  if (r.status >= 300 && r.status < 400) { DIAG.push({ step: "get", path: path.split("?")[0], status: r.status, location: String(r.headers.get("location") || "").split("?")[0] }); throw new Error("LOGGED_OUT"); }
  if (!r.ok) throw new Error("HTTP " + r.status);
  const txt = await decode(r);
  // Cafe24 봇 차단(자바스크립트 쿠키 검사 CUPID) 페이지 — 우회하지 않고 오류로 멈춘다(빈 명단을 정상으로 보이지 않게, 12-21)
  if (/slowAES|CUPID=/.test(txt)) { DIAG.push({ step: "get", path: path.split("?")[0], blocked: "cafe24_bot_check" }); throw new Error("SMEADMIN_BOT_CHECK"); }
  if (/login|로그인/i.test(txt) && !/ROOM|객실/.test(txt)) { DIAG.push({ step: "get", path: path.split("?")[0], status: r.status, title: (txt.match(/<title>([^<]*)/i) || [])[1] || "", alert: (txt.match(/alert\((['"])(.*?)\1/) || [])[2] || "", len: txt.length }); throw new Error("LOGGED_OUT"); }
  return txt;
}
// 레거시 HTML 은 닫히지 않은 태그가 많아 DOM 파서가 중간에 멈춘다 → 행(<tr>)·칸(<td|th>)을 직접 잘라 읽는다.
const ENT = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
const cellText = (h) => h.replace(/<br\s*\/?>/gi, " ").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, "")
  .replace(/&(nbsp|amp|lt|gt|quot|#39);/g, (_, k) => ENT[k]).replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
  .replace(/\s+/g, " ").trim();
function rowsOf(html) {
  html = String(html).replace(/<!--[\s\S]*?-->/g, "");   // 주석 속 <td> 가 칸을 늘리지 않도록
  const out = [];
  for (const m of html.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<tr\b|<\/table>)/gi)) {
    const cells = [...m[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)(?=<t[dh]\b|<\/tr>|$)/gi)].map((c) => cellText(c[1]));
    if (cells.length > 5) out.push(cells);
  }
  return out;
}
// 머리행(hk 포함·re 일치) 뒤에 오는, 같은 칸 수의 행들
function table(html, re, hk) {
  const rows = rowsOf(html);
  const hi = rows.findIndex((r) => r.includes(hk) && re.test(r.join(" ")));
  DIAG.push({ step: "table", rows: rows.length, header: hi, hk, h0: (rows[0] || []).slice(0, 18).join("|").slice(0, 160) });
  if (hi < 0) return [];
  const n = rows[hi].length;
  return [rows[hi], ...rows.slice(hi + 1).filter((r) => r.length === n && !r.includes(hk))];
}
function pages(html) {
  return [...new Set([...html.matchAll(/href=["'][^"']*page=(\d+)/gi)].map((m) => +m[1]))].filter((p) => p > 1);
}
async function readAll(jar, path, re, hk) {
  const d1 = await getPage(jar, path);
  let rows = table(d1, re, hk);
  // 페이지 번호가 "2~11, 19" 처럼 중간이 생략돼 나오므로, 보이는 최대 번호까지 빠짐없이 읽고
  // 읽은 페이지에서 더 큰 번호가 보이면 계속 늘린다. 4페이지씩 동시에(읽기만), 안전 상한 80쪽.
  let max = Math.max(1, ...pages(d1)), next = 2;
  while (next <= max && next <= 80) {
    const batch = []; for (let k = 0; k < 4 && next <= max && next <= 80; k++) batch.push(next++);
    const got = await Promise.all(batch.map((p) => getPage(jar, `${path}&page=${p}`)));
    got.forEach((h) => { rows = rows.concat(table(h, re, hk)); max = Math.max(max, ...pages(h)); });
  }
  const H = rows.find((r) => r.includes(hk)) || [];
  return { H, rows: rows.filter((r) => !r.includes(hk)) };
}
function weekPH() {
  const ph = new Date(Date.now() + 8 * 3600e3);
  const back = (ph.getUTCDay() + 7 - 4) % 7;
  const thu = new Date(ph.getTime() - back * 864e5), wed = new Date(thu.getTime() + 6 * 864e5);
  return [thu.toISOString().slice(0, 10), wed.toISOString().slice(0, 10)];
}
async function snapshot() {
  const [S, E] = weekPH(); const jar = {};
  await login(jar);
  const lines = [], rec = [];
  // 등록 캠퍼스는 엔칸토지만 캐피탈 방에 입실·이동하는 학생도 감시(12-24, /ops/ 화면과 같은 기준 GUEST.CAPITAL)
  const here = (x) => GUEST.CAPITAL.re.test(x || "") && !CAMP.CAPITAL.not.test(x || "");
  for (const q of ["CAPITAL", CAMP[GUEST.CAPITAL.from].q]) {
  const A = await readAll(jar, `/adm/room_move_list2.php?s_campus=${q}&check_name=&now_status=&s_date=${S}&e_date=${E}&uhak=&stx=`, /PICKUP/, "NAME");
  const ix = (k) => A.H.findIndex((h) => h.replace(/0/g, "O").toUpperCase() === k);
  const guestOk = (r) => (here(r[ix("BEFORE")]) || here(r[ix("AFTER")])) && !(/관리|CHECK/i.test(r[ix("COND")] || "") && r[ix("ORDER")] !== "IN");
  A.rows.filter((r) => r[ix("ORDER")] !== "OUT" && (q === "CAPITAL" || guestOk(r))).forEach((r) => {
    const o = { src: "M-LIST", order: r[ix("ORDER")], name: r[ix("NAME")], before: r[ix("BEFORE")], after: r[ix("AFTER")], dday: r[ix("D-DAY")], pickup: r[ix("PICKUP")], peri: r[ix("PERI")], cond: r[ix("COND")] };
    rec.push(o);
    lines.push(["M-LIST", o.order, o.name, r[ix("NAT")], r[ix("AGE")], r[ix("SEX")], o.before, o.after, o.dday, o.pickup, o.peri, o.cond].join(" | "));
  });
  }
  const okRoom = (x) => /CAPITAL|Am-|X-|S-|S hotel|Amethyst|미배정/i.test(x || "") && !/ENCANTO/i.test(x || "");
  for (const [fn, kind] of [["student_tution_fee_list3.php", "등록"], ["student_tution_fee_list4.php", "연장"]]) {
    const B = await readAll(jar, `/adm/${fn}?search_condition=departure&s_date=${S}&e_date=${E}&pay_status=&bank=&uhak=&stx=`, /객실/, "이름");
    const j = (k) => B.H.indexOf(k);
    B.rows.filter((r) => okRoom(r[j("객실")])).forEach((r) =>
      lines.push([kind, r[j("이름")], r[j("국적")], r[j("나이")], r[j("객실")], r[j("출발일")] + "~" + r[j("종료일")], r[j("기간")], r[j("상태")]].join(" | ")));
  }
  return { S, E, lines };
}

// ── 카카오톡 나에게 보내기 ────────────────────────────────────────────────────
async function kakaoPost(url, data, token) {
  const r = await fetch(url, { method: "POST", body: new URLSearchParams(data),
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8", ...(token ? { Authorization: "Bearer " + token } : {}) } });
  let j = {}; try { j = await r.json(); } catch (_) {}
  return { status: r.status, j };
}
async function kakaoSend(c, text) {
  const { rows } = await c.query("select rest_key, client_secret, access_token, refresh_token from app.notify_kakao where id = 1");
  const k = rows[0]; if (!k) return "NO_KAKAO";
  const tpl = { object_type: "text", text: text.slice(0, 200), button_title: "M-LIST",
    link: { web_url: `${BASE}/adm/room_move_list2.php?s_campus=CAPITAL`, mobile_web_url: `${BASE}/adm/room_move_list2.php?s_campus=CAPITAL` } };
  let token = k.access_token;
  for (let i = 0; i < 2; i++) {
    const r = await kakaoPost("https://kapi.kakao.com/v2/api/talk/memo/default/send", { template_object: JSON.stringify(tpl) }, token);
    if (r.status === 200) return "OK";
    if (r.status !== 401 || i) return "FAIL " + r.status;
    const data = { grant_type: "refresh_token", client_id: k.rest_key, refresh_token: k.refresh_token || "" };
    if (k.client_secret) data.client_secret = k.client_secret;
    const t = await kakaoPost("https://kauth.kakao.com/oauth/token", data);
    if (!t.j.access_token) return "FAIL refresh " + t.status;
    token = t.j.access_token;
    await c.query("update app.notify_kakao set access_token = $1, refresh_token = coalesce($2, refresh_token), updated_at = now() where id = 1",
      [token, t.j.refresh_token || null]);
  }
  return "FAIL";
}

// ── 요약 문장 ────────────────────────────────────────────────────────────────
const nm = (l) => (l.split(" | ")[0] === "M-LIST" ? l.split(" | ")[2] : l.split(" | ")[1]) || "";
function summary(add, del) {
  const a = new Set(add.map(nm)), d = new Set(del.map(nm));
  const changed = [...a].filter((x) => d.has(x)), added = [...a].filter((x) => !d.has(x)), removed = [...d].filter((x) => !a.has(x));
  const part = (label, arr) => (arr.length ? `${label} ${arr.length}(${arr.slice(0, 3).join(", ")}${arr.length > 3 ? "…" : ""})` : "");
  return `[SMEAG] CAPITAL 명단 변경: ` + [part("추가", added), part("빠짐", removed), part("변경", changed)].filter(Boolean).join(" · ");
}


// ── 화면용 실시간 명단 (Weekly Report · Pick-up · Setup) ───────────────────────────────
// /ops/ 의 Search·Update → POST /api/watch?mode=live&from=&to= (로그인 세션 필요, 카카오 없음)
// M-LIST 는 4주(상태 집계용), 등록·연장 통합은 선택 기간만 읽는다. 모두 GET 읽기.
const SECRET_S = process.env.AUTH_SESSION_SECRET || "CHANGE_ME_dev_only_secret";
function sessionOf(req) {
  const raw = req.headers.cookie || ""; let tok = null;
  for (const part of raw.split(";")) { const i = part.indexOf("="); if (i > 0 && part.slice(0, i).trim() === "sme_session") tok = decodeURIComponent(part.slice(i + 1).trim()); }
  if (!tok) return null;
  try {
    const [p1, p2, p3] = tok.split("."); const exp = crypto.createHmac("sha256", SECRET_S).update(`${p1}.${p2}`).digest("base64url");
    const a = Buffer.from(p3 || ""), b = Buffer.from(exp); if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const body = JSON.parse(Buffer.from(p2, "base64url").toString("utf8"));
    return typeof body.exp === "number" && body.exp < Date.now() / 1000 ? null : body;
  } catch { return null; }
}
// Students' status 숫자 클릭 → 명단(화면 표시용 최소 필드)
const stuPick = (x) => ({ warn: x.warn || "", outDate: x.outDate || "", date: x.date, kind: x.kind, campus: x.campus, name: x.name, kor: x.kor, nat: x.nat, age: x.age, sex: x.sex, depart: x.depart, flight: x.flight,
  weeks: x.weeks, period: x.period, course: x.course, agency: x.agency, before: x.before, after: x.after, cond: x.cond || "", sidx: x.sidx || 0 });
const isYmd = (x) => /^\d{4}-\d{2}-\d{2}$/.test(String(x || ""));
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
// 캠퍼스: smeadmin 조회값(ENCANTO 는 SPARTA) · 방 이름으로 그 캠퍼스 방인지 판정
const CAMP = {
  CAPITAL: { q: "CAPITAL", re: /CAPITAL|Am-|X-|S-|S hotel|Amethyst|Canberry|Citadines|Nap hostel|미배정/i, not: /ENCANTO/i },
  ENCANTO: { q: "SPARTA", re: /ENCANTO|SPARTA/i, not: /CAPITAL/i },
  CLASSIC: { q: "CLASSIC", re: /CLASSIC/i, not: /CAPITAL|ENCANTO/i },
};
// 등록 캠퍼스는 다르지만 이 캠퍼스 방에 머무는 학생(12-24): M-LIST 의 s_campus 는 '등록 캠퍼스' 기준이라
//  엔칸토 등록·캐피탈 투숙 학생이 캐피탈 명단에서 빠졌다 → 엔칸토 M-LIST 에서 캐피탈 방이 걸린 줄만 더한다.
//  임시방(X-)·미배정은 어느 캠퍼스인지 알 수 없어 제외.
const GUEST = { CAPITAL: { from: "ENCANTO", re: /CAPITAL|Amethyst|Am-|S hotel|Canberry|Citadines|Nap hostel/i },
  ENCANTO: { from: "CAPITAL", re: /ENCANTO|SPARTA|Casablu|Mark pension/i } };   // 반대 방향(12-24): 캐피탈 등록·엔칸토 투숙
async function liveScheduleAll(from, to, campus) {
  // 한 번의 검색 = smeadmin 로그인 1회 + 같은 화면(주소)은 한 번만 읽기(캠퍼스 간 공유)
  const jar = {}; await login(jar);
  const memo = new Map();
  const rd = (path, re, hk) => {
    if (!memo.has(path)) memo.set(path, readAll(jar, path, re, hk).catch((e) => { memo.delete(path); throw e; }));
    return memo.get(path);
  };
  const ctx = { jar, rd };
  if (campus !== "ALL") return liveSchedule(from, to, campus, ctx);
  const parts = [];   // 캠퍼스는 차례로(동시에 3배로 몰리지 않게)
  for (const c of Object.keys(CAMP)) parts.push(await liveSchedule(from, to, c, ctx));
  const out = { ...parts[0], campus: "ALL", status: [] };
  // 등록 캠퍼스와 머무는 캠퍼스가 다른 학생은 두 캠퍼스 명단에 다 있다 → 전체에서는 한 번만
  const uniq = (lists) => { const seen = new Set(); return lists.flatMap((l) => {
    const add = l.filter((x) => !seen.has(`${x.kind}|${x.date}|${String(x.name || "").trim().toLowerCase()}`));
    add.forEach((x) => seen.add(`${x.kind}|${x.date}|${String(x.name || "").trim().toLowerCase()}`)); return add; }); };
  for (const k of ["newIn", "checking", "extend", "roomChange", "transfer", "graduates"]) out[k] = uniq(parts.map((p) => p[k]));
  out.gradOutOnly = parts.flatMap((p) => p.gradOutOnly || []); out.gradBasis = parts.every((p) => p.gradBasis === "end") ? "end" : "out";
  out.status = parts[0].status.map((s0, i) => {
    const ps = parts.map((p) => p.status[i]);
    const lists = {}; for (const k of ["new", "extension", "graduation"]) lists[k] = uniq(ps.map((p) => p.lists[k]));
    return { date: s0.date, from: s0.from, new: lists.new.length, extension: lists.extension.length, graduation: lists.graduation.length, lists };
  });
  return out;
}
async function liveSchedule(from, to, campus = "CAPITAL", ctx) {
  const CP = CAMP[campus] || CAMP.CAPITAL;
  const rd = ctx.rd;
  const sat = addDays(from, (6 - new Date(from + "T00:00:00Z").getUTCDay() + 7) % 7);
  const mFrom = addDays(sat, -2) < from ? addDays(sat, -2) : from, mTo = addDays(addDays(sat, 25) > to ? addDays(sat, 25) : to, 3);   // +3일: 기간 끝 퇴실 뒤 이어지는 연장 입실 확인용
  const mlist = (q) => rd(`/adm/room_move_list2.php?s_campus=${q}&check_name=&now_status=&s_date=${mFrom}&e_date=${mTo}&uhak=&stx=`, /PICKUP/, "NAME");
  const GU = GUEST[campus], A = await mlist(CP.q);
  const gRead = GU ? mlist(CAMP[GU.from].q) : null; if (gRead) gRead.catch(() => {});   // 아래 조회와 겹쳐 읽기(60초 한도) — 실패는 아래 await 에서 오류로
  // 졸업 확인용 출발일 범위 목록(가장 큰 조회)도 이어서 미리 읽는다: 앞줄 1 + 뒷줄 1, 요청 수는 그대로(rd 가 같은 주소를 공유)
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10), pTo = addDays(mTo, 14);
  const qDepart = `search_condition=departure&s_date=${mFrom < today ? mFrom : today}&e_date=${pTo}`;
  (gRead || Promise.resolve()).then(() => rd(`/adm/student_list.php?${qDepart}`, /연수코스/, "연수코스")).catch(() => {});
  const ixOf = (T) => (k) => T.H.findIndex((h) => h.replace(/0/g, "O").toUpperCase() === k);
  const fee = [];
  for (const [fn, kind] of [["student_tution_fee_list3.php", "reg"], ["student_tution_fee_list4.php", "ext"]]) {
    const B = await rd(`/adm/${fn}?search_condition=departure&s_date=${from}&e_date=${to}&pay_status=&bank=&uhak=&stx=`, /객실/, "이름");
    const j = (k) => B.H.indexOf(k);
    B.rows.forEach((r) => fee.push({ kind, name: r[j("이름")], nat: r[j("국적")], age: r[j("나이")], sex: r[j("성별")], dep: r[j("출발일")], end: r[j("종료일")], weeks: r[j("기간")], status: r[j("상태")], room: r[j("객실")] }));
  }
  // 과정명·시작~종료일: 수강등록관리(student_list) — 출발일 범위(신입·연장) 우선, 그다음 CAPITAL 재학생(졸업자 등)
  const course = new Map(); const slTabs = [];
  for (const q of [`search_condition=departure&s_date=${from}&e_date=${to}&campus_condition=${CP.q}`, `search_condition=present&campus_condition=${CP.q}`]) {
    const C = await rd(`/adm/student_list.php?${q}`, /연수코스/, "연수코스");
    if (/present/.test(q)) slTabs.push(C);
    const ci = (f) => C.H.findIndex(f);
    const iEn = ci((h) => /^이름\(영문\)/.test(h)), iKo = ci((h) => h === "이름"), iC = ci((h) => h === "연수코스"),
          iS = ci((h) => h === "시작일"), iE = ci((h) => h === "종료일");
    C.rows.forEach((r) => {
      const v = { course: r[iC] || "", period: r[iS] && r[iE] ? `${r[iS]}~${r[iE]}` : "" };
      for (const k of [r[iEn], r[iKo]]) { const kk = String(k || "").trim().toLowerCase(); if (kk && !course.has(kk)) course.set(kk, v); }
    });
  }
  const okRoom = (x) => CP.re.test(x || "") && !CP.not.test(x || "");
  const norm = (x) => String(x || "").trim().toLowerCase();
  const feeBy = new Map(); fee.forEach((f) => { if (!feeBy.has(norm(f.name))) feeBy.set(norm(f.name), f); });
  const clean = (x) => (/^-+$/.test(String(x || "").trim()) ? "" : String(x || "").trim());
  const G = gRead ? await gRead : null;
  const toRow = (T, home) => { const ix = ixOf(T); return (r) => {
    const kind = (r[ix("ORDER")] || "").toUpperCase(), name = r[ix("NAME")], kor = r[ix("KOR")];
    const f = feeBy.get(norm(name)) || feeBy.get(norm(kor));
    const cs = course.get(norm(name)) || course.get(norm(kor));
    const cond = r[ix("COND")] || "";
    const b = clean(r[ix("BEFORE")]), a = clean(r[ix("AFTER")]);
    const before = kind === "IN" ? "-" : b, after = kind === "IN" ? b : kind === "OUT" ? "-" : a;
    return { date: r[ix("D-DAY")], kind, name, kor, nat: (r[ix("NAT")] || "").toUpperCase(), age: r[ix("AGE")], sex: r[ix("SEX")],
      depart: r[ix("DEPA")], flight: clean(r[ix("PICKUP")]), weeks: r[ix("PERI")],
      period: (cs && cs.period) || (f ? `${f.dep}~${f.end}` : ""), course: (cs && cs.course) || "",
      agency: r[ix("AGENCY")], campus: r[ix("CAMPUS")] || home, before, after, cond, status: /EXTEND|연장/i.test(cond) ? "extend" : /관리|CHECK/i.test(cond) ? "checking" : "normal",
      toCapital: okRoom(after), fromCapital: okRoom(before) };
  }; };
  const all = A.rows.map(toRow(A, campus));
  const inHere = (x) => GU.re.test(x || "") && !CP.not.test(x || "");
  const gAll = G ? G.rows.map(toRow(G, GU.from)) : [];
  const guests = gAll.filter((x) => (inHere(x.before) || inHere(x.after)) && !(x.status === "checking" && x.kind !== "IN"))   // '관리' 자리표시(_twin use·쇼룸)의 퇴실·이동은 졸업·이동 아님
   .map((x) => ({ ...x, guest: true, toCapital: inHere(x.after), fromCapital: inHere(x.before) }));
  all.push(...guests);
  const gNames = new Set(guests.map((x) => norm(x.name)));
  const gElse = gAll.filter((x) => gNames.has(norm(x.name)) && !inHere(x.before) && !inHere(x.after));   // 그 학생의 다른 캠퍼스 줄(졸업 판정용)
  if (guests.length) all.sort((p, q) => String(p.date).localeCompare(String(q.date)));
  const inWin = all.filter((x) => x.date >= from && x.date <= to);
  const ext = (x) => x.status === "extend", chk = (x) => x.status === "checking";
  const hasRoom = (x) => String(x.after || "").replace(/[\s\/-]/g, "") !== "";   // 방 비어 있음(예: 수업이 기간 뒤 시작) → 메모로
  // 졸업 = 퇴실(OUT) 후 3일 안에 같은 이름의 입실(IN·연장 등)이 이어지지 않는 경우.
  //  연장생의 마지막 퇴실 줄도 COND 가 EXTEND(연장)이라 예전엔 졸업에서 빠졌다(12-21 수정: GE CHEN BO 등 4명).
  const inDates = new Map();
  //  단, 퇴실 뒤 '관리' 기간을 두고 연장 입실하는 경우(예: WANG TINGLIN 12-26 퇴실 → 01-03 연장 입실)는 날짜가 멀어도 졸업 아님.
  all.concat(gElse).filter((x) => x.kind === "IN").forEach((x) => { const k = norm(x.name); if (!inDates.has(k)) inDates.set(k, []); inDates.get(k).push(x); });
  const grad = (x) => x.kind === "OUT" && !(inDates.get(norm(x.name)) || []).some((y) => y.date >= x.date && (ext(y) || y.date <= addDays(x.date, 3)));
  // ── 종료일 기준 졸업(12-21 사용자 지시: 종료일로 정하고 퇴실일과 교차확인) ──
  //  수강 종료일이 범위 안 + 7일 안에 이어지는 등록(또는 이후 연장 등록) 없음 = 졸업.
  //  이어지는 등록은 캠퍼스 무관(다른 캠퍼스로 옮기는 학생 제외). 퇴실(OUT) 줄과 날짜가 다르거나 없으면 warn.
  const gEnd = addDays(mTo, -3);
  let dateGrads = null, gradOutOnly = [];
  try {
    // 구전산 Period 검색은 '시작일' 범위라 쓸 수 없다 → 후보 = 재학생(CAPITAL) + 출발일 범위 등록(캠퍼스 무관, 객실로 판정).
    //  출발일 범위 [오늘 또는 기간 시작, 끝+14일] 은 '이어지는 등록'(연장은 출발일=시작일) 확인에도 쓴다.
    const qs = [qDepart];   // 오늘~기간 시작 사이에 오는 학생도 후보(아직 재학생 목록에 없음)
    const got = await Promise.all(qs.map((q) => rd(`/adm/student_list.php?${q}`, /연수코스/, "연수코스")));
    const PA = got[0];
    const cols = (T) => { const c = (f) => T.H.findIndex(f); return { en: c((h) => /^이름\(영문\)/.test(h)), ko: c((h) => h === "이름"), nat: c((h) => h === "국적"),
      age: c((h) => h === "나이"), sex: c((h) => h === "성별"), dep: c((h) => h === "출발일"), s: c((h) => h === "시작일"), e: c((h) => h === "종료일"),
      wk: c((h) => h === "기간"), st: c((h) => h === "상태"), co: c((h) => h === "연수코스"), rm: c((h) => h === "객실"), ag: c((h) => h === "유학원명") }; };
    const rowsOf = (T) => { const k = cols(T); return T.rows.map((r) => ({ name: String(r[k.en] || r[k.ko] || "").trim(), kor: r[k.ko] || "", nat: r[k.nat] || "", age: r[k.age] || "",
      sex: /여|F/i.test(r[k.sex] || "") ? "F" : r[k.sex] ? "M" : "", start: isYmd(r[k.s]) ? r[k.s] : (isYmd(r[k.dep]) ? r[k.dep] : ""), end: isYmd(r[k.e]) ? r[k.e] : "",
      weeks: r[k.wk] || "", st: r[k.st] || "", course: r[k.co] || "", room: r[k.rm] || "", agency: r[k.ag] || "" })).filter((x) => x.name); };
    const every = rowsOf(PA);
    const cand = slTabs.flatMap(rowsOf).concat(got.slice(1).flatMap(rowsOf), every.filter((x) => okRoom(x.room)));
    if (!slTabs.length || !cand.length) throw new Error("no_candidates");
    // 퇴실(OUT) 졸업 후보인데 종료일 후보에 없는 학생(과거 주 등) → 이름으로 수강등록 조회해 보충(최대 8명, 동시 4건 — 응답시간 때문. 못 찾으면 ⚠ no_reg)
    const inRange = new Set(cand.filter((x) => x.end && x.end >= mFrom && x.end <= gEnd).map((x) => norm(x.name)));
    const look = [...new Set(all.filter((x) => x.date >= mFrom && x.date <= gEnd && grad(x) && !inRange.has(norm(x.name))).map((x) => x.name))].slice(0, 8);
    for (let i = 0; i < look.length; i += 4) {
      const T = await Promise.all(look.slice(i, i + 4).map((nm) => rd(`/adm/student_list.php?stx=${encodeURIComponent(nm)}`, /연수코스/, "연수코스").catch(() => null)));
      T.filter(Boolean).forEach((t, z) => { const want = norm(look[i + z]); rowsOf(t).filter((x) => norm(x.name) === want).forEach((x) => { cand.push(x); every.push(x); }); });
    }
    const dead = /취소|cancel/i;
    const regsBy = new Map(); every.concat(cand).filter((x) => !dead.test(x.st)).forEach((x) => { const k = norm(x.name); if (!regsBy.has(k)) regsBy.set(k, []); regsBy.get(k).push(x); });
    const outsBy = new Map(); all.filter((x) => x.kind === "OUT").forEach((x) => { const k = norm(x.name); if (!outsBy.has(k)) outsBy.set(k, []); outsBy.get(k).push(x); });
    const best = new Map();
    cand.filter((x) => x.end && x.end >= mFrom && x.end <= gEnd && !/취소|cancel|보류|홀딩|관리/i.test(x.st) && !/&|_.*use\b/i.test(x.name))
      .forEach((x) => { const k = norm(x.name); if (!best.has(k) || best.get(k).end < x.end) best.set(k, x); });
    dateGrads = [];
    for (const [k, x] of best) {
      const cont = (regsBy.get(k) || []).some((y) => y.start && y.start > x.end && (y.start <= addDays(x.end, 7) || /연장|extend/i.test(y.st)));
      if (cont) continue;
      if (gElse.some((o) => o.kind === "OUT" && norm(o.name) === k && o.date >= addDays(x.end, -14) && o.date <= addDays(x.end, 14))) continue;   // 마지막 퇴실이 다른 캠퍼스 방 → 그쪽 졸업
      const outs = (outsBy.get(k) || []).filter((o) => o.date >= addDays(x.end, -14) && o.date <= addDays(x.end, 14))
        .sort((p, q) => Math.abs(Date.parse(p.date) - Date.parse(x.end)) - Math.abs(Date.parse(q.date) - Date.parse(x.end)));
      const o = outs[0];
      const warn = !o ? "no_out" : (o.date === x.end || o.date === addDays(x.end, 1)) ? "" : "out:" + o.date;
      const base = o || { kind: "OUT", name: x.name, kor: x.kor, nat: x.nat, age: x.age, sex: x.sex, depart: "", flight: "", weeks: x.weeks, agency: x.agency,
        campus, before: x.room, after: "-", cond: x.st, status: "normal", toCapital: false, fromCapital: true };
      const cs = course.get(k);
      dateGrads.push({ ...base, date: x.end, outDate: o ? o.date : "", warn, course: base.course || x.course || (cs && cs.course) || "",
        period: base.period || (x.start ? `${x.start}~${x.end}` : (cs && cs.period) || "") });
    }
    dateGrads.sort((p, q) => p.date.localeCompare(q.date) || String(p.name).localeCompare(String(q.name)));
    const dg = new Set(dateGrads.map((x) => norm(x.name)));
    // 종료일 데이터를 찾은 학생만 '졸업 아님'으로 본다. 등록을 못 찾은 퇴실자는 퇴실 기준으로 졸업에 넣고 ⚠ no_reg.
    const outG = all.filter((x) => x.date >= mFrom && x.date <= gEnd && grad(x) && !dg.has(norm(x.name)));
    const hasReg = (x) => (regsBy.get(norm(x.name)) || []).some((y) => y.end && y.end >= addDays(x.date, -14) && y.end <= addDays(x.date, 14));   // 퇴실일 근처에 끝나는 등록
    outG.filter((x) => !hasReg(x)).forEach((x) => { dateGrads.push({ ...x, outDate: x.date, warn: "no_reg" }); dg.add(norm(x.name)); });
    dateGrads.sort((p, q) => p.date.localeCompare(q.date) || String(p.name).localeCompare(String(q.name)));
    gradOutOnly = outG.filter((x) => x.date >= from && x.date <= to && hasReg(x) && !dg.has(norm(x.name)))
      .map((x) => ({ date: x.date, name: x.name, before: x.before, sidx: x.sidx || 0 }));
  } catch (e) { dateGrads = null; console.warn("dateGrads", e && e.message); }
  const crossed = (x) => { const away = (z) => CP.not.test(z || "") || (campus === "ENCANTO" && GUEST.CAPITAL.re.test(z || "")), b = away(x.before), a = away(x.after); return !(a && b) && (b || !x.toCapital); };
  const gradIn = (a, b) => (dateGrads ? dateGrads.filter((x) => x.date >= a && x.date <= b) : all.filter((x) => x.date >= a && x.date <= b && grad(x)));
  const out = {
    source: "smeadmin", campus, at: new Date().toISOString(), window: { from, to }, gradBasis: dateGrads ? "end" : "out", gradOutOnly,
    newIn: inWin.filter((x) => x.kind === "IN" && !ext(x) && !chk(x) && hasRoom(x)),
    checking: inWin.filter((x) => x.kind === "IN" && (chk(x) || (!ext(x) && !hasRoom(x)))),
    extend: inWin.filter((x) => x.kind === "IN" && ext(x)),
    // 다른 캠퍼스 방 → 이 캠퍼스 방 이동도 캠퍼스 이동(transfer). 다른 캠퍼스 안에서만 옮긴 것은 방변경
    roomChange: inWin.filter((x) => x.kind === "MOVE" && !crossed(x)),
    transfer: inWin.filter((x) => x.kind === "MOVE" && crossed(x)),
    graduates: gradIn(from, to), status: [],
  };
  // M-LIST 에 없는 방 미배정(Outsider 등) 신규 등록 학생
  const seen = new Set(all.flatMap((x) => [norm(x.name), norm(x.kor)]));
  if (campus === "CAPITAL") fee.filter((f) => f.kind === "reg" && /미배정/.test(f.room || "") && !/취소|cancel/i.test(f.status || "") && !seen.has(norm(f.name)))
    .forEach((f) => out.newIn.push({ date: f.dep, kind: "IN", name: f.name, kor: f.name, nat: f.nat, age: f.age, sex: /여|F/i.test(f.sex || "") ? "F" : "M",
      depart: f.dep, flight: "", weeks: f.weeks, period: `${f.dep}~${f.end}`, course: ((course.get(norm(f.name)) || {}).course) || "", campus, before: "-", after: f.room, status: "normal", toCapital: true, fromCapital: false }));
  // 아직 과정명이 없는 학생은 이름 검색으로 보완(최대 12명, 동시 4건)
  const miss = [...new Set([...out.newIn, ...out.extend, ...out.transfer, ...out.graduates, ...out.roomChange]
    .filter((x) => !x.course).sort((p, q) => (q.guest ? 1 : 0) - (p.guest ? 1 : 0)).map((x) => String(x.name || "").replace(/^for\s+/i, "").trim()).filter(Boolean))].slice(0, 12);
  for (let i = 0; i < miss.length; i += 4) {
    await Promise.all(miss.slice(i, i + 4).map(async (nm) => {
      try {
        const C = await rd(`/adm/student_list.php?stx=${encodeURIComponent(nm)}`, /연수코스/, "연수코스");
        const ci = (f) => C.H.findIndex(f);
        const iEn = ci((h) => /^이름\(영문\)/.test(h)), iC = ci((h) => h === "연수코스"), iS = ci((h) => h === "시작일"), iE = ci((h) => h === "종료일");
        const hit = C.rows.filter((r) => norm(r[iEn]) === norm(nm) && r[iC]).sort((p, q) => String(q[iS]).localeCompare(String(p[iS])))[0];
        if (hit) course.set(norm(nm), { course: hit[iC], period: hit[iS] && hit[iE] ? `${hit[iS]}~${hit[iE]}` : "" });
      } catch (_) {}
    }));
  }
  for (const arr of [out.newIn, out.extend, out.transfer, out.graduates, out.roomChange]) arr.forEach((x) => {
    if (x.course) return; const c = course.get(norm(String(x.name || "").replace(/^for\s+/i, ""))); if (c) { x.course = c.course; if (!x.period) x.period = c.period; }
  });
  for (let w = 0; w < 4; w++) {
    // 토요일 주차 = 그 토요일이 든 픽업 주간(목~수): 토·일·월 도착 신입이 같은 주로 묶인다
    const b = addDays(sat, w * 7), a = addDays(b, -2), e = addDays(b, 4), wk = all.filter((x) => x.date >= a && x.date <= e);
    const L = { new: wk.filter((x) => x.kind === "IN" && !ext(x) && !chk(x)), extension: wk.filter((x) => x.kind === "IN" && ext(x)), graduation: gradIn(a, e) };
    for (const arr of Object.values(L)) arr.forEach((x) => { if (x.course) return; const c = course.get(norm(String(x.name || "").replace(/^for\s+/i, ""))) || course.get(norm(x.kor)); if (c) { x.course = c.course; if (!x.period) x.period = c.period; } });
    out.status.push({ date: b, from: a, new: L.new.length, extension: L.extension.length, graduation: L.graduation.length, lists: { new: L.new.map(stuPick), extension: L.extension.map(stuPick), graduation: L.graduation.map(stuPick) } });
  }
  return out;
}

// 개인정보 칸(연락처·여권·생년·주소·메모 등)은 내보내지 않는다 — 수강·방 정보만
const PII = /전화|휴대|연락|phone|tel|mail|여권|passport|주민|생년|birth|주소|address|메모|memo|비고|카톡|kakao|line|wechat|비밀|password|계좌|account|선택|체크|관리$|상담|진단서|동의서|성적표/i;
function safeTable(T) {
  const keep = T.H.map((h, i) => (h && !PII.test(h) ? i : -1)).filter((i) => i >= 0);
  return { cols: keep.map((i) => T.H[i]), rows: T.rows.slice(0, 40).map((r) => keep.map((i) => r[i] || "")) };
}
// room_stat3.php 표 → { days:[YYYY-MM-DD…], rows:[{group, room, cap, gtype, names:[{sidx,name}], cells:[{t,ri,rm}|null]}] }
// 날짜 칸: (그달 1일 + i-1)일, 1 ~ 말일+10. X 칸 onclick=open_move('날짜','reserve_idx','S|E|R|I','room_idx').
function parseBoard(html, y, m) {
  const days = []; const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  for (let i = 0; i < last + 10; i++) days.push(new Date(Date.UTC(y, m - 1, 1 + i)).toISOString().slice(0, 10));
  html = String(html).replace(/<!--[\s\S]*?-->/g, "");
  const rows = []; let group = "", room = "";
  for (const tr of html.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<tr\b|<\/table>)/gi)) {
    const cells = [...tr[1].matchAll(/<td\b([^>]*)>([\s\S]*?)(?=<td\b|<\/tr>|$)/gi)].map((c) => ({ a: c[1], h: c[2], t: cellText(c[2]) }));
    const ci = cells.findIndex((c) => /^\d+\s*인실$/.test(c.t));
    if (ci < 0 || cells.length < ci + 2) continue;
    const pre = cells.slice(0, ci);
    // 건물 첫 줄 = [구분, 방번호], 방의 첫 침대 줄 = [방번호], 같은 방 다음 침대 줄 = []
    if (pre.length >= 2) { group = pre[pre.length - 2].t; room = pre[pre.length - 1].t; }
    else if (pre.length === 1) room = pre[0].t;
    const cap = cells[ci].t, gtype = /5b05f9/i.test(cells[ci].a) ? "M" : /f90505/i.test(cells[ci].a) ? "F" : "C";
    const names = [...cells[ci + 1].h.matchAll(/open_student\(['"]?(\d+)['"]?\)[^>]*>([\s\S]*?)<\/a>/gi)].map((n) => ({ sidx: +n[1], name: cellText(n[2]) }));
    const dc = cells.slice(ci + 2, ci + 2 + days.length).map((c) => {
      const mm = c.a.match(/open_move\(\s*'([^']*)'\s*,\s*'([^']*)'\s*,\s*'([^']*)'\s*,\s*'([^']*)'/);
      return mm ? { t: mm[3], ri: mm[2], rm: mm[4] } : null;
    });
    rows.push({ group, room, cap, gtype, names, cells: dc });
  }
  return { year: y, month: m, days, rows };
}
async function liveStudent(nm) {
  const jar = {}; await login(jar);
  const q = encodeURIComponent(nm);
  const [C, M] = await Promise.all([
    readAll(jar, `/adm/student_list.php?stx=${q}`, /연수코스/, "연수코스"),
    readAll(jar, `/adm/room_move_list2.php?s_campus=&check_name=&now_status=&s_date=2020-01-01&e_date=2030-12-31&uhak=&stx=${q}`, /PICKUP/, "NAME"),
  ]);
  return { name: nm, regs: safeTable(C), moves: safeTable(M) };
}

export default async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  const url = new URL(req.url, "http://x");
  if (url.searchParams.get("mode") === "roomcats") {           // 기숙사 현황판(room_stat3) 방구분 목록 — g_idx ↔ 건물명(구전산 드롭다운 그대로)
    const ses = sessionOf(req);
    if (!ses) { res.statusCode = 401; return res.end(JSON.stringify({ ok: false, error: "no_session" })); }
    if (ses.role !== "ops_schedule" && Number(ses.mb_level || 0) < 8) { res.statusCode = 403; return res.end(JSON.stringify({ ok: false, error: "forbidden" })); }
    try {
      if (!ROOMCATS || Date.now() - ROOMCATS.at > 3600e3) {
        const jar = {}; await login(jar);
        const html = await getPage(jar, "/adm/room_stat3.php?center_gubun=all&gender=all&room_gubun=all");
        const sel = (html.match(/<select[^>]*name=["']?room_gubun[\s\S]*?<\/select>/i) || [""])[0];
        const cats = [...sel.matchAll(/<option[^>]*value=["']?(\d+)["']?[^>]*>([\s\S]*?)<\/option>/gi)]
          .map((m) => ({ id: +m[1], name: cellText(m[2]) })).filter((c) => c.id && c.name);
        if (!cats.length) throw new Error("NO_ROOM_CATEGORIES");
        ROOMCATS = { at: Date.now(), cats };
      }
      return res.end(JSON.stringify({ ok: true, cats: ROOMCATS.cats, base: BASE + "/adm/room_stat3.php" }));
    } catch (e) { res.statusCode = 502; return res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) })); }
  }
  if (url.searchParams.get("mode") === "board") {              // 기숙사 현황판(room_stat3) 한 건물·한 달 — 읽기만, 화면에서 학생 블록 선택용
    const ses = sessionOf(req);
    if (!ses) { res.statusCode = 401; return res.end(JSON.stringify({ ok: false, error: "no_session" })); }
    if (ses.role !== "ops_schedule" && Number(ses.mb_level || 0) < 8) { res.statusCode = 403; return res.end(JSON.stringify({ ok: false, error: "forbidden" })); }
    const g = Number(url.searchParams.get("g")), y = Number(url.searchParams.get("y")), m = Number(url.searchParams.get("m"));
    if (!(g > 0 && g < 1e6) || !(y >= 2000 && y <= 2100) || !(m >= 1 && m <= 12)) { res.statusCode = 400; return res.end(JSON.stringify({ ok: false, error: "bad_request" })); }
    try {
      const jar = {}; await login(jar);
      const html = await getPage(jar, `/adm/room_stat3.php?year=${y}&month=${m}&center_gubun=all&gender=all&room_gubun=${g}`);
      return res.end(JSON.stringify({ ok: true, ...parseBoard(html, y, m), url: `${BASE}/adm/room_stat3.php?year=${y}&month=${m}&center_gubun=all&gender=all&room_gubun=${g}`, base: BASE + "/adm/" }));
    } catch (e) { res.statusCode = 502; return res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) })); }
  }
  if (url.searchParams.get("mode") === "stu") {                // 학생 수강정보(이름) — smeadmin 수강등록관리·ROOM M-LIST 읽기만
    const ses = sessionOf(req);
    if (!ses) { res.statusCode = 401; return res.end(JSON.stringify({ ok: false, error: "no_session" })); }
    if (ses.role !== "ops_schedule" && Number(ses.mb_level || 0) < 8) { res.statusCode = 403; return res.end(JSON.stringify({ ok: false, error: "forbidden" })); }
    const nm = String(url.searchParams.get("name") || "").replace(/^for\s+/i, "").replace(/\s*\(.*$/, "").trim().slice(0, 60);
    if (nm.length < 2) { res.statusCode = 400; return res.end(JSON.stringify({ ok: false, error: "bad_name" })); }
    DIAG.length = 0;
    try { return res.end(JSON.stringify({ ok: true, source: "smeadmin", ...(await liveStudent(nm)) })); }
    catch (e) { res.statusCode = 502; return res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) })); }
  }
  if (url.searchParams.get("mode") === "checkout") {          // Weekly Report CHECK OUT 가져오기(직원 업로드 값만 저장·조회) + 가져오기 기록(12-21)
    const ses = sessionOf(req);
    if (!ses) { res.statusCode = 401; return res.end(JSON.stringify({ ok: false, error: "no_session" })); }
    if (ses.role !== "ops_schedule" && Number(ses.mb_level || 0) < 8) { res.statusCode = 403; return res.end(JSON.stringify({ ok: false, error: "forbidden" })); }
    const campus = String(url.searchParams.get("campus") || "CAPITAL").toUpperCase().slice(0, 12);
    const op = String(url.searchParams.get("op") || ""), hid = Number(url.searchParams.get("id") || 0);
    const key = (n) => String(n || "").toLowerCase().replace(/\s+/g, " ").trim();
    const clip = (r) => ({ name: String(r.name || "").trim().slice(0, 120), nat: String(r.nat || "").trim().slice(0, 20), room: String(r.room || "").trim().slice(0, 40),
      checkout: String(r.checkout || "").trim().slice(0, 60), note: String(r.note || "").trim().slice(0, 120) });
    const by = String(ses.mb_id || "").slice(0, 40);
    // 한 주(목요일)의 적용값 = 가져온 줄 그대로 교체
    const applyWeek = async (c, week, rows) => {
      await c.query("delete from app.ops_checkout where week = $1 and campus = $2", [week, campus]);
      for (const r of rows) await c.query(`insert into app.ops_checkout(week, campus, name_key, name, nat, room, checkout, note, updated_by)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (week, campus, name_key) do update set name=excluded.name, nat=excluded.nat, room=excluded.room,
        checkout=excluded.checkout, note=excluded.note, updated_by=excluded.updated_by, updated_at=now()`,
        [week, campus, key(r.name), r.name, r.nat, r.room, r.checkout, r.note, by]);
    };
    const c = new pg.Client(PG); await c.connect();
    try {
      if (op === "hist") {                                      // 가져오기 기록(최근 80건) · id 주면 그 파일의 줄까지
        if (hid) {
          const { rows } = await c.query(`select id, week::text week, file_name, total, matched, grads, rows, created_by,
            to_char(created_at at time zone 'Asia/Manila','YYYY-MM-DD HH24:MI') at from app.ops_checkout_import where id = $1 and campus = $2`, [hid, campus]);
          return res.end(JSON.stringify({ ok: true, item: rows[0] || null }));
        }
        const { rows } = await c.query(`select i.id, i.week::text week, i.file_name, i.total, i.matched, i.grads, i.created_by,
            to_char(i.created_at at time zone 'Asia/Manila','YYYY-MM-DD HH24:MI') at,
            i.id = (select j.id from app.ops_checkout_import j where j.week = i.week and j.campus = i.campus and j.applied_at is not null order by j.applied_at desc limit 1) active
          from app.ops_checkout_import i where i.campus = $1 order by i.created_at desc limit 80`, [campus]);
        return res.end(JSON.stringify({ ok: true, items: rows }));
      }
      if (req.method === "POST" && (op === "apply" || op === "del")) {
        const { rows: [it] } = await c.query("select id, week::text week, rows from app.ops_checkout_import where id = $1 and campus = $2", [hid, campus]);
        if (!it) { res.statusCode = 404; return res.end(JSON.stringify({ ok: false, error: "not_found" })); }
        await c.query("begin");
        if (op === "apply") {
          await applyWeek(c, it.week, (it.rows || []).map(clip).filter((r) => r.name));
          await c.query("update app.ops_checkout_import set applied_at = now() where id = $1", [it.id]);
        } else {
          const { rows: [act] } = await c.query(`select id from app.ops_checkout_import where week = $1 and campus = $2 and applied_at is not null order by applied_at desc limit 1`, [it.week, campus]);
          await c.query("delete from app.ops_checkout_import where id = $1", [it.id]);
          if (act && Number(act.id) === Number(it.id)) {         // 적용 중이던 파일을 지움 → 그 주의 직전 파일로 되돌림(없으면 비움)
            const { rows: [prev] } = await c.query(`select id, rows from app.ops_checkout_import where week = $1 and campus = $2 order by coalesce(applied_at, created_at) desc limit 1`, [it.week, campus]);
            await applyWeek(c, it.week, prev ? (prev.rows || []).map(clip).filter((r) => r.name) : []);
            if (prev) await c.query("update app.ops_checkout_import set applied_at = now() where id = $1", [prev.id]);
          }
        }
        await c.query("commit");
        return res.end(JSON.stringify({ ok: true, week: it.week }));
      }
      if (req.method === "POST") {                             // 새 파일 가져오기: 주(목요일)별로 나눠 보냄 → 주마다 기록 1건 + 적용
        const chunks = []; for await (const ch of req) chunks.push(ch);
        let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch (_) {}
        const file = String(body.file || "").slice(0, 160);
        let parts = Array.isArray(body.parts) ? body.parts : [{ week: url.searchParams.get("week"), rows: body.rows, matched: body.matched, grads: body.grads }];
        parts = parts.map((p) => ({ week: p.week, rows: (Array.isArray(p.rows) ? p.rows : []).slice(0, 500).map(clip).filter((r) => r.name),
          matched: Math.max(0, Number(p.matched) || 0), grads: Math.max(0, Number(p.grads) || 0) })).filter((p) => p.rows.length);
        if (!parts.length || parts.length > 6 || parts.some((p) => !isYmd(p.week))) { res.statusCode = 400; return res.end(JSON.stringify({ ok: false, error: "bad_week" })); }
        await c.query("begin");
        for (const p of parts) {
          await applyWeek(c, p.week, p.rows);
          await c.query(`insert into app.ops_checkout_import(week, campus, file_name, total, matched, grads, rows, created_by, applied_at)
            values ($1,$2,$3,$4,$5,$6,$7,$8, now())`, [p.week, campus, file, p.rows.length, p.matched, p.grads, JSON.stringify(p.rows), by]);
        }
        await c.query("commit");
        return res.end(JSON.stringify({ ok: true, saved: parts.reduce((a, p) => a + p.rows.length, 0), weeks: parts.map((p) => p.week) }));
      }
      // 조회: from~to 기간에 걸치는 모든 주(목요일 = from-6 ~ to) · 예전 방식(week=) 도 받음
      const from = url.searchParams.get("from") || url.searchParams.get("week"), to = url.searchParams.get("to") || url.searchParams.get("week");
      if (!isYmd(from) || !isYmd(to)) { res.statusCode = 400; return res.end(JSON.stringify({ ok: false, error: "bad_week" })); }
      const { rows } = await c.query(`select week::text week, name, nat, room, checkout, note, updated_by, to_char(updated_at at time zone 'Asia/Manila','YYYY-MM-DD HH24:MI') at
        from app.ops_checkout where campus = $1 and week >= $2::date - 6 and week <= $3::date order by week desc, name`, [campus, from, to]);
      return res.end(JSON.stringify({ ok: true, rows }));
    } catch (e) { await c.query("rollback").catch(() => {}); res.statusCode = 500; return res.end(JSON.stringify({ ok: false, error: "db_error" })); }
    finally { await c.end().catch(() => {}); }
  }
  if (url.searchParams.get("mode") === "live") {               // 화면용: 로그인 세션(스케줄 역할 또는 Lv8+)
    const bySecret = !!process.env.WATCH_SECRET && req.headers["x-watch-secret"] === process.env.WATCH_SECRET;
    const ses = bySecret ? { role: "ops_schedule" } : sessionOf(req);
    if (!ses) { res.statusCode = 401; return res.end(JSON.stringify({ ok: false, error: "no_session" })); }
    if (ses.role !== "ops_schedule" && Number(ses.mb_level || 0) < 8) { res.statusCode = 403; return res.end(JSON.stringify({ ok: false, error: "forbidden" })); }
    const from = url.searchParams.get("from"), to = url.searchParams.get("to");
    if (!isYmd(from) || !isYmd(to) || to < from || Date.parse(to) - Date.parse(from) > 31 * 864e5) { res.statusCode = 400; return res.end(JSON.stringify({ ok: false, error: "bad_range" })); }
    DIAG.length = 0;
    const campus = String(url.searchParams.get("campus") || "CAPITAL").toUpperCase();
    if (!["CAPITAL", "ENCANTO", "CLASSIC", "ALL"].includes(campus)) { res.statusCode = 400; return res.end(JSON.stringify({ ok: false, error: "bad_campus" })); }
    const fresh = url.searchParams.get("fresh") === "1", lk = `${campus}|${from}|${to}`, hit = LIVE.get(lk);
    if (hit && Date.now() - hit.at < (fresh ? LIVE_TTL_FRESH : LIVE_TTL))
      return res.end(JSON.stringify({ ok: true, schedule: hit.data, cached: true, cachedAt: new Date(hit.at).toISOString() }));
    try {
      if (!LIVE_RUN.has(lk)) LIVE_RUN.set(lk, liveScheduleAll(from, to, campus).finally(() => LIVE_RUN.delete(lk)));
      const sc = await LIVE_RUN.get(lk);
      LIVE.set(lk, { at: Date.now(), data: sc });
      for (const [k, v] of LIVE) if (Date.now() - v.at > LIVE_TTL) LIVE.delete(k);
      return res.end(JSON.stringify({ ok: true, schedule: sc, ...(bySecret && req.headers["x-watch-debug"] ? { diag: DIAG } : {}) }));
    }
    catch (e) { res.statusCode = 502; return res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) })); }
  }
  const secret = process.env.WATCH_SECRET;
  if (!secret || req.headers["x-watch-secret"] !== secret) { res.statusCode = 401; return res.end(JSON.stringify({ ok: false })); }
  DIAG.length = 0;
  const c = new pg.Client(PG); await c.connect();
  const log = (result, detail) => c.query("insert into app.watch_log(result, detail) values ($1, $2)", [result, detail]).catch(() => {});
  try {
    const st = (await c.query("select meta from app.watch_snapshot where key = 'state'")).rows[0];
    const lastErr = st && st.meta && st.meta.error;
    let snap;
    try { snap = await snapshot(); }
    catch (e) {
      const msg = String((e && e.message) || e);
      let kk = "";
      // 계정 미설정은 설치 중 상태라 카카오는 보내지 않는다. 그 외 오류는 상태가 바뀔 때만 1회.
      if (lastErr !== msg && msg !== "NO_SMEADMIN_ACCOUNT") kk = await kakaoSend(c, `[SMEAG] smeadmin 읽기 실패: ${msg === "LOGGED_OUT" ? "로그인 확인 필요" : msg}`);
      await c.query(`insert into app.watch_snapshot(key, meta, at) values ('state', $1, now())
                     on conflict (key) do update set meta = excluded.meta, at = now()`, [{ error: msg }]);
      await log("ERROR", { error: msg, kakao: kk || "skip(same error)" });
      res.statusCode = 200; return res.end(JSON.stringify({ ok: false, result: "ERROR", error: msg, kakao: kk || "skip", ...(req.headers["x-watch-debug"] ? { diag: DIAG } : {}) }));
    }
    if (lastErr) await c.query("update app.watch_snapshot set meta = '{}'::jsonb, at = now() where key = 'state'");
    const key = `capital:${snap.S}`;
    const prev = (await c.query("select lines, at from app.watch_snapshot where key = $1", [key])).rows[0];
    await c.query(`insert into app.watch_snapshot(key, lines, meta, at) values ($1, $2, $3, now())
                   on conflict (key) do update set lines = excluded.lines, meta = excluded.meta, at = now()`,
      [key, JSON.stringify(snap.lines), { from: snap.S, to: snap.E }]);
    if (req.headers["x-watch-debug"]) return res.end(JSON.stringify({ ok: true, result: "DEBUG", n: snap.lines.length, sample: snap.lines.slice(0, 2).map((l) => l.split(" | ").slice(0, 3).join(" | ")), diag: DIAG }));
    if (!prev) { await log("BASELINE", { week: snap.S, n: snap.lines.length }); return res.end(JSON.stringify({ ok: true, result: "BASELINE", n: snap.lines.length })); }
    const P = new Set(prev.lines), N = new Set(snap.lines);
    const add = snap.lines.filter((l) => !P.has(l)), del = prev.lines.filter((l) => !N.has(l));
    if (!add.length && !del.length) { await log("NOCHANGE", { week: snap.S, n: snap.lines.length }); return res.end(JSON.stringify({ ok: true, result: "NOCHANGE", n: snap.lines.length })); }
    const text = summary(add, del);
    const kk = await kakaoSend(c, text);
    await log("CHANGED", { week: snap.S, add, del, text, kakao: kk });
    return res.end(JSON.stringify({ ok: true, result: "CHANGED", added: add.length, removed: del.length, kakao: kk }));
  } catch (e) {
    console.error("[/api/watch]", (e && e.message) || e);
    res.statusCode = 500; return res.end(JSON.stringify({ ok: false, error: "server_error" }));
  } finally { await c.end().catch(() => {}); }
}
