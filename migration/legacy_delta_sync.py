# -*- coding: utf-8 -*-
"""
레거시(MySQL) → 신전산(Supabase) "바뀐 것만" 이관.  (2026-12-05)

원칙
  · 레거시 MySQL 은 **읽기만**(SELECT/SHOW). 세션 READ ONLY + 문장 화이트리스트로 강제.
  · 부하 억제: Threads_running 검사 → 바쁘면 중단, PK 키셋 청크(OFFSET 금지) + 청크 사이 sleep.
  · 기본은 dry-run(보고서만). --apply 일 때만 Supabase 에 쓴다.

무엇이 "바뀐 것"인가
  A군(중소형 테이블, 기준 덤프 sql/*.sql 있음) — 3자 비교
      기준(B) = 2026-07-13 덤프(처음 적재본), 레거시 현재(C), 신전산 현재(T)
      · C 에만 있는 PK               → 신규 → T 에 insert
      · C ≠ B 인 PK                   → 레거시에서 수정됨 → T 를 C 로 덮어씀(사용자 결정: 충돌 시 레거시 우선)
      · C = B 인데 T ≠ B             → 신전산에서만 수정 → **건드리지 않음**
      · B 에만 있는 PK(레거시에서 삭제) → 보고만(--apply-deletes 일 때만 삭제)
      · 신전산 전용 행(예: student_info s_idx ≥ 900,000,001) 은 B·C 어디에도 없으므로 무관.
  B군(대형 로그) — 워터마크
      PK > 신전산 max(PK)  (+ 테이블별 갱신시각 조건) 인 레거시 행만 읽어 upsert.

충돌 처리
  레거시가 덮어쓴 행에 아직 구전산으로 역반영되지 않은 신전산 변경(app.change_log, synced_at null)이
  있으면, 그 변경로그를 synced_at=now(), sync_note='superseded_by_legacy_delta' 로 닫는다
  (안 닫으면 다음 역동기화가 레거시 값을 다시 덮어씀). 목록은 보고서에 남긴다.

사용
  pip install pymysql psycopg2-binary
  # .env 에 MYSQL_HOST MYSQL_PORT MYSQL_USER MYSQL_PASS MYSQL_DB(기본 sunjae2117) + PG_*
  python legacy_delta_sync.py                 # dry-run: 바뀐 건수·충돌 보고서만
  python legacy_delta_sync.py --apply         # 실제 반영
  python legacy_delta_sync.py --tables student_info reserve_info   # 일부만
"""
import argparse
import datetime
import io
import json
import os
import sys
import time

import psycopg2

from config import PG, SQL_DIR, route_schema, norm_ident, EXCLUDE_TABLES, SPECIAL_TABLES
from mysql_dump import parse_ddl, iter_rows
from transforms import clean_value, copy_escape

HERE = os.path.dirname(os.path.abspath(__file__))
REPORT_DIR = os.path.join(HERE, "reports")

# ── B군: 대형 로그. (테이블, 키 컬럼, 추가 갱신 조건(레거시 SQL) 또는 None) ──
#   키 워터마크는 실행 시 Supabase max(키) 로 자동 산출 → 다음 회차에 저절로 이어짐.
BIG = {
    "room_elec":            ("re_idx",     "update_timestamp >= %(since)s"),
    "room_change_log":      ("change_idx", None),
    "student_info_history": ("snum",       None),
    "reserve_info_history": ("sno",        None),
    "g4_point":             ("po_id",      None),
    "g4_visit":             ("vi_id",      None),
}
# room_move·student_info_invoice·student_change·room_reserve 는 수정·삭제까지 잡아야 하므로
# 워터마크가 아니라 A군(3자 비교)으로 처리한다(2026-12-24).
# 복사하지 않는 칸: 2026-12-23 21:55 구전산 비밀번호 1,796건 일괄 변경(원인 미확인) → 신전산 로그인 보호
PROTECT_COLS = {"g4_member": {"mb_password"}}
# 신규 행에는 넣되 기존 행은 덮어쓰지 않는 칸(신전산 권한 보호)
NO_UPDATE_COLS = {"g4_member": {"mb_level"}}
# 이관 안 함: 정적/파생/세션/임시
SKIP = set(EXCLUDE_TABLES) | set(SPECIAL_TABLES) | {
    "zipcode", "g4_visit_sum", "g4_login", "g4_token", "g4_popular",
    "fix_95902_room321", "student_payment-new", "student_payment_export",
}
BASELINE_DATE = "2026-07-13 00:00:00"   # sql/ 덤프 스냅샷 일자
CHUNK = int(os.getenv("DELTA_CHUNK", "5000"))
SLEEP = float(os.getenv("DELTA_SLEEP", "0.5"))
MAX_THREADS = int(os.getenv("DELTA_MAX_THREADS", "10"))
# 역동기화 대상(=change_log 가 생기는) 테이블
WRITEBACK_TABLES = {"student_info", "student_change", "reserve_info", "student_payment"}


# ════════════════════════════════════════════════════════════════════
# 레거시 MySQL — 읽기 전용 래퍼
# ════════════════════════════════════════════════════════════════════
class LegacyRO:
    ALLOWED = ("select", "show", "set session")

    def __init__(self):
        try:
            import pymysql
        except ImportError:
            sys.exit("[중단] pymysql 필요:  pip install pymysql")
        miss = [k for k in ("MYSQL_HOST", "MYSQL_USER", "MYSQL_PASS") if not os.getenv(k)]
        if miss:
            sys.exit("[중단] .env 에 레거시 접속정보가 없습니다: " + ", ".join(miss))
        # 디코더 제거(인코더는 유지) → 값을 원시 문자열/바이트로 받는다(덤프와 같은 텍스트 경로로 정제).
        conv = {k: v for k, v in pymysql.converters.conversions.items() if not isinstance(k, int)}
        self.c = pymysql.connect(
            host=os.environ["MYSQL_HOST"], port=int(os.getenv("MYSQL_PORT", "3306")),
            user=os.environ["MYSQL_USER"], password=os.environ["MYSQL_PASS"],
            database=os.getenv("MYSQL_DB", "sunjae2117"), charset="utf8",
            conv=conv, connect_timeout=20, read_timeout=300, autocommit=True)
        try:
            self.q("SET SESSION TRANSACTION READ ONLY")
        except Exception:
            pass   # MySQL 5.1 은 미지원 → 아래 q() 의 SELECT/SHOW 화이트리스트로만 보장
        try:
            self.q("SET SESSION low_priority_updates = 1")
        except Exception:
            pass

    def q(self, sql, args=None):
        if not sql.lstrip().lower().startswith(self.ALLOWED):
            raise RuntimeError("레거시에는 읽기 문장만 허용: " + sql[:60])
        with self.c.cursor() as cur:
            cur.execute(sql, args)
            names = [d[0] for d in cur.description] if cur.description else []
            return names, cur.fetchall()

    def busy_guard(self):
        _, rows = self.q("SHOW GLOBAL STATUS LIKE 'Threads_running'")
        n = int(_s(rows[0][1])) if rows else 0
        if n > MAX_THREADS:
            sys.exit(f"[중단] 레거시 서버가 바쁩니다(Threads_running={n}). 한가할 때 다시 실행하세요.")
        return n

    def tables(self):
        _, rows = self.q("SHOW TABLES")
        return {_s(r[0]) for r in rows}

    def columns(self, t):
        _, rows = self.q(f"SHOW COLUMNS FROM `{t}`")
        return [_s(r[0]) for r in rows]

    def iter_chunks(self, t, cols, key, where="1=1", args=None, start=None):
        """키셋 페이지네이션(OFFSET 없음). key 오름차순 CHUNK 건씩."""
        sel = ", ".join(f"`{c}`" for c in cols)
        last = start
        while True:
            cond = where
            a = dict(args or {})
            if last is not None:
                cond = f"({where}) AND `{key}` > %(last)s"
                a["last"] = last
            _, rows = self.q(f"SELECT {sel} FROM `{t}` WHERE {cond} ORDER BY `{key}` LIMIT {CHUNK}", a)
            if not rows:
                return
            yield rows
            last = _s(rows[-1][cols.index(key)])
            if len(rows) < CHUNK:
                return
            time.sleep(SLEEP)


def _s(v):
    if v is None:
        return None
    if isinstance(v, (bytes, bytearray)):
        return bytes(v).decode("utf-8", errors="replace")
    return str(v)


# ════════════════════════════════════════════════════════════════════
# Supabase 쪽 도우미
# ════════════════════════════════════════════════════════════════════
def pg_cols(cur, schema, table):
    cur.execute("""select column_name, data_type, udt_name from information_schema.columns
                   where table_schema=%s and table_name=%s order by ordinal_position""", (schema, table))
    return [(r[0], r[2] if r[1] == "USER-DEFINED" else r[1]) for r in cur.fetchall()]


def pg_pk(cur, schema, table):
    cur.execute("""select a.attname from pg_constraint k
                   join unnest(k.conkey) with ordinality u(n,o) on true
                   join pg_attribute a on a.attrelid=k.conrelid and a.attnum=u.n
                   where k.conrelid=%s::regclass and k.contype='p' order by u.o""",
                (f'"{schema}"."{table}"',))
    return [r[0] for r in cur.fetchall()]


def _pgtype_for_clean(dt):
    """information_schema 타입명 → transforms.clean_value 가 아는 이름."""
    dt = dt.lower()
    if dt.startswith("timestamp"):
        return "timestamptz"
    if dt.startswith("time"):
        return "time"
    return dt


def copy_rows(cur, temp, cols, types, rows):
    """원시 문자열 행 → 덤프 적재와 같은 clean_value 경로 → COPY."""
    buf = io.StringIO()
    n = 0
    for vals in rows:
        out = []
        for v, t, c in zip(vals, types, cols):
            if t == "bytea" and v is not None:
                raw = bytes(v) if isinstance(v, (bytes, bytearray)) else str(v).encode("utf-8")
                out.append(copy_escape("\\x" + raw.hex()))
                continue
            out.append(copy_escape(clean_value(_s(v), t, c)))
        buf.write("\t".join(out) + "\n")
        n += 1
    if n:
        buf.seek(0)
        collist = ", ".join(f'"{c}"' for c in cols)
        cur.copy_expert(f"COPY {temp} ({collist}) FROM STDIN WITH (FORMAT text)", buf)
    return n


# ════════════════════════════════════════════════════════════════════
# 기준 덤프(sql/) 색인: 테이블명 → 파일
# ════════════════════════════════════════════════════════════════════
def baseline_index():
    idx = {}
    for f in sorted(os.listdir(SQL_DIR)):
        if f.endswith(".sql"):
            p = os.path.join(SQL_DIR, f)
            try:
                name = parse_ddl(p).name
            except Exception:
                continue
            # 같은 테이블 덤프가 둘이면(room_reserve_old.sql) 파일명이 일치하는 쪽을 기준으로
            if name and (name not in idx or f == name + ".sql"):
                idx[name] = p
    return idx


# ════════════════════════════════════════════════════════════════════
# A군: 3자 비교
# ════════════════════════════════════════════════════════════════════
def sync_full(L, pgc, table, base_path, apply, apply_deletes):
    cur = pgc.cursor()
    schema, ptable = route_schema(table), norm_ident(table)
    target = f'"{schema}"."{ptable}"'
    tcols = pg_cols(cur, schema, ptable)
    if not tcols:
        return {"table": table, "status": "SKIP-no-target"}
    tnames = [c for c, _ in tcols]
    ttypes = {c: _pgtype_for_clean(t) for c, t in tcols}
    pk = pg_pk(cur, schema, ptable)

    lcols_raw = L.columns(table)
    lmap = {norm_ident(c): c for c in lcols_raw}
    new_cols = [c for c in lmap if c not in ttypes]
    cols = [c for c in tnames if c in lmap and c not in PROTECT_COLS.get(table, ())]  # 양쪽에 다 있는 칸만 비교·반영
    types = [ttypes[c] for c in cols]

    cur.execute(f"create temp table _c (like {target}) on commit drop")
    cur.execute(f"create temp table _b (like {target}) on commit drop")

    # 레거시 현재(C)
    key_raw = lmap.get(pk[0]) if len(pk) == 1 else None
    nC = 0
    if key_raw:
        for rows in L.iter_chunks(table, [lmap[c] for c in cols], key_raw):
            nC += copy_rows(cur, "_c", cols, types, rows)
    else:  # 복합키/무키(소형) → 한 번에
        _, rows = L.q(f"SELECT {', '.join(f'`{lmap[c]}`' for c in cols)} FROM `{table}`")
        nC = copy_rows(cur, "_c", cols, types, rows)

    # 기준(B) = 7/13 덤프. 덤프 컬럼 순서 → 공통 칸만 골라 적재
    holder, it = iter_rows(base_path)
    bcols = [norm_ident(c) for c in holder["cols"]]
    pick = [i for i, c in enumerate(bcols) if c in cols]
    bnames = [bcols[i] for i in pick]
    nB = copy_rows(cur, "_b", bnames, [ttypes[c] for c in bnames], ([r[i] for i in pick] for r in it))

    collist = ", ".join(f'"{c}"' for c in cols)
    res = {"table": table, "legacy_rows": nC, "baseline_rows": nB,
           "new_legacy_columns": new_cols, "pk": pk}

    if pk:
        on = " and ".join(f'x."{k}" = y."{k}"' for k in pk)
        rowc = ", ".join(f'c."{c}"' for c in cols)
        rowb = ", ".join(f'b."{c}"' for c in cols)
        pkc = ", ".join(f'c."{k}"' for k in pk)
        # 바뀐/새 PK
        cur.execute(f"""create temp table _chg on commit drop as
            select {pkc}, (b."{pk[0]}" is null) as is_new from _c c
            left join _b b on {on.replace('x.', 'c.').replace('y.', 'b.')}
            where b."{pk[0]}" is null or row({rowc}) is distinct from row({rowb})""")
        cur.execute("select count(*) filter (where is_new), count(*) filter (where not is_new) from _chg")
        res["new"], res["changed"] = cur.fetchone()
        # 레거시에서 삭제된 PK
        cur.execute(f"""select count(*) from _b b where not exists
                        (select 1 from _c c where {on.replace('x.', 'c.').replace('y.', 'b.')})""")
        res["deleted_in_legacy"] = cur.fetchone()[0]
        # 신전산에서만 고친(보호되는) 행 수 — 참고용
        rowt = ", ".join(f't."{c}"' for c in cols)
        cur.execute(f"""select count(*) from {target} t join _b b on {on.replace('x.', 't.').replace('y.', 'b.')}
                        where row({rowt}) is distinct from row({rowb})
                          and not exists (select 1 from _chg g where {on.replace('x.', 'g.').replace('y.', 't.')})""")
        res["kept_newsystem_edits"] = cur.fetchone()[0]
        # 충돌: 레거시가 덮어쓸 행 중 신전산 변경이 아직 역반영 전
        res["conflicts"] = []
        if table in WRITEBACK_TABLES and len(pk) == 1:
            cur.execute(f"""select l.id, l.target_pk, l.changed_cols, l.actor, l.changed_at
                            from app.change_log l join _chg g
                              on (l.target_pk->>'{pk[0]}') = g."{pk[0]}"::text
                            where l.target_table=%s and l.synced_at is null and not g.is_new""", (table,))
            res["conflicts"] = [dict(id=r[0], pk=r[1], cols=r[2], actor=r[3], at=str(r[4])) for r in cur.fetchall()]
        cur.execute(f"select {', '.join(f'{k}::text' for k in pk)} from _chg order by 1 limit 20")
        res["sample_pks"] = [list(r) for r in cur.fetchall()]

        if apply and (res["new"] or res["changed"]):
            sets = ", ".join(f'"{c}" = excluded."{c}"' for c in cols if c not in pk
                             and c not in NO_UPDATE_COLS.get(table, ()))
            cur.execute(f"""insert into {target} ({collist})
                select {', '.join(f'c."{c}"' for c in cols)} from _c c
                join _chg g on {on.replace('x.', 'c.').replace('y.', 'g.')}
                on conflict ({', '.join(f'"{k}"' for k in pk)}) do update set {sets}""")
            res["applied_upserts"] = cur.rowcount
            if res["conflicts"]:
                cur.execute("""update app.change_log set synced_at = now(),
                                 sync_note = 'superseded_by_legacy_delta'
                               where id = any(%s)""", ([c["id"] for c in res["conflicts"]],))
                res["conflicts_closed"] = cur.rowcount
        if apply and apply_deletes and res["deleted_in_legacy"]:
            cur.execute(f"""delete from {target} t using _b b
                where {on.replace('x.', 't.').replace('y.', 'b.')}
                  and not exists (select 1 from _c c where {on.replace('x.', 'c.').replace('y.', 'b.')})""")
            res["applied_deletes"] = cur.rowcount
    else:
        # 무키 소형 테이블: 다중집합 비교(except all)
        cur.execute(f"select count(*) from (select {collist} from _c except all select {collist} from _b) x")
        res["new"] = cur.fetchone()[0]
        cur.execute(f"select count(*) from (select {collist} from _b except all select {collist} from _c) x")
        res["deleted_in_legacy"] = cur.fetchone()[0]
        res["changed"] = 0
        if apply and (res["new"] or res["deleted_in_legacy"]):
            # 레거시 우선: 기준에서 빠진 행 제거 + 레거시 새 행 추가
            cur.execute(f"""delete from {target} t where ctid in (
                select t2.ctid from {target} t2 join
                (select {collist} from _b except all select {collist} from _c) d
                on row({', '.join(f't2."{c}"' for c in cols)}) is not distinct from row({', '.join(f'd."{c}"' for c in cols)}))""")
            res["applied_deletes"] = cur.rowcount
            cur.execute(f"insert into {target} ({collist}) select {collist} from _c except all select {collist} from _b")
            res["applied_upserts"] = cur.rowcount
    res["status"] = "APPLIED" if apply else "DRY-RUN"
    return res


# ════════════════════════════════════════════════════════════════════
# B군: 워터마크
# ════════════════════════════════════════════════════════════════════
def sync_big(L, pgc, table, apply):
    key, extra = BIG[table]
    cur = pgc.cursor()
    schema, ptable = route_schema(table), norm_ident(table)
    target = f'"{schema}"."{ptable}"'
    tcols = pg_cols(cur, schema, ptable)
    if not tcols:
        return {"table": table, "status": "SKIP-no-target"}
    ttypes = {c: _pgtype_for_clean(t) for c, t in tcols}
    pk = pg_pk(cur, schema, ptable) or [key]
    lmap = {norm_ident(c): c for c in L.columns(table)}
    cols = [c for c, _ in tcols if c in lmap]
    types = [ttypes[c] for c in cols]
    new_cols = [c for c in lmap if c not in ttypes]

    # 9억번대는 신전산 전용 번호 → 워터마크에서 제외
    cur.execute(f'select max("{key}")::text from {target} where "{key}" < 900000000')
    wm = cur.fetchone()[0]
    since = BASELINE_DATE
    conds, args = [], {"since": since}
    if wm is not None:
        conds.append(f"`{lmap[key]}` > %(wm)s")
        args["wm"] = wm
    if extra:
        conds.append(extra)
    where = " OR ".join(f"({c})" for c in conds) if conds else "1=1"

    cur.execute(f"create temp table _c (like {target}) on commit drop")
    n = 0
    for rows in L.iter_chunks(table, [lmap[c] for c in cols], lmap[key], where, args):
        n += copy_rows(cur, "_c", cols, types, rows)
    collist = ", ".join(f'"{c}"' for c in cols)
    on = " and ".join(f'c."{k}" = t."{k}"' for k in pk)
    rowc = ", ".join(f'c."{c}"' for c in cols)
    rowt = ", ".join(f't."{c}"' for c in cols)
    cur.execute(f"""select count(*) filter (where t."{pk[0]}" is null),
                           count(*) filter (where t."{pk[0]}" is not null and row({rowc}) is distinct from row({rowt}))
                    from _c c left join {target} t on {on}""")
    nnew, nchg = cur.fetchone()
    res = {"table": table, "watermark": wm, "since": since, "legacy_rows_read": n,
           "new": nnew, "changed": nchg, "new_legacy_columns": new_cols, "pk": pk}
    if apply and (nnew or nchg):
        has_pk = bool(pg_pk(cur, schema, ptable))
        if has_pk:
            sets = ", ".join(f'"{c}" = excluded."{c}"' for c in cols if c not in pk)
            cur.execute(f"""insert into {target} ({collist})
                select {', '.join(f'c."{c}"' for c in cols)} from _c c
                left join {target} t on {on}
                where t."{pk[0]}" is null or row({rowc}) is distinct from row({rowt})
                on conflict ({', '.join(f'"{k}"' for k in pk)}) do update set {sets}""")
        else:  # 무PK 로그(reserve_info_history): 새 키만 추가
            cur.execute(f"""insert into {target} ({collist})
                select {', '.join(f'c."{c}"' for c in cols)} from _c c
                where not exists (select 1 from {target} t where {on})""")
        res["applied_upserts"] = cur.rowcount
    res["status"] = "APPLIED" if apply else "DRY-RUN"
    return res


# ════════════════════════════════════════════════════════════════════
def main():
    ap = argparse.ArgumentParser(description="레거시 MySQL → Supabase 변경분만 이관(레거시 읽기전용)")
    ap.add_argument("--apply", action="store_true", help="실제 반영(기본은 dry-run)")
    ap.add_argument("--apply-deletes", action="store_true", help="레거시에서 삭제된 행도 신전산에서 삭제")
    ap.add_argument("--tables", nargs="*", help="대상 테이블만(기본: 전체)")
    args = ap.parse_args()

    L = LegacyRO()
    print(f"[레거시] Threads_running={L.busy_guard()} (한도 {MAX_THREADS}) · 읽기전용 세션")
    ltables = L.tables()
    base = baseline_index()
    want = set(args.tables) if args.tables else None

    plan_full = sorted(t for t in base if t in ltables and t not in SKIP and t not in BIG
                       and (want is None or t in want))
    plan_big = sorted(t for t in BIG if t in ltables and (want is None or t in want))
    new_tables = sorted(t for t in ltables - set(base) if t not in SKIP)

    pgc = psycopg2.connect(**PG)
    report = {"run_at": datetime.datetime.now().isoformat(timespec="seconds"),
              "mode": "apply" if args.apply else "dry-run",
              "apply_deletes": args.apply_deletes, "baseline": BASELINE_DATE,
              "tables": [], "legacy_tables_not_in_baseline": new_tables}
    for kind, tables in (("full", plan_full), ("big", plan_big)):
        for t in tables:
            L.busy_guard()
            t0 = time.time()
            try:
                with pgc:  # 테이블 단위 트랜잭션: 실패하면 그 테이블만 롤백
                    if args.apply:  # legacy.* 조회전용 잠금의 재이관 전용 통과(이 트랜잭션만)
                        with pgc.cursor() as g:
                            g.execute("set local smeag.legacy_write = 'on'")
                    r = (sync_full(L, pgc, t, base[t], args.apply, args.apply_deletes) if kind == "full"
                         else sync_big(L, pgc, t, args.apply))
            except Exception as e:
                r = {"table": t, "status": f"ERROR: {e}"}
            r["kind"], r["seconds"] = kind, round(time.time() - t0, 1)
            report["tables"].append(r)
            print(f"  {kind:4} {t:24} 신규 {r.get('new', '-'):>6}  변경 {r.get('changed', '-'):>6}"
                  f"  레거시삭제 {r.get('deleted_in_legacy', '-'):>5}  충돌 {len(r.get('conflicts', []) or []):>3}"
                  f"  {r['status']} ({r['seconds']}s)")
            time.sleep(SLEEP)
    pgc.close()

    os.makedirs(REPORT_DIR, exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S") + f"_{os.getpid()}"
    out = os.path.join(REPORT_DIR, f"legacy_delta_{report['mode']}_{stamp}.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2, default=str)
    tot = lambda k: sum((r.get(k) or 0) for r in report["tables"] if isinstance(r.get(k), int))
    print(f"\n합계 신규 {tot('new')} · 변경 {tot('changed')} · 레거시삭제 {tot('deleted_in_legacy')}"
          f" · 신전산 수정 보호 {tot('kept_newsystem_edits')}")
    if new_tables:
        print("기준 덤프에 없는 레거시 테이블(이번엔 미이관):", ", ".join(new_tables))
    print("보고서:", out)
    if not args.apply:
        print("※ dry-run 입니다. 내용 확인 후 --apply 로 반영하세요.")


if __name__ == "__main__":
    main()
