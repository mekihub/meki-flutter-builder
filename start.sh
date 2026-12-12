#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "$0")"
node -e "const c=require('./config'); for(const k of ['API_ID','API_HASH','BOT_TOKEN']) if(!c[k]||String(c[k]).startsWith('ISI_')) throw new Error('Isi '+k+' di config.js')"
BIN="$(node -p "require('./config').LOCAL_BOT_API_BINARY || './bin/telegram-bot-api'")"
DATA="$(node -p "require('./config').LOCAL_BOT_API_DATA || './telegram-bot-api-data'")"
API_ID="$(node -p "require('./config').API_ID")"
API_HASH="$(node -p "require('./config').API_HASH")"
if [[ ! -x "$BIN" ]]; then
  echo "ERROR: Binary Telegram Local Bot API tidak ditemukan atau tidak executable: $BIN"
  echo "Letakkan binary Linux yang cocok di lokasi tersebut. Hosting harus mengizinkan proses tambahan."
  exit 1
fi
mkdir -p "$DATA"
"$BIN" --api-id="$API_ID" --api-hash="$API_HASH" --local --http-port=8081 --dir="$DATA" &
API_PID=$!
cleanup(){ kill "$API_PID" 2>/dev/null || true; }
trap cleanup EXIT INT TERM
for i in {1..60}; do
  if curl -fsS http://127.0.0.1:8081/ >/dev/null 2>&1; then break; fi
  kill -0 "$API_PID" 2>/dev/null || { echo 'Local Bot API berhenti saat startup.'; exit 1; }
  sleep 1
done
node src/bot.js
