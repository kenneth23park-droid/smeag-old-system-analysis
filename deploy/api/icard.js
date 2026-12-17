// ============================================================================
// /api/icard — 학생 I-CARD (학생 카드 + 목테스트 점수)
// ----------------------------------------------------------------------------
// 점수 출처
//   · 수동     : 카드에서 직원이 입력 (source='manual')
//   · IELTS    : e-Test DB(IELTS_DATABASE_URL, Postgres) users/test_attempts/score_entries
//   · TOEFL    : smeag-mocktest(MOCKTEST_SUPABASE_URL + MOCKTEST_SERVICE_KEY, REST)
//                sg_exam_accounts(이름·발급일) → sg_results(owner=계정)
//   매칭 = 영문이름(정규화: 괄호 닉네임 제거, 영문자만, 단어순서 무관) 또는 별칭,
//          그리고 응시일이 재학기간(시작-14일 ~ 종료+14일) 안.
//   공용 TOEFL 계정(smeagNNN)은 날짜별로 재발급되므로 「이 발급일 ~ 같은 계정의 다음 발급일」
//   사이 결과만 그 학생 것으로 본다.
//
// 라우팅
//   GET  /api/icard?op=card&sidx=N[&sync=force]   학생정보 + 점수 + 별칭 (10분 지난 경우 자동 동기화)
//   POST {op:'sync',  sidx}                         즉시 동기화
//   POST {op:'save',  sidx, id?, row:{...}}         수동 입력/수정 (동기화 행은 메모만)
//   POST {op:'hide',  id, hidden}                   동기화 행 숨김/복원 (다음 동기화가 되살리지 않음)
//   POST {op:'delete', id}                          수동 행 삭제
//   POST {op:'alias', sidx, alias, del?}            매칭 별칭 추가/삭제
//
// 권한: 로그인 세션 + Lv8 이상(조회·쓰기). 레거시 legacy.* 는 읽기만 한다.
// 환경변수: PG_* (운영 DB) · IELTS_DATABASE_URL · MOCKTEST_SUPABASE_URL · MOCKTEST_SERVICE_KEY
// ============================================================================
import crypto from "node:crypto";
import pg from "pg";

const SECRET = process.env.AUTH_SESSION_SECRET || "CHANGE_ME_dev_only_secret";
const COOKIE = "sme_session";
const MIN_LEVEL = 8;
const SYNC_TTL_MS = 10 * 60 * 1000;
const WINDOW_PAD_DAYS = 14;
const EXAMS = new Set(["IELTS", "TOEFL", "TOEIC", "ESL", "ETC"]);

const PG = {
  host: process.env.PG_HOST,
  port: Number(process.env.PG_PORT || 5432),
  database: process.env.PG_DB || "postgres",
  user: process.env.PG_USER,
  password: process.env.PG_PASS,
  ssl: { rejectUnauthorized: false },
  statement_timeout: 15000,
};

let shared = null;
async function getClient() {
  if (shared) {
    try { await shared.query("select 1"); return shared; }
    catch { try { await shared.end(); } catch { /* noop */ } shared = null; }
  }
  const c = new pg.Client(PG);
  c.on("error", () => { shared = null; });
  await c.connect();
  shared = c;
  return c;
}

function readCookie(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}
function verifySession(token) {
  try {
    const [p1, p2, p3] = String(token).split(".");
    if (!p1 || !p2 || !p3) return null;
    const expected = crypto.createHmac("sha256", SECRET).update(`${p1}.${p2}`).digest("base64url");
    const a = Buffer.from(p3), b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const body = JSON.parse(Buffer.from(p2, "base64url").toString("utf8"));
    if (typeof body.exp === "number" && body.exp < Math.floor(Date.now() / 1000)) return null;
    return body;
  } catch { return null; }
}
async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return null; }
}

const S = (v, n) => String(v == null ? "" : v).slice(0, n);
const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => ymd(new Date(Date.parse(s + "T00:00:00Z") + n * 86400000));
// 필리핀 현지 날짜(UTC+8) — 응시일 표시·기간 비교 기준
const phDate = (ts) => { const t = Date.parse(ts); return Number.isFinite(t) ? ymd(new Date(t + 8 * 3600000)) : null; };

// ── 이름 매칭 키 ─────────────────────────────────────────────────────────────
//  "Kim (Tom) Minsu" → 순서 그대로 "kimminsu", 단어정렬 "kimminsu"·"minsukim" 중 정렬본
export function nameKeys(name) {
  const base = String(name || "").toLowerCase().replace(/\([^)]*\)/g, " ");
  const toks = base.split(/[^a-z]+/).filter(Boolean);
  if (!toks.length) return [];
  return [...new Set([toks.join(""), [...toks].sort().join("")])];
}
const sameName = (keysA, name) => { const kb = nameKeys(name); return kb.some((k) => keysA.includes(k)); };

// ── 밴드 환산 ────────────────────────────────────────────────────────────────
// IELTS 원점수(40문항) → 밴드: 영국문화원/IDP 공개 대응표
const IELTS_L = [[39, 9], [37, 8.5], [35, 8], [32, 7.5], [30, 7], [26, 6.5], [23, 6], [18, 5.5], [16, 5], [13, 4.5], [10, 4], [8, 3.5], [6, 3], [4, 2.5], [2, 2], [1, 1], [0, 0]];
const IELTS_RA = [[39, 9], [37, 8.5], [35, 8], [33, 7.5], [30, 7], [27, 6.5], [23, 6], [19, 5.5], [15, 5], [13, 4.5], [10, 4], [8, 3.5], [6, 3], [4, 2.5], [2, 2], [1, 1], [0, 0]];
const IELTS_RG = [[40, 9], [39, 8.5], [37, 8], [36, 7.5], [34, 7], [32, 6.5], [30, 6], [27, 5.5], [23, 5], [19, 4.5], [15, 4], [12, 3.5], [9, 3], [6, 2.5], [3, 2], [1, 1], [0, 0]];
const lookup = (tbl, n) => { for (const [lo, b] of tbl) if (n >= lo) return b; return 0; };
const fmtBand = (b) => (b == null ? null : Number(b).toFixed(1));
const toHalf = (x) => Math.floor(Number(x) * 2 + 0.5) / 2;
// IELTS 종합 = 네 영역 평균을 0.5 단위로(.25→.5, .75→올림) — 영역이 빠지면 있는 것만
const ieltsOverall = (bands) => {
  const v = bands.filter((b) => b != null && Number.isFinite(b));
  return v.length ? toHalf(v.reduce((a, b) => a + b, 0) / v.length) : null;
};
// TOEFL(2026 1~6 밴드) — studyground sg-band.js 와 같은 규칙(R·L: 정답률→0~30→ETS 표, W·S: 1+5×비율)
const TOEFL_TBL = {
  reading: [[29, 6], [27, 5.5], [24, 5], [22, 4.5], [18, 4], [12, 3.5], [6, 3], [4, 2.5], [3, 2], [2, 1.5], [0, 1]],
  listening: [[28, 6], [26, 5.5], [22, 5], [20, 4.5], [17, 4], [13, 3.5], [9, 3], [6, 2.5], [4, 2], [2, 1.5], [0, 1]],
};
function toeflBand(skill, score, total) {
  if (!(Number(total) > 0)) return null;
  const ratio = Math.max(0, Math.min(1, Number(score) / Number(total)));
  if (TOEFL_TBL[skill]) return lookup(TOEFL_TBL[skill], Math.floor(ratio * 30 + 0.5));
  return toHalf(1 + ratio * 5);
}

// ── 원격 소스 ────────────────────────────────────────────────────────────────
let ieltsPool = null;
function ieltsDb() {
  const url = process.env.IELTS_DATABASE_URL;
  if (!url) return null;
  if (!ieltsPool) ieltsPool = new pg.Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 2, statement_timeout: 15000 });
  return ieltsPool;
}

async function fetchIelts(keys, from, to) {
  const db = ieltsDb();
  if (!db) return { skipped: "IELTS_DATABASE_URL 미설정", rows: [] };
  // 이름 후보는 DB 에서 첫 단어로 좁히고, 정확 매칭은 JS(nameKeys)에서 한다.
  const { rows: users } = await db.query(
    `select id, login_id, ename, course from users
      where coalesce(user_type,'student') = 'student'
        and (lower(regexp_replace(regexp_replace(ename, '\\([^)]*\\)', ' ', 'g'), '[^A-Za-z]', '', 'g')) = any($1)
         or lower((select string_agg(t, '' order by t)
                     from regexp_split_to_table(lower(regexp_replace(ename, '\\([^)]*\\)', ' ', 'g')), '[^a-z]+') t
                    where t <> '')) = any($1))`, [keys]);
  const hits = users.filter((u) => sameName(keys, u.ename));
  if (!hits.length) return { rows: [], users: 0 };
  const ids = hits.map((u) => u.id);
  const out = [];
  const { rows: at } = await db.query(
    `select id, user_id, test_type, test_set, upper(section) section, score, submitted_at
       from test_attempts where user_id = any($1) and left(submitted_at,10) between $2 and $3
      order by submitted_at`, [ids, from, to]);
  // 응시 = (계정, 세트, 날짜) 단위로 영역을 모은다
  const groups = new Map();
  for (const a of at) {
    const day = String(a.submitted_at).slice(0, 10);
    const k = `${a.user_id}|${a.test_set}|${day}`;
    if (!groups.has(k)) groups.set(k, { user_id: a.user_id, test_type: a.test_type, test_set: a.test_set, day, sec: {} });
    groups.get(k).sec[a.section] = a;   // 같은 날 같은 영역을 여러 번 냈으면 마지막 것
  }
  for (const [k, g] of groups) {
    const general = /GENERAL/i.test(g.test_type) || /GENERAL/i.test(g.test_set);
    const L = g.sec.LISTENING, R = g.sec.READING, W = g.sec.WRITING;
    const lb = L ? lookup(IELTS_L, Number(L.score) || 0) : null;
    const rb = R ? lookup(general ? IELTS_RG : IELTS_RA, Number(R.score) || 0) : null;
    out.push({
      ref: `att:${k}`, exam: "IELTS", test_name: `${general ? "GENERAL" : "ACADEMIC"} · ${g.test_set}`, test_date: g.day,
      listening: L ? `${fmtBand(lb)} (${L.score}/40)` : null,
      reading: R ? `${fmtBand(rb)} (${R.score}/40)` : null,
      writing: W ? (Number(W.score) > 0 ? String(W.score) : "제출(채점전)") : null,
      speaking: null,
      overall: lb != null && rb != null ? fmtBand(ieltsOverall([lb, rb])) + " (L·R)" : null,
      detail: { user_id: g.user_id, listening_raw: L && L.score, reading_raw: R && R.score, attempts: Object.values(g.sec).map((x) => x.id) },
    });
  }
  // 강사가 입력한 공식 점수(score_entries)
  const { rows: se } = await db.query(
    `select id, user_id, test_type, test_date, listening_score, reading_score, writing_score, speaking_score
       from score_entries where user_id = any($1) and test_date between $2 and $3`, [ids, from, to]);
  for (const e of se) {
    const nums = [e.listening_score, e.reading_score, e.writing_score, e.speaking_score].map((v) => parseFloat(v)).filter(Number.isFinite);
    const ex = /IELTS/i.test(e.test_type) ? "IELTS" : /TOEFL/i.test(e.test_type) ? "TOEFL" : /TOEIC/i.test(e.test_type) ? "TOEIC" : /ESL/i.test(e.test_type) ? "ESL" : "ETC";
    out.push({
      ref: `se:${e.id}`, exam: ex, test_name: `${e.test_type} (강사입력)`, test_date: e.test_date,
      listening: e.listening_score || null, reading: e.reading_score || null,
      writing: e.writing_score || null, speaking: e.speaking_score || null,
      overall: ex === "IELTS" && nums.length === 4 ? fmtBand(ieltsOverall(nums)) : null,
      detail: { user_id: e.user_id, score_entry: e.id },
    });
  }
  return { rows: out, users: hits.length };
}

async function sbGet(path) {
  const base = (process.env.MOCKTEST_SUPABASE_URL || "https://qrmidnmlethqvdbmnyun.supabase.co").replace(/\/$/, "");
  const key = process.env.MOCKTEST_SERVICE_KEY;
  const r = await fetch(`${base}/rest/v1/${path}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  if (!r.ok) throw new Error(`mocktest ${r.status}`);
  return r.json();
}

async function fetchToefl(keys, from, to) {
  if (!process.env.MOCKTEST_SERVICE_KEY) return { skipped: "MOCKTEST_SERVICE_KEY 미설정", rows: [] };
  const accts = await sbGet("sg_exam_accounts?select=user_id,student_id,exam_date,name&order=exam_date.asc&limit=5000");
  const mine = accts.filter((a) => a.user_id && sameName(keys, a.name));
  if (!mine.length) return { rows: [], accounts: 0 };
  // 계정별 유효구간: 이 발급일 ~ 같은 계정 다음 발급일(전날까지)
  const spans = mine.map((a) => {
    const next = accts.filter((b) => b.student_id === a.student_id && b.exam_date > a.exam_date).map((b) => b.exam_date).sort()[0];
    return { ...a, from: a.exam_date > from ? a.exam_date : from, to: next && addDays(next, -1) < to ? addDays(next, -1) : to };
  }).filter((s) => s.from <= s.to);
  if (!spans.length) return { rows: [], accounts: mine.length };
  const owners = [...new Set(spans.map((s) => s.user_id))];
  const res = await sbGet(`sg_results?select=id,owner,set_code,mode,scale,score,total,percent,by_section,submitted_at,hidden`
    + `&owner=in.(${owners.join(",")})&submitted_at=not.is.null&hidden=is.false&order=submitted_at.asc&limit=2000`);
  const out = [];
  for (const r of res) {
    const day = phDate(r.submitted_at);
    const sp = spans.find((s) => s.user_id === r.owner && day >= s.from && day <= s.to);
    if (!sp) continue;
    const bs = r.by_section || {};
    const cell = (k) => {
      const x = bs[k];
      if (!x || !(Number(x.total) > 0)) return { txt: null, band: null };
      const b = toeflBand(k, x.score, x.total);
      return { txt: `${fmtBand(b)} (${x.score}/${x.total})`, band: b };
    };
    const L = cell("listening"), R = cell("reading"), W = cell("writing"), Sp = cell("speaking");
    const bands = [L, R, W, Sp].map((c) => c.band).filter((b) => b != null);
    const ov = bands.length ? toHalf(bands.reduce((a, b) => a + b, 0) / bands.length) : null;
    out.push({
      ref: `res:${r.id}`, exam: "TOEFL", test_name: `${r.set_code || ""}${r.mode && r.mode !== "exam" ? ` (${r.mode})` : ""}`, test_date: day,
      listening: L.txt, reading: R.txt, writing: W.txt, speaking: Sp.txt,
      overall: ov != null ? `${fmtBand(ov)} (${r.score}/${r.total})` : (r.total ? `${r.score}/${r.total}` : null),
      detail: { account: sp.student_id, scale: r.scale, percent: r.percent, by_section: bs },
    });
  }
  return { rows: out, accounts: mine.length };
}

// ── 학생 · 동기화 ────────────────────────────────────────────────────────────
const D = (col) => `case when ${col}::text ~ '^\\d{4}-\\d{2}-\\d{2}' then left(${col}::text,10) else '' end`;
async function loadStudent(c, sidx) {
  const { rows } = await c.query(
    `select s_idx, coalesce(e_name,'') e_name, coalesce(k_name,'') k_name, lower(coalesce(s_nation,'')) nation,
            upper(coalesce(s_gender,'')) gender, coalesce(s_age,0) age, coalesce(s_campus,'') campus,
            coalesce(course_info,'') course, coalesce(s_room,'') room, coalesce(uhak_id,'') agency,
            lower(coalesce(now_status,'')) status, coalesce(s_period,0) period,
            ${D("s_regdate")} regdate, ${D("s_departure")} departure, ${D("s_sdate")} sdate, ${D("s_edate")} edate
       from legacy.student_info where s_idx = $1`, [sidx]);
  return rows[0] || null;
}
function stayWindow(st) {
  const start = [st.sdate, st.departure, st.regdate].find(isYmd);
  if (!start) return null;
  const end = isYmd(st.edate) && st.edate >= start ? st.edate : addDays(start, 180);
  return { from: addDays(start, -WINDOW_PAD_DAYS), to: addDays(end, WINDOW_PAD_DAYS) };
}

async function syncStudent(c, st) {
  const win = stayWindow(st);
  if (!win) return { ok: false, message: "재학기간(시작일)이 없어 자동 매칭할 수 없습니다." };
  const { rows: al } = await c.query(`select alias from app.student_exam_alias where s_idx = $1`, [st.s_idx]);
  const keys = [...new Set([st.e_name, ...al.map((a) => a.alias)].flatMap(nameKeys))];
  if (!keys.length) return { ok: false, message: "영문이름이 없어 자동 매칭할 수 없습니다." };
  const result = { ok: true, window: win, ielts: null, toefl: null, upserted: 0 };
  const rows = [];
  for (const [name, fn] of [["ielts", fetchIelts], ["toefl", fetchToefl]]) {
    try {
      const r = await fn(keys, win.from, win.to);
      result[name] = { found: r.rows.length, skipped: r.skipped || null };
      for (const x of r.rows) rows.push({ ...x, source: name });
    } catch (e) {
      result[name] = { error: S(e.message, 200) };
    }
  }
  for (const x of rows) {
    await c.query(
      `insert into app.student_mock_score
         (s_idx, exam, test_name, test_date, listening, reading, writing, speaking, overall, detail, source, source_ref, created_by, updated_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'sync','sync')
       on conflict (s_idx, source, source_ref) where source_ref is not null do update set
         exam = excluded.exam, test_name = excluded.test_name, test_date = excluded.test_date,
         listening = excluded.listening, reading = excluded.reading, writing = excluded.writing,
         speaking = excluded.speaking, overall = excluded.overall, detail = excluded.detail,
         updated_by = 'sync', updated_at = now()
       where (app.student_mock_score.listening, app.student_mock_score.reading, app.student_mock_score.writing,
              app.student_mock_score.speaking, app.student_mock_score.overall, app.student_mock_score.test_date)
             is distinct from (excluded.listening, excluded.reading, excluded.writing,
              excluded.speaking, excluded.overall, excluded.test_date)`,
      [st.s_idx, x.exam, S(x.test_name, 120), isYmd(x.test_date) ? x.test_date : null,
        x.listening, x.reading, x.writing, x.speaking, x.overall, JSON.stringify(x.detail || {}), x.source, S(x.ref, 200)]);
    result.upserted++;
  }
  await c.query(
    `insert into app.student_mock_sync (s_idx, synced_at, result) values ($1, now(), $2)
     on conflict (s_idx) do update set synced_at = now(), result = excluded.result`, [st.s_idx, JSON.stringify(result)]);
  return result;
}

async function cardPayload(c, st) {
  const [sc, al, sy] = await Promise.all([
    c.query(`select id, exam, test_name, to_char(test_date,'YYYY-MM-DD') test_date, listening, reading, writing, speaking,
                    overall, memo, source, hidden, created_by, updated_by, to_char(updated_at,'YYYY-MM-DD HH24:MI') updated_at
               from app.student_mock_score where s_idx = $1 order by test_date desc nulls last, id desc`, [st.s_idx]),
    c.query(`select alias from app.student_exam_alias where s_idx = $1 order by created_at`, [st.s_idx]),
    c.query(`select to_char(synced_at at time zone 'Asia/Manila','YYYY-MM-DD HH24:MI') synced_at, result
               from app.student_mock_sync where s_idx = $1`, [st.s_idx]),
  ]);
  return { ok: true, student: st, scores: sc.rows, aliases: al.rows.map((r) => r.alias), sync: sy.rows[0] || null };
}

const send = (res, code, obj) => { res.statusCode = code; res.end(JSON.stringify(obj)); };
const cleanCell = (v) => { const s = S(v, 40).trim(); return s ? s : null; };

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const session = verifySession(readCookie(req, COOKIE));
  if (!session) return send(res, 401, { ok: false, error: "no_session", message: "로그인 세션이 없습니다. 다시 로그인하세요." });
  // 역할 제한(app.member_role): 'ops_schedule' 계정은 Weekly Report·Pick-up·Setup(/ops/) 조회만 허용.
  if (session && session.role === "ops_schedule") {
    res.statusCode = 403; res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(JSON.stringify({ ok: false, error: "forbidden_role",
      message: "이 계정은 Weekly Report · Pick-up · Setup 화면만 사용할 수 있습니다." }));
  }
  const actor = S(session.mb_id, 40) || "admin";
  try {
    const c = await getClient();
    let level = Number(session.mb_level || 0);
    try {
      const { rows } = await c.query(`select app.member_level_of($1) lv`, [actor]);
      level = Math.max(level, Number((rows[0] && rows[0].lv) || 0));
    } catch (_) { /* 오버라이드 없음 */ }
    if (level < MIN_LEVEL) return send(res, 403, { ok: false, error: "forbidden", message: `권한이 없습니다(Lv${level} < Lv${MIN_LEVEL}).` });

    if (req.method === "GET") {
      const url = new URL(req.url, "http://x");
      if (url.searchParams.get("op") !== "card") return send(res, 400, { ok: false, error: "bad_op" });
      const sidx = Number(url.searchParams.get("sidx"));
      if (!Number.isInteger(sidx) || sidx <= 0) return send(res, 400, { ok: false, error: "bad_sidx" });
      const st = await loadStudent(c, sidx);
      if (!st) return send(res, 404, { ok: false, error: "not_found" });
      const { rows } = await c.query(`select synced_at from app.student_mock_sync where s_idx = $1`, [sidx]);
      const stale = !rows[0] || Date.now() - new Date(rows[0].synced_at).getTime() > SYNC_TTL_MS;
      let synced = null;
      if (stale || url.searchParams.get("sync") === "force") synced = await syncStudent(c, st);
      return send(res, 200, { ...(await cardPayload(c, st)), synced });
    }

    if (req.method !== "POST") return send(res, 405, { ok: false, error: "method" });
    const body = await readBody(req);
    if (!body) return send(res, 400, { ok: false, error: "bad_json" });
    const op = String(body.op || "");
    const sidx = Number(body.sidx);

    if (op === "sync" || op === "save" || op === "alias") {
      if (!Number.isInteger(sidx) || sidx <= 0) return send(res, 400, { ok: false, error: "bad_sidx" });
      const st = await loadStudent(c, sidx);
      if (!st) return send(res, 404, { ok: false, error: "not_found" });
      if (op === "sync") { const synced = await syncStudent(c, st); return send(res, 200, { ...(await cardPayload(c, st)), synced }); }
      if (op === "alias") {
        const alias = S(body.alias, 80).trim();
        if (!nameKeys(alias).length) return send(res, 400, { ok: false, error: "bad_alias", message: "영문 이름을 입력하세요." });
        if (body.del) await c.query(`delete from app.student_exam_alias where s_idx = $1 and alias = $2`, [sidx, alias]);
        else await c.query(`insert into app.student_exam_alias (s_idx, alias, created_by) values ($1,$2,$3) on conflict do nothing`, [sidx, alias, actor]);
        const synced = await syncStudent(c, st);
        return send(res, 200, { ...(await cardPayload(c, st)), synced });
      }
      // save
      const r = body.row || {};
      const memo = S(r.memo, 500);
      if (body.id) {
        const id = Number(body.id);
        const { rows } = await c.query(`select source from app.student_mock_score where id = $1 and s_idx = $2`, [id, sidx]);
        if (!rows[0]) return send(res, 404, { ok: false, error: "not_found" });
        if (rows[0].source !== "manual") {     // 동기화 행: 점수는 원본이 기준 → 메모만
          await c.query(`update app.student_mock_score set memo = $1, updated_by = $2, updated_at = now() where id = $3`, [memo, actor, id]);
          return send(res, 200, await cardPayload(c, st));
        }
      }
      const exam = String(r.exam || "").toUpperCase();
      if (!EXAMS.has(exam)) return send(res, 400, { ok: false, error: "bad_exam", message: "시험 종류를 고르세요." });
      if (r.test_date && !isYmd(r.test_date)) return send(res, 400, { ok: false, error: "bad_date" });
      const vals = [exam, S(r.test_name, 120), r.test_date || null, cleanCell(r.listening), cleanCell(r.reading),
        cleanCell(r.writing), cleanCell(r.speaking), cleanCell(r.overall), memo, actor];
      if (!vals.slice(3, 8).some((v) => v)) return send(res, 400, { ok: false, error: "empty", message: "점수를 하나 이상 입력하세요." });
      if (body.id) {
        await c.query(`update app.student_mock_score set exam=$1, test_name=$2, test_date=$3, listening=$4, reading=$5,
                         writing=$6, speaking=$7, overall=$8, memo=$9, updated_by=$10, updated_at=now()
                        where id = $11 and s_idx = $12 and source = 'manual'`, [...vals, Number(body.id), sidx]);
      } else {
        await c.query(`insert into app.student_mock_score (exam, test_name, test_date, listening, reading, writing, speaking,
                         overall, memo, created_by, updated_by, s_idx, source)
                       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,'manual')`, [...vals, sidx]);
      }
      return send(res, 200, await cardPayload(c, st));
    }

    if (op === "hide" || op === "delete") {
      const id = Number(body.id);
      if (!Number.isInteger(id) || id <= 0) return send(res, 400, { ok: false, error: "bad_id" });
      const { rows } = await c.query(`select s_idx, source from app.student_mock_score where id = $1`, [id]);
      if (!rows[0]) return send(res, 404, { ok: false, error: "not_found" });
      if (op === "delete") {
        if (rows[0].source !== "manual") return send(res, 400, { ok: false, error: "synced_row", message: "동기화 점수는 삭제 대신 숨김을 쓰세요." });
        await c.query(`delete from app.student_mock_score where id = $1`, [id]);
      } else {
        await c.query(`update app.student_mock_score set hidden = $1, updated_by = $2, updated_at = now() where id = $3`, [!!body.hidden, actor, id]);
      }
      const st = await loadStudent(c, rows[0].s_idx);
      return send(res, 200, await cardPayload(c, st));
    }
    return send(res, 400, { ok: false, error: "bad_op" });
  } catch (e) {
    const missing = /relation "app\.student_(mock|exam)/.test(String(e.message));
    return send(res, 500, { ok: false, error: missing ? "schema_missing" : "server",
      message: missing ? "DB 에 I-CARD 테이블이 없습니다 — migration/schema/student_mock_score.sql 을 먼저 적용하세요." : S(e.message, 300) });
  }
}
