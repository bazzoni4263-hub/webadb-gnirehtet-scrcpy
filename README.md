# webadb-gnirehtet-scrcpy
Reverse-tether a USB phone through a GitHub Codespace, using WebADB (WebUSB) in your browser.

Flow: phone `localabstract:gnirehtet` → adb reverse (WebADB in browser) → WebSocket (port 8081) → `bridge/server.js` → `gnirehtet relay` (31416) in the Codespace.

1. Open in Codespaces (runs `setup.sh`, `start.sh`). Set port 8081 to **Public** if the WebSocket won't connect.
2. Open forwarded port 8080 in Chrome/Edge. Connect, then Start.
3. scrcpy: use https://app.webadb.com (built-in scrcpy). Native `scrcpy` is installed in the Codespace but a Codespace can't see your USB device.

Status: untested against real hardware; Tango (@yume-chan) reverse API may differ by version.
