// ============================================================================
// /api/edit — 행정팀 입력 저장 API (Supabase Postgres 직접, PHP 없음)
// ----------------------------------------------------------------------------
// 행정팀 회신(2026-07-30) 반영:
//   Q-8 → 변경환불 접수의 **약속기한(DUE)** 을 앞으로 입력한다 → 저장 경로 필요
//         + 처리결과(RESULT) 확정 전이(종결→종결은 확인 필요)
//   Q-9 → 센터수납 **달러/페소 분할납부**를 구조화(2칸 + 행 추가)로 저장
//
// DB 계층: migration/schema/admin_edits.sql
//   app.student_change_set(p_key,p_idx,p_patch,p_by,p_force)
//   app.center_pay_set(p_key,p_sidx,p_patch,p_splits,p_by)
//   app.center_pay_split_list(p_sidx)
//
// 라우팅(단일 함수):
//   GET  /api/edit?op=splits&sidx=123                → 분할납부 내역
//   GET  /api/edit?op=invoices&sidx=123              → 인보이스 발행 이력(레거시+신전산 누적)
//   POST /api/edit {op:'invoice', sidx, detail:{total,com,net}, idem} → 회차 누적 발행
//   POST /api/edit {op:'chgref', idx, patch:{...}, idem, force?}
//   POST /api/edit {op:'centerpay', sidx, patch:{...}, splits:[...], idem}
//   POST /api/edit {op:'student', data:{e_name,s_gender,s_sdate,s_edate,...}, idem, force?}
//   POST /api/edit {op:'student_status_bulk', sidxs:[...], status:'cancel'|'paycancel', idem}  (5.5, Lv8+)
//   GET  /api/edit?op=courses_admin&year=2026     → 코스 관리 목록(+센터·해당 연도 1주 단가)  (Lv8+, 수정 Lv9+)
//   POST /api/edit {op:'course_save', course:{i_idx?,i_name,i_name_en?,c_order?,i_state?,i_info?,centers?,price?}, idem} (Lv9+)
//   POST /api/edit {op:'room_price_apply', year, dry, idem?} → 기숙사 단가표를 모든 방에 적용(dry=미리보기)  (Lv9+)
//   · 지난 연도 잠금: price_save/price_copy(대상)/course_save.price.year < 마닐라 올해 → 403 PAST_YEAR_LOCKED
//     (Lv10 + unlock_past:true 만 허용). GET op=prices 응답에 locked_before·can_unlock.
//
// 안전장치(기존 blocks.js·write_layer 규약과 동일):
//   · 로그인 세션 필수, 쓰기는 Lv8 이상
//   · 멱등키(idem) — 같은 키 재요청은 최초 결과 재생(중복 저장 없음)
//   · 화이트리스트 컬럼만 반영(RPC 내부에서 재검증) · PK 는 WHERE 로만
//   · 저장 시 app.change_log 기록 → 구전산 역방향 일일동기화가 집어감
//   · 원본 MySQL 불변. 여기 쓰기는 Supabase 내부에만 일어난다.
//
// 필요 환경변수(Vercel): PG_HOST PG_PORT PG_DB PG_USER PG_PASS [AUTH_SESSION_SECRET]
// ============================================================================
import crypto from "node:crypto";
import pg from "pg";

const SECRET = process.env.AUTH_SESSION_SECRET || "CHANGE_ME_dev_only_secret";
const COOKIE = "sme_session";
const WRITE_MIN_LEVEL = 8;
const PRICE_MIN_LEVEL = 9;   // 연도별 학비표 수정·복사(조회는 WRITE_MIN_LEVEL)
const PRICE_COLS = ["p_kor", "p_jap", "p_chi", "p_twa", "p_vtn", "p_rus", "p_sa", "p_mgl", "p_etc"];
// 국적 → 학비표 칸·통화 (kor=원, jap=엔, 그 외=달러, 칸 없으면 p_etc)
const NAT_COL = { kor: "p_kor", jap: "p_jap", chi: "p_chi", twa: "p_twa", vtn: "p_vtn", rus: "p_rus", sa: "p_sa", mgl: "p_mgl" };
export const natUnit = (n) => (n === "kor" ? "won" : n === "jap" ? "yen" : "$");
async function priceList(c, year) {
  const { rows } = await c.query(
    `select year, kind, item_key, label, campus, active, ${PRICE_COLS.join(",")}, updated_by, updated_at
       from app.tuition_price where year = $1 order by kind, (case when item_key ~ '^\d+$' then item_key::int end), item_key`, [year]);
  return rows.map((r) => { for (const k of PRICE_COLS) r[k] = r[k] == null ? null : Number(r[k]); return r; });
}
// 학비표 행에서 국적 단가(주당). 국적 칸이 비면 kor/jap 외에는 p_etc
const priceOf = (row, nation) => {
  if (!row) return null;
  const col = NAT_COL[nation] || "p_etc";
  const v = Number(row[col]) || ((nation === "kor" || nation === "jap") ? 0 : Number(row.p_etc) || 0);
  return v > 0 ? v : null;
};
// 지난 연도 단가 잠금(요구 5, 12-23): 마닐라 기준 올해보다 이전 연도 학비표·기숙사 단가는 저장 금지
//   → 기존 등록 금액 보호. Lv10 이 body.unlock_past===true 로 보낼 때만 허용.
const manilaYear = () => new Date(Date.now() + 8 * 3600 * 1000).getUTCFullYear();
function pastYearLocked(res, year, level, body) {
  if (!(year < manilaYear())) return false;
  if (level >= 10 && body && body.unlock_past === true) return false;
  res.statusCode = 403;
  res.end(JSON.stringify({ ok: false, error: "PAST_YEAR_LOCKED",
    message: `지난 연도(${year}) 단가는 잠겨 있습니다 — 기존 등록 금액 보호. Lv10 이 잠금 해제 후 저장` }));
  return true;
}
const MAX_SPLITS = 20;             // 분할납부 행 상한(입력 폭주 방지)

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
async function rpc(sql, params) {
  const c = await getClient();
  const { rows } = await c.query(sql, params);
  return rows[0].r;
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

const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const S = (v, n) => String(v == null ? "" : v).slice(0, n);
const DRIVE_RE = /^https:\/\/(drive|docs)\.google\.com\//i;   // 3.5 서류 링크 허용 도메인

// ── 센터·구역·방 (2026-12-22, migration/schema/centers_rooms_app_20261222.sql) ──────────
//   RPC 는 오류를 'CODE: 한국어 메시지' 로 raise 한다 → {ok:false,error:CODE,message} 400 으로 바꾼다.
const ROOM_CODE_RE = /^([A-Z][A-Z0-9_]{2,40}):\s*([\s\S]*)$/;
async function rpcCoded(res, sql, params) {
  try {
    const r = await rpc(sql, params);
    return res.end(JSON.stringify(r));
  } catch (e) {
    // 유니크 위반(23505)은 코드 없는 오류로 500 이 되던 것을 계약 형식으로 바꾼다(검토 12-22):
    //   · room_admin_log_idem — 같은 멱등키 동시 재전송(더블클릭)에서 뒤 요청이 최초 커밋 뒤 충돌 → 중복으로 응답
    //   · centers_name_uq     — 코드를 지정해 저장할 때 다른 센터와 이름이 같으면(RPC 는 코드 생략 시만 검사)
    if (e && e.code === "23505") {
      if (e.constraint === "room_admin_log_idem") return res.end(JSON.stringify({ ok: true, dup: true }));
      if (e.constraint === "centers_name_uq") {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "CENTER_EXISTS", message: "같은 이름의 센터가 있습니다" }));
      }
    }
    const m = ROOM_CODE_RE.exec(String((e && e.message) || ""));
    if (!m || m[1] === "LEGACY_READONLY") throw e;   // 코드 없는 오류·과거 데이터 잠금 → 공통 처리(500 / 423)
    res.statusCode = 400;
    return res.end(JSON.stringify({ ok: false, error: m[1], message: m[2].trim().slice(0, 300) }));
  }
}
const bad = (res, error, message) => {
  res.statusCode = 400;
  return res.end(JSON.stringify({ ok: false, error, message }));
};
// 정수 검사: 빈값이면 undefined(=생략), 아니면 범위 안 정수 또는 NaN
const optInt = (v, lo, hi) => {
  if (v == null || v === "") return undefined;
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : NaN;
};
const optBool = (v) => (v == null || v === "" ? undefined
  : v === true || v === "Y" || v === "y" || v === "true" || v === 1 ? true
  : v === false || v === "N" || v === "n" || v === "false" || v === 0 ? false : null);
const CENTER_CODE_RE = /^[A-Z0-9_]{1,12}$/;
const ROOM_NO_RE = /^[A-Z0-9][A-Z0-9_-]{0,19}$/;
const PAY4_KEYS = ["kor", "jap", "chi", "twa", "vtn", "sa", "mgl", "etc"];
const NEW_BAND = 900000001;   // app.* 신규 구역·방·침대 번호 시작(과거 legacy 와 구분)

// ── 커미션 규칙 DB 공유 저장 (2026-12-23, migration/schema/commission_rules_20261223.sql) ──────
//   app.commission_rules(id=1) 한 줄 = 화면 COMM_DEFAULT 와 같은 모양. 조회 Lv7+, 저장 Lv10.
const COMMRULES_READ_LEVEL = 7;
const COMMRULES_EDIT_LEVEL = 10;
const CR_CODE_RE = /^([A-Z][A-Z0-9_]{2,40}):\s*([\s\S]*)$/;
// 규칙 검증·정리 → { rules } 또는 { error } (모르는 키는 버린다)
function cleanCommRules(r) {
  const num = (v, lo, hi) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
  if (!r || typeof r !== "object" || Array.isArray(r)) return { error: "규칙은 객체여야 합니다" };
  let size = 0;
  try { size = Buffer.byteLength(JSON.stringify(r), "utf8"); } catch { return { error: "규칙을 JSON 으로 바꿀 수 없습니다" }; }
  if (size > 32 * 1024) return { error: `규칙이 너무 큽니다(${size} > 32KB)` };
  const out = {};
  if (r.v != null) { if (!Number.isInteger(r.v) || r.v < 1 || r.v > 100) return { error: "v 값이 잘못됐습니다" }; out.v = r.v; }
  if (!r.country || typeof r.country !== "object" || Array.isArray(r.country)) return { error: "country 는 객체여야 합니다" };
  out.country = {};
  for (const [k, v] of Object.entries(r.country)) {
    if (!/^[a-z_]{1,10}$/.test(k)) return { error: `country 키 '${S(k, 20)}' 가 잘못됐습니다` };
    if (!num(v, 0, 100)) return { error: `country.${k} 는 0~100 숫자여야 합니다` };
    out.country[k] = v;
  }
  if (r.dormInBase != null) { if (typeof r.dormInBase !== "boolean") return { error: "dormInBase 는 true/false 입니다" }; out.dormInBase = r.dormInBase; }
  if (r.regist != null) {
    if (typeof r.regist !== "object" || Array.isArray(r.regist)) return { error: "regist 는 객체여야 합니다" };
    out.regist = {};
    for (const [k, v] of Object.entries(r.regist)) {
      if (!/^[a-z_]{1,10}$/.test(k)) return { error: `regist 키 '${S(k, 20)}' 가 잘못됐습니다` };
      if (v !== "rate" && !num(v, 0, 100)) return { error: `regist.${k} 는 'rate' 또는 0~100 숫자여야 합니다` };
      out.regist[k] = v;
    }
  }
  if (r.agency != null) {
    if (!Array.isArray(r.agency) || r.agency.length > 50) return { error: "agency 는 최대 50개 배열입니다" };
    out.agency = [];
    for (const a of r.agency) {
      if (!a || typeof a !== "object" || Array.isArray(a)) return { error: "agency 항목이 잘못됐습니다" };
      const name = a.name == null ? "" : a.name, id = a.id == null ? "" : a.id;
      if (typeof name !== "string" || name.length > 80) return { error: "agency.name 은 80자 이하 문자열입니다" };
      if (typeof id !== "string" || id.length > 40) return { error: "agency.id 는 40자 이하 문자열입니다" };
      if (a.pct != null && !num(a.pct, 0, 100)) return { error: `agency '${S(name, 40)}' 계약율은 0~100 입니다` };
      if (a.regFixed != null && !num(a.regFixed, 0, 1e8)) return { error: `agency '${S(name, 40)}' 입학금 정액은 0~100,000,000 입니다` };
      out.agency.push({ name, id, pct: a.pct == null ? null : a.pct, regFixed: a.regFixed == null ? null : a.regFixed });
    }
  }
  if (r.noComm != null) {
    if (!Array.isArray(r.noComm) || r.noComm.length > 50) return { error: "noComm 은 최대 50개 배열입니다" };
    if (r.noComm.some((x) => typeof x !== "string" || x.length > 40)) return { error: "noComm 항목은 40자 이하 문자열입니다" };
    out.noComm = r.noComm.slice();
  }
  if (r.course != null) {
    if (!Array.isArray(r.course) || r.course.length > 50) return { error: "course 는 최대 50개 배열입니다" };
    out.course = [];
    for (const c of r.course) {
      if (!c || typeof c !== "object" || typeof c.kw !== "string" || !c.kw.trim() || c.kw.length > 40) return { error: "course.kw 는 1~40자 문자열입니다" };
      if (!num(c.amt, 0, 1e6)) return { error: `course '${S(c.kw, 40)}' 정액은 0~1,000,000 입니다` };
      out.course.push({ kw: c.kw, amt: c.amt });
    }
  }
  if (r.building != null) {
    if (typeof r.building !== "object" || Array.isArray(r.building)) return { error: "building 은 객체여야 합니다" };
    out.building = {};
    const ks = Object.keys(r.building);
    if (ks.length > 50) return { error: "building 은 최대 50개입니다" };
    for (const k of ks) {
      if (!k || k.length > 40) return { error: "building 키는 1~40자입니다" };
      if (!num(r.building[k], 0, 1e6)) return { error: `building.${S(k, 40)} 는 0~1,000,000 숫자여야 합니다` };
      out.building[k] = r.building[k];
    }
  }
  for (const k of ["courseDefault", "buildingDefault"]) {
    if (r[k] != null) { if (!num(r[k], 0, 1e6)) return { error: `${k} 는 0~1,000,000 숫자여야 합니다` }; out[k] = r[k]; }
  }
  return { rules: out };
}

// 화이트리스트 — RPC 에서도 재검증하지만 여기서 1차로 걸러 불필요한 왕복을 줄인다.
const CHGREF_COLS = new Set(["info_due_date", "info_process", "info_result", "info_complete_date"]);
const CPAY_COLS = new Set(["pay_status", "pay_channel", "exchange_date", "exchange_rate",
  "center_pay_amount", "center_pay_unit", "center_pay_date", "center_pay_memo"]);
const UNITS = new Set(["dollor", "peso", "won", "usd"]);
const RESULTS = new Set(["", "center", "account", "collection", "refund", "holding", "cancel"]);

// 회원정보 수정 허용 칸(레거시 member_form.php 입력칸) — RPC 내부에서 다시 검증한다.
// 제외: mb_id(PK) · mb_password · mb_jumin · mb_password_q/a · mb_lost_certify · mb_point
// 학생 신규등록(app.student_create) 허용 칸 — 요금/인보이스 칸은 받지 않는다.
const STUDENT_COLS = new Set(["k_name", "e_name", "s_gender", "s_age", "s_jumin", "s_nation", "s_tel", "s_addr",
  "uhak_id", "uhak_consult", "uhak_phone", "s_campus", "r_campus", "course_cate", "course_info",
  "course_info_week", "course_module", "s_sdate", "s_edate", "s_period", "s_departure", "s_flight",
  "r_limit", "room_info", "s_health", "pre_pay", "pay_channel", "s_info", "comment", "now_status",
  // 2026-12-06 레거시 폼 동일화
  "group_id", "invoice_form", "course_info_detail", "bank_name", "bank_account", "s_regdate",
  // 2026-12-17 등록 시 자동 계산 조건 저장(입학금·재등록 면제, 수업료, 기숙사비, 센터납부 환율 — 일본 ¥→₱ 0.4)
  "fee_regist1", "fee_class1", "fee_dorm1", "exchange_rate"]);
const MEMBER_COLS = new Set(["mb_level", "mb_name", "mb_nick", "mb_email", "mb_homepage",
  "mb_tel", "mb_hp", "mb_zip1", "mb_zip2", "mb_addr1", "mb_addr2", "mb_birth", "mb_sex",
  // 유학원 관리 수정(uhak_agency_form) 전용 칸 — SNS(Line/Skype) · City
  "mb_sns", "mb_addr",
  "mb_mailling", "mb_sms", "mb_open", "mb_signature", "mb_profile", "mb_memo",
  "mb_leave_date", "mb_intercept_date",
  "mb_1", "mb_2", "mb_3", "mb_4", "mb_5", "mb_6", "mb_7", "mb_8", "mb_9", "mb_10", "mb_11"]);

// ── 삭제 재인증(confirm) 검증 ───────────────────────────────────────────────
// 정책(2026-08-03): 삭제 작업은 모든 환경에서 로그인 비밀번호를 다시 묻는다.
// /api/auth {action:'confirm', password} 가 발급한 5분짜리 토큰을 검증한다.
// (서버리스 함수끼리 모듈을 공유하지 않아 blocks.js 와 같은 사본을 둔다.)
function verifyConfirm(token, mb_id, purpose) {
  try {
    const [p, sig] = String(token || "").split(".");
    if (!p || !sig) return false;
    const expected = crypto.createHmac("sha256", SECRET).update(p).digest("base64url");
    const a = Buffer.from(sig), b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    const body = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
    if (body.typ !== "confirm") return false;
    if (String(body.sub || "") !== String(mb_id || "")) return false;
    if (String(body.pur || "") !== String(purpose || "delete")) return false;
    return Number(body.exp) > Math.floor(Date.now() / 1000);
  } catch { return false; }
}
// 삭제성 요청인가 — op 이름이 delete 로 끝나거나 body.del===true 면 재인증을 요구한다.
const isDeleteOp = (body) => body.del === true || /(^|_)delete$/i.test(String(body.op || ""));

function pickPatch(raw, allow, max = 250) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw)) {
    if (!allow.has(k)) continue;
    out[k] = S(v, max);
  }
  return out;
}
function normSplits(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const it of raw) {
    if (!it || typeof it !== "object") continue;
    const unit = String(it.unit || "peso").toLowerCase();
    if (!UNITS.has(unit)) continue;
    const amt = Number(String(it.amount == null ? "" : it.amount).replace(/[^0-9.]/g, ""));
    if (!Number.isFinite(amt) || amt < 0) continue;
    if (amt === 0 && !S(it.note, 1)) continue;                 // 빈 행은 버린다
    out.push({
      unit, amount: amt, note: S(it.note, 120),
      pay_date: isYmd(it.pay_date) ? it.pay_date : null,
    });
    if (out.length >= MAX_SPLITS) break;
  }
  return out;
}

// ── 변경·환불 신청서: 기존 등록 비용 기준선 ─────────────────────────────────
//   교육비  : student_info.fee_regist1 / fee_class1 / fee_dorm1 / fee_special1(할인) / fee_etc1 / fee_prepay1
//             (학생칸이 비었으면 최신 인보이스 student_info_invoice 값으로 대체)
//   로컬비용: fee_gac_local(인보이스 "LOCAL COSTS", 주통화)
//             + 지난 접수 ETC 항목(info_etc_title/price 개행목록, 페소) 중 비자 외
//             + student_payment 현지납부 항목(페소)
//   비자비용: 같은 출처 중 SSP·VISA·I-CARD·ACR·CRTV·이민국·연장
const NUMV = (v) => {
  const s = String(v == null ? "" : v).replace(/[^0-9.\-]/g, "");
  if (!s || s === "-" || s === ".") return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};
// 인보이스 이력 = 레거시 발행분(student_info_invoice) + 신전산 발행분(app.invoice_issue target 'sidx:N')
//   레거시 행은 to_jsonb 로 읽어 칸 이름 차이에 견디게 한다(합계·커미션 칸이 없으면 fee_* 로 합계 산정).
const pickNum = (j, keys) => {
  for (const k of keys) if (j[k] != null && String(j[k]).trim() !== "" && NUMV(j[k])) return NUMV(j[k]);
  return null;
};
const unixYmd = (v) => {
  const s = String(v == null ? "" : v).trim();
  if (/^\d{9,11}$/.test(s)) return new Date((Number(s) + 8 * 3600) * 1000).toISOString().slice(0, 10); // Asia/Manila
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : "";
};
async function invoiceHistory(c, sidx) {
  const items = [];
  const lg = await c.query(
    `select no, to_jsonb(i) j from legacy.student_info_invoice i where student_info = $1 order by no`, [sidx]);
  for (const { no, j } of lg.rows) {
    let total = pickNum(j, ["fee_total", "total_fee", "fee_sum", "total", "invoice_total"]);
    if (total == null) {
      total = NUMV(j.fee_regist1) + NUMV(j.fee_class1) + NUMV(j.fee_dorm1) + NUMV(j.fee_etc1)
            - Math.abs(NUMV(j.fee_special1)) - Math.abs(NUMV(j.fee_prepay1));
    }
    const com = pickNum(j, ["fee_com", "fee_commission", "com_total", "commission", "com_fee", "com"]);
    items.push({ src: "legacy", key: `legacy:${no}`, invoice_no: String(no), date: unixYmd(j.date || j.regdate || j.reg_date),
      total, com, net: com == null ? null : total - com, by: String(j.writer || j.mb_id || j.reg_id || "") });
  }
  try {
    const nw = await c.query(
      `select seq, invoice_no, amount, issued_by, detail, issued_at from app.invoice_issue
        where target_key = $1 order by seq`, [`sidx:${sidx}`]);
    for (const r of nw.rows) {
      const d = r.detail || {};
      const total = d.total != null ? Number(d.total) : (r.amount != null ? Number(r.amount) : null);
      const com = d.com != null ? Number(d.com) : null;
      items.push({ src: "new", key: `new:${r.seq}`, invoice_no: r.invoice_no, seq: r.seq,
        date: new Date(new Date(r.issued_at).getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10),
        issued_at: r.issued_at, total, com, net: d.net != null ? Number(d.net) : (total != null && com != null ? total - com : null),
        unit: d.unit || null, et: d.et || null, rc: d.rc != null ? Number(d.rc) : null, rcTxt: d.rcTxt || "",
        resort: d.resort != null ? Number(d.resort) : null,   // 4.K4 엔칸토 ESL 리조트비 스냅샷
        by: r.issued_by || "" });
    }
  } catch (_) { /* app.invoice_issue 미적용 환경 → 레거시 이력만 */ }
  return items;
}
const VISA_RE = /\b(ssp|visa|i-?card|acr|crtv|immigration|extension)\b|비자|이민국/i;
const SKIP_RE = /course|tuition|dorm|room ?change|changing fee|change fee|수업료|기숙사/i;
const PREPAY_LBL = { 1: "SSP", 2: "SSP+VISA", 3: "SSP+VISA+Icard", 4: "VISA", 5: "VISA+Icard", 6: "Icard", 7: "ETC COMMENT" };
const PAY_ITEMS = [ // student_payment 현지납부 칸 → [라벨, 그룹]
  ["pay_ssp", "SSP", "visa"], ["pay_visa", "VISA", "visa"], ["pay_icard", "I-CARD", "visa"],
  ["pay_annual", "Annual report", "visa"], ["pay_officialexam", "Official exam", "local"],
  ["pay_ebill", "Electricity bill", "local"], ["pay_taxi", "Taxi", "local"], ["pay_gym", "Gym", "local"],
  ["pay_farm", "Farm", "local"], ["pay_terminal", "Terminal fee", "local"], ["pay_textbook", "Textbook", "local"],
  ["pay_activity1", "Activity 1", "local"], ["pay_activity2", "Activity 2", "local"],
  ["pay_activity3", "Activity 3", "local"], ["pay_activity4", "Activity 4", "local"],
  ["pay_activity5", "Activity 5", "local"], ["pay_sendingfee", "Sending fee", "local"],
  ["pay_etc", "ETC", "local"], ["pay_etc2", "ETC 2", "local"]];

// ── 환율: Wise 실시간 환율 (2026-12-06) ─────────────────────────────────────
//   환불·차액 지급 통화: 한국(kor)=KRW, 일본(jap)=JPY, 그 외 국가=USD
//   줄 통화 → 지급 통화 환율은 wise.com/rates/live (공개, 키 불필요). 10분 캐시.
const UNIT_CUR = { "$": "USD", usd: "USD", won: "KRW", krw: "KRW", yen: "JPY", jpy: "JPY", peso: "PHP", php: "PHP",
  yuan: "CNY", cny: "CNY" };   // 위안 = 학생 상세 LIVE FX(중국인 위안 → 페소)
export const payCurrency = (nation) => {
  const n = String(nation || "").toLowerCase();
  return n === "kor" ? "KRW" : n === "jap" ? "JPY" : "USD";
};
const FX_CACHE = new Map();
async function wiseRate(src, dst) {
  if (src === dst) return { value: 1, time: Date.now() };
  const k = src + dst, hit = FX_CACHE.get(k);
  if (hit && Date.now() - hit.at < 600000) return hit.r;
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 6000);
  try {
    const resp = await fetch(`https://wise.com/rates/live?source=${src}&target=${dst}`,
      { signal: ctl.signal, headers: { accept: "application/json" } });
    const j = await resp.json();
    const v = Number(j && j.value);
    if (!resp.ok || !Number.isFinite(v) || v <= 0) throw new Error(`wise ${src}->${dst} ${resp.status}`);
    const r = { value: v, time: Number(j.time) || Date.now() };
    FX_CACHE.set(k, { at: Date.now(), r });
    return r;
  } finally { clearTimeout(to); }
}
// units: ['$','peso',...] → {target, rates:{unit:rate}, time, source:'wise'}
export async function wiseFx(target, units) {
  const rates = {}; let time = 0;
  for (const u of new Set(units)) {
    const cur = UNIT_CUR[String(u).toLowerCase()];
    if (!cur) continue;
    const r = await wiseRate(cur, target);
    rates[String(u).toLowerCase()] = r.value; time = Math.max(time, r.time);
  }
  return { target, rates, time: new Date(time || Date.now()).toISOString(), source: "wise" };
}

export async function feeBase(c, sidx) {
  const DT = (col) => `case when ${col}::text ~ '^\\d{4}-\\d{2}-\\d{2}' then left(${col}::text,10) else '' end`;
  const { rows } = await c.query(
    `select s_idx, coalesce(e_name,'') e_name, coalesce(k_name,'') k_name, coalesce(uhak_id,'') uhak_id,
            upper(coalesce(s_campus,'')) campus, coalesce(course_info::text,'') course_info,
            coalesce(course_info_week::text,'') course_week, coalesce(s_period::text,'') s_period,
            coalesce(course_info_detail::text,'') course_detail, coalesce(course_cate::text,'') course_cate,
            ${DT("s_sdate")} s_sdate, ${DT("s_edate")} s_edate, ${DT("s_departure")} s_departure,
            ${DT("s_regdate")} s_regdate, ${DT("s_date")} s_date,
            lower(coalesce(now_status,'')) now_status, coalesce(pre_pay::text,'') pre_pay,
            coalesce(fee_regist1,'') fee_regist1, coalesce(fee_class1,'') fee_class1, coalesce(fee_class2,'') fee_class2,
            coalesce(fee_dorm1,'') fee_dorm1, coalesce(fee_dorm2,'') fee_dorm2,
            coalesce(fee_special1,'') fee_special1, coalesce(fee_special2,'') fee_special2,
            coalesce(fee_etc1,'') fee_etc1, coalesce(fee_etc2,'') fee_etc2,
            coalesce(fee_prepay1,'') fee_prepay1, coalesce(fee_prepay2,'') fee_prepay2,
            coalesce(fee_gac_local,'') fee_gac_local, coalesce(exchange_rate,'') exchange_rate,
            lower(coalesce(s_nation,'')) s_nation, coalesce(room_info_detail,'') room_detail
       from app.v_student_info where s_idx = $1`, [sidx]);
  const st = rows[0];
  if (!st) return null;
  let fee = st, feeSrc = "student_info";
  if (!NUMV(st.fee_class1) && !NUMV(st.fee_dorm1)) {            // 학생칸 비었으면 최신 인보이스
    const iv = await c.query(
      `select no, case when date ~ '^[0-9]{9,11}$' then to_char(to_timestamp(date::bigint) at time zone 'Asia/Manila','YYYY-MM-DD') else '' end inv_date,
              coalesce(fee_regist1,'') fee_regist1, coalesce(fee_class1,'') fee_class1, coalesce(fee_class2,'') fee_class2,
              coalesce(fee_dorm1,'') fee_dorm1, coalesce(fee_dorm2,'') fee_dorm2,
              coalesce(fee_special1,'') fee_special1, coalesce(fee_special2,'') fee_special2,
              coalesce(fee_etc1,'') fee_etc1, coalesce(fee_etc2,'') fee_etc2,
              coalesce(fee_prepay1,'') fee_prepay1, coalesce(fee_prepay2,'') fee_prepay2,
              coalesce(fee_gac_local,'') fee_gac_local
         from legacy.student_info_invoice where student_info = $1 order by no desc limit 1`, [sidx]);
    if (iv.rows[0] && (NUMV(iv.rows[0].fee_class1) || NUMV(iv.rows[0].fee_dorm1))) {
      fee = iv.rows[0]; feeSrc = `invoice#${iv.rows[0].no}`;
    }
  }
  // 학비 기준 연도 = 등록 연도 (2026-12-06 규정). 26년 등록 학생은 방변경·환불·코스변경 모두 26년 학비 기준,
  // 27년 학비표를 적용하지 않는다. 레거시는 재발행 인보이스도 등록 연도 단가를 유지하므로
  // student_info 등록 비용 = 등록 연도 학비. 인보이스 대체 시 그 발행 연도가 더 늦으면 직원 확인 경고.
  const regDate = st.s_regdate || st.s_date || "";
  const priceYear = regDate ? regDate.slice(0, 4) : (st.s_sdate || "").slice(0, 4);
  const feeWarn = [];
  if (!regDate) feeWarn.push("no_regdate");
  if (fee.inv_date && priceYear && fee.inv_date.slice(0, 4) > priceYear) feeWarn.push("invoice_after_reg_year");
  // 주통화 추정: 레거시 입학금 100($) / 100,000(원)
  const reg = NUMV(fee.fee_regist1), cls = NUMV(fee.fee_class1);
  // 국적 기준(kor=원, jap=엔, 그 외=$). 국적이 없으면 레거시 추정(입학금 100($)/100,000(원))
  const main = NAT_COL[st.s_nation] || st.s_nation ? natUnit(st.s_nation) : (reg >= 10000 || cls >= 100000 ? "won" : "$");
  const lines = [];
  const add = (key, label, group, unit, amount, src, detail) =>
    lines.push({ key, label, group, unit, registered: Math.round(amount * 100) / 100, src, detail: detail || "" });
  if (reg) add("regist", "Registration fee", "tuition", main, reg, `${feeSrc}.fee_regist1`);
  add("tuition", "Tuition", "tuition", main, cls, `${feeSrc}.fee_class1`, fee.fee_class2);
  add("dorm", "Dormitory", "tuition", main, NUMV(fee.fee_dorm1), `${feeSrc}.fee_dorm1`, fee.fee_dorm2);
  const sp = NUMV(fee.fee_special1);
  if (sp) add("discount", "Discount", "tuition", main, -Math.abs(sp), `${feeSrc}.fee_special1`, fee.fee_special2);
  const etc = NUMV(fee.fee_etc1);
  if (etc) add("etc", "ETC fee", "tuition", main, etc, `${feeSrc}.fee_etc1`, fee.fee_etc2);
  const pp = NUMV(fee.fee_prepay1);
  if (pp) add("prepay", "Pre-pay adjustment", "tuition", main, -Math.abs(pp), `${feeSrc}.fee_prepay1`, fee.fee_prepay2);
  // fee_gac_local 은 레거시 인보이스 「GAC PRE-PAY」 칸(TEXT 600 / APPLICATION 2400 / LOCAL 1470, 원화 ×1000)의
  // 기본값이다. 인보이스 출력엔 나오지 않고 실측 4,085명 중 4,083명이 GAC 코스가 아님(2026-12-06) → GAC 코스만 반영.
  const isGac = /\bGAC\b/i.test(String(fee.fee_class2 || ""));
  if (isGac && NUMV(fee.fee_gac_local))
    add("local", "GAC local costs", "local", main, NUMV(fee.fee_gac_local), `${feeSrc}.fee_gac_local (GAC)`);

  // 지난 변경환불 접수의 ETC 항목(센터 수납 현지비용·비자비용, 페소). 신전산 환불건(결과값)·취소건은 제외.
  const hist = await c.query(
    `select sc.change_idx, left(coalesce(sc.apply_date,''),10) apply_date, coalesce(sc.info_etc_title,'') t,
            coalesce(sc.info_etc_price,'') p, lower(coalesce(sc.info_result,'')) result,
            coalesce(sc.change_gap_price,'') gap, coalesce(sc.info_refund_amount,'') refund,
            coalesce(sc.info_course_new_detail,'') new_course, coalesce(f.kind,'') kind
       from app.v_student_change sc left join app.student_change_fees f on f.change_idx = sc.change_idx
      where sc.s_idx = $1 order by sc.change_idx`, [sidx]);
  for (const h of hist.rows) {
    if (h.result === "cancel" || h.kind === "refund") continue;
    const ts = h.t.split(/\r?\n/), ps = h.p.split(/\r?\n/);
    ts.forEach((t, i) => {
      const label = t.trim(), amt = NUMV(ps[i]);
      if (!label || !amt || SKIP_RE.test(label)) return;
      add(`hist${h.change_idx}_${i}`, label, VISA_RE.test(label) ? "visa" : "local", "peso", amt,
        `student_change#${h.change_idx} (${h.apply_date})`);
    });
  }
  // student_payment 현지납부(레거시 센터 입력, 페소) — 숫자값만
  const pay = await c.query(
    `select * from legacy.student_payment where student_idx = $1 order by student_payment_ctr desc limit 1`, [sidx]);
  const pr = pay.rows[0];
  if (pr) {
    for (const [col, label, group] of PAY_ITEMS) {
      const v = String(pr[col] == null ? "" : pr[col]).trim();
      if (!/^-?[\d,.]+$/.test(v) || !NUMV(v)) continue;
      add(`pay_${col}`, label, group, "peso", NUMV(v), `student_payment.${col}`);
    }
  }
  if (!lines.some((l) => l.group === "visa"))   // 비자 기록이 없어도 칸은 보여준다(직원 입력용)
    add("visa", "Visa / SSP / I-card", "visa", "peso", 0, "(no record)");

  // 학비표(app.tuition_price) — 2026-12-17 규정:
  //   환불 = 등록 연도 학비(기존 등록 금액 그대로), 코스(·방)변경 = 입교(시작) 연도 학비표의 금액 차이.
  //   예) 2020 등록·2027 입교 → 환불은 2020 학비, 코스변경 차액은 2027 학비표 (새 코스 − 기존 코스) 주당 단가.
  // room_info_detail = 구간별 정원("2,3," = 2인실 → 3인실), room_info_week = 구간별 주수. 현재 방 = 마지막 구간
  const occs = String(st.room_detail || "").split(",").map((x) => Number(x)).filter((x) => x > 0);
  const occ = occs.length ? occs[occs.length - 1] : null;
  const buildList = async (yr) => {
    let prices = [];
    if (/^\d{4}$/.test(yr)) {
      try { prices = await priceList(c, Number(yr)); } catch (_) { prices = []; }
    }
    const curCourse = prices.find((r) => r.kind === "course" && r.item_key === String(st.course_info));
    const curDorm = occ ? prices.find((r) => r.kind === "dorm" && r.item_key === String(occ)) : null;
    return {
      year: yr, available: prices.length > 0, unit: natUnit(st.s_nation), nation: st.s_nation,
      occupancy: occ, room_segments: occs, course_key: String(st.course_info || ""),
      current: { course: priceOf(curCourse, st.s_nation), dorm: priceOf(curDorm, st.s_nation) },
      course: prices.filter((r) => r.kind === "course").map((r) => ({ key: r.item_key, label: r.label, campus: r.campus,
        active: r.active, weekly: priceOf(r, st.s_nation) })),
      dorm: prices.filter((r) => r.kind === "dorm").map((r) => ({ key: r.item_key, label: r.label, weekly: priceOf(r, st.s_nation) })),
    };
  };
  // 4.K3 인보이스 계좌: 유학원 회원 설정 계좌(cms.g4_member mb_4=은행명·mb_5=계좌 + app.member_edits 오버레이)
  let agency_bank = null;
  if (st.uhak_id) {
    try {
      const ab = await c.query(
        `select coalesce(nullif(med.patch->>'mb_4',''), m.mb_4, '') bank,
                coalesce(nullif(med.patch->>'mb_5',''), m.mb_5, '') account
           from cms.g4_member m left join app.member_edits med on lower(med.mb_id) = lower(m.mb_id)
          where lower(m.mb_id) = lower($1) limit 1`, [st.uhak_id]);
      const a = ab.rows[0];
      if (a && String(a.bank).trim() && String(a.account).trim())
        agency_bank = { bank: String(a.bank).trim(), account: String(a.account).trim() };
    } catch (_) { agency_bank = null; }
  }
  const price_list = await buildList(priceYear);
  const entryYear = (st.s_sdate || "").slice(0, 4) || priceYear;
  const entry_list = entryYear === priceYear ? price_list : await buildList(entryYear);
  return {
    ok: true,
    price_list, entry_year: entryYear, entry_list,
    student: {
      s_idx: st.s_idx, e_name: st.e_name, k_name: st.k_name, uhak_id: st.uhak_id, campus: st.campus,
      course_info: st.course_info, course_week: st.course_week, s_period: st.s_period,
      course_detail: st.course_detail, course_cate: st.course_cate,
      s_sdate: st.s_sdate, s_edate: st.s_edate, s_departure: st.s_departure, now_status: st.now_status,
      pre_pay: st.pre_pay, pre_pay_label: PREPAY_LBL[st.pre_pay] || "", exchange_rate: st.exchange_rate,
      s_nation: st.s_nation, pay_currency: payCurrency(st.s_nation), s_regdate: regDate,
    },
    price_year: priceYear, price_basis: { year: priceYear, reg_date: regDate, inv_date: fee.inv_date || "", warn: feeWarn },
    main_unit: main, fee_src: feeSrc, lines, agency_bank,
    history: hist.rows.map((h) => ({ change_idx: h.change_idx, apply_date: h.apply_date, result: h.result,
      gap: h.gap, refund: h.refund, new_course: h.new_course, kind: h.kind })),
  };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  const session = verifySession(readCookie(req, COOKIE));
  if (!session) {
    res.statusCode = 401;
    return res.end(JSON.stringify({ ok: false, error: "no_session",
      message: "로그인 세션이 없습니다. 다시 로그인하세요." }));
  }
  // 역할 제한(app.member_role): 'ops_schedule' 계정은 Weekly Report·Pick-up·Setup(/ops/) 조회만 허용.
  if (session && session.role === "ops_schedule") {
    res.statusCode = 403; res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(JSON.stringify({ ok: false, error: "forbidden_role",
      message: "이 계정은 Weekly Report · Pick-up · Setup 화면만 사용할 수 있습니다." }));
  }
  const actor = S(session.mb_id, 40) || "admin";
  // 유효권한 = max(세션 레벨, app.member_level_override) — 레거시 g4_member 무변경(data.js 와 동일 규칙)
  let level = Number(session.mb_level || 0);
  try {
    const c = await getClient();
    const { rows } = await c.query(`select app.member_level_of($1) lv`, [actor]);
    level = Math.max(level, Number((rows[0] && rows[0].lv) || 0));
  } catch (_) { /* 오버라이드 테이블 없음 → 세션 레벨 그대로 */ }

  try {
    // ── 조회: 분할납부 내역 ────────────────────────────────────────────────
    if (req.method === "GET") {
      const url = new URL(req.url, "http://x");
      const gop = url.searchParams.get("op");
      // 변경·환불 신청서: 기존 등록 비용 기준선 / 저장된 계산 스냅샷 (직원 전용)
      if (gop === "feebase" || gop === "chgfees") {
        if (level < WRITE_MIN_LEVEL) {
          res.statusCode = 403;
          return res.end(JSON.stringify({ ok: false, error: "forbidden",
            message: `조회 권한이 없습니다(Lv${level} < Lv${WRITE_MIN_LEVEL}).` }));
        }
        const id = Number(url.searchParams.get(gop === "feebase" ? "sidx" : "idx"));
        if (!Number.isFinite(id) || id <= 0) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ ok: false, error: "bad_id" }));
        }
        const c = await getClient();
        if (gop === "chgfees") {
          const { rows } = await c.query(
            `select change_idx, s_idx, kind, main_unit, lines, totals, calc, created_by, created_at
               from app.student_change_fees where change_idx = $1`, [id]);
          return res.end(JSON.stringify({ ok: true, fees: rows[0] || null }));
        }
        const r = await feeBase(c, id);
        if (!r) { res.statusCode = 404; return res.end(JSON.stringify({ ok: false, error: "not_found" })); }
        return res.end(JSON.stringify(r));
      }
      // 신규 등록 폼 보조: GET /api/edit?op=stuform[&uhak=ID] → 그룹 목록 + 그 유학원의 최근 입금계좌
      if (gop === "stuform") {
        if (level < WRITE_MIN_LEVEL) {
          res.statusCode = 403;
          return res.end(JSON.stringify({ ok: false, error: "forbidden" }));
        }
        const c = await getClient();
        const out = { ok: true, groups: [], bank: null, banks: [] };
        const g = await c.query(`select g_id, group_name, group_country from legacy.student_group_info
                                  where coalesce(group_status,'') <> 'deleted' order by group_name, g_id`);
        out.groups = g.rows;
        const bk = await c.query(`select bank_name, bank_account, count(*) n from app.v_student_info
                                   where coalesce(bank_name,'') <> '' and s_idx < 900000000
                                     and s_idx > (select max(s_idx) - 5000 from app.v_student_info where s_idx < 900000000)
                                   group by 1,2 having count(*) >= 2 order by 3 desc limit 12`);   // 최근 학생 5천 명 기준(옛 계좌 제외)
        out.banks = bk.rows.map((r) => ({ name: r.bank_name, account: r.bank_account }));
        const uhak = S(url.searchParams.get("uhak"), 60).trim();
        if (uhak) {
          const r = await c.query(`select bank_name, bank_account from app.v_student_info
                                    where lower(coalesce(uhak_id,'')) = lower($1) and coalesce(bank_name,'') <> ''
                                    order by s_idx desc limit 1`, [uhak]);
          if (r.rows[0]) out.bank = { name: r.rows[0].bank_name, account: r.rows[0].bank_account };
        }
        return res.end(JSON.stringify(out));
      }
      // ── 4.3 현지납부비 납부 입력 보조(2026-12-23) — 직원(Lv8+) 전용 조회 ─────────
      //   GET op=lfroster&q=TANG          → 명단(app.v_student_info) 검색(이름·ID, 최대 30)
      //   GET op=lfroster&ids=1,2&names=A|B → CSV 대조: ID 행 + 이름 정규화 일치 후보(app.lf_norm_name)
      //   GET op=lfpays[&sidx=N]          → 납부 기록(최근 300 / 학생별)
      if (gop === "lfroster" || gop === "lfpays") {
        if (level < WRITE_MIN_LEVEL) {
          res.statusCode = 403;
          return res.end(JSON.stringify({ ok: false, error: "forbidden",
            message: `조회 권한이 없습니다(Lv${level} < Lv${WRITE_MIN_LEVEL}).` }));
        }
        const c = await getClient();
        if (gop === "lfpays") {
          const sidx = Number(url.searchParams.get("sidx") || 0);
          const { rows } = await c.query(
            `select id, s_idx sid, student_name name, amount::float8 amount, currency, to_char(paid_at,'YYYY-MM-DD') paid_at,
                    items, coalesce(memo,'') memo, coalesce(created_by,'') created_by,
                    to_char(created_at at time zone 'Asia/Manila','YYYY-MM-DD HH24:MI') created_at,
                    voided, coalesce(voided_by,'') voided_by, coalesce(void_reason,'') void_reason, source
               from app.local_fee_payments
              where ($1::int = 0 or s_idx = $1::int)
              order by id desc limit 300`, [Number.isInteger(sidx) && sidx > 0 ? sidx : 0]);
          return res.end(JSON.stringify({ ok: true, rows }));
        }
        const SEL = `select s_idx sid, coalesce(e_name,'') e_name, coalesce(k_name,'') k_name, coalesce(uhak_id,'') agency,
                            upper(coalesce(nullif(r_campus,''), nullif(s_campus,''), '')) campus,
                            left(coalesce(s_sdate::text,''),10) sdate, left(coalesce(s_edate::text,''),10) edate,
                            lower(coalesce(now_status,'')) status, upper(coalesce(s_nation,'')) nat
                       from app.v_student_info`;
        const qs = S(url.searchParams.get("q"), 60).trim();
        if (qs) {
          const isId = /^\d{1,9}$/.test(qs);
          const { rows } = await c.query(
            `${SEL} where (s_idx = $1::int or
                     coalesce(e_name,'') ilike '%' || $2 || '%' or coalesce(k_name,'') ilike '%' || $2 || '%')
              order by s_idx desc limit 30`, [isId ? Number(qs) : 0, qs.replace(/[%_\\]/g, "")]);
          return res.end(JSON.stringify({ ok: true, rows }));
        }
        const ids = String(url.searchParams.get("ids") || "").split(",").map((x) => Number(x.trim()))
          .filter((x) => Number.isInteger(x) && x > 0).slice(0, 500);
        const names = String(url.searchParams.get("names") || "").split("|").map((x) => x.trim()).filter(Boolean).slice(0, 500);
        const out = { ok: true, byId: [], byName: [], keys: {} };
        // 이름 정규화 키(서버 RPC 와 같은 함수) — 화면은 이 키로 ID 행 이름·후보를 비교한다
        const allNames = names.slice();
        if (ids.length) {
          out.byId = (await c.query(`${SEL} where s_idx = any($1::int[])`, [ids])).rows;
          for (const r of out.byId) allNames.push(r.e_name, r.k_name);
        }
        if (allNames.length) {
          const k = await c.query(`select x, app.lf_norm_name(x) k from unnest($1::text[]) x`, [allNames.slice(0, 1600)]);
          for (const r of k.rows) out.keys[r.x] = r.k;
        }
        // 전체 명단에 정규화 함수를 돌리면 느리다(8초+) → 이름의 가장 긴 토큰으로 ILIKE 선별 후 정규화 비교
        const pats = [...new Set(names.map((x) => {
          const t = String(x).replace(/\([^)]*\)/g, " ").split(/[^0-9A-Za-z\u3131-\u318E\uAC00-\uD7A3\u3040-\u30FF\u4E00-\u9FFF]+/)
            .filter(Boolean).sort((a, b) => b.length - a.length)[0];
          return t ? "%" + t + "%" : null;
        }).filter(Boolean))];
        if (names.length && pats.length) out.byName = (await c.query(
          `with n as (select distinct app.lf_norm_name(x) k from unnest($1::text[]) x),
                s as (select s_idx, app.lf_norm_name(e_name) ne, app.lf_norm_name(k_name) nk
                        from app.v_student_info
                       where (coalesce(e_name,'') ilike any($2::text[]) or coalesce(k_name,'') ilike any($2::text[])))
           select v.*, n.k from n join s on n.k <> '' and (s.ne = n.k or s.nk = n.k)
             join (${SEL}) v on v.sid = s.s_idx
            order by v.sid desc limit 2000`, [names, pats])).rows;
        return res.end(JSON.stringify(out));
      }
      // 연도별 학비표: GET /api/edit?op=prices&year=2026 (직원 전용)
      if (gop === "prices") {
        if (level < WRITE_MIN_LEVEL) {
          res.statusCode = 403;
          return res.end(JSON.stringify({ ok: false, error: "forbidden",
            message: `조회 권한이 없습니다(Lv${level} < Lv${WRITE_MIN_LEVEL}).` }));
        }
        const c = await getClient();
        const ys = await c.query(`select year, count(*)::int n, max(updated_at) updated_at from app.tuition_price group by year order by year`);
        const year = Number(url.searchParams.get("year")) || (ys.rows.length ? ys.rows[ys.rows.length - 1].year : new Date().getFullYear());
        return res.end(JSON.stringify({ ok: true, year, years: ys.rows, rows: await priceList(c, year),
          can_edit: level >= PRICE_MIN_LEVEL, locked_before: manilaYear(), can_unlock: level >= 10 }));
      }
      // Wise 실시간 환율: GET /api/edit?op=fxrate&target=KRW&units=$,peso
      if (gop === "fxrate") {
        const target = String(url.searchParams.get("target") || "").toUpperCase();
        if (!["KRW", "JPY", "USD", "PHP"].includes(target)) {   // PHP = 학생 상세 LIVE FX(→ 페소)
          res.statusCode = 400;
          return res.end(JSON.stringify({ ok: false, error: "bad_target" }));
        }
        const units = String(url.searchParams.get("units") || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 6);
        try { return res.end(JSON.stringify({ ok: true, ...(await wiseFx(target, units)) })); }
        catch (e) {
          res.statusCode = 502;
          return res.end(JSON.stringify({ ok: false, error: "fx_unavailable", message: `Wise 환율 조회 실패: ${e.message}` }));
        }
      }
      // 인보이스 발행 이력: GET /api/edit?op=invoices&sidx=123
      //   레거시 legacy.student_info_invoice(구전산 발행분) + app.invoice_issue(신전산 발행분)를
      //   발행순으로 합쳐 1th·2th·3th … 로 누적 표시한다(직원 전용).
      if (gop === "invoices") {
        if (level < WRITE_MIN_LEVEL) {
          res.statusCode = 403;
          return res.end(JSON.stringify({ ok: false, error: "forbidden",
            message: `조회 권한이 없습니다(Lv${level} < Lv${WRITE_MIN_LEVEL}).` }));
        }
        const sidx = Number(url.searchParams.get("sidx"));
        if (!Number.isInteger(sidx) || sidx <= 0) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ ok: false, error: "bad_sidx" }));
        }
        return res.end(JSON.stringify({ ok: true, sidx, items: await invoiceHistory(await getClient(), sidx) }));
      }
      // 코스 관리: GET /api/edit?op=courses_admin&year=2026 (직원 전용, 수정은 Lv9+)
      //   app.v_course_info(과거+덮어쓰기+신규) + app.course_centers(센터 코드 배열) + 해당 연도 app.tuition_price(kind='course')
      if (gop === "courses_admin") {
        if (level < WRITE_MIN_LEVEL) {
          res.statusCode = 403;
          return res.end(JSON.stringify({ ok: false, error: "forbidden",
            message: `조회 권한이 없습니다(Lv${level} < Lv${WRITE_MIN_LEVEL}).` }));
        }
        const c = await getClient();
        const ys = (await c.query(
          `select distinct year from app.tuition_price where kind = 'course' order by year`)).rows.map((r) => Number(r.year));
        const qy = optInt(url.searchParams.get("year"), 2000, 2100);
        const year = Number.isInteger(qy) ? qy : (ys.length ? ys[ys.length - 1] : new Date().getFullYear());
        const cr = await c.query(
          `select v.i_idx idx, btrim(coalesce(v.i_name,'')) ko, btrim(coalesce(v.i_name_en,'')) en,
                  coalesce(v.c_order,9999) "order", upper(coalesce(v.i_state,'')) state, coalesce(v.i_info,'') info,
                  upper(coalesce(v.s_campus,'')) campus, coalesce(cx.centers,'{}'::text[]) centers,
                  (v.i_idx >= ${NEW_BAND}) is_new, tp.item_key is not null has_price, tp.active price_active,
                  ${PRICE_COLS.map((k) => "tp." + k).join(", ")}
             from app.v_course_info v
             left join (select i_idx, array_agg(center_code order by center_code) centers
                          from app.course_centers group by i_idx) cx on cx.i_idx = v.i_idx
             left join app.tuition_price tp on tp.year = $1 and tp.kind = 'course' and tp.item_key = v.i_idx::text
            order by coalesce(v.c_order,9999), v.i_idx`, [year]);
        const courses = cr.rows.map((r) => {
          const price = r.has_price ? {} : null;
          if (price) for (const k of PRICE_COLS) price[k] = r[k] == null ? null : Number(r[k]);
          return { idx: Number(r.idx), ko: r.ko, en: r.en, order: Number(r.order), state: r.state, info: r.info,
            campus: r.campus, centers: (r.centers || []).map(String), is_new: r.is_new === true,
            price, price_active: r.has_price ? r.price_active !== false : null };
        });
        const ce = await c.query(`select code, name, sort_order, active from app.centers order by sort_order, code`);
        return res.end(JSON.stringify({ ok: true, year, years: ys.includes(year) ? ys : [...ys, year].sort((a, b) => a - b),
          courses, centers: ce.rows, can_edit: level >= PRICE_MIN_LEVEL }));
      }
      // 센터 목록: GET /api/edit?op=centers (직원 전용, 비활성 포함 sort_order 순)
      // 방 관리: GET /api/edit?op=rooms_admin → 센터 + 구역(v_room_category 전체 + 활성 방 수)
      if (gop === "centers" || gop === "rooms_admin") {
        if (level < WRITE_MIN_LEVEL) {
          res.statusCode = 403;
          return res.end(JSON.stringify({ ok: false, error: "forbidden",
            message: `조회 권한이 없습니다(Lv${level} < Lv${WRITE_MIN_LEVEL}).` }));
        }
        const c = await getClient();
        const ce = await c.query(`select code, name, sort_order, active from app.centers order by sort_order, code`);
        const out = { ok: true, centers: ce.rows, can_edit: level >= PRICE_MIN_LEVEL };
        if (gop === "rooms_admin") {
          const sc = await c.query(
            `select g.g_idx, g.g_name, g.g_display, g.g_order, g.g_type, g.bldg_type, g.bldg_type2,
                    coalesce(n.cnt, 0)::int room_count, (g.g_idx >= ${NEW_BAND}) is_new
               from app.v_room_category g
               left join (select g_idx, count(*) cnt from app.v_room_info where i_state = 'Y' group by g_idx) n
                 on n.g_idx = g.g_idx
              order by coalesce(g.g_order, 9999), g.g_idx`);
          out.sections = sc.rows;
        }
        return res.end(JSON.stringify(out));
      }
      // 학생 상세 보조: GET /api/edit?op=stuextra&sidx=123 → 여권번호(오버레이 우선) + 서류 링크(3.5·3.K2)
      if (gop === "stuextra") {
        if (level < WRITE_MIN_LEVEL) {
          res.statusCode = 403;
          return res.end(JSON.stringify({ ok: false, error: "forbidden" }));
        }
        const sidx = Number(url.searchParams.get("sidx"));
        if (!Number.isInteger(sidx) || sidx <= 0) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ ok: false, error: "bad_sidx" }));
        }
        const c = await getClient();
        const out = { ok: true, sidx, passport: "", passport_src: "", docs: [] };
        const ov = await c.query(`select passport, updated_by, updated_at from app.student_passport where s_idx = $1`, [sidx]);
        if (ov.rows[0]) { out.passport = ov.rows[0].passport; out.passport_src = "app"; out.passport_by = ov.rows[0].updated_by; out.passport_at = ov.rows[0].updated_at; }
        else {
          // 레거시 단일 칸 s_jumin: 'YYYY-MM-DD / 여권' 이면 뒤쪽, 여권 모양(영문+숫자 6~9자)이면 그대로. 주민번호 등은 내보내지 않는다.
          const j = await c.query(`select coalesce(s_jumin,'') j from app.v_student_info where s_idx = $1`, [sidx]);
          const v = String((j.rows[0] && j.rows[0].j) || "").trim();
          const m = /^\d{4}-\d\d-\d\d\s*\/\s*(.+)$/.exec(v);
          const cand = (m ? m[1] : v).trim().toUpperCase();
          if (/^[A-Z0-9]{6,9}$/.test(cand) && /[A-Z]/.test(cand) && /\d/.test(cand)) { out.passport = cand; out.passport_src = "legacy"; }
        }
        const d = await c.query(`select id, kind, url, created_by, created_at from app.student_docs
                                  where s_idx = $1 order by created_at desc limit 20`, [sidx]);
        out.docs = d.rows;
        return res.end(JSON.stringify(out));
      }
      // 커미션 규칙(공유): GET /api/edit?op=commrules — 직원 Lv7+ (유학원 Lv1~5 불가)
      if (gop === "commrules") {
        if (level < COMMRULES_READ_LEVEL) {
          res.statusCode = 403;
          return res.end(JSON.stringify({ ok: false, error: "forbidden",
            message: `조회 권한이 없습니다(Lv${level} < Lv${COMMRULES_READ_LEVEL}).` }));
        }
        const c = await getClient();
        const { rows } = await c.query(
          `select rules, version, updated_by, updated_at from app.commission_rules where id = 1`);
        const row = rows[0] || null;
        return res.end(JSON.stringify({ ok: true, rules: row ? row.rules : null, version: row ? row.version : 0,
          updated_by: row ? row.updated_by : "", updated_at: row ? row.updated_at : null,
          can_edit: level >= COMMRULES_EDIT_LEVEL }));
      }
      if (gop !== "splits") {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_op" }));
      }
      const sidx = Number(url.searchParams.get("sidx"));
      if (!Number.isFinite(sidx)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_sidx" }));
      }
      const r = await rpc("select app.center_pay_split_list($1::bigint) as r", [sidx]);
      return res.end(JSON.stringify({ ok: true, sidx, splits: r }));
    }

    if (req.method !== "POST") {
      res.statusCode = 405;
      res.setHeader("Allow", "GET, POST");
      return res.end(JSON.stringify({ ok: false, error: "method_not_allowed" }));
    }
    // 유학원 계정(Lv1~5)은 등록신청 서류 링크(op:'student_docs', 학생번호 없음)만 저장 가능 — 3.5 (12-23)
    let body = null;
    if (level < WRITE_MIN_LEVEL) {
      if (level >= 1 && level <= 5) body = await readBody(req);
      const agencyDocs = body && body.op === "student_docs" && (body.sidx == null || body.sidx === "");
      if (!agencyDocs) {
        res.statusCode = 403;
        return res.end(JSON.stringify({ ok: false, error: "forbidden",
          message: `저장 권한이 없습니다(Lv${level} < Lv${WRITE_MIN_LEVEL}).` }));
      }
    }

    if (!body) body = await readBody(req);
    if (!body) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ ok: false, error: "bad_json" }));
    }
    // 삭제성 요청은 로그인 비밀번호 재확인 토큰이 있어야 한다(정책 2026-08-03).
    if (isDeleteOp(body) && !verifyConfirm(body.confirm, session.mb_id, "delete")) {
      res.statusCode = 403;
      return res.end(JSON.stringify({ ok: false, error: "need_password",
        message: "삭제하려면 로그인 비밀번호를 다시 입력해야 합니다." }));
    }
    // 리뷰(12-23): 유학원 계정 멱등키는 서버에서 계정별 네임스페이스 → 다른 작업의 저장 결과를 재생(replay)받지 못하게
    let idem = level < WRITE_MIN_LEVEL && body.idem ? S("ag:" + session.mb_id + ":" + S(body.idem, 100), 160) : S(body.idem, 120);
    // 룸 가격 미리보기(dry)는 저장이 없으므로 멱등키 생략 허용 — 서버 임시 키(RPC 는 dry 에서 키를 쓰지 않음)
    if (!idem && body.op === "room_price_apply" && body.dry === true) idem = "dry:" + Date.now();
    if (!idem) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ ok: false, error: "no_idem",
        message: "멱등키(idem)가 필요합니다 — 중복 저장 방지용." }));
    }

    // ── 3.5 학생 서류 링크(건강상태·공인성적표 = 구글 드라이브 공유 링크) ─────────
    //   sidx 있음 = 직원(Lv8+) 학생 서류 · sidx 없음 = 유학원 등록신청(ref = 유학원·이름·출발일)
    if (body.op === "student_docs") {
      const hasSidx = !(body.sidx == null || body.sidx === "");
      const sidx = hasSidx ? Number(body.sidx) : null;
      if (hasSidx && (!Number.isInteger(sidx) || sidx <= 0)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_sidx" }));
      }
      const docs = (Array.isArray(body.docs) ? body.docs : []).slice(0, 4)
        .map((d) => ({ kind: S(d && d.kind, 10).toLowerCase(), url: S(d && d.url, 600).trim() }))
        .filter((d) => d.url);
      if (!docs.length) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "empty", message: "저장할 링크가 없습니다." }));
      }
      for (const d of docs) {
        if (!["health", "score"].includes(d.kind) || !DRIVE_RE.test(d.url)) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ ok: false, error: "bad_url", kind: d.kind,
            message: "Google Drive share links only (drive.google.com / docs.google.com)." }));
        }
      }
      // 유학원 계정이 남기는 ref 에는 본인 계정을 앞에 붙인다(다른 유학원 사칭 방지)
      const ref = hasSidx ? null : `${level < WRITE_MIN_LEVEL ? "agency:" + actor + " · " : ""}${S(body.ref, 200)}`;
      const r = await rpc("select app.student_docs_add($1,$2::bigint,$3::jsonb,$4,$5) as r",
        [idem, sidx, JSON.stringify(docs), ref, actor]);
      if (r && r.ok === false) res.statusCode = 400;
      return res.end(JSON.stringify(r));
    }

    // ── 3.K2 여권번호 수정(오버레이 app.student_passport — legacy s_jumin 불변) ─────
    if (body.op === "student_passport") {
      const sidx = Number(body.sidx);
      if (!Number.isInteger(sidx) || sidx <= 0) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_sidx", message: "학생 번호(s_idx)가 없습니다." }));
      }
      const pp = S(body.passport, 20).trim().toUpperCase();
      if (pp && !/^[A-Z0-9]{6,9}$/.test(pp)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_passport", message: "Passport number: 6–9 letters/digits." }));
      }
      const r = await rpc("select app.student_passport_set($1,$2::bigint,$3,$4) as r", [idem, sidx, pp, actor]);
      if (r && r.ok === false) res.statusCode = 400;
      return res.end(JSON.stringify(r));
    }

    // ── Q-8: 변경환불 접수 수정(DUE·RESULT·완료일) ─────────────────────────
    if (body.op === "chgref") {
      const idx = Number(body.idx);
      if (!Number.isFinite(idx)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_idx" }));
      }
      const patch = pickPatch(body.patch, CHGREF_COLS);
      if (!Object.keys(patch).length) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "empty_patch",
          message: "저장할 값이 없습니다(허용: DUE·PROCESS·RESULT·COMPLETE)." }));
      }
      if (patch.info_due_date != null && patch.info_due_date !== "" && !isYmd(patch.info_due_date)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_date",
          message: "약속기한 형식은 YYYY-MM-DD 입니다." }));
      }
      if (patch.info_result != null && !RESULTS.has(patch.info_result)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_result" }));
      }
      const r = await rpc(
        "select app.student_change_set($1,$2::bigint,$3::jsonb,$4,$5) as r",
        [idem, idx, JSON.stringify(patch), actor, body.force === true]);
      if (r && r.ok === false && r.error !== "need_confirm") res.statusCode = 400;
      return res.end(JSON.stringify(r));
    }

    // ── 학생 인보이스 회차 발행(NEW INVOICE PUBLISH) — 발행할 때마다 1회차씩 누적 ──
    //   같은 idem 재요청은 최초 결과 재생(회차 증가 없음). 금액 스냅샷은 detail 에 보관.
    if (body.op === "invoice") {
      const sidx = Number(body.sidx);
      if (!Number.isInteger(sidx) || sidx <= 0) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_sidx" }));
      }
      const d = body.detail && typeof body.detail === "object" ? body.detail : {};
      const fin = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : null);
      const detail = { total: fin(d.total), com: fin(d.com), net: fin(d.net),
        unit: S(d.unit || "$", 8), name: S(d.name, 120), src: "student_modify",
        // 입학금 커미션(커미션 com 에 포함된 금액) — 있으면 유학원 합계 = 총액 − 커미션
        rc: fin(d.rc), rcTxt: S(d.rcTxt, 80) };
      // 4.K4 엔칸토 ESL 리조트비(별도 행) — 지난 회차 재출력 시 발행 당시 금액 재현
      if (fin(d.resort) > 0) detail.resort = fin(d.resort);
      // 4.K1 커미션 방식(발행 시 선택) — pct(정율%) | amt4w(4주 기준 금액 × 주수/4)
      if (d.cm && typeof d.cm === "object" && ["pct", "amt4w"].includes(d.cm.mode)) {
        detail.cm = { mode: d.cm.mode, pct: fin(d.cm.pct), amt4w: d.cm.mode === "amt4w" ? fin(d.cm.amt4w) : null, wk: fin(d.cm.wk) };
      }
      // 외부호텔 HOTEL STAY(ETC FEE 2) 스냅샷 — 지난 회차 재출력 시 발행 당시 내역 재현
      if (d.et && typeof d.et === "object" && ["w", "wo"].includes(d.et.mode)) {
        const e = d.et;
        detail.et = { mode: e.mode, cu: S(e.cu || detail.unit, 8), hotel: S(e.hotel, 30),
          perWk: fin(e.perWk), wk: fin(e.wk), amt: fin(e.amt), com: fin(e.com), pct: fin(e.pct) };
      }
      const r = await rpc("select app.invoice_publish_next($1,$2,$3,$4::numeric,$5::jsonb) as r",
        [`sidx:${sidx}`, idem, actor, detail.total, JSON.stringify(detail)]);
      if (r && r.ok === false) res.statusCode = r.error === "conflict" ? 409 : 400;
      return res.end(JSON.stringify(r));
    }

    // ── Q-9: 센터수납(합계 + 달러/페소 분할내역) ───────────────────────────
    if (body.op === "centerpay") {
      const sidx = Number(body.sidx);
      if (!Number.isFinite(sidx)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_sidx" }));
      }
      const patch = pickPatch(body.patch, CPAY_COLS);
      const splits = normSplits(body.splits);
      if (!Object.keys(patch).length && splits == null) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "empty_patch",
          message: "저장할 값이 없습니다." }));
      }
      for (const k of ["exchange_date", "center_pay_date"]) {
        if (patch[k] && !isYmd(patch[k])) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ ok: false, error: "bad_date",
            message: `${k} 형식은 YYYY-MM-DD 입니다.` }));
        }
      }
      if (patch.center_pay_unit && !UNITS.has(String(patch.center_pay_unit).toLowerCase())) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_unit" }));
      }
      const r = await rpc(
        "select app.center_pay_set($1,$2::bigint,$3::jsonb,$4::jsonb,$5) as r",
        [idem, sidx, JSON.stringify(patch), splits == null ? null : JSON.stringify(splits), actor]);
      if (r && r.ok === false) res.statusCode = 400;
      return res.end(JSON.stringify(r));
    }

    // ── 회원정보 수정(레거시 member_form.php) ─────────────────────────────
    // 레거시 원본 cms.g4_member 는 건드리지 않는다 — app.member_edits 오버레이 + change_log.
    // 권한(mb_level)만은 기존 app.member_level_override 로 흘러간다(RPC 내부 분기).
    if (body.op === "member") {
      const id = S(body.id, 40);
      if (!id) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_id", message: "회원아이디가 필요합니다." }));
      }
      const patch = pickPatch(body.patch, MEMBER_COLS, 4000);
      if (!Object.keys(patch).length) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "empty_patch", message: "저장할 값이 없습니다." }));
      }
      for (const k of ["mb_leave_date", "mb_intercept_date"]) {
        if (patch[k] && !isYmd(patch[k])) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ ok: false, error: "bad_date",
            message: `${k} 형식은 YYYY-MM-DD 입니다.` }));
        }
      }
      if (patch.mb_level && !/^([1-9]|10)$/.test(patch.mb_level)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_level", message: "권한은 1~10 입니다." }));
      }
      const r = await rpc("select app.member_edit_set($1,$2,$3::jsonb,$4) as r",
        [idem, id, JSON.stringify(patch), actor]);
      if (r && r.ok === false) res.statusCode = 400;
      return res.end(JSON.stringify(r));
    }

    // ── 5.5 수강등록관리 일괄 상태 변경: 선택한 학생들 → cancel / paycancel (Lv8+) ──────
    //   app.student_status_bulk_set → app.v_student_info UPDATE 라우팅(INSTEAD OF). 과거 학생(legacy.*)은
    //   테스트 모드 잠금이라 행별 'locked' 로 돌아온다. 멱등키·app.change_log·app.write_audit 기록.
    if (body.op === "student_status_bulk") {
      const status = String(body.status || "").toLowerCase();
      if (!["cancel", "paycancel"].includes(status)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_status",
          message: "일괄 변경은 cancel / paycancel 만 가능합니다." }));
      }
      const sidxs = Array.isArray(body.sidxs)
        ? [...new Set(body.sidxs.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];
      if (!sidxs.length || sidxs.length > 200) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_request",
          message: "학생을 1~200명 선택하세요." }));
      }
      const r = await rpc("select app.student_status_bulk_set($1,$2::bigint[],$3,$4) as r",
        [idem, sidxs, status, actor]);
      if (r && r.ok === false) res.statusCode = 400;
      return res.end(JSON.stringify(r));
    }

    // ── 학생 정보 수정: PERIOD(시작·종료·주 수) 저장 ─────────────────────────────
    //   legacy.student_info(Supabase 사본)만 수정 + app.change_log 기록. 구전산 MySQL 불변.
    if (body.op === "student_period") {
      const sidx = Number(body.sidx), weeks = Number(body.weeks);
      if (!Number.isInteger(sidx) || sidx <= 0) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_sidx", message: "학생 번호(s_idx)가 없습니다." }));
      }
      if (!isYmd(body.sdate) || !isYmd(body.edate)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_date", message: "시작일·종료일 형식은 YYYY-MM-DD 입니다." }));
      }
      if (!Number.isInteger(weeks) || weeks < 1 || weeks > 52) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_weeks", message: "주 수는 1~52 입니다." }));
      }
      const r = await rpc("select app.student_period_set($1,$2::bigint,$3,$4,$5::int,$6) as r",
        [idem, sidx, body.sdate, body.edate, weeks, actor]);
      if (r && r.ok === false) res.statusCode = 400;
      return res.end(JSON.stringify(r));
    }

    // ── 학생 신규등록(레거시 student_modify.php 학생·과정·기숙사 칸) ─────────────
    // app.student_info(신전산 등록분, 12-21~)에 900,000,001~ 대역으로 생성. 과거 학생은 legacy.student_info(조회 전용). 구전산 MySQL 불변.
    if (body.op === "student") {
      const data = pickPatch(body.data, STUDENT_COLS, 2000);
      if (!S(data.e_name, 1).trim()) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "required", field: "e_name", message: "영문 이름은 필수입니다." }));
      }
      if (!["M", "F"].includes(data.s_gender)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "required", field: "s_gender", message: "성별(M/F)은 필수입니다." }));
      }
      for (const k of ["s_sdate", "s_edate"]) {
        if (!isYmd(data[k])) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ ok: false, error: "bad_date", field: k, message: `${k} 형식은 YYYY-MM-DD 입니다.` }));
        }
      }
      if (data.s_regdate && !isYmd(data.s_regdate)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_date", field: "s_regdate", message: "신청일 형식은 YYYY-MM-DD 입니다." }));
      }
      if (data.s_departure && !isYmd(data.s_departure)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_date", field: "s_departure", message: "출발일 형식은 YYYY-MM-DD 입니다." }));
      }
      // AGENCY ID 대소문자 정규화: ROOM/Room → 실제 계정 ID "room"(.기숙사예약) 으로 저장해야 기숙사 예약으로 잡힌다
      if (S(data.uhak_id, 60).trim()) {
        const v = S(data.uhak_id, 60).trim();
        const m = await (await getClient()).query(
          `select mb_id from cms.g4_member where lower(mb_id) = lower($1)
            order by (mb_id = $1) desc, mb_no limit 1`, [v]);
        data.uhak_id = m.rows[0] ? m.rows[0].mb_id : v;
      }
      const r = await rpc("select app.student_create($1,$2::jsonb,$3,$4) as r",
        [idem, JSON.stringify(data), actor, body.force === true]);
      if (r && r.ok === false && r.error !== "need_confirm") res.statusCode = 400;
      return res.end(JSON.stringify(r));
    }

    // ── 변경·환불 신청서(A2) — 기존 등록 교육비·로컬·비자비용 기준 계산 ──────────
    //   결과(환불액·차액)는 RPC 가 줄별로 다시 계산한다. 여기서는 모양만 정리.
    // 연도별 학비표 저장/전년도 복사 (Lv9+). 레거시 course_info/room_info 는 건드리지 않음.
    if (body.op === "price_save" || body.op === "price_copy") {
      if (level < PRICE_MIN_LEVEL) {
        res.statusCode = 403;
        return res.end(JSON.stringify({ ok: false, error: "forbidden",
          message: `학비표 수정 권한이 없습니다(Lv${level} < Lv${PRICE_MIN_LEVEL}).` }));
      }
      const year = Number(body.year);
      if (!Number.isInteger(year) || year < 2000 || year > 2100) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_year" }));
      }
      if (pastYearLocked(res, year, level, body)) return;   // price_save 대상 연도 / price_copy 의 복사 대상(to) 연도
      if (body.op === "price_copy") {
        const from = Number(body.from);
        if (!Number.isInteger(from) || from === year) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ ok: false, error: "bad_from" }));
        }
        return res.end(JSON.stringify(await rpc("select app.tuition_price_copy($1,$2,$3) as r", [from, year, actor])));
      }
      const rows = [];
      for (const r of (Array.isArray(body.rows) ? body.rows : []).slice(0, 500)) {
        if (!r || !["course", "dorm"].includes(r.kind) || !/^[\w-]{1,20}$/.test(String(r.item_key || ""))) continue;
        const o = { kind: r.kind, item_key: String(r.item_key), label: S(r.label, 80), campus: S(r.campus, 10),
          active: r.active !== false };
        for (const k of PRICE_COLS) {
          const v = r[k] == null || r[k] === "" ? "" : Number(String(r[k]).replace(/[^0-9.]/g, ""));
          if (v !== "" && (!Number.isFinite(v) || v < 0 || v > 100000000)) {
            res.statusCode = 400;
            return res.end(JSON.stringify({ ok: false, error: "bad_price", message: `${o.kind} ${o.item_key} ${k} 값이 잘못됐습니다.` }));
          }
          o[k] = v === "" ? "" : String(v);
        }
        // 검토(12-23): 코스 관리 일괄 단가처럼 일부 키만 보내는 호출이 빠진 값을 기본값(active=true·빈 라벨·단가 null)으로
        //   덮어쓰지 않도록, 보내지 않은 키는 아래에서 현재 값으로 채운다(학비표 화면은 모든 키를 보내므로 동작 그대로).
        o._miss = PRICE_COLS.filter((k) => !(k in r));
        if (r.active == null) o._noActive = true;
        if (r.label == null) o._noLabel = true;
        if (r.campus == null) o._noCampus = true;
        rows.push(o);
      }
      if (!rows.length) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "no_rows", message: "저장할 학비표 행이 없습니다." }));
      }
      if (rows.some((o) => o._miss.length || o._noActive || o._noLabel || o._noCampus)) {
        const keys = [...new Set(rows.map((o) => o.kind + ":" + o.item_key))];
        const cur = new Map((await (await getClient()).query(
          `select kind || ':' || item_key k, label, campus, active, ${PRICE_COLS.join(", ")}
             from app.tuition_price where year = $1 and kind || ':' || item_key = any($2::text[])`, [year, keys])).rows
          .map((x) => [x.k, x]));
        const crs = new Map((await (await getClient()).query(
          `select i_idx::text k, coalesce(nullif(btrim(i_name_en),''), btrim(i_name), '') label,
                  coalesce(s_campus,'') campus, upper(coalesce(i_state,'')) = 'Y' active
             from app.v_course_info where i_idx::text = any($1::text[])`,
          [rows.filter((o) => o.kind === "course").map((o) => o.item_key)])).rows.map((x) => [x.k, x]));
        for (const o of rows) {
          const t = cur.get(o.kind + ":" + o.item_key);
          const cc = o.kind === "course" ? crs.get(o.item_key) : null;
          for (const k of o._miss) o[k] = t && t[k] != null ? String(t[k]) : "";
          // 코스의 사용 여부는 코스 YES/NO(app.v_course_info) 가 기준 — NO 코스를 일괄 단가 저장이 되살리지 않게
          if (o._noActive) o.active = cc ? cc.active : t ? t.active !== false : true;
          if (o._noLabel) o.label = t && t.label ? t.label : cc ? S(cc.label, 80) : "";
          if (o._noCampus) o.campus = t && t.campus ? t.campus : cc ? S(cc.campus, 10) : "";
        }
      }
      for (const o of rows) { delete o._miss; delete o._noActive; delete o._noLabel; delete o._noCampus; }
      return res.end(JSON.stringify(await rpc("select app.tuition_price_save($1,$2::jsonb,$3,$4) as r",
        [year, JSON.stringify(rows), actor, idem])));
    }

    // ── 룸 가격 일괄 적용 (Lv9+, 요구 5 · 2026-12-23) ─────────────────────────────
    //   {op:'room_price_apply', year, dry:boolean, idem} → app.room_price_apply 결과 그대로
    //   (total·changed·unchanged·missing[]·by_per·beds). dry=true 는 저장 없는 미리보기(멱등키 생략 가능).
    //   기숙사 단가표(kind='dorm')를 YES/NO 무관 모든 방에 한 트랜잭션으로 적용 — 누락은 missing 으로 보고.
    if (body.op === "room_price_apply") {
      if (level < PRICE_MIN_LEVEL) {
        res.statusCode = 403;
        return res.end(JSON.stringify({ ok: false, error: "forbidden",
          message: `룸 가격 적용 권한이 없습니다(Lv${level} < Lv${PRICE_MIN_LEVEL}).` }));
      }
      const year = Number(body.year);
      if (!Number.isInteger(year) || year < 2000 || year > 2100) return bad(res, "bad_year", "연도(2000~2100)가 잘못됐습니다.");
      if (typeof body.dry !== "boolean") return bad(res, "bad_dry", "dry 는 true/false 입니다.");
      return rpcCoded(res, "select app.room_price_apply($1::int,$2,$3,$4::boolean) as r", [year, actor, idem, body.dry]);
    }

    // ── 코스 관리 (Lv9+, 2026-12-23) — 과거 코스는 app.course_info_ovr 덮어쓰기, 신규는 app.course_info ──
    //   캠퍼스(센터 코드 배열)·YES/NO(학비표 active 동기화)·(선택) 해당 연도 국가별 1주 단가를 한 번에 저장.
    //   일괄 단가 수정은 기존 op:'price_save' 를 쓴다.
    if (body.op === "course_save") {
      if (level < PRICE_MIN_LEVEL) {
        res.statusCode = 403;
        return res.end(JSON.stringify({ ok: false, error: "forbidden",
          message: `코스 수정 권한이 없습니다(Lv${level} < Lv${PRICE_MIN_LEVEL}).` }));
      }
      const ci = body.course && typeof body.course === "object" && !Array.isArray(body.course) ? body.course : null;
      if (!ci) return bad(res, "bad_course", "코스 정보가 없습니다.");
      const p = {};
      const ii = optInt(ci.i_idx, 1, 2147483647);
      if (Number.isNaN(ii)) return bad(res, "COURSE_NOT_FOUND", "코스 번호(i_idx)가 잘못됐습니다.");
      if (ii !== undefined) p.i_idx = ii;
      if (ci.i_name != null) {
        const nm = String(ci.i_name).trim();
        if (!nm || nm.length > 50) return bad(res, "COURSE_NAME_REQUIRED", "코스 이름(1~50자)을 입력하세요.");
        p.i_name = nm;
      } else if (ii === undefined) return bad(res, "COURSE_NAME_REQUIRED", "코스 이름(1~50자)을 입력하세요.");
      if (ci.i_name_en != null) {
        const en = String(ci.i_name_en).trim();
        if (en.length > 50) return bad(res, "BAD_NAME_EN", "영문 이름은 50자 이내입니다.");
        p.i_name_en = en;
      }
      const co = optInt(ci.c_order, 0, 9999);
      if (Number.isNaN(co)) return bad(res, "BAD_ORDER", "순서는 0~9999 정수입니다.");
      if (co !== undefined) p.c_order = co;
      if (ci.i_state != null && ci.i_state !== "") {
        const raw = String(ci.i_state).trim().toUpperCase();
        const st = raw === "Y" || raw === "YES" ? "Y" : raw === "N" || raw === "NO" ? "N" : "";
        if (!st) return bad(res, "BAD_STATE", "YES/NO 는 Y 또는 N 입니다.");
        p.i_state = st;
      }
      if (ci.i_info != null) {
        const info = String(ci.i_info);
        if (info.length > 255) return bad(res, "BAD_INFO", "메모는 255자 이내입니다.");
        p.i_info = info;
      }
      if (ci.centers != null) {
        if (!Array.isArray(ci.centers) || ci.centers.length > 10)
          return bad(res, "BAD_CENTERS", "캠퍼스는 최대 10개까지 고를 수 있습니다.");
        const cs = [...new Set(ci.centers.map((x) => String(x == null ? "" : x).trim().toUpperCase()).filter(Boolean))];
        if (cs.some((x) => !CENTER_CODE_RE.test(x))) return bad(res, "CENTER_NOT_FOUND", "캠퍼스 코드가 잘못됐습니다.");
        if (!cs.length) return bad(res, "CENTER_REQUIRED", "캠퍼스를 하나 이상 고르세요.");
        p.centers = cs;
      } else if (ii === undefined) return bad(res, "CENTER_REQUIRED", "캠퍼스를 하나 이상 고르세요.");
      if (ci.price != null) {
        if (typeof ci.price !== "object" || Array.isArray(ci.price)) return bad(res, "bad_price", "단가 형식이 잘못됐습니다.");
        const yr = optInt(ci.price.year, 2000, 2100);
        if (yr === undefined || Number.isNaN(yr)) return bad(res, "bad_year", "단가 연도(2000~2100)가 잘못됐습니다.");
        if (pastYearLocked(res, yr, level, body)) return;
        const pr = { year: yr };
        // 보내지 않은 국가 칸은 현재 단가 유지(RPC 는 빠진 칸을 null 로 덮어씀) — 빈 문자열은 '지움'
        const missing = PRICE_COLS.filter((k) => !(k in ci.price));
        let curP = null;
        if (missing.length && ii !== undefined) {
          curP = (await (await getClient()).query(
            `select ${PRICE_COLS.join(", ")} from app.tuition_price where year = $1 and kind = 'course' and item_key = $2`,
            [yr, String(ii)])).rows[0] || null;
        }
        for (const k of PRICE_COLS) {
          const rv = k in ci.price ? ci.price[k] : curP ? curP[k] : null;
          const v = rv == null || rv === "" ? "" : Number(String(rv).replace(/[,\s]/g, ""));
          if (v !== "" && (!Number.isFinite(v) || v < 0 || v > 100000000))
            return bad(res, "bad_price", `단가(${k}) 값이 잘못됐습니다(0~100,000,000).`);
          pr[k] = v === "" ? "" : String(v);
        }
        p.price = pr;
      }
      return rpcCoded(res, "select app.course_save($1::jsonb,$2,$3) as r", [JSON.stringify(p), actor, idem]);
    }

    // ── 센터·구역·방 관리 (Lv9+) — 과거(legacy) 행은 덮어쓰기만, 신규는 app.* 에 저장 ─────────
    if (["center_save", "section_save", "room_create", "room_state"].includes(body.op)) {
      if (level < PRICE_MIN_LEVEL) {
        res.statusCode = 403;
        return res.end(JSON.stringify({ ok: false, error: "forbidden",
          message: `센터·구역·방 수정 권한이 없습니다(Lv${level} < Lv${PRICE_MIN_LEVEL}).` }));
      }
      if (body.op === "center_save") {
        const ci = body.center && typeof body.center === "object" ? body.center : null;
        if (!ci) return bad(res, "bad_center", "센터 정보가 없습니다.");
        const p = {};
        const code = S(ci.code, 40).trim().toUpperCase();
        if (code) {
          if (!CENTER_CODE_RE.test(code)) return bad(res, "BAD_CODE", "센터 코드는 영문 대문자·숫자·_ 12자 이내입니다.");
          p.code = code;
        }
        const name = String(ci.name == null ? "" : ci.name).trim();
        if (!name || name.length > 40) return bad(res, "CENTER_NAME_REQUIRED", "센터 이름(1~40자)을 입력하세요.");
        p.name = name;
        const so = optInt(ci.sort_order, 0, 9999);
        if (Number.isNaN(so)) return bad(res, "BAD_ORDER", "순서는 0~9999 정수입니다.");
        if (so !== undefined) p.sort_order = so;
        const act = optBool(ci.active);
        if (act === null) return bad(res, "BAD_ACTIVE", "활성은 true/false(Y/N) 입니다.");
        if (act !== undefined) p.active = act;
        return rpcCoded(res, "select app.center_save($1::jsonb,$2,$3) as r", [JSON.stringify(p), actor, idem]);
      }
      if (body.op === "section_save") {
        const si = body.section && typeof body.section === "object" ? body.section : null;
        if (!si) return bad(res, "bad_section", "구역 정보가 없습니다.");
        const p = {};
        const g = optInt(si.g_idx, 1, 2147483647);
        if (Number.isNaN(g)) return bad(res, "BAD_SECTION", "구역 번호가 잘못됐습니다.");
        if (g !== undefined) p.g_idx = g;
        const center = S(si.center, 40).trim().toUpperCase();
        if (center) {
          if (!CENTER_CODE_RE.test(center)) return bad(res, "CENTER_NOT_FOUND", "센터를 선택하세요.");
          p.center = center;
        } else if (g === undefined) return bad(res, "CENTER_NOT_FOUND", "센터를 선택하세요.");
        const name = String(si.g_name == null ? "" : si.g_name).trim();
        if (name.length > 60) return bad(res, "BAD_SECTION_NAME", "구역 이름은 60자 이내입니다.");
        if (name) p.g_name = name;
        else if (g === undefined) return bad(res, "SECTION_NAME_REQUIRED", "구역 이름을 입력하세요.");
        const gt = S(si.g_type, 4).trim().toUpperCase();
        if (gt) {
          if (!["M", "F", "C"].includes(gt)) return bad(res, "BAD_GENDER", "성별은 M(남)·F(여)·C(공용) 중 하나입니다.");
          p.g_type = gt;
        } else if (g === undefined) return bad(res, "GENDER_REQUIRED", "성별(M/F/C)을 선택하세요.");
        const go = optInt(si.g_order, 0, 99999);
        if (Number.isNaN(go)) return bad(res, "BAD_ORDER", "순서는 0~99999 정수입니다.");
        if (go !== undefined) p.g_order = go;
        if (si.g_display != null && si.g_display !== "") {
          const d = optBool(si.g_display);
          if (d === null || d === undefined) return bad(res, "BAD_DISPLAY", "활성은 Y 또는 N 입니다.");
          p.g_display = d ? "Y" : "N";
        }
        return rpcCoded(res, "select app.section_save($1::jsonb,$2,$3) as r", [JSON.stringify(p), actor, idem]);
      }
      if (body.op === "room_create") {
        const ri = body.room && typeof body.room === "object" ? body.room : null;
        if (!ri) return bad(res, "bad_room", "방 정보가 없습니다.");
        const g = optInt(ri.g_idx, 1, 2147483647);
        if (g === undefined || Number.isNaN(g)) return bad(res, "SECTION_NOT_FOUND", "구역을 선택하세요.");
        const no = S(ri.i_name, 40).trim().toUpperCase();
        if (!ROOM_NO_RE.test(no)) return bad(res, "BAD_ROOM_NO", "방 번호(영문·숫자 20자 이내)를 입력하세요.");
        const lim = optInt(ri.i_limit, 1, 8);
        if (lim === undefined || Number.isNaN(lim)) return bad(res, "BAD_LIMIT", "인실은 1~8 입니다.");
        const p = { g_idx: g, i_name: no, i_limit: lim };
        const info = String(ri.i_info == null ? "" : ri.i_info).trim();
        if (info.length > 200) return bad(res, "BAD_INFO", "메모는 200자 이내입니다.");
        if (info) p.i_info = info;
        const yr = optInt(ri.year, 2000, 2100);
        if (Number.isNaN(yr)) return bad(res, "bad_year", "연도가 잘못됐습니다.");
        if (yr !== undefined) p.year = yr;
        if (ri.pay4 != null) {
          if (typeof ri.pay4 !== "object" || Array.isArray(ri.pay4)) return bad(res, "BAD_PAY", "4주 비용 형식이 잘못됐습니다.");
          const pay4 = {};
          for (const k of PAY4_KEYS) {
            const raw = ri.pay4[k];
            if (raw == null || raw === "") continue;
            const v = Number(String(raw).replace(/[,\s]/g, ""));
            if (!Number.isFinite(v) || v < 0 || v > 100000000)
              return bad(res, "BAD_PAY", `4주 비용(${k}) 값이 잘못됐습니다.`);
            pay4[k] = String(v);
          }
          if (Object.keys(pay4).length) p.pay4 = pay4;
        }
        return rpcCoded(res, "select app.room_create($1::jsonb,$2,$3) as r", [JSON.stringify(p), actor, idem]);
      }
      // room_state
      const ii = optInt(body.i_idx, 1, 2147483647);
      if (ii === undefined || Number.isNaN(ii)) return bad(res, "ROOM_NOT_FOUND", "방 번호(i_idx)가 잘못됐습니다.");
      const st = S(body.state, 4).trim().toUpperCase();
      if (!["Y", "N"].includes(st)) return bad(res, "BAD_STATE", "활성은 Y 또는 N 입니다.");
      return rpcCoded(res, "select app.room_set_state($1::int,$2,$3,$4,$5) as r", [ii, st, actor, idem, body.force === true]);
    }

    if (body.op === "chgref_new") {
      const sidx = Number(body.sidx);
      if (!Number.isFinite(sidx) || sidx <= 0) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_sidx" }));
      }
      const d = body.data && typeof body.data === "object" ? body.data : {};
      const kind = String(d.kind || "").toLowerCase();
      if (!["change", "refund"].includes(kind)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_kind", message: "유형은 change 또는 refund 입니다." }));
      }
      const lines = (Array.isArray(d.lines) ? d.lines : []).slice(0, 60).map((l) => ({
        key: S(l && l.key, 40), label: S(l && l.label, 80), group: S(l && l.group, 20),
        unit: S(l && l.unit, 10).toLowerCase(), src: S(l && l.src, 80),
        registered: S(l && l.registered, 20), deducted: S(l && l.deducted, 20), new: S(l && l.new, 20),
      }));
      if (!lines.length) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "no_lines", message: "비용 줄이 없습니다." }));
      }
      for (const k of ["base_date", "due_date"]) {
        if (d[k] && !isYmd(d[k])) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ ok: false, error: "bad_date", message: `${k} 형식은 YYYY-MM-DD 입니다.` }));
        }
      }
      const data = {
        kind, lines, main_unit: S(d.main_unit, 10) || "$",
        base_date: S(d.base_date, 10), due_date: S(d.due_date, 10),
        new_course: S(d.new_course, 50), new_weeks: S(d.new_weeks, 10), remain_weeks: S(d.remain_weeks, 10),
        exchange_rate: S(d.exchange_rate, 10), comment: S(d.comment, 2000), note: S(d.note, 2000),
        calc: d.calc && typeof d.calc === "object" && !Array.isArray(d.calc)
          && JSON.stringify(d.calc).length <= 2000 ? d.calc : {},
      };
      // 지급 통화·환율은 서버가 정한다: 학생 국적 → KRW/JPY/USD, 환율은 Wise 실시간(화면 값 불신)
      // 학비 기준 연도도 서버가 정한다: 등록 연도(s_regdate → s_date → s_sdate), 입교 연도(s_sdate). 화면 값 불신.
      // 환불 = 등록 연도 학비, 코스변경 = 입교 연도 학비표 차액 (2026-12-17)
      {
        const c = await getClient();
        const { rows } = await c.query(
          `select lower(coalesce(s_nation,'')) n,
                  left(coalesce(nullif(substring(s_regdate::text from '^\\d{4}-\\d{2}-\\d{2}'),''),
                                nullif(substring(s_date::text from '^\\d{4}-\\d{2}-\\d{2}'),''),
                                substring(s_sdate::text from '^\\d{4}-\\d{2}-\\d{2}'),''),10) rd,
                  coalesce(substring(s_sdate::text from '^\\d{4}-\\d{2}-\\d{2}'),'') sd
             from app.v_student_info where s_idx = $1`, [sidx]);
        const rd = (rows[0] && rows[0].rd) || "";
        data.calc = { ...data.calc, price_year: rd.slice(0, 4), price_reg_date: rd,
          entry_year: (rows[0] && rows[0].sd || "").slice(0, 4),
          price_rule: kind === "change"
            ? "course change: entry(start)-year price list difference (new − current course)"
            : "refund: registration-year tuition (registered amounts)" };
        const target = payCurrency(rows[0] && rows[0].n);
        try {
          data.fx = await wiseFx(target, lines.map((l) => l.unit || data.main_unit));
        } catch (e) {
          // Wise 장애 시: 화면에서 직원이 입력한 환율로 대체(기록에 manual 표시)
          const cf = d.fx && typeof d.fx === "object" ? d.fx : null;
          const rates = {};
          if (cf && cf.rates && typeof cf.rates === "object")
            for (const [u, v] of Object.entries(cf.rates)) if (UNIT_CUR[u] && Number(v) > 0) rates[u] = Number(v);
          if (Object.keys(rates).length) data.fx = { target, rates, time: new Date().toISOString(), source: "manual", error: String(e.message).slice(0, 120) };
        }
      }
      const r = await rpc("select app.student_change_create($1,$2::bigint,$3::jsonb,$4,$5) as r",
        [idem, sidx, JSON.stringify(data), actor, body.force === true]);
      if (r && r.ok === false && r.error !== "need_confirm") res.statusCode = 400;
      return res.end(JSON.stringify(r));
    }

    // ── 4.3 현지납부비 납부 기록(2026-12-23) — app.local_fee_payments ──────────────
    //   {op:'localfee_pay', idem, sidx, name, amount, currency, paid_at, items[], memo, source}
    //   서버(RPC)가 s_idx 명단 존재·이름 일치를 다시 검증한다(화면 우회 불가). 같은 idem = 최초 결과 재생.
    //   {op:'localfee_pay_delete', idem, id, reason, confirm} → 취소(voided). 삭제성 → 비밀번호 재확인 필수.
    if (body.op === "localfee_pay") {
      const sidx = Number(body.sidx);
      if (!Number.isInteger(sidx) || sidx <= 0) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "NOT_IN_ROSTER",
          message: "명단에서 학생을 선택하세요(자유 입력 이름은 저장하지 않습니다)." }));
      }
      const amount = Number(String(body.amount == null ? "" : body.amount).replace(/,/g, ""));
      if (!Number.isFinite(amount) || amount <= 0) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "BAD_AMOUNT", message: "금액은 0보다 커야 합니다." }));
      }
      if (!isYmd(body.paid_at)) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "BAD_DATE", message: "납부일 형식은 YYYY-MM-DD 입니다." }));
      }
      const items = Array.isArray(body.items) ? body.items.map((x) => S(x, 40).trim()).filter(Boolean).slice(0, 25) : [];
      const r = await rpc(
        "select app.local_fee_payment_add($1,$2::int,$3,$4::numeric,$5,$6::date,$7::jsonb,$8,$9,$10) as r",
        [idem, sidx, S(body.name, 120), amount, S(body.currency || "PHP", 8).toUpperCase(), body.paid_at,
          JSON.stringify(items), S(body.memo, 500), actor, body.source === "csv" ? "csv" : "manual"]);
      if (r && r.ok === false) res.statusCode = 400;
      return res.end(JSON.stringify(r));
    }
    if (body.op === "localfee_pay_delete") {
      const id = Number(body.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_id" }));
      }
      const r = await rpc("select app.local_fee_payment_void($1::bigint,$2,$3) as r", [id, S(body.reason, 300), actor]);
      if (r && r.ok === false) res.statusCode = 400;
      return res.end(JSON.stringify(r));
    }
    // 커미션 규칙 저장(공유) — Lv10 전용. version 이 다르면 VERSION_CONFLICT(덮어쓰기 방지)
    if (body.op === "commrules_save") {
      if (level < COMMRULES_EDIT_LEVEL) {
        res.statusCode = 403;
        return res.end(JSON.stringify({ ok: false, error: "forbidden",
          message: `커미션 규칙 수정 권한이 없습니다(Lv${level} < Lv${COMMRULES_EDIT_LEVEL}).` }));
      }
      const cr = cleanCommRules(body.rules);
      if (cr.error) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "BAD_RULES", message: cr.error }));
      }
      // version 필수 — 없으면 RPC 가 버전 검사를 건너뛰어 다른 직원 저장분을 그대로 덮어쓴다
      const ver = body.version == null || body.version === "" ? NaN : Number(body.version);
      if (!Number.isInteger(ver) || ver < 0) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "bad_version", message: "version 값이 필요합니다(불러온 규칙의 version)." }));
      }
      try {
        const r = await rpc("select app.commission_rules_save($1::jsonb,$2::int,$3,$4) as r",
          [JSON.stringify(cr.rules), ver, actor, idem]);
        return res.end(JSON.stringify(r));
      } catch (e) {
        // 같은 멱등키 동시 재전송(더블클릭) → 뒤 요청이 유니크 충돌: 중복으로 응답
        if (e && e.code === "23505" && e.constraint === "commission_rules_log_idem") {
          const { rows } = await (await getClient()).query(`select version, rules from app.commission_rules where id = 1`);
          return res.end(JSON.stringify({ ok: true, dup: true, version: rows[0] && rows[0].version, rules: rows[0] && rows[0].rules }));
        }
        const m = CR_CODE_RE.exec(String((e && e.message) || ""));
        if (!m || m[1] === "LEGACY_READONLY") throw e;
        // 같은 멱등키 동시 재전송: 뒤 요청은 RPC 첫 idem 검사를 통과한 뒤 행 잠금에서 기다렸다가
        //   앞 요청이 version 을 올려 VERSION_CONFLICT 가 된다 → 이미 그 키로 저장됐으면 중복으로 응답
        if (m[1] === "VERSION_CONFLICT") {
          const c = await getClient();
          const { rows: lg } = await c.query(`select 1 from app.commission_rules_log where idem = $1 limit 1`, [idem]);
          if (lg.length) {
            const { rows } = await c.query(`select version, rules from app.commission_rules where id = 1`);
            return res.end(JSON.stringify({ ok: true, dup: true, version: rows[0] && rows[0].version, rules: rows[0] && rows[0].rules }));
          }
        }
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: m[1], message: m[2].trim().slice(0, 300) }));
      }
    }

    res.statusCode = 400;
    return res.end(JSON.stringify({ ok: false, error: "bad_op",
      message: "op 은 chgref | chgref_new | centerpay | member | student | student_docs | student_passport | price_save | price_copy | center_save | section_save | room_create | room_state | room_price_apply | course_save | commrules_save 중 하나입니다." }));
  } catch (e) {
    // 테스트 모드: 과거 데이터(legacy.*)는 DB 트리거로 조회 전용 (migration/schema/legacy_readonly.sql)
    if (/LEGACY_READONLY/.test(String((e && e.message) || ""))) {
      res.statusCode = 423;
      return res.end(JSON.stringify({ ok: false, error: "legacy_readonly",
        message: "테스트 모드: 과거 데이터는 조회만 가능하며 저장되지 않았습니다. / Test mode: past data is read-only; nothing was saved." }));
    }
    shared = null;
    res.statusCode = 500;
    return res.end(JSON.stringify({ ok: false, error: "server_error",
      message: "저장에 실패했습니다. 잠시 후 다시 시도하세요.",
      detail: String((e && e.message) || e).slice(0, 200) }));
  }
}
