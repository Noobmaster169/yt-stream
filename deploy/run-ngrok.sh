#!/usr/bin/env bash
# Keeps the tunnel up. The university firewall blocks inbound connections, so the api
# is published through an OUTBOUND ngrok tunnel to this account's static domain; the
# frontend's BACKEND_URL points at it. This is the third tunnel on the box next to
# yt-engine's and retina's, on its own account, config file and inspection port.
#
# Install: ngrok config add-authtoken <token> --config ~/yt-stream/ngrok.yml
#          (then add "web_addr: 127.0.0.1:4042" under agent: in that file)
#          crontab -e -> @reboot setsid nohup /home/student/yt-stream/run-ngrok.sh >/dev/null 2>&1 </dev/null &
set -u
NGROK_DOMAIN="${NGROK_DOMAIN:-antiques-hazelnut-footman.ngrok-free.dev}"
PORT="${PORT:-8092}"
CONFIG="${CONFIG:-$HOME/yt-stream/ngrok.yml}"
LOG="${LOG:-$HOME/yt-stream/ngrok.log}"

while true; do
  echo "[$(date -Is)] starting ngrok: $NGROK_DOMAIN -> 127.0.0.1:$PORT" >> "$LOG"
  /snap/bin/ngrok http --config "$CONFIG" --domain="$NGROK_DOMAIN" "$PORT" --log=stdout >> "$LOG" 2>&1
  echo "[$(date -Is)] ngrok exited ($?); restarting in 5s" >> "$LOG"
  sleep 5
done
