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
If you re-run it: `pkill -f bridge/server.js; pkill -f "gnirehtet relay"; bash start.sh`

### 4. Open the page
Ports tab -> port **8080** -> click the **globe** icon (opens its own Chrome/Edge tab; the VS Code preview blocks USB). Keep the port **Private**.

### 5. In the page
1. **Pair new USB device** -> pick the phone -> tap **Allow USB debugging** on the phone (tick "Always allow").
2. **Install gnirehtet app** (first time) -> **Start gnirehtet** -> accept the VPN prompt. Keep the tab open.
3. **Start scrcpy** -> mirror appears. Click/drag = touch, wheel = scroll, click the screen then type = keys. Back/Home/Recents/Rotate buttons; Size slider resizes.
4. **File manager** (works like app.webadb.com/file-manager): starts at `/sdcard` as soon as the phone connects. Click a folder (or breadcrumb) to open it, double-click a file to preview text/images, tick checkboxes to **Download** / **Rename** / **Delete**, **New folder**, **Upload files**, **Upload folder**, or drag and drop files onto the list. Click Name/Size/Modified to sort. Rooted phone: tick **Use root (su)**, approve the superuser prompt, then browse `/` or `/data`. **Check root** tests `su`.
5. **APK installer**: choose or drag `.apk` files -> **Install**. Without root it streams the APK to `pm install` over adb. Tick **Use root (su)** to push it to `/data/local/tmp` and install with `su -c pm install` instead. Options: replace (-r), downgrade (-d), grant all permissions (-g), test APKs (-t). For split apps (unzip `.apks/.xapk` first) select every `.apk` part and tick *Install as one split app*. **List installed apps** / **Uninstall** are below it. If the phone says install blocked, enable *Install via USB* in Developer options (Xiaomi/Oppo/Vivo).
6. **Open adb shell** = shell on the phone.
7. **Open Codespace terminal** -> token from the Codespace terminal: `cat /tmp/term-token`.

### Rebuilding the page code (only if you edit `src/main.ts`)
```bash
cd src && npm install && npm run build
```

### Native scrcpy / adb in the Codespace (optional)
`setup.sh` installs the bundled scrcpy v5.1 + adb (`scrcpy --version`, `adb version`). A Codespace can't see your USB phone, so these only help with network ADB.

## Notes
- Only one program can hold the USB device: close other WebADB tabs, and run `adb kill-server` on your computer if pairing fails.
- Codespace terminal is a real shell: never make port 8080 Public. It also needs the token.
- scrcpy server v3.3.3 (in `web/`) is used by the page to match the library.
- Not fully tested on real hardware; send the page's log text if something fails.
