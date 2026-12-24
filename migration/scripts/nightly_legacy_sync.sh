#!/usr/bin/env bash
# 구전산 → 신전산 매일 자동 복사 (launchd: 매일 22:00 맥 시간, com.smeag.nightly-legacy-sync)
#   로그: ~/SMEAG_Backups/legacy_sync.log   수동: bash migration/scripts/nightly_legacy_sync.sh
#   시험(반영 안 함): cd migration && python3 legacy_nightly_sync.py   (.env 로드 필요)
set -uo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
REPO="/Users/kwangseobpark/smeag-old-system-analysis"
LOG="/Users/kwangseobpark/SMEAG_Backups/legacy_sync.log"
exec >>"$LOG" 2>&1
echo "===== $(date '+%F %T') 구전산 → 신전산 복사 시작"
set -a; . "$REPO/.env"; set +a
cd "$REPO/migration" || exit 1
RC=1
for i in 1 2; do     # 접속 끊김 대비 1회 재시도(같은 내용 재실행은 안전)
  /usr/bin/caffeinate -i /usr/bin/python3 -u legacy_nightly_sync.py ${SYNC_MODE---apply}; RC=$?
  [ "$RC" -eq 0 ] && break
  [ "$i" -eq 1 ] && { echo "실패(코드 $RC) — 5분 뒤 재시도"; sleep 300; }
done
echo "===== $(date '+%F %T') 종료 (코드=$RC)"
if [ "$RC" -ne 0 ]; then
  osascript -e 'display notification "구전산 복사 일부 실패 — ~/SMEAG_Backups/legacy_sync.log 확인" with title "SMEAG 구전산 복사"' || true
fi
exit "$RC"
