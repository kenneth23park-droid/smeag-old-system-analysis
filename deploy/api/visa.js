// ============================================================================
// /api/visa — 학생별 실제 필리핀 입국·출국일(입교 전/졸업 후 여행 포함) 저장 (2026-12-21)
// ----------------------------------------------------------------------------
//   GET  /api/visa?op=list                       → 저장된 여행 일정 전체 [{s_idx, ph_arrival, ph_departure, memo}]
//   POST {op:'save', sidx, row:{ph_arrival, ph_departure, memo}}   (모두 비우면 삭제)
// 테이블: app.student_visa_travel (migration/schema/student_visa_travel_20261221.sql) — 아직 없으면
//   503 table_missing 을 돌려주고, 화면은 브라우저 저장(localStorage)으로 계속 동작한다.
// 권한: 로그인 세션 · 조회 Lv7+, 저장 Lv8+. legacy.* 는 건드리지 않는다.
// ============================================================================
import crypto from "node:crypto";
import pg from "pg";

const SECRET = process.env.AUTH_SESSION_SECRET || "CHANGE_ME_dev_only_secret";
const COOKIE = "sme_session";
const READ_MIN = 7, WRITE_MIN = 8;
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
const D = (v) => (/^\d{4}-\d\d-\d\d$/.test(String(v || "")) ? String(v) : null);
const send = (res, code, obj) => { res.statusCode = code; res.end(JSON.stringify(obj)); };
const missing = (e) => e && (e.code === "42P01" || /student_visa_travel/.test(e.message || "") && /does not exist/.test(e.message || ""));

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const session = verifySession(readCookie(req, COOKIE));
  if (!session) return send(res, 401, { ok: false, error: "no_session" });
  if (session.role === "ops_schedule") return send(res, 403, { ok: false, error: "forbidden_role" });
  const actor = S(session.mb_id, 40) || "admin";
  try {
    const c = await getClient();
    let level = Number(session.mb_level || 0);
    try { const { rows } = await c.query(`select app.member_level_of($1) lv`, [actor]); level = Math.max(level, Number((rows[0] && rows[0].lv) || 0)); } catch (_) { /* noop */ }
    if (level < READ_MIN) return send(res, 403, { ok: false, error: "forbidden" });

    if (req.method === "GET") {
      const { rows } = await c.query(`select s_idx, to_char(ph_arrival,'YYYY-MM-DD') ph_arrival, to_char(ph_departure,'YYYY-MM-DD') ph_departure,
                                             memo, updated_by, updated_at from app.student_visa_travel`);
      return send(res, 200, { ok: true, rows: rows.map((r) => ({ ...r, ph_arrival: r.ph_arrival || "", ph_departure: r.ph_departure || "" })) });
    }
    if (req.method !== "POST") return send(res, 405, { ok: false, error: "method" });
    if (level < WRITE_MIN) return send(res, 403, { ok: false, error: "forbidden", message: `저장은 Lv${WRITE_MIN} 이상` });
    const body = await readBody(req);
    if (!body || body.op !== "save") return send(res, 400, { ok: false, error: "bad_op" });
    const sidx = Number(body.sidx);
    if (!Number.isInteger(sidx) || sidx <= 0) return send(res, 400, { ok: false, error: "bad_sidx" });
    const r = body.row || {};
    const arr = D(r.ph_arrival), dep = D(r.ph_departure), memo = S(r.memo, 300);
    if (arr && dep && dep < arr) return send(res, 400, { ok: false, error: "bad_range", message: "출국일이 입국일보다 빠릅니다." });
    if (!arr && !dep && !memo) {
      await c.query(`delete from app.student_visa_travel where s_idx = $1`, [sidx]);
      return send(res, 200, { ok: true, deleted: true });
    }
    await c.query(`insert into app.student_visa_travel (s_idx, ph_arrival, ph_departure, memo, updated_by, updated_at)
                   values ($1,$2,$3,$4,$5,now())
                   on conflict (s_idx) do update set ph_arrival=excluded.ph_arrival, ph_departure=excluded.ph_departure,
                     memo=excluded.memo, updated_by=excluded.updated_by, updated_at=now()`, [sidx, arr, dep, memo, actor]);
    return send(res, 200, { ok: true });
  } catch (e) {
    if (missing(e)) return send(res, 503, { ok: false, error: "table_missing", message: "app.student_visa_travel 미생성 — 브라우저 저장으로 동작" });
    return send(res, 500, { ok: false, error: "server", message: S(e.message, 200) });
  }
}
