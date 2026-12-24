# -*- coding: utf-8 -*-
"""구전산(MySQL) → 신전산 사본(legacy.*/cms.*) 매일 22:00 자동 복사 (2026-12-24)

· 구전산은 SELECT/SHOW 만. 신전산 자체 데이터(app.*)와 9억번대 번호는 건드리지 않는다.
· 묶음별 한 트랜잭션: [업무] → [방배정] → [이력 로그]. 한 묶음이 실패하면 그 묶음만 롤백.
· 구전산에서 없어진 행: 방배정 4개 테이블만 app.legacy_deleted_archive 에 보관 후 삭제, 나머지는 보고만.
· 자동 중단: 읽은 행 수 불일치 / 구전산 행이 사본보다 5% 넘게 적음 / 변경 20% 초과 / 삭제 한도 초과.
· g4_member: 비밀번호는 복사 안 함, 기존 계정 mb_level 은 덮어쓰지 않음.
사용:  python3 legacy_nightly_sync.py [--apply]    (기본 = 시험 실행, 전부 롤백)
"""
import datetime
import sys
import time

import psycopg2

import legacy_delta_sync as D
from config import PG

D.CHUNK, D.SLEEP = 20000, 0.3
D.BASELINE_DATE = (datetime.datetime.now() - datetime.timedelta(days=60)).strftime("%Y-%m-%d 00:00:00")

BUSINESS = ["student_info", "student_change", "student_info_invoice", "student_payment",
            "course_info", "course_category", "course_info_new", "uhak_agency_com", "student_counsel",
            "student_group_info", "g4_member", "room_category", "room_info", "room_list"]
# 방배정: 하룻밤 삭제 한도(7~12월 하루 평균: 예약 13 · 이동 20 · 날짜별 530)
ROOMS = {"reserve_info": 300, "room_move": 500, "room_reserve": 10000, "room_date": 41}
LOGS = list(D.BIG)
NEW_ID = 900000000


class Stop(Exception):
    pass


def stage(L, cur, t):
    sc = D.route_schema(t)
    tc = D.pg_cols(cur, sc, t); types = dict(tc)
    lm = {D.norm_ident(c): c for c in L.columns(t)}
    cols = [c for c, _ in tc if c in lm and c not in D.PROTECT_COLS.get(t, ())]
    ty = [D._pgtype_for_clean(types[c]) for c in cols]
    pk = D.pg_pk(cur, sc, t)
    cur.execute(f'create temp table c_{t} (like {sc}.{t}) on commit drop')
    if len(pk) == 1:
        n = sum(D.copy_rows(cur, f"c_{t}", cols, ty, r)
                for r in L.iter_chunks(t, [lm[c] for c in cols], lm[pk[0]]))
        cur.execute(f'create unique index on c_{t}("{pk[0]}")')
    else:
        n = D.copy_rows(cur, f"c_{t}", cols, ty,
                        L.q("select " + ",".join(f"`{lm[c]}`" for c in cols) + f" from `{t}`")[1])
    cur.execute(f"analyze c_{t}")
    now = int(D._s(L.q(f"select count(*) from `{t}`")[1][0][0]))
    if abs(n - now) > 300:
        raise Stop(f"{t}: 읽은 행 {n} ≠ 구전산 {now}")
    return sc, cols, pk, n


def mirror(L, cur, t, max_del=None):
    """max_del=None → 구전산에서 없어진 행은 세기만 한다."""
    sc, cols, pk, n = stage(L, cur, t)
    tgt = f"{sc}.{t}"
    cl = ", ".join(f'"{c}"' for c in cols)
    cc = ", ".join(f'c."{c}"' for c in cols); tt = ", ".join(f't."{c}"' for c in cols)
    k = pk[0] if len(pk) == 1 else None
    # 9억번대 = 신전산 전용 번호. 단 room_reserve 는 구전산 번호 자체가 21억대, 회원은 해당 없음.
    own = f' and t."{k}" < {NEW_ID}' if k and t in ("student_info", "student_change") else ""
    cur.execute(f"select count(*) from {tgt}"); before = cur.fetchone()[0]
    if n < before * 0.95:
        raise Stop(f"{t}: 구전산 {n}행 < 사본 {before}행의 95% — 비정상 감소")
    gone = (f'not exists (select 1 from c_{t} c where c."{k}" = t."{k}")' if k
            else f"not exists (select 1 from c_{t} c where row({cc}) is not distinct from row({tt}))")
    cur.execute(f"select count(*) from {tgt} t where {gone}{own}"); ngone = cur.fetchone()[0]
    dele = 0
    if max_del is not None and ngone:
        if ngone > max_del:
            raise Stop(f"{t}: 삭제 대상 {ngone} > 하루 한도 {max_del}")
        cur.execute(f"""insert into app.legacy_deleted_archive(table_name,row_pk,row_data)
            select '{t}', {f't."{k}"::text' if k else 'null'}, to_jsonb(t) from {tgt} t where {gone}{own}""")
        cur.execute(f"delete from {tgt} t where {gone}{own}"); dele = cur.rowcount
    upd = 0
    if k:
        keep = D.NO_UPDATE_COLS.get(t, ())
        uc = [c for c in cols if c != k and c not in keep]
        cur.execute(f"""update {tgt} t set {", ".join(f'"{c}"=c."{c}"' for c in uc)} from c_{t} c
            where c."{k}"=t."{k}" and row({", ".join(f'c."{c}"' for c in uc)})
                  is distinct from row({", ".join(f't."{c}"' for c in uc)})""")
        upd = cur.rowcount
        if t != "g4_member" and upd > max(200, before * 0.2):
            raise Stop(f"{t}: 변경 {upd}행 — 20% 초과, 일괄 변경 의심")
        cur.execute(f'insert into {tgt}({cl}) select {cl} from c_{t} c '
                    f'where not exists (select 1 from {tgt} t where t."{k}"=c."{k}")')
    else:
        cur.execute(f"insert into {tgt}({cl}) select {cl} from c_{t} except all select {cl} from {tgt}")
    ins = cur.rowcount
    note = f" · 구전산에서 없어짐 {ngone}(남겨 둠)" if max_del is None and ngone else ""
    print(f"  {t:22} 신규 {ins} · 변경 {upd} · 보관삭제 {dele}{note} · 구전산 {n}행", flush=True)


def group(L, pg, name, apply, fn):
    t0 = time.time()
    try:
        L.busy_guard()
        cur = pg.cursor()
        cur.execute("set local smeag.legacy_write = 'on'")
        fn(cur)
        pg.commit() if apply else pg.rollback()
        print(f"[OK] {name} {'반영' if apply else '시험(롤백)'} {time.time()-t0:.0f}s", flush=True)
        return True
    except (Exception, SystemExit) as e:
        try:
            pg.rollback()
        except Exception:
            pass
        print(f"[FAIL] {name} — 이 묶음은 반영 안 됨: {e}", flush=True)
        return False


def main():
    apply = "--apply" in sys.argv
    L = D.LegacyRO(); pg = psycopg2.connect(**PG)
    c = pg.cursor(); c.execute("select pg_try_advisory_lock(20261224)")
    if not c.fetchone()[0]:
        sys.exit("[중단] 다른 복사가 실행 중")
    pg.commit()

    def business(cur):
        for t in BUSINESS:
            mirror(L, cur, t)

    def rooms(cur):
        for t, m in ROOMS.items():
            mirror(L, cur, t, m)
        cur.execute("select app.refresh_room_reserve_seg()"); print("  배치도 집계", cur.fetchone()[0])

    def logs(cur):
        for t in LOGS:
            r = D.sync_big(L, pg, t, True)
            cur.execute("drop table _c")
            print(f"  {t:22} 신규 {r['new']} · 변경 {r['changed']}", flush=True)

    ok = [group(L, pg, n, apply, f) for n, f in (("업무", business), ("방배정", rooms), ("이력 로그", logs))]
    pg.close()
    sys.exit(0 if all(ok) else 1)


if __name__ == "__main__":
    main()
