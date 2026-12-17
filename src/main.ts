import { Adb, AdbDaemonTransport } from "@yume-chan/adb";
import { AdbDaemonWebUsbDeviceManager, type AdbDaemonWebUsbDevice } from "@yume-chan/adb-daemon-webusb";
import AdbWebCredentialStore from "@yume-chan/adb-credential-web";
import { AdbScrcpyClient, AdbScrcpyOptions3_3_3 } from "@yume-chan/adb-scrcpy";
import { AndroidKeyCode, AndroidKeyEventAction, AndroidMotionEventAction, AndroidMotionEventButton, ScrcpyPointerId } from "@yume-chan/scrcpy";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebCodecsVideoDecoder, BitmapVideoFrameRenderer } from "@yume-chan/scrcpy-decoder-webcodecs";

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const logEl = $("log");
const log = (m: string) => { logEl.textContent += m + "\n"; logEl.scrollTop = logEl.scrollHeight; console.log(m); };
const AM = "am start -a com.genymobile.gnirehtet.";
const CMP = " -n com.genymobile.gnirehtet/.GnirehtetActivity";
const SERVER_PATH = "/data/local/tmp/scrcpy-server.jar";
const SERVER_VERSION = "3.3.3";

let adb: Adb | undefined;
let scrcpy: AdbScrcpyClient<any> | undefined;
let decoder: WebCodecsVideoDecoder | undefined;
let vw = 0, vh = 0;
const mgr = AdbDaemonWebUsbDeviceManager.BROWSER;
const buttons = ["i", "s", "x", "m", "ms", "kb", "kh", "kr", "rot", "sh", "fbgo", "fbup", "fbck", "fbmk", "fbupl"];
const setEnabled = (on: boolean) => buttons.forEach(b => (($(b) as HTMLButtonElement).disabled = !on));
const withTimeout = <T,>(p: Promise<T>, ms: number, msg: string) =>
  Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error(msg)), ms))]);

async function connectDevice(dev: AdbDaemonWebUsbDevice) {
  try {
    log("opening " + dev.name + " ...");
    const conn = await dev.connect();
    log("USB opened. Waiting for phone: unlock it and tap ALLOW on the USB debugging prompt (60s)...");
    const transport = await withTimeout(
      AdbDaemonTransport.authenticate({ serial: dev.serial, connection: conn, credentialStore: new AdbWebCredentialStore() }),
      60000, "timed out waiting for the phone to authorize");
    adb = new Adb(transport);
    transport.disconnected.then(() => { log("device disconnected"); adb = undefined; setEnabled(false); });
    log("connected: " + transport.banner.model + " (" + dev.serial + ")");
    setEnabled(true);
  } catch (e) {
    log("connect failed: " + e);
    log("Tips: close other WebADB tabs and run `adb kill-server` locally; unplug/replug; on Windows use the WinUSB driver (Zadig).");
  }
}

async function listPaired() {
  const box = $("paired"); box.textContent = "";
  if (!mgr) return;
  const devs = await mgr.getDevices();
  devs.forEach(d => {
    const b = document.createElement("button");
    b.textContent = "Connect " + d.name + " (" + d.serial + ")";
    b.onclick = () => connectDevice(d);
    box.appendChild(b); box.appendChild(document.createElement("br"));
  });
  if (!devs.length) box.textContent = "No paired devices yet.";
}

async function sh(cmd: string) { return (await adb!.subprocess.noneProtocol.spawnWaitText(cmd)).trim(); }

if (window.top !== window.self) log("WARNING: inside an iframe/preview. WebUSB is blocked there. Open the forwarded URL in its own Chrome/Edge tab.");
if (!mgr) log("WebUSB unavailable: use desktop Chrome/Edge over https.");
log("app build: tango adb 2.6 / scrcpy server " + SERVER_VERSION);

$("c").onclick = async () => {
  try {
    const dev = await mgr!.requestDevice();
    if (!dev) return log("no device selected (USB debugging on? data cable?)");
    await listPaired();
    await connectDevice(dev);
  } catch (e) { log("pairing failed: " + e); }
};
navigator.usb?.addEventListener("connect", listPaired);
navigator.usb?.addEventListener("disconnect", () => { log("USB device unplugged"); listPaired(); });
listPaired();

// ---- gnirehtet ----
$("i").onclick = async () => {
  try {
    const buf = new Uint8Array(await (await fetch("/gnirehtet.apk")).arrayBuffer());
    log("installing gnirehtet APK (" + buf.length + " bytes)...");
    const p = await adb!.subprocess.noneProtocol.spawn("pm install -S " + buf.length);
    const w = p.stdin.getWriter(); await w.write(buf); await w.close();
    let out = ""; const dec = new TextDecoder(); const r = p.output.getReader();
    for (;;) { const { done, value } = await r.read(); if (done) break; out += dec.decode(value); }
    log("install: " + out.trim());
  } catch (e) { log("install failed: " + e); }
};

$("s").onclick = async () => {
  const wsUrl = location.origin.replace(/^http/, "ws") + "/ws";
  try {
    await adb!.reverse.add("localabstract:gnirehtet", async (socket: any) => {
      const ws = new WebSocket(wsUrl); ws.binaryType = "arraybuffer";
      try { await new Promise<void>((ok, no) => { ws.onopen = () => ok(); ws.onerror = () => no(new Error("ws failed")); }); }
      catch (e) { log("bridge websocket failed: " + e); try { socket.close(); } catch {} return; }
      const w = socket.writable.getWriter();
      ws.onmessage = e => w.write(new Uint8Array(e.data)).catch(() => ws.close());
      ws.onclose = () => w.close().catch(() => {});
      socket.readable.pipeTo(new WritableStream({ write: (c: Uint8Array) => ws.send(c as any), close: () => ws.close(), abort: () => ws.close() })).catch(() => ws.close());
    });
    log("reverse tunnel up");
    log(await sh(AM + "START" + CMP + " --esa dnsServers 8.8.8.8"));
    log("gnirehtet started: accept the VPN dialog on the phone. Keep this tab open.");
  } catch (e) { log("start failed: " + e); }
};
$("x").onclick = async () => { try { log(await sh(AM + "STOP" + CMP)); } catch (e) { log("stop failed: " + e); } };

// ---- scrcpy (screen mirror) ----
$("m").onclick = async () => {
  try {
    if (!WebCodecsVideoDecoder.isSupported) return log("WebCodecs not supported in this browser");
    if (scrcpy) { log("already mirroring"); return; }
    log("pushing scrcpy server...");
    const bytes = new Uint8Array(await (await fetch("/scrcpy-server-v" + SERVER_VERSION)).arrayBuffer());
    await AdbScrcpyClient.pushServer(adb!, new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } }) as any, SERVER_PATH);
    const options = new AdbScrcpyOptions3_3_3({ audio: false, control: true, maxSize: 1024, videoBitRate: 4_000_000 } as any);
    log("starting scrcpy...");
    scrcpy = await AdbScrcpyClient.start(adb!, SERVER_PATH, options);
    scrcpy.output.pipeTo(new WritableStream({ write: (l: string) => { log("[scrcpy] " + l); } }) as any).catch(() => {});
    const video = await scrcpy.videoStream;
    const canvas = $("screen") as HTMLCanvasElement;
    decoder = new WebCodecsVideoDecoder({ codec: video.metadata.codec, renderer: new BitmapVideoFrameRenderer(canvas) });
    video.stream.pipeTo(decoder.writable).catch(e => log("video stream ended: " + e));
    scrcpy.exited.then(() => { log("scrcpy stopped"); scrcpy = undefined; });
    vw = video.width; vh = video.height;
    video.sizeChanged(({ width, height }) => { vw = width; vh = height; });
    log("mirroring with control: click/drag to touch, scroll wheel, type to send keys");
  } catch (e) { log("scrcpy failed: " + e); scrcpy = undefined; }
};
$("ms").onclick = async () => { try { await scrcpy?.close(); decoder?.dispose(); scrcpy = undefined; log("scrcpy closed"); } catch (e) { log("stop failed: " + e); } };

// ---- control input ----
const canvas = $("screen") as HTMLCanvasElement;
canvas.tabIndex = 0;
canvas.style.touchAction = "none";
const pos = (e: MouseEvent) => {
  const r = canvas.getBoundingClientRect();
  const x = Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1);
  const y = Math.min(Math.max((e.clientY - r.top) / r.height, 0), 1);
  return { pointerX: Math.round(x * vw), pointerY: Math.round(y * vh) };
};
const touch = (action: AndroidMotionEventAction, e: PointerEvent, pressure: number) => {
  const c = scrcpy?.controller; if (!c || !vw) return;
  c.injectTouch({ action, pointerId: ScrcpyPointerId.Finger, ...pos(e), videoWidth: vw, videoHeight: vh, pressure,
    actionButton: AndroidMotionEventButton.Primary, buttons: AndroidMotionEventButton.Primary } as any).catch(err => log("touch: " + err));
};
let down = false;
canvas.addEventListener("pointerdown", e => { canvas.focus(); canvas.setPointerCapture(e.pointerId); down = true; touch(AndroidMotionEventAction.Down, e, 1); });
canvas.addEventListener("pointermove", e => { if (down) touch(AndroidMotionEventAction.Move, e, 1); });
canvas.addEventListener("pointerup", e => { if (down) { down = false; touch(AndroidMotionEventAction.Up, e, 0); } });
canvas.addEventListener("pointercancel", e => { if (down) { down = false; touch(AndroidMotionEventAction.Up, e, 0); } });
canvas.addEventListener("wheel", e => {
  e.preventDefault();
  scrcpy?.controller?.injectScroll({ ...pos(e), videoWidth: vw, videoHeight: vh,
    scrollX: -Math.sign(e.deltaX), scrollY: -Math.sign(e.deltaY), buttons: 0 } as any).catch(err => log("scroll: " + err));
}, { passive: false });
const press = async (code: number) => {
  const c = scrcpy?.controller; if (!c) return log("start scrcpy first");
  await c.injectKeyCode({ action: AndroidKeyEventAction.Down, keyCode: code as any, repeat: 0, metaState: 0 } as any);
  await c.injectKeyCode({ action: AndroidKeyEventAction.Up, keyCode: code as any, repeat: 0, metaState: 0 } as any);
};
$("kb").onclick = () => press(AndroidKeyCode.AndroidBack).catch(e => log("key: " + e));
$("kh").onclick = () => press(AndroidKeyCode.AndroidHome).catch(e => log("key: " + e));
$("kr").onclick = () => press(AndroidKeyCode.AndroidAppSwitch).catch(e => log("key: " + e));
const special: Record<string, number> = { Enter: AndroidKeyCode.Enter, Backspace: AndroidKeyCode.Backspace, Tab: AndroidKeyCode.Tab,
  Escape: AndroidKeyCode.AndroidBack, ArrowUp: AndroidKeyCode.ArrowUp, ArrowDown: AndroidKeyCode.ArrowDown,
  ArrowLeft: AndroidKeyCode.ArrowLeft, ArrowRight: AndroidKeyCode.ArrowRight, Delete: AndroidKeyCode.Delete };
canvas.addEventListener("keydown", e => {
  if (!scrcpy?.controller || e.ctrlKey || e.metaKey) return;
  if (special[e.key] !== undefined) { e.preventDefault(); press(special[e.key]).catch(err => log("key: " + err)); }
  else if (e.key.length === 1) { e.preventDefault(); scrcpy.controller.injectText(e.key).catch(err => log("text: " + err)); }
});

// ---- rotate / resize ----
$("rot").onclick = () => scrcpy?.controller?.rotateDevice().catch(e => log("rotate: " + e)) ?? log("start scrcpy first");
const scale = $("scale") as HTMLInputElement;
const applyScale = () => { canvas.style.width = scale.value + "%"; $("scaleval").textContent = scale.value + "%"; };
scale.oninput = applyScale; applyScale();

// ---- terminals (xterm.js) ----
function makeTerm(host: HTMLElement) {
  host.textContent = "";
  const term = new Terminal({ cursorBlink: true, fontSize: 14, convertEol: false });
  const fit = new FitAddon(); term.loadAddon(fit); term.open(host); fit.fit();
  return { term, fit };
}
// adb shell on the phone
let shellProc: any;
$("sh").onclick = async () => {
  try {
    if (shellProc) { try { await shellProc.kill(); } catch {} shellProc = undefined; }
    const { term, fit } = makeTerm($("adbterm"));
    const svc: any = adb!.subprocess;
    const pty = await (svc.shellProtocol ?? svc.noneProtocol).pty();
    shellProc = pty;
    const w = pty.input.getWriter(); const enc = new TextEncoder();
    term.onData(d => w.write(enc.encode(d)));
    pty.output.pipeTo(new WritableStream({ write: (c: Uint8Array) => term.write(c) }) as any).catch(() => {});
    const doResize = () => { fit.fit(); pty.resize?.(term.rows, term.cols).catch(() => {}); };
    window.addEventListener("resize", doResize); doResize();
    pty.exited.then(() => { term.write("\r\n[shell closed]\r\n"); shellProc = undefined; });
    term.focus();
  } catch (e) { log("adb shell failed: " + e); }
};
// Codespace terminal
let tws: WebSocket | undefined;
$("ct").onclick = () => {
  const token = prompt("Codespace terminal token (run: cat /tmp/term-token)");
  if (!token) return;
  tws?.close();
  const { term, fit } = makeTerm($("csterm"));
  const url = location.origin.replace(/^http/, "ws") + "/term?token=" + encodeURIComponent(token) + "&cols=" + term.cols + "&rows=" + term.rows;
  const ws = tws = new WebSocket(url); ws.binaryType = "arraybuffer";
  ws.onopen = () => term.focus();
  ws.onmessage = e => term.write(new Uint8Array(e.data));
  ws.onclose = () => term.write("\r\n[terminal closed or token wrong]\r\n");
  term.onData(d => ws.readyState === 1 && ws.send(d));
  window.addEventListener("resize", () => fit.fit());
};

// ---- file browser (shell based; root via su) ----
const q = (x: string) => "'" + x.replace(/'/g, "'\\''") + "'";
const fbPath = $("fbpath") as HTMLInputElement;
const fbRoot = $("fbroot") as HTMLInputElement;
const wrap = (script: string) => (fbRoot.checked ? "su -c " + q(script) : script);
async function runBytes(cmd: string): Promise<Uint8Array> {
  const p = await adb!.subprocess.noneProtocol.spawn(cmd);
  const parts: Uint8Array[] = []; let n = 0; const r = p.output.getReader();
  for (;;) { const { done, value } = await r.read(); if (done) break; parts.push(value); n += value.length; }
  const out = new Uint8Array(n); let o = 0; for (const c of parts) { out.set(c, o); o += c.length; }
  return out;
}
const dec = new TextDecoder();
const joinPath = (d: string, n: string) => (d.endsWith("/") ? d : d + "/") + n;
const fmtSize = (b: number) => b < 1024 ? b + " B" : b < 1048576 ? (b / 1024).toFixed(1) + " KB" : b < 1073741824 ? (b / 1048576).toFixed(1) + " MB" : (b / 1073741824).toFixed(2) + " GB";
function saveBlob(name: string, data: Uint8Array) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([data as any])); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
async function listDir(dir: string) {
  const list = $("fblist"); list.textContent = "loading...";
  const script = "cd " + q(dir) + " || exit 1; stat -c '%A|%U|%G|%s|%Y|%n' .[!.]* ..?* * 2>/dev/null";
  const text = dec.decode(await runBytes(wrap(script)));
  fbPath.value = dir;
  const rows: { mode: string; user: string; grp: string; size: number; mtime: number; name: string }[] = [];
  const errs: string[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const f = line.split("|");
    if (f.length >= 6 && /^[-dlbcps][rwxsStT-]{9}$/.test(f[0])) {
      rows.push({ mode: f[0], user: f[1], grp: f[2], size: +f[3], mtime: +f[4], name: f.slice(5).join("|") });
    } else errs.push(line);
  }
  rows.sort((a, b) => (+(b.mode[0] === "d") - +(a.mode[0] === "d")) || a.name.localeCompare(b.name));
  list.textContent = "";
  if (errs.length) { const e = document.createElement("div"); e.style.color = "#b00"; e.textContent = errs.slice(0, 5).join("\n") + (fbRoot.checked ? "" : "\n(try the Use root box if the phone is rooted)"); list.appendChild(e); }
  const tbl = document.createElement("table"); tbl.style.cssText = "border-collapse:collapse;width:100%;font:13px monospace";
  for (const r of rows) {
    const tr = document.createElement("tr"); tr.style.borderBottom = "1px solid #ddd";
    const isDir = r.mode[0] === "d", isLink = r.mode[0] === "l";
    const full = joinPath(dir, r.name);
    const td = (t: string) => { const c = document.createElement("td"); c.style.padding = "2px 6px"; c.textContent = t; tr.appendChild(c); return c; };
    const nameCell = td((isDir ? "[dir] " : isLink ? "[link] " : "") + r.name);
    if (isDir || isLink) { nameCell.style.cursor = "pointer"; nameCell.style.color = "#06c"; nameCell.onclick = () => openDir(full); }
    td(r.mode); td(r.user + ":" + r.grp); td(isDir ? "" : fmtSize(r.size)); td(new Date(r.mtime * 1000).toISOString().slice(0, 16).replace("T", " "));
    const act = document.createElement("td"); act.style.padding = "2px 6px";
    const btn = (label: string, fn: () => void) => { const b = document.createElement("button"); b.textContent = label; b.onclick = fn; act.appendChild(b); act.appendChild(document.createTextNode(" ")); };
    if (!isDir) { btn("Download", () => dl(full, r.name)); btn("View", () => view(full)); }
    btn("Delete", () => del(full));
    tr.appendChild(act); tbl.appendChild(tr);
  }
  list.appendChild(tbl);
  if (!rows.length && !errs.length) list.appendChild(document.createTextNode("(empty)"));
}
async function openDir(d: string) { try { await listDir(d); } catch (e) { log("list failed: " + e); } }
async function dl(path: string, name: string) {
  try { log("downloading " + path + " ..."); const b = await runBytes(wrap("cat " + q(path))); saveBlob(name, b); log("downloaded " + fmtSize(b.length)); }
  catch (e) { log("download failed: " + e); }
}
async function view(path: string) {
  try {
    const b = await runBytes(wrap("head -c 65536 " + q(path)));
    const box = $("fbview"); box.textContent = "== " + path + " (first 64 KB) ==\n" + dec.decode(b); box.style.display = "block";
  } catch (e) { log("view failed: " + e); }
}
async function del(path: string) {
  if (!confirm("Delete " + path + " ? (recursive)")) return;
  try { const o = dec.decode(await runBytes(wrap("rm -rf " + q(path) + " && echo done"))); log("delete: " + o.trim()); await listDir(fbPath.value); }
  catch (e) { log("delete failed: " + e); }
}
$("fbgo").onclick = () => openDir(fbPath.value || "/");
$("fbup").onclick = () => { const p = fbPath.value.replace(/\/+$/, ""); openDir(p.substring(0, p.lastIndexOf("/")) || "/"); };
fbPath.addEventListener("keydown", e => { if (e.key === "Enter") openDir(fbPath.value || "/"); });
fbRoot.onchange = () => { if (adb) openDir(fbPath.value || "/"); };
$("fbck").onclick = async () => {
  try { const o = dec.decode(await runBytes("su -c id")).trim(); log("root check: " + o); alert(/uid=0/.test(o) ? "Root works:\n" + o : "No root (su said):\n" + o); }
  catch (e) { log("root check failed: " + e); }
};
$("fbmk").onclick = async () => {
  const n = prompt("New folder name"); if (!n) return;
  try { log("mkdir: " + dec.decode(await runBytes(wrap("mkdir -p " + q(joinPath(fbPath.value, n)) + " && echo done"))).trim()); await listDir(fbPath.value); }
  catch (e) { log("mkdir failed: " + e); }
};
($("fbupl") as HTMLInputElement).onchange = async (ev) => {
  const input = ev.target as HTMLInputElement; const f = input.files?.[0]; if (!f) return;
  try {
    const dest = joinPath(fbPath.value, f.name);
    log("uploading " + f.name + " (" + fmtSize(f.size) + ") to " + dest + " ...");
    const p = await adb!.subprocess.noneProtocol.spawn(wrap("cat > " + q(dest)));
    const w = p.stdin.getWriter(); const data = new Uint8Array(await f.arrayBuffer());
    for (let o = 0; o < data.length; o += 65536) await w.write(data.subarray(o, o + 65536));
    await w.close();
    const r = p.output.getReader(); let out = ""; for (;;) { const { done, value } = await r.read(); if (done) break; out += dec.decode(value); }
    log("upload finished" + (out.trim() ? ": " + out.trim() : ""));
    await listDir(fbPath.value);
  } catch (e) { log("upload failed: " + e); }
  input.value = "";
};
