#!/usr/bin/env bash
# ============================================================================
# SMEAG 매일 백업 (launchd: 매일 20:30, com.smeag.nightly-backup)
#
#   1) Supabase 운영 DB 전체 → pg_dump custom 포맷 (읽기 전용)
#   2) 로컬 작업 폴더 → tar.gz (가상환경·worktree·정적 대용량 제외)
#      - smeag-old-system-analysis  (git 전체 이력 포함)
#      - smeag system plan          (backend/.venv 제외)
#      - Claude 메모리
#   3) 정적 대용량(sql/, sql.zip, backup/)은 static/ 에 최초 1회만 복사
#   4) 14일 지난 날짜 폴더 삭제
#
# 보관 위치: ~/SMEAG_Backups/YYYY-MM-DD/   로그: ~/SMEAG_Backups/backup.log
# 수동 실행: bash migration/scripts/nightly_backup.sh
# 복원(DB):  pg_restore -d <대상접속> --no-owner -n app supabase_*.dump
# ============================================================================
set -uo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

REPO="/Users/kwangseobpark/smeag-old-system-analysis"
PLAN="/Users/kwangseobpark/smeag system plan"
MEM="/Users/kwangseobpark/.claude/projects/-Users-kwangseobpark-smeag-old-system-analysis/memory"
ROOT="${BACKUP_ROOT:-/Users/kwangseobpark/SMEAG_Backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"

DAY="$(date +%Y-%m-%d)"
STAMP="$(date +%H%M)"
OUT="$ROOT/$DAY"
LOG="$ROOT/backup.log"
mkdir -p "$OUT" "$ROOT/static"
chmod 700 "$ROOT"
exec >>"$LOG" 2>&1
echo "===== $(date '+%F %T') 백업 시작 → $OUT"
FAIL=0

# ── 1) Supabase ────────────────────────────────────────────────────────────
set -a; . "$REPO/.env"; set +a
DB_FILE="$OUT/supabase_${DAY}_${STAMP}.dump"
if PGPASSWORD="$PG_PASS" pg_dump \
     "host=$PG_HOST port=${PG_PORT:-5432} dbname=${PG_DB:-postgres} user=$PG_USER sslmode=${PG_SSLMODE:-require}" \
     -Fc -Z 6 --no-owner --no-privileges -f "$DB_FILE.part"; then
  mv "$DB_FILE.part" "$DB_FILE"
  N=$(pg_restore --list "$DB_FILE" | grep -c "TABLE DATA")
  echo "[OK] Supabase  $(du -h "$DB_FILE" | cut -f1)  (테이블 데이터 ${N}개)"
else
  echo "[FAIL] Supabase pg_dump 실패"; rm -f "$DB_FILE.part"; FAIL=1
fi

# ── 2) 로컬 폴더 ───────────────────────────────────────────────────────────
tar_one () {  # $1=이름 $2=상위폴더 $3=폴더명 나머지=제외패턴
  local name="$1" parent="$2" dir="$3"; shift 3
  local f="$OUT/${name}_${DAY}.tar.gz" ex=()
  for p in "$@"; do ex+=(--exclude="$p"); done
  if tar -czf "$f.part" ${ex[@]+"${ex[@]}"} -C "$parent" "$dir"; then
    mv "$f.part" "$f"; echo "[OK] $name  $(du -h "$f" | cut -f1)"
  else
    echo "[FAIL] $name tar 실패"; rm -f "$f.part"; FAIL=1
  fi
}
tar_one repo "$(dirname "$REPO")" "$(basename "$REPO")" \
  "*/node_modules" "*/.claude/worktrees" "*/supabase/.temp" \
  "smeag-old-system-analysis/sql" "smeag-old-system-analysis/sql.zip" \
  "smeag-old-system-analysis/backup"
tar_one plan "$(dirname "$PLAN")" "$(basename "$PLAN")" \
  "*/.venv" "*/node_modules" "*/__pycache__"
tar_one memory "$(dirname "$MEM")" "$(basename "$MEM")"

# ── 3) 정적 대용량: 최초 1회 ──────────────────────────────────────────────
for s in sql sql.zip backup; do
  if [ -e "$REPO/$s" ] && [ ! -e "$ROOT/static/$s" ]; then
    cp -R "$REPO/$s" "$ROOT/static/" && echo "[OK] static/$s 최초 복사"
  fi
done

# ── 4) 보관기간 정리 ───────────────────────────────────────────────────────
find "$ROOT" -maxdepth 1 -type d -name '20??-??-??' -mtime +"$KEEP_DAYS" -print -exec rm -rf {} +

echo "===== $(date '+%F %T') 종료 (실패=$FAIL)  디스크 여유 $(df -h "$ROOT" | awk 'NR==2{print $4}')"
if [ "$FAIL" -ne 0 ]; then
  osascript -e 'display notification "백업 일부 실패 — ~/SMEAG_Backups/backup.log 확인" with title "SMEAG 백업"' || true
fi
exit "$FAIL"
