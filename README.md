# webadb-gnirehtet-scrcpy

Use a USB phone from your browser through a GitHub Codespace: WebADB pairing, gnirehtet reverse tethering (phone gets internet with no network of its own), scrcpy screen mirror with touch/keyboard/rotate/resize, an `adb shell` on the phone, and a Codespace terminal, all on one forwarded port (8080).

```
phone <-USB-> your browser (WebADB) <-wss://...-8080.app.github.dev/ws-> bridge/server.js -> gnirehtet relay :31416 (Codespace)
```

## Step by step

### 1. Phone (once)
Settings -> About phone -> tap Build number 7x -> Developer options -> turn on **USB debugging**. Plug into the computer you're sitting at with a data cable, keep it unlocked, USB mode **File transfer**.

### 2. Codespace terminal: set up (first time, or after `git pull`)
```bash
cd /workspaces/webadb-gnirehtet-scrcpy
git pull
bash setup.sh
```

### 3. Codespace terminal: start the relay + web server
```bash
bash start.sh
sleep 2
tail /tmp/relay.log /tmp/bridge.log      # expect: "listening on 8080 (ui + /ws)"
```
Stop everything with `bash stop.sh`. `start.sh` already runs it first, so re-running `bash start.sh` is a safe restart.

### 4. Open the page
Ports tab -> port **8080** -> click the **globe** icon (opens its own Chrome/Edge tab; the VS Code preview blocks USB). Keep the port **Private**.

### 5. In the page
The page has a left sidebar like app.webadb.com. Everything shares one USB connection.

1. **Connection** -> tick **Auto-connect** (optional) -> **Pair new USB device** -> pick the phone -> tap **Allow USB debugging** (tick "Always allow").
2. **gnirehtet** -> **Install gnirehtet app** (first time) -> **Start gnirehtet** -> accept the VPN prompt. Keep the tab open.
3. **Scrcpy** -> Start. Mouse shortcuts (right = Back, middle = Home) and keyboard shortcuts are configurable under **Mouse and keyboard shortcuts**: switch each group off, add any number of custom shortcuts (keycode, text, shell command, URL, or built-in actions), disable single rows, reset to defaults. Extras: Screenshot, Record (WebM), Paste text (or Ctrl+V), Phone screen off, right-click = Back, middle-click = Home, auto-fit, full screen; quality settings are remembered. Click/drag = touch, wheel = scroll, click then type = keys. Back/Home/Recents/Rotate, Size slider.
4. **File Manager**: starts at `/sdcard`. Click folders, double-click to preview, tick items to Download/Rename/Delete, New folder, Upload files/folder, drag and drop. Rooted: tick **Use root (su)**.
4b. **Apps**: list user (or all) apps, Open, Stop, Clear data, Disable/Enable, Extract APK, Uninstall.
4c. **Quick Settings**: Wi-Fi, data, Bluetooth, airplane, stay awake, show touches, animations, dark mode, brightness, screen timeout, density/resolution (with reset), send text, open URL, dial.
5. **Shell**: interactive `adb shell` on the phone.
5b. **Command Runner**: run shell commands/scripts (optionally as root) with live output, history, and saved snippets (a few useful ones included). Ctrl+Enter runs.
5c. **Monitor**: live CPU, RAM, battery and network graphs, plus a process list by memory with Kill.
6. **Install APK**: choose or drag `.apk` files -> Install (optionally with root). Split apps, list installed apps, uninstall.
7. **Logcat**: choose buffer/format/level, optionally an app package (only that app) and presets (Crashes, ANR, Wi-Fi, Bluetooth), Start, regex filter, pause, save, clear.
8. **Device Info**: model, Android, build, battery, storage, screen, IP, all properties with search.
9. **Framebuffer**: capture framebuffer or a `screencap` screenshot, save as PNG; also a Screen recorder that uses the phone's own `screenrecord` encoder and downloads the .mp4.
10. **Bug Report**: generates and downloads a bugreport (.zip or .txt).
11. **Power**: reboot, recovery, bootloader, fastbootd, sideload, EDL, Samsung Odin, power off; power/volume/home/back/recents keys, notifications, unlock swipe.
12. **TCP/IP**: show listen addresses and Wi-Fi IP, enable/disable wireless adb.
13. **Packet Log**: every ADB protocol packet in and out (CNXN/AUTH/OPEN/OKAY/WRTE/CLSE) with filters, hex dump and JSON export. Capture starts at pairing, so it shows the auth handshake: if the phone never shows the Allow prompt, check whether an `AUTH` packet with the public key was sent.
14. **Reverse Tunnels**: list/remove tunnels (gnirehtet and scrcpy use them).
15. **Codespace Terminal**: shell in the Codespace; token from `cat /tmp/term-token`.

### Rebuilding the page code (only if you edit `src/main.ts`)
```bash
cd src && npm install && npm run build
```

### Native scrcpy / adb in the Codespace (optional)
`setup.sh` installs the bundled scrcpy v5.1 + adb (`scrcpy --version`, `adb version`). A Codespace can't see your USB phone, so these only help with network ADB.

## Notes
- Sidebar has a **Toggle dark theme** link (remembered).
- Only one program can hold the USB device: close other WebADB tabs, and run `adb kill-server` on your computer if pairing fails.
- Codespace terminal is a real shell: never make port 8080 Public. It also needs the token.
- scrcpy server v3.3.3 (in `web/`) is used by the page to match the library.
- Not fully tested on real hardware; send the page's log text if something fails.
