# webadb-gnirehtet-scrcpy

Reverse-tether a USB phone through a GitHub Codespace using WebADB (WebUSB) in your browser.

```
phone gnirehtet app -> localabstract:gnirehtet -> WebADB reverse tunnel (your browser)
  -> wss://<codespace>-8080.app.github.dev/ws -> bridge/server.js -> gnirehtet relay :31416 (Codespace)
```

## Use
1. Open the repo in a Codespace. `setup.sh` installs the relay; `start.sh` launches relay + bridge on every start.
2. Open forwarded port **8080** in Chrome/Edge (single port, no public-port setting needed).
3. Connect USB -> Install gnirehtet app -> Start gnirehtet. Accept the VPN prompt. Keep the tab open.

Logs: `/tmp/relay.log`, `/tmp/bridge.log`.

## Limits
- Untested on real hardware; the @yume-chan reverse API may differ by version.
- scrcpy (mirror with touch, scroll, keyboard and Back/Home/Recents) now runs in the page via WebCodecs, using the bundled scrcpy server v3.3.3 (matches the library). Source: src/main.ts, bundled to web/app.js.
- scrcpy v5.1 (official Linux build incl. adb) is bundled in `vendor/` and installed by `setup.sh`. The project publishes no .deb. A Codespace cannot see USB devices, so native scrcpy only works with network ADB.
