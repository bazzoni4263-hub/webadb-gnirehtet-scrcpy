#!/usr/bin/env bash
cd "$(dirname "$0")"
bash ./stop.sh >/dev/null 2>&1   # avoid duplicates / port conflicts
GN=$(ls tools/gnirehtet-rust-linux64*/gnirehtet 2>/dev/null | head -1)
[ -z "$GN" ] && GN=$(find tools -name gnirehtet -type f | head -1)
chmod +x "$GN"
nohup "$GN" relay > /tmp/relay.log 2>&1 &
nohup node bridge/server.js > /tmp/bridge.log 2>&1 &
echo "relay + bridge started"
