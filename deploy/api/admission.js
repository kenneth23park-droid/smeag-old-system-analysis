// ============================================================================
// /api/admission — 입학 가능일(Admission Date) 조회·저장 + 홈페이지 공개 읽기 (2026-12-23, 감사보고서 5.K1)
// ----------------------------------------------------------------------------
//   GET  /api/admission?op=public   → 홈페이지용 공개 읽기 전용(로그인 불필요·CORS 허용·개인정보 없음)
//        {ok, campuses:[{campus, male:{1:'2026-08-31',...}, female:{...}}], slots:[{campus,gender,capacity,avail_date,note}],
//         notice, updated_at}  — published=true 인 칸만 내보낸다.
//   GET  /api/admission             → 직원 화면용 전체 칸(공개 여부·출처 legacy/app 포함) + 공지 · 로그인 세션 필요
//   POST /api/admission {op:'save', slots:[{campus,gender,capacity,avail_date,avail_note,published}], notice, idem}
//        → 관리자 Lv8+(WRITE_MIN_LEVEL) · 멱등키 필수(같은 키 재요청 = 최초 결과 재생) · app.write_audit 감사로그
// DB: migration/schema/admission_dates_20261223.sql
//   app.v_admission_dates (신전산 값 우선, 없으면 legacy.room_date 값) · app.admission_save(...) · app.admission_notice_text()
//   legacy.* 는 읽기만 한다. 원본 MySQL 무관.
// ============================================================================
import crypto from "node:crypto";
import pg from "pg";

const SECRET = process.env.AUTH_SESSION_SECRET || "CHANGE_ME_dev_only_secret";
const COOKIE = "sme_session";
const WRITE_MIN_LEVEL = 8;
const MAX_SLOTS = 120;
const PG = {
  host: process.env.PG_HOST, port: Number(process.env.PG_PORT || 5432), database: process.env.PG_DB || "postgres",
  user: process.env.PG_USER, password: process.env.PG_PASS, ssl: { rejectUnauthorized: false }, statement_timeout: 15000,
};
let shared = null;
async function getClient() {
  if (shared) { try { await shared.query("select 1"); return shared; } catch { try { await shared.end(); } catch { /* noop */ } shared = null; } }
  const c = new pg.Client(PG); c.on("error", () => { shared = null; }); await c.connect(); shared = c; return c;
}
function readCookie(req, name) {
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("="); if (i < 0) continue;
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
  const chunks = []; for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8"); if (!raw) return {};
  try { return JSON.parse(raw); } catch { return null; }
}
const S = (v, n) => String(v == null ? "" : v).slice(0, n);
const send = (res, code, obj) => { res.statusCode = code; res.end(JSON.stringify(obj)); };
const missing = (e) => !!e && (e.code === "42P01" || (/admission/.test(e.message || "") && /does not exist/.test(e.message || "")));

async function loadAll(c) {
  const { rows } = await c.query(
    `select campus, gender, capacity, to_char(avail_date,'YYYY-MM-DD') avail_date, avail_note, published, source,
            updated_by, to_char(updated_at at time zone 'Asia/Manila','YYYY-MM-DD HH24:MI') updated_at, legacy_checked
       from app.v_admission_dates
      order by campus, gender desc, capacity`);
  const n = await c.query(`select app.admission_notice_text() n`);
  return { rows, notice: (n.rows[0] && n.rows[0].n) || { body: "", source: "none" } };
}

export default async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const url = new URL(req.url, "http://x");
  const op = url.searchParams.get("op") || "";

  // ── 홈페이지 공개 읽기 전용 ─────────────────────────────────────────────
  if (op === "public") {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
    if (req.method !== "GET") return send(res, 405, { ok: false, error: "method" });
    res.setHeader("Cache-Control", "public, max-age=60, s-maxage=300, stale-while-revalidate=600");
    try {
      const c = await getClient();
      const { rows, notice } = await loadAll(c);
      const pub = rows.filter((r) => r.published);
      const by = {};
      for (const r of pub) {
        const k = r.campus;
        by[k] = by[k] || { campus: k, male: {}, female: {} };
        by[k][r.gender === "F" ? "female" : "male"][r.capacity] = r.avail_date || r.avail_note || "";
      }
      const upd = rows.map((r) => r.updated_at).filter(Boolean).sort().pop() || null;
      return send(res, 200, {
        ok: true,
        campuses: Object.values(by),
        slots: pub.map((r) => ({ campus: r.campus, gender: r.gender, capacity: r.capacity, avail_date: r.avail_date || null, note: r.avail_note || "" })),
        notice: S(notice.body, 2000),
        updated_at: upd,
      });
    } catch (e) {
      res.setHeader("Cache-Control", "no-store");
      return send(res, missing(e) ? 503 : 500, { ok: false, error: missing(e) ? "table_missing" : "server" });
    }
  }

  res.setHeader("Cache-Control", "no-store");
  const session = verifySession(readCookie(req, COOKIE));
  if (!session) return send(res, 401, { ok: false, error: "no_session", message: "로그인 세션이 없습니다. 다시 로그인하세요." });
  if (session.role === "ops_schedule") return send(res, 403, { ok: false, error: "forbidden_role" });
  const actor = S(session.mb_id, 40) || "admin";
  try {
    const c = await getClient();
    let level = Number(session.mb_level || 0);
    try { const { rows } = await c.query(`select app.member_level_of($1) lv`, [actor]); level = Math.max(level, Number((rows[0] && rows[0].lv) || 0)); } catch (_) { /* noop */ }

    if (req.method === "GET") {
      const { rows, notice } = await loadAll(c);
      return send(res, 200, { ok: true, rows, notice, can_edit: level >= WRITE_MIN_LEVEL });
    }
    if (req.method !== "POST") { res.setHeader("Allow", "GET, POST"); return send(res, 405, { ok: false, error: "method_not_allowed" }); }
    if (level < WRITE_MIN_LEVEL) {
      return send(res, 403, { ok: false, error: "forbidden", message: `저장 권한이 없습니다(Lv${level} < Lv${WRITE_MIN_LEVEL}).` });
    }
    const body = await readBody(req);
    if (!body || body.op !== "save") return send(res, 400, { ok: false, error: "bad_op" });
    const idem = S(body.idem, 80);
    if (idem.length < 8) return send(res, 400, { ok: false, error: "BAD_IDEM", message: "멱등키가 없습니다." });
    const slots = Array.isArray(body.slots) ? body.slots.slice(0, MAX_SLOTS) : [];
    const clean = [];
    for (const s of slots) {
      if (!s || typeof s !== "object") continue;
      const d = S(s.avail_date, 10).trim();
      if (d && !/^\d{4}-\d\d-\d\d$/.test(d)) return send(res, 400, { ok: false, error: "BAD_DATE", message: "날짜 형식은 YYYY-MM-DD 입니다." });
      clean.push({ campus: S(s.campus, 40).trim().toUpperCase(), gender: S(s.gender, 1).toUpperCase(),
        capacity: Number(s.capacity), avail_date: d, avail_note: S(s.avail_note, 200), published: s.published !== false });
    }
    const notice = body.notice == null ? null : S(body.notice, 2000);
    try {
      const { rows } = await c.query(`select app.admission_save($1::jsonb,$2,$3,$4) r`, [JSON.stringify(clean), notice, actor, idem]);
      return send(res, 200, rows[0].r);
    } catch (e) {
      const m = /^([A-Z_]+):\s*(.*)$/.exec(String(e.message || ""));
      if (m) return send(res, 400, { ok: false, error: m[1], message: m[2] });
      if (e.code === "23505") return send(res, 409, { ok: false, error: "duplicate", message: "같은 저장 요청이 이미 처리 중입니다." });
      throw e;
    }
  } catch (e) {
    if (missing(e)) return send(res, 503, { ok: false, error: "table_missing", message: "app.admission_dates 미생성" });
    return send(res, 500, { ok: false, error: "server", message: S(e.message, 200) });
  }
}
