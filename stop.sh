#!/usr/bin/env bash
# Stop the gnirehtet relay and the web/bridge server started by start.sh
cd "$(dirname "$0")"
stopped=0
for pat in "bridge/server.js" "gnirehtet relay" "gnirehtet-rust-linux64/gnirehtet"; do
  if pkill -f "$pat" 2>/dev/null; then echo "stopped: $pat"; stopped=1; fi
done
sleep 1
# force-kill anything still holding the ports
for port in 8080 31416; do
  pid=$(ss -ltnp 2>/dev/null | grep ":$port " | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)
  if [ -n "$pid" ]; then kill -9 "$pid" 2>/dev/null && echo "force-killed pid $pid on port $port"; stopped=1; fi
done
rm -f /tmp/term-token
[ "$stopped" = 0 ] && echo "nothing was running" || echo "all stopped"
