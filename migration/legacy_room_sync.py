# -*- coding: utf-8 -*-
"""구전산 방배정(reserve_info·room_move·room_reserve·room_date) → 신전산 사본 맞춤 복사 (2026-12-24)

· 구전산은 SELECT/SHOW 만(LegacyRO). 신전산 사본을 구전산 현재와 똑같이 맞춘다.
· 구전산에 없는 행은 app.legacy_deleted_archive 에 보관한 뒤 삭제한다.
· 네 테이블을 한 트랜잭션으로 반영 — 실패하면 전부 롤백. 삭제가 MAX_DEL 을 넘으면 중단.
사용:  python3 legacy_room_sync.py [--apply]     (.env 의 MYSQL_*, PG_* 필요)
"""
import sys
import time

import psycopg2

import legacy_delta_sync as D
from config import PG

D.CHUNK, D.SLEEP = 20000, 0.3
KEYS = {"reserve_info": "ri_idx", "room_move": "m_idx", "room_reserve": "rr_idx", "room_date": None}
# 2026-12-24 승인 건수(2,054 / 3,325 / 86,834 / 31) + 약 2% 여유(그 사이 구전산 변경분)
MAX_DEL = {"reserve_info": 2100, "room_move": 3400, "room_reserve": 88600, "room_date": 41}


def main():
    apply = "--apply" in sys.argv
    L = D.LegacyRO(); L.busy_guard()
    pg = psycopg2.connect(**PG); cur = pg.cursor()
    meta = {}
    for t, k in KEYS.items():                       # 1) 구전산 현재를 임시 테이블로
        t0 = time.time()
        tc = D.pg_cols(cur, "legacy", t); types = dict(tc)
        lm = {D.norm_ident(c): c for c in L.columns(t)}
        cols = [c for c, _ in tc if c in lm]
        assert len(cols) == len(tc) == len(lm), f"{t} 칸 구성이 다름"
        ty = [D._pgtype_for_clean(types[c]) for c in cols]
        cur.execute(f"create temp table c_{t} (like legacy.{t})")
        if k:
            n = sum(D.copy_rows(cur, f"c_{t}", cols, ty, r) for r in L.iter_chunks(t, [lm[c] for c in cols], k))
        else:
            n = D.copy_rows(cur, f"c_{t}", cols, ty, L.q("select " + ",".join(f"`{lm[c]}`" for c in cols) + f" from `{t}`")[1])
        if k:
            cur.execute(f"create unique index on c_{t}({k})")
        cur.execute(f"analyze c_{t}")
        exp = int(D._s(L.q(f"select count(*) from `{t}`")[1][0][0]))
        assert n and abs(n - exp) <= 200, f"{t} 읽은 행 {n} ≠ 구전산 {exp}"
        meta[t] = (cols, n)
        print(f"읽기 {t} {n}행 {time.time()-t0:.0f}s", flush=True)
    pg.commit()

    cur.execute("set local smeag.legacy_write = 'on'")   # 2) 한 트랜잭션으로 반영
    cur.execute("""create table if not exists app.legacy_deleted_archive(
        id bigint generated always as identity primary key, table_name text not null, row_pk text,
        row_data jsonb not null, archived_at timestamptz not null default now())""")
    cur.execute("alter table app.legacy_deleted_archive enable row level security")
    cur.execute("revoke all on app.legacy_deleted_archive from public, anon, authenticated")
    for t, k in KEYS.items():
        cols, n = meta[t]; cl = ", ".join(f'"{c}"' for c in cols)
        if k:
            gone = f"not exists (select 1 from c_{t} c where c.{k} = t.{k})"
        else:
            gone = f"not exists (select 1 from c_{t} c where c is not distinct from t)"
        cur.execute(f"""insert into app.legacy_deleted_archive(table_name,row_pk,row_data)
            select '{t}', {f't.{k}::text' if k else 'null'}, to_jsonb(t) from legacy.{t} t where {gone}""")
        arch = cur.rowcount
        assert arch <= MAX_DEL[t], f"{t} 삭제 {arch} > 승인 한도 {MAX_DEL[t]}"
        cur.execute(f"delete from legacy.{t} t where {gone}"); dele = cur.rowcount
        assert arch == dele
        if k:
            sets = ", ".join(f'"{c}"=c."{c}"' for c in cols if c != k)
            cur.execute(f"update legacy.{t} t set {sets} from c_{t} c where c.{k}=t.{k} and row(c.*) is distinct from row(t.*)")
            upd = cur.rowcount
            cur.execute(f"insert into legacy.{t}({cl}) select {cl} from c_{t} c where not exists (select 1 from legacy.{t} t where t.{k}=c.{k})")
        else:
            upd = 0
            cur.execute(f"insert into legacy.{t}({cl}) select {cl} from c_{t} except all select {cl} from legacy.{t}")
        ins = cur.rowcount
        cur.execute(f"select count(*) from (select {cl} from c_{t} except all select {cl} from legacy.{t}) x"); miss = cur.fetchone()[0]
        cur.execute(f"select count(*) from legacy.{t}"); tot = cur.fetchone()[0]
        assert miss == 0 and tot == n, f"{t} 대조 실패 miss={miss} {tot}/{n}"
        print(f"{t}: 보관·삭제 {dele} · 변경 {upd} · 신규 {ins} · 최종 {tot} = 구전산 {n}", flush=True)
    if apply:
        cur.execute("select app.refresh_room_reserve_seg()"); print(cur.fetchone()[0])
        pg.commit(); print("반영 완료")
    else:
        pg.rollback(); print("시험 실행 — 전부 롤백")


if __name__ == "__main__":
    main()
