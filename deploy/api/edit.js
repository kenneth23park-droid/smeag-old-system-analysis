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
    main_unit: main, fee_src: feeSrc, lines,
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
          can_edit: level >= PRICE_MIN_LEVEL }));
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
    if (level < WRITE_MIN_LEVEL) {
      res.statusCode = 403;
      return res.end(JSON.stringify({ ok: false, error: "forbidden",
        message: `저장 권한이 없습니다(Lv${level} < Lv${WRITE_MIN_LEVEL}).` }));
    }

    const body = await readBody(req);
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
    const idem = S(body.idem, 120);
    if (!idem) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ ok: false, error: "no_idem",
        message: "멱등키(idem)가 필요합니다 — 중복 저장 방지용." }));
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
        rows.push(o);
      }
      if (!rows.length) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: "no_rows", message: "저장할 학비표 행이 없습니다." }));
      }
      return res.end(JSON.stringify(await rpc("select app.tuition_price_save($1,$2::jsonb,$3,$4) as r",
        [year, JSON.stringify(rows), actor, idem])));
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
      message: "op 은 chgref | chgref_new | centerpay | member | student | price_save | price_copy | commrules_save 중 하나입니다." }));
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
