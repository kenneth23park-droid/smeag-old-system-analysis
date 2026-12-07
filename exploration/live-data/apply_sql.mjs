// migration/schema/*.sql 를 라이브 Supabase 에 적용하는 러너.
//   node exploration/live-data/apply_sql.mjs migration/schema/room_moves.sql [...]
//   node exploration/live-data/apply_sql.mjs -e "select 1"
// 원본 MySQL 및 legacy/cms 스키마는 건드리지 않는다(스크립트 내용 자체가 app 전용).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

// 저장소 루트 = 이 파일 기준 두 단계 위 (Mac·Windows 공통). pg 는 deploy/node_modules 에서 찾는다.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
let pg;
try { pg = createRequire(path.join(ROOT, "deploy", "package.json"))("pg"); }
catch (e) { console.error("✖ pg 모듈이 없습니다. 먼저 실행: cd deploy && npm install"); process.exit(1); }
const envPath = path.join(ROOT, ".env");
if (!fs.existsSync(envPath)) { console.error("✖ .env 가 없습니다: " + envPath + "  (PG_HOST·PG_PORT·PG_DB·PG_USER·PG_PASS 필요)"); process.exit(1); }
const env = {};
for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
}
const c = new pg.Client({
  host: env.PG_HOST, port: +(env.PG_PORT || 5432), database: env.PG_DB || "postgres",
  user: env.PG_USER, password: env.PG_PASS, ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 20000, statement_timeout: 300000,
});
await c.connect();

const args = process.argv.slice(2);
try {
  if (args[0] === "-e") {
    const r = await c.query(args.slice(1).join(" "));
    console.log(JSON.stringify(r.rows, null, 1));
  } else {
    for (const f of args) {
      const p = path.isAbsolute(f) ? f : path.join(ROOT, f);
      const sql = fs.readFileSync(p, "utf8");
      const t = Date.now();
      await c.query(sql);
      console.log(`✔ ${path.basename(p)}  ${Date.now() - t}ms`);
    }
  }
} catch (e) {
  console.error("✖", e.message);
  if (e.position) console.error("   position:", e.position);
  process.exitCode = 1;
} finally {
  await c.end();
}
