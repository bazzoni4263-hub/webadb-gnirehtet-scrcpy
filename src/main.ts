import { Adb, AdbDaemonTransport } from "@yume-chan/adb";
import { AdbDaemonWebUsbDeviceManager, type AdbDaemonWebUsbDevice } from "@yume-chan/adb-daemon-webusb";
import AdbWebCredentialStore from "@yume-chan/adb-credential-web";
import { AdbScrcpyClient, AdbScrcpyOptions3_3_3 } from "@yume-chan/adb-scrcpy";
import { AndroidScreenPowerMode, AndroidKeyCode, AndroidKeyEventAction, AndroidMotionEventAction, AndroidMotionEventButton, ScrcpyPointerId } from "@yume-chan/scrcpy";
import { BugReport } from "@yume-chan/android-bin";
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
const buttons = ["i", "s", "x", "m", "ms", "kb", "kh", "kr", "rot", "sh", "apkgo", "apkun", "apkls", "appsload", "runbtn", "monstart", "psload", "frstart", "frstop", "lcstart", "lcclear", "difresh", "fbgrab", "fbshot", "bgo", "tcp-refresh", "tcp-set", "tcp-off", "rvl", "rvall"];
const setEnabled = (on: boolean) => buttons.forEach(b => (($(b) as HTMLButtonElement).disabled = !on));
const withTimeout = <T,>(p: Promise<T>, ms: number, msg: string) =>
  Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error(msg)), ms))]);

async function connectDevice(dev: AdbDaemonWebUsbDevice) {
  try {
    log("opening " + dev.name + " ...");
    const conn = logConnection(await dev.connect());
    log("USB opened. Waiting for phone: unlock it and tap ALLOW on the USB debugging prompt (60s)...");
    const transport = await withTimeout(
      AdbDaemonTransport.authenticate({ serial: dev.serial, connection: conn, credentialStore: new AdbWebCredentialStore() }),
      60000, "timed out waiting for the phone to authorize");
    adb = new Adb(transport);
    transport.disconnected.then(() => { log("device disconnected"); adb = undefined; setEnabled(false); });
    log("connected: " + transport.banner.model + " (" + dev.serial + ")");
    setEnabled(true);
    (window as any).__fmOnConnect?.();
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
    const options = new AdbScrcpyOptions3_3_3({ audio: false, control: true, maxSize: +($("scq") as HTMLSelectElement).value, videoBitRate: Math.round((+($("scbc") as HTMLInputElement).value || +($("scb") as HTMLSelectElement).value) * 1_000_000), maxFps: Math.round(+($("scfc") as HTMLInputElement).value || +($("scf") as HTMLSelectElement).value), videoCodec: ($("scc") as HTMLSelectElement).value } as any);
    log("starting scrcpy...");
    scrcpy = await AdbScrcpyClient.start(adb!, SERVER_PATH, options);
    scrcpy.output.pipeTo(new WritableStream({ write: (l: string) => { log("[scrcpy] " + l); } }) as any).catch(() => {});
    const video = await scrcpy.videoStream;
    const canvas = $("screen") as HTMLCanvasElement;
    decoder = new WebCodecsVideoDecoder({ codec: video.metadata.codec, renderer: new BitmapVideoFrameRenderer(canvas) });
    video.stream.pipeTo(decoder.writable).catch(e => log("video stream ended: " + e));
    scrcpy.exited.then(() => { log("scrcpy stopped"); scrcpy = undefined; });
    vw = video.width; vh = video.height;
    video.sizeChanged(({ width, height }) => { vw = width; vh = height; layoutFull(); });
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
canvas.addEventListener("contextmenu", e => e.preventDefault());
canvas.addEventListener("pointerdown", e => { if (e.button === 2 && kbState.mouse) { e.preventDefault(); press(AndroidKeyCode.AndroidBack).catch(() => {}); return; } if (e.button === 1 && kbState.mouse) { e.preventDefault(); press(AndroidKeyCode.AndroidHome).catch(() => {}); return; } if (e.button !== 0) return; canvas.focus(); canvas.setPointerCapture(e.pointerId); down = true; touch(AndroidMotionEventAction.Down, e, 1); });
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
  if (kbState.typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") { e.preventDefault(); pasteToPhone(); return; }
  if (!kbState.typing || !scrcpy?.controller || e.ctrlKey || e.metaKey) return;
  if (special[e.key] !== undefined) { e.preventDefault(); press(special[e.key]).catch(err => log("key: " + err)); }
  else if (e.key.length === 1) { e.preventDefault(); scrcpy.controller.injectText(e.key).catch(err => log("text: " + err)); }
});

// ---- rotate / resize ----
$("rot").onclick = () => scrcpy?.controller?.rotateDevice().catch(e => log("rotate: " + e)) ?? log("start scrcpy first");
const scale = $("scale") as HTMLInputElement;
const screenWrap = $("screenwrap");
const autoFit = $("scauto") as HTMLInputElement;
// single layout routine: fullscreen -> fill window; auto-fit -> fill the free area; otherwise slider percent
function layoutFull() {
  const full = document.fullscreenElement === screenWrap;
  if (!vw || !vh) { if (!full && !autoFit.checked) { canvas.style.width = scale.value + "%"; canvas.style.height = ""; } return; }
  if (full || autoFit.checked) {
    const W = full ? window.innerWidth : screenWrap.clientWidth, H = full ? window.innerHeight : screenWrap.clientHeight;
    if (!W || !H) return;
    const k = Math.min(W / vw, H / vh);
    canvas.style.width = Math.floor(vw * k) + "px"; canvas.style.height = Math.floor(vh * k) + "px";
    if (!full) { scale.value = String(Math.min(300, Math.max(10, Math.round(vw * k * 100 / screenWrap.clientWidth)))); }
  } else { canvas.style.width = scale.value + "%"; canvas.style.height = ""; }
  $("scaleval").textContent = (autoFit.checked ? "auto " : "") + scale.value + "%";
}
const posSel = $("scpos") as HTMLSelectElement;
const applyPos = () => { canvas.style.margin = posSel.value === "center" ? "auto" : posSel.value === "topcenter" ? "0 auto" : "0"; localStorage.setItem("wa_scpos", posSel.value); };
{ const v = localStorage.getItem("wa_scpos"); if (v) posSel.value = v; }
posSel.onchange = applyPos; applyPos();
scale.oninput = () => { autoFit.checked = false; layoutFull(); };
autoFit.onchange = layoutFull;
$("scfull").onclick = async () => {
  try { if (document.fullscreenElement) await document.exitFullscreen(); else { await screenWrap.requestFullscreen(); canvas.focus(); } }
  catch (e) { log("fullscreen failed: " + e); }
};
document.addEventListener("fullscreenchange", layoutFull);
window.addEventListener("resize", layoutFull);
new ResizeObserver(layoutFull).observe(screenWrap);
$("scfit").onclick = () => { autoFit.checked = true; layoutFull(); };
$("sc100").onclick = () => { if (!vw) return; autoFit.checked = false; scale.value = String(Math.min(300, Math.max(10, Math.round(vw * 100 / screenWrap.clientWidth)))); layoutFull(); };
layoutFull();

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

// ---- file manager (like app.webadb.com/file-manager; direct sync mode, or root via su) ----
type Entry = { name: string; type: "dir" | "file" | "link"; size: number; mtime: number; perm: string };
const q = (x: string) => "'" + x.replace(/'/g, "'\\''") + "'";
const dec = new TextDecoder();
const fmtSize = (b: number) => b < 1024 ? b + " B" : b < 1048576 ? (b / 1024).toFixed(1) + " KB" : b < 1073741824 ? (b / 1048576).toFixed(1) + " MB" : (b / 1073741824).toFixed(2) + " GB";
const joinPath = (d: string, n: string) => (d.endsWith("/") ? d : d + "/") + n;
const parentOf = (p: string) => { const t = p.replace(/\/+$/, ""); return t.substring(0, t.lastIndexOf("/")) || "/"; };
const permStr = (m: number) => { const r = "rwxrwxrwx"; let o = ""; for (let i = 0; i < 9; i++) o += m & (1 << (8 - i)) ? r[i] : "-"; return o; };
async function shBytes(cmd: string, onChunk?: (c: Uint8Array) => void): Promise<Uint8Array> {
  const p = await adb!.subprocess.noneProtocol.spawn(cmd);
  const parts: Uint8Array[] = []; let n = 0; const r = p.output.getReader();
  for (;;) { const { done, value } = await r.read(); if (done) break; if (onChunk) onChunk(value); else { parts.push(value); n += value.length; } }
  const out = new Uint8Array(n); let o = 0; for (const c of parts) { out.set(c, o); o += c.length; }
  return out;
}
const countStream = (f: File, onProgress: (done: number) => void) => {
  let done = 0;
  return f.stream().pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(c, ctl) { done += c.length; onProgress(done); ctl.enqueue(c); } }));
};

interface FS {
  list(dir: string): Promise<Entry[]>;
  read(path: string): Promise<ReadableStream<Uint8Array>>;
  write(path: string, f: File, onProgress: (n: number) => void): Promise<void>;
  remove(path: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  rename(a: string, b: string): Promise<void>;
}
const syncFS: FS = {
  async list(dir) {
    const sync = await adb!.sync();
    try {
      const raw = await sync.readdir(dir);
      const out: Entry[] = [];
      for (const e of raw) {
        if (e.name === "." || e.name === "..") continue;
        let type: Entry["type"] = e.type === 4 ? "dir" : e.type === 10 ? "link" : "file";
        if (type === "link") { try { if (await sync.isDirectory(joinPath(dir, e.name))) type = "dir"; } catch {} }
        out.push({ name: e.name, type, size: Number(e.size), mtime: Number(e.mtime), perm: permStr(e.permission) });
      }
      return out;
    } finally { await sync.dispose(); }
  },
  async read(path) {
    const sync = await adb!.sync();
    const rs = sync.read(path).getReader();
    return new ReadableStream<Uint8Array>({
      async pull(c) { const { done, value } = await rs.read(); if (done) { c.close(); await sync.dispose(); } else c.enqueue(value); },
      async cancel() { await sync.dispose(); } });
  },
  async write(path, f, onProgress) {
    const sync = await adb!.sync();
    try { await sync.write({ filename: path, file: countStream(f, onProgress) as any, permission: 0o644, mtime: Math.floor(f.lastModified / 1000) }); }
    finally { await sync.dispose(); }
  },
  async remove(path) { const o = dec.decode(await shBytes("rm -rf " + q(path) + " 2>&1")).trim(); if (o) throw new Error(o); },
  async mkdir(path) { const o = dec.decode(await shBytes("mkdir -p " + q(path) + " 2>&1")).trim(); if (o) throw new Error(o); },
  async rename(a, b) { const o = dec.decode(await shBytes("mv " + q(a) + " " + q(b) + " 2>&1")).trim(); if (o) throw new Error(o); },
};
const rootFS: FS = {
  async list(dir) {
    const script = "cd " + q(dir) + " || exit 1; stat -c '%A|%U|%G|%s|%Y|%n' .[!.]* ..?* * 2>/dev/null";
    const text = dec.decode(await shBytes("su -c " + q(script)));
    const out: Entry[] = []; const errs: string[] = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      const f = line.split("|");
      if (f.length >= 6 && /^[-dlbcps][rwxsStT-]{9}$/.test(f[0])) out.push({ name: f.slice(5).join("|"), type: f[0][0] === "d" ? "dir" : f[0][0] === "l" ? "link" : "file", size: +f[3], mtime: +f[4], perm: f[0].slice(1) });
      else errs.push(line);
    }
    if (!out.length && errs.length) throw new Error(errs.slice(0, 3).join(" "));
    return out;
  },
  async read(path) {
    const p = await adb!.subprocess.noneProtocol.spawn("su -c " + q("cat " + q(path)));
    const r = p.output.getReader();
    return new ReadableStream<Uint8Array>({ async pull(c) { const { done, value } = await r.read(); if (done) c.close(); else c.enqueue(value); } });
  },
  async write(path, f, onProgress) {
    const p = await adb!.subprocess.noneProtocol.spawn("su -c " + q("cat > " + q(path)));
    const w = p.stdin.getWriter(); const r = countStream(f, onProgress).getReader();
    for (;;) { const { done, value } = await r.read(); if (done) break; await w.write(value); }
    await w.close();
    const o = dec.decode(await (async () => { const rr = p.output.getReader(); const ps: Uint8Array[] = []; for (;;) { const x = await rr.read(); if (x.done) break; ps.push(x.value); } return new Uint8Array(ps.flatMap(a => [...a])); })()).trim();
    if (o) throw new Error(o);
  },
  async remove(path) { const o = dec.decode(await shBytes("su -c " + q("rm -rf " + q(path)) + " 2>&1")).trim(); if (o) throw new Error(o); },
  async mkdir(path) { const o = dec.decode(await shBytes("su -c " + q("mkdir -p " + q(path)) + " 2>&1")).trim(); if (o) throw new Error(o); },
  async rename(a, b) { const o = dec.decode(await shBytes("su -c " + q("mv " + q(a) + " " + q(b)) + " 2>&1")).trim(); if (o) throw new Error(o); },
};
const fs = () => (($("fmroot") as HTMLInputElement).checked ? rootFS : syncFS);

let cwd = "/sdcard";
let entries: Entry[] = [];
let sortKey: "name" | "size" | "mtime" = "name"; let sortAsc = true;
const selected = new Set<string>();
const status = (m: string) => { $("fmstatus").textContent = m; };
const icon = (e: Entry) => e.type === "dir" ? "\u{1F4C1}" : e.type === "link" ? "\u{1F517}" : /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(e.name) ? "\u{1F5BC}" : /\.(mp4|mkv|webm|mov|3gp)$/i.test(e.name) ? "\u{1F39E}" : /\.(mp3|ogg|wav|m4a|flac)$/i.test(e.name) ? "\u{1F3B5}" : /\.apk$/i.test(e.name) ? "\u{1F4E6}" : "\u{1F4C4}";

async function load(dir: string) {
  if (!adb) return status("connect a device first");
  try {
    status("loading " + dir + " ...");
    entries = await fs().list(dir); cwd = dir; selected.clear();
    status(entries.length + " items");
  } catch (e) { status("cannot open " + dir + ": " + e + (($("fmroot") as HTMLInputElement).checked ? "" : "  (rooted phone? tick Use root)")); }
  render();
}
function render() {
  ($("fmpath") as HTMLInputElement).value = cwd;
  const crumbs = $("fmcrumbs"); crumbs.textContent = "";
  const parts = cwd.split("/").filter(Boolean);
  const mk = (label: string, path: string) => { const a = document.createElement("a"); a.textContent = label; a.href = "#"; a.onclick = ev => { ev.preventDefault(); load(path); }; crumbs.appendChild(a); };
  mk("/", "/"); let acc = "";
  parts.forEach(pt => { acc += "/" + pt; crumbs.appendChild(document.createTextNode(" / ")); mk(pt, acc); });
  const list = [...entries].sort((a, b) => {
    if ((a.type === "dir") !== (b.type === "dir")) return a.type === "dir" ? -1 : 1;
    const k = sortKey === "name" ? a.name.localeCompare(b.name) : (a[sortKey] as number) - (b[sortKey] as number);
    return sortAsc ? k : -k;
  });
  const body = $("fmbody"); body.textContent = "";
  for (const e of list) {
    const full = joinPath(cwd, e.name);
    const tr = document.createElement("tr"); tr.className = selected.has(e.name) ? "sel" : "";
    const cell = (t: string) => { const c = document.createElement("td"); c.textContent = t; tr.appendChild(c); return c; };
    const cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = selected.has(e.name);
    cb.onchange = () => { cb.checked ? selected.add(e.name) : selected.delete(e.name); tr.className = cb.checked ? "sel" : ""; updateButtons(); };
    const c0 = document.createElement("td"); c0.appendChild(cb); tr.appendChild(c0);
    const nm = cell(icon(e) + " " + e.name); nm.className = "nm";
    nm.ondblclick = () => (e.type === "dir" || e.type === "link") ? load(full) : preview(full, e);
    nm.onclick = () => { if (e.type === "dir") load(full); };
    cell(e.perm); cell(e.type === "dir" ? "" : fmtSize(e.size)); cell(e.mtime ? new Date(e.mtime * 1000).toLocaleString() : "");
    body.appendChild(tr);
  }
  if (!list.length) { const tr = document.createElement("tr"); const c = document.createElement("td"); c.colSpan = 5; c.textContent = "(empty)"; tr.appendChild(c); body.appendChild(tr); }
  updateButtons();
}
function updateButtons() {
  const n = selected.size;
  ($("fmdl") as HTMLButtonElement).disabled = n === 0;
  ($("fmdel") as HTMLButtonElement).disabled = n === 0;
  ($("fmren") as HTMLButtonElement).disabled = n !== 1;
  ($("fmsel") as HTMLElement).textContent = n ? n + " selected" : "";
}
async function saveStream(name: string, rs: ReadableStream<Uint8Array>) {
  const w = window as any;
  if (w.showSaveFilePicker) {
    const h = await w.showSaveFilePicker({ suggestedName: name }); const wr = await h.createWritable(); const r = rs.getReader(); let n = 0;
    for (;;) { const { done, value } = await r.read(); if (done) break; await wr.write(value); n += value.length; status("saving " + name + ": " + fmtSize(n)); }
    await wr.close(); return;
  }
  const parts: Uint8Array[] = []; const r = rs.getReader(); let n = 0;
  for (;;) { const { done, value } = await r.read(); if (done) break; parts.push(value); n += value.length; status("downloading " + name + ": " + fmtSize(n)); }
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(parts as any)); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
async function download(names: string[]) {
  for (const name of names) {
    const e = entries.find(x => x.name === name)!;
    if (e.type === "dir") { log("skipping folder " + name + " (download files only)"); continue; }
    try { await saveStream(name, await fs().read(joinPath(cwd, name))); status("downloaded " + name); } catch (err) { log("download failed: " + err); status("download failed"); }
  }
}
async function preview(path: string, e: Entry) {
  const box = $("fmprev"); box.textContent = "";
  const close = document.createElement("button"); close.textContent = "Close"; close.onclick = () => { box.style.display = "none"; box.textContent = ""; };
  try {
    const rs = (await fs().read(path)).getReader(); const parts: Uint8Array[] = []; let n = 0;
    const limit = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(e.name) ? 20_000_000 : 262144;
    while (n < limit) { const { done, value } = await rs.read(); if (done) break; parts.push(value); n += value.length; }
    rs.cancel().catch(() => {});
    box.appendChild(close); box.appendChild(document.createTextNode(" " + path + " (" + fmtSize(e.size) + ")"));
    if (/\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(e.name)) { const im = document.createElement("img"); im.src = URL.createObjectURL(new Blob(parts as any)); im.style.cssText = "max-width:100%;max-height:60vh;display:block;margin-top:6px"; box.appendChild(im); }
    else { const pre = document.createElement("pre"); pre.style.cssText = "white-space:pre-wrap;max-height:50vh;overflow:auto"; pre.textContent = dec.decode(new Uint8Array(parts.flatMap(a => [...a]))) + (e.size > n ? "\n... (truncated)" : ""); box.appendChild(pre); }
    box.style.display = "block";
  } catch (err) { log("preview failed: " + err); }
}
async function uploadFiles(items: { file: File; rel: string }[]) {
  if (!adb) return log("connect a device first");
  const dirs = new Set<string>();
  for (const it of items) { const d = it.rel.includes("/") ? it.rel.substring(0, it.rel.lastIndexOf("/")) : ""; if (d) dirs.add(joinPath(cwd, d)); }
  try { for (const d of dirs) await fs().mkdir(d); } catch (e) { log("mkdir failed: " + e); }
  let i = 0;
  for (const it of items) {
    i++; const dest = joinPath(cwd, it.rel);
    try {
      await fs().write(dest, it.file, n => { const pc = it.file.size ? Math.floor(n * 100 / it.file.size) : 100; status("uploading " + i + "/" + items.length + " " + it.rel + " " + pc + "%"); });
    } catch (e) { log("upload failed (" + it.rel + "): " + e); }
  }
  status("upload finished (" + items.length + " files)"); await load(cwd);
}
$("fmgo").onclick = () => load(($("fmpath") as HTMLInputElement).value || "/");
($("fmpath") as HTMLInputElement).addEventListener("keydown", e => { if (e.key === "Enter") load(($("fmpath") as HTMLInputElement).value || "/"); });
$("fmup").onclick = () => load(parentOf(cwd));
$("fmrefresh").onclick = () => load(cwd);
$("fmroot").onchange = () => load(cwd);
$("fmck").onclick = async () => { try { const o = dec.decode(await shBytes("su -c id")).trim(); log("root check: " + o); alert(/uid=0/.test(o) ? "Root works:\n" + o : "No root (su said):\n" + o); } catch (e) { log("root check failed: " + e); } };
document.querySelectorAll<HTMLElement>("[data-go]").forEach(b => b.onclick = () => load(b.dataset.go!));
$("fmmk").onclick = async () => { const n = prompt("New folder name"); if (!n) return; try { await fs().mkdir(joinPath(cwd, n)); await load(cwd); } catch (e) { log("mkdir failed: " + e); } };
$("fmren").onclick = async () => { const old = [...selected][0]; const n = prompt("Rename to", old); if (!n || n === old) return; try { await fs().rename(joinPath(cwd, old), joinPath(cwd, n)); await load(cwd); } catch (e) { log("rename failed: " + e); } };
$("fmdel").onclick = async () => { const names = [...selected]; if (!confirm("Delete " + names.length + " item(s)? Folders are deleted recursively.\n" + names.slice(0, 10).join("\n"))) return; try { for (const n of names) await fs().remove(joinPath(cwd, n)); await load(cwd); } catch (e) { log("delete failed: " + e); } };
$("fmdl").onclick = () => download([...selected]);
($("fmfile") as HTMLInputElement).onchange = e => { const t = e.target as HTMLInputElement; uploadFiles([...(t.files ?? [])].map(f => ({ file: f, rel: f.name }))); t.value = ""; };
($("fmdir") as HTMLInputElement).onchange = e => { const t = e.target as HTMLInputElement; uploadFiles([...(t.files ?? [])].map(f => ({ file: f, rel: (f as any).webkitRelativePath || f.name }))); t.value = ""; };
($("fmall") as HTMLInputElement).onchange = e => { const on = (e.target as HTMLInputElement).checked; selected.clear(); if (on) entries.forEach(x => selected.add(x.name)); render(); };
document.querySelectorAll<HTMLElement>("[data-sort]").forEach(h => h.onclick = () => { const k = h.dataset.sort as typeof sortKey; if (sortKey === k) sortAsc = !sortAsc; else { sortKey = k; sortAsc = true; } render(); });
const dz = $("fmzone");
["dragenter", "dragover"].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add("drag"); }));
["dragleave", "drop"].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove("drag"); }));
dz.addEventListener("drop", e => { const fl = (e as DragEvent).dataTransfer?.files; if (fl?.length) uploadFiles([...fl].map(f => ({ file: f, rel: f.name }))); });
// load the file list as soon as a device connects
const origEnable = setEnabled;
(window as any).__fmOnConnect = () => load(cwd);

// ---- APK installer (no root: pm over adb; root: push to /data/local/tmp + su pm) ----
const chk = (id: string) => ($(id) as HTMLInputElement).checked;
let apkQueue: File[] = [];
const apkStatus = (m: string) => { $("apkstatus").textContent = m; };
function apkRenderQueue() {
  const el = $("apkq");
  el.textContent = apkQueue.length ? apkQueue.map(f => f.name + " (" + fmtSize(f.size) + ")").join("\n") : "No APK selected. Pick files or drag and drop .apk files here.";
  ($("apkgo") as HTMLButtonElement).disabled = !adb || !apkQueue.length;
}
function apkSetFiles(fl: File[]) {
  const apks = fl.filter(f => /\.apk$/i.test(f.name));
  if (apks.length < fl.length) log("ignored non-.apk files (split bundles .apks/.xapk/.apkm: unzip them first, then select all the .apk parts and tick 'Install as one split app')");
  apkQueue = apks; apkRenderQueue();
}
const readText = async (rs: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> } }) => { const r = rs.getReader(); let out = ""; for (;;) { const { done, value } = await r.read(); if (done) break; out += dec.decode(value!, { stream: true }); } return out.trim(); };
const apkFlags = () => [chk("apkrepl") ? "-r" : "", chk("apkdown") ? "-d" : "", chk("apkgrant") ? "-g" : "", chk("apktest") ? "-t" : ""].filter(Boolean).join(" ");
const apkHint = (out: string) =>
  /INSTALL_FAILED_USER_RESTRICTED/.test(out) ? "Phone blocked it: enable 'Install via USB' / 'USB debugging (Security settings)' in Developer options (Xiaomi/Oppo/Vivo/Samsung Secure Folder), and keep the screen unlocked." :
  /UPDATE_INCOMPATIBLE/.test(out) ? "Signature differs from the installed app: uninstall the old one first (data is lost)." :
  /VERSION_DOWNGRADE/.test(out) ? "Tick 'Allow downgrade' (-d)." :
  /ALREADY_EXISTS/.test(out) ? "Tick 'Replace existing' (-r)." :
  /NO_MATCHING_ABIS/.test(out) ? "APK has no native libs for this CPU." :
  /INSUFFICIENT_STORAGE/.test(out) ? "Not enough free storage." :
  /MISSING_SPLIT/.test(out) ? "This app needs split APKs: select all parts and tick 'Install as one split app'." :
  /su: |not found|Permission denied/.test(out) && chk("apkroot") ? "Root (su) failed: approve the superuser prompt, or untick Use root." : "";
async function pushTmp(f: File, onP: (n: number) => void) {
  const dest = "/data/local/tmp/inst_" + f.name.replace(/[^A-Za-z0-9._-]/g, "_");
  const sync = await adb!.sync();
  try { await sync.write({ filename: dest, file: countStream(f, onP) as any, permission: 0o644, mtime: Math.floor(Date.now() / 1000) }); } finally { await sync.dispose(); }
  return dest;
}
async function installApks() {
  if (!adb || !apkQueue.length) return;
  const flags = apkFlags(), root = chk("apkroot"), split = chk("apksplit") && apkQueue.length > 1;
  const total = apkQueue.reduce((a, f) => a + f.size, 0);
  try {
    if (root) {
      const paths: string[] = [];
      for (const [i, f] of apkQueue.entries()) paths.push(await pushTmp(f, n => apkStatus("pushing " + f.name + " (" + (i + 1) + "/" + apkQueue.length + ") " + Math.floor(n * 100 / f.size) + "%")));
      const cmd = (split || apkQueue.length > 1 ? "pm install-multiple " : "pm install ") + flags + " " + paths.map(q).join(" ");
      let outAll = "";
      if (split || apkQueue.length === 1) { apkStatus("installing as root..."); outAll = await readText((await adb.subprocess.noneProtocol.spawn("su -c " + q(cmd) + " 2>&1")).output); }
      else for (const pth of paths) { apkStatus("installing " + pth + " as root..."); outAll += pth.split("/").pop() + ": " + await readText((await adb.subprocess.noneProtocol.spawn("su -c " + q("pm install " + flags + " " + q(pth)) + " 2>&1")).output) + "\n"; }
      await shBytes("su -c " + q("rm -f " + paths.map(q).join(" ")));
      log("install (root): " + outAll.trim()); apkStatus(/Success/.test(outAll) && !/Failure/.test(outAll) ? "Installed (root)" : "Install problem: " + (apkHint(outAll) || outAll.trim()));
    } else if (!split) {
      for (const [i, f] of apkQueue.entries()) {
        apkStatus("installing " + f.name + " (" + (i + 1) + "/" + apkQueue.length + ") ...");
        const p = await adb.subprocess.noneProtocol.spawn("pm install " + flags + " -S " + f.size);
        const w = p.stdin.getWriter(); const r = countStream(f, n => apkStatus("sending " + f.name + " " + Math.floor(n * 100 / f.size) + "%")).getReader();
        for (;;) { const { done, value } = await r.read(); if (done) break; await w.write(value); }
        await w.close();
        const out = await readText(p.output); log(f.name + ": " + out);
        apkStatus(/Success/.test(out) ? f.name + ": installed" : f.name + ": " + (apkHint(out) || out));
      }
    } else {
      const created = await readText((await adb.subprocess.noneProtocol.spawn("pm install-create " + flags + " -S " + total + " 2>&1")).output);
      const sid = /\[(\d+)\]/.exec(created)?.[1];
      if (!sid) throw new Error("could not create install session: " + created);
      let ok = true;
      for (const [i, f] of apkQueue.entries()) {
        const p = await adb.subprocess.noneProtocol.spawn("pm install-write -S " + f.size + " " + sid + " split" + i + " -");
        const w = p.stdin.getWriter(); const r = countStream(f, n => apkStatus("sending " + f.name + " " + Math.floor(n * 100 / f.size) + "%")).getReader();
        for (;;) { const { done, value } = await r.read(); if (done) break; await w.write(value); }
        await w.close();
        const o = await readText(p.output); if (!/Success/.test(o)) { ok = false; log("write failed: " + o); break; }
      }
      if (!ok) { await shBytes("pm install-abandon " + sid); throw new Error("writing split failed"); }
      const out = await readText((await adb.subprocess.noneProtocol.spawn("pm install-commit " + sid + " 2>&1")).output);
      log("split install: " + out); apkStatus(/Success/.test(out) ? "Installed (split)" : "Install problem: " + (apkHint(out) || out));
    }
  } catch (e) { log("install failed: " + e); apkStatus("install failed: " + e); }
}
$("apkpick").onchange = e => { const t = e.target as HTMLInputElement; apkSetFiles([...(t.files ?? [])]); t.value = ""; };
$("apkgo").onclick = installApks;
const apkz = $("apkzone");
["dragenter", "dragover"].forEach(ev => apkz.addEventListener(ev, e => { e.preventDefault(); apkz.classList.add("drag"); }));
["dragleave", "drop"].forEach(ev => apkz.addEventListener(ev, e => { e.preventDefault(); apkz.classList.remove("drag"); }));
apkz.addEventListener("drop", e => { const fl = (e as DragEvent).dataTransfer?.files; if (fl?.length) apkSetFiles([...fl]); });
$("apkls").onclick = async () => {
  try {
    const out = await readText((await adb!.subprocess.noneProtocol.spawn((chk("apkroot") ? "su -c " + q("pm list packages -3") : "pm list packages -3") + " 2>&1")).output);
    const box = $("apkpk"); box.textContent = "";
    out.split("\n").map(l => l.replace(/^package:/, "").trim()).filter(Boolean).sort().forEach(pk => {
      const a = document.createElement("a"); a.href = "#"; a.textContent = pk; a.style.display = "block";
      a.onclick = ev => { ev.preventDefault(); ($("apkpkg") as HTMLInputElement).value = pk; }; box.appendChild(a);
    });
    if (!box.childElementCount) box.textContent = out || "(none)";
  } catch (e) { log("list failed: " + e); }
};
$("apkun").onclick = async () => {
  const pk = ($("apkpkg") as HTMLInputElement).value.trim(); if (!pk) return;
  if (!confirm("Uninstall " + pk + (chk("apkkeep") ? " (keep data)" : " and delete its data") + "?")) return;
  try {
    const c = "pm uninstall " + (chk("apkkeep") ? "-k " : "") + pk;
    const out = await readText((await adb!.subprocess.noneProtocol.spawn((chk("apkroot") ? "su -c " + q(c) : c) + " 2>&1")).output);
    log("uninstall: " + out); apkStatus("uninstall " + pk + ": " + out);
  } catch (e) { log("uninstall failed: " + e); }
};
apkRenderQueue();
setInterval(apkRenderQueue, 1000);

// ======== tabs ========
function showTab(name: string) {
  document.querySelectorAll<HTMLElement>("[data-tab]").forEach(el => (el.style.display = el.dataset.tab === name ? "block" : "none"));
  document.querySelectorAll<HTMLElement>("[data-nav]").forEach(el => el.classList.toggle("active", el.dataset.nav === name));
  history.replaceState(null, "", "#" + name);
}
document.querySelectorAll<HTMLElement>("[data-nav]").forEach(el => el.onclick = () => showTab(el.dataset.nav!));
showTab(location.hash.slice(1) || "connect");

// ======== power menu ========
const pw = async (label: string, fn: () => Promise<unknown>, danger = true) => {
  if (!adb) return log("connect a device first");
  if (danger && !confirm(label + "?")) return;
  try { const r = await fn(); log(label + ": done" + (r ? " " + r : "")); } catch (e) { log(label + " failed: " + e); }
};
const keyev = (code: number | string) => () => sh("input keyevent " + code);
const POWER: Record<string, [string, () => Promise<unknown>, boolean]> = {
  pwreboot: ["Reboot", () => adb!.power.reboot(), true],
  pwrecovery: ["Reboot to recovery", () => adb!.power.recovery(), true],
  pwbootloader: ["Reboot to bootloader", () => adb!.power.bootloader(), true],
  pwfastboot: ["Reboot to fastbootd", () => adb!.power.fastboot(), true],
  pwsideload: ["Reboot to sideload", () => adb!.power.sideload(), true],
  pwedl: ["Reboot to Qualcomm EDL", () => adb!.power.qualcommEdlMode(), true],
  pwodin: ["Reboot to Samsung Odin/download mode", () => adb!.power.samsungOdin(), true],
  pwoff: ["Power off", () => adb!.power.powerOff(), true],
  pwbtn: ["Press power button", () => adb!.power.powerButton(), false],
  pwlong: ["Long-press power button", () => adb!.power.powerButton(true), false],
  pwwake: ["Wake up", keyev("WAKEUP"), false],
  pwsleep: ["Sleep (screen off)", keyev("SLEEP"), false],
  pwvup: ["Volume up", keyev(24), false],
  pwvdown: ["Volume down", keyev(25), false],
  pwmute: ["Mute", keyev(164), false],
  pwhome: ["Home", keyev(3), false],
  pwback: ["Back", keyev(4), false],
  pwrecent: ["Recents", keyev(187), false],
  pwnotif: ["Pull down notifications", () => sh("cmd statusbar expand-notifications"), false],
  pwqs: ["Quick settings", () => sh("cmd statusbar expand-settings"), false],
  pwunlock: ["Swipe to unlock", () => sh("input swipe 500 1800 500 400 200"), false],
};
Object.entries(POWER).forEach(([id, [label, fn, danger]]) => { $(id).onclick = () => pw(label, fn, danger); });

// ======== logcat ========
let lcProc: any; let lcLines: string[] = []; let lcPaused = false; let lcDirty = false;
const lcBox = $("lcout");
const lcFilter = () => {
  const t = ($("lcfilter") as HTMLInputElement).value;
  if (!t) return null;
  try { return new RegExp(t, "i"); } catch { return null; }
};
const lcColor = (l: string) => / E[ /]| F[ /]|^E\//.test(l) ? "#c00" : / W[ /]|^W\//.test(l) ? "#b60" : / I[ /]|^I\//.test(l) ? "#070" : / D[ /]|^D\//.test(l) ? "#06c" : "#555";
function lcRender() {
  lcDirty = false;
  const re = lcFilter(); const frag = document.createDocumentFragment();
  const show = re ? lcLines.filter(l => re.test(l)) : lcLines;
  for (const l of show.slice(-1500)) { const d = document.createElement("div"); d.textContent = l; d.style.color = lcColor(l); frag.appendChild(d); }
  lcBox.textContent = ""; lcBox.appendChild(frag);
  if (($("lcscroll") as HTMLInputElement).checked) lcBox.scrollTop = lcBox.scrollHeight;
}
const lcSchedule = () => { if (!lcDirty && !lcPaused) { lcDirty = true; requestAnimationFrame(lcRender); } };
$("lcstart").onclick = async () => {
  if (lcProc) { try { await lcProc.kill(); } catch {} lcProc = undefined; ($("lcstart") as HTMLButtonElement).textContent = "Start"; return; }
  const buf = ($("lcbuf") as HTMLSelectElement).value, fmt = ($("lcfmt") as HTMLSelectElement).value, lvl = ($("lclvl") as HTMLSelectElement).value;
  let pidArg = "";
  const lcp = ($("lcpkg") as HTMLInputElement).value.trim();
  if (lcp) { const pid = (await sh("pidof -s " + lcp + " 2>&1")).trim(); if (/^\d+$/.test(pid)) pidArg = " --pid=" + pid; else log("logcat: package " + lcp + " is not running; showing all"); }
  const cmd = "logcat -v " + fmt + " -b " + buf + pidArg + " *:" + lvl + (($("lcdump") as HTMLInputElement).checked ? " -d" : "");
  try {
    lcProc = await adb!.subprocess.noneProtocol.spawn(cmd);
    ($("lcstart") as HTMLButtonElement).textContent = "Stop";
    const r = lcProc.output.getReader(); const d = new TextDecoder(); let rest = "";
    (async () => {
      for (;;) { const { done, value } = await r.read(); if (done) break;
        const parts = (rest + d.decode(value, { stream: true })).split("\n"); rest = parts.pop() ?? "";
        for (const l of parts) lcLines.push(l.replace(/\r$/, ""));
        if (lcLines.length > 20000) lcLines = lcLines.slice(-15000);
        lcSchedule(); }
      lcProc = undefined; ($("lcstart") as HTMLButtonElement).textContent = "Start";
    })().catch(() => { lcProc = undefined; ($("lcstart") as HTMLButtonElement).textContent = "Start"; });
  } catch (e) { log("logcat failed: " + e); }
};
$("lcclear").onclick = async () => { try { await shBytes("logcat -c"); } catch {} lcLines = []; lcRender(); };
$("lcpause").onclick = () => { lcPaused = !lcPaused; ($("lcpause") as HTMLButtonElement).textContent = lcPaused ? "Resume" : "Pause"; if (!lcPaused) lcSchedule(); };
$("lcsave").onclick = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([lcLines.join("\n")], { type: "text/plain" })); a.download = "logcat.txt"; a.click(); };
($("lcfilter") as HTMLInputElement).oninput = lcRender;
$("lcwipe").onclick = () => { lcLines = []; lcRender(); };

// ======== device info ========
const props: Record<string, string> = {};
async function deviceInfo() {
  if (!adb) return;
  const out = $("dibody"); out.textContent = "loading...";
  const run = async (c: string) => { try { return (await readText((await adb!.subprocess.noneProtocol.spawn(c + " 2>&1")).output)); } catch { return ""; } };
  const [gp, battery, wm, wmd, mem, df, ip, up, un, cpu] = await Promise.all([
    run("getprop"), run("dumpsys battery"), run("wm size"), run("wm density"), run("head -3 /proc/meminfo"),
    run("df -h /data /sdcard"), run("ip -o -4 addr show"), run("uptime"), run("uname -a"), run("cat /proc/cpuinfo | grep -iE 'hardware|model name' | head -2")]);
  for (const k of Object.keys(props)) delete props[k];
  for (const m of gp.matchAll(/^\[(.+?)\]: \[(.*)\]$/gm)) props[m[1]] = m[2];
  const g = (k: string) => props[k] ?? "";
  const rows: [string, string][] = [
    ["Manufacturer", g("ro.product.manufacturer")], ["Brand", g("ro.product.brand")], ["Model", g("ro.product.model")], ["Device", g("ro.product.device")],
    ["Android", g("ro.build.version.release") + " (SDK " + g("ro.build.version.sdk") + ")"], ["Security patch", g("ro.build.version.security_patch")],
    ["Build", g("ro.build.display.id")], ["Fingerprint", g("ro.build.fingerprint")], ["Build type", g("ro.build.type") + " / " + g("ro.build.tags")],
    ["ABI", g("ro.product.cpu.abi") + " (" + g("ro.product.cpu.abilist") + ")"], ["Hardware / SoC", g("ro.hardware") + " " + g("ro.board.platform")],
    ["Serial", adb!.serial], ["Bootloader", g("ro.bootloader")], ["Baseband", g("gsm.version.baseband")], ["Operator", g("gsm.operator.alpha")],
    ["Verified boot", g("ro.boot.verifiedbootstate") + " / flash lock " + g("ro.boot.flash.locked")], ["Debuggable", "ro.debuggable=" + g("ro.debuggable") + " secure=" + g("ro.secure")],
    ["Kernel", un], ["Uptime", up], ["CPU", cpu], ["Screen", wm.replace(/\n/g, " ") + " | " + wmd.replace(/\n/g, " ")],
    ["Memory", mem], ["Storage", df], ["IP addresses", ip], ["Battery", battery.split("\n").map(l => l.trim()).filter(l => /level|status|health|temperature|AC|USB|Wireless|voltage/i.test(l)).join(", ")],
    ["ADB banner", adb!.banner.product + " / " + adb!.banner.model + " / " + adb!.banner.device], ["ADB features", adb!.banner.features.join(", ")],
  ];
  out.textContent = "";
  const t = document.createElement("table"); t.style.cssText = "border-collapse:collapse;font-size:14px;width:100%";
  for (const [k, v] of rows) { const tr = document.createElement("tr"); tr.innerHTML = "<th style='text-align:left;vertical-align:top;padding:3px 8px;border-bottom:1px solid #eee;white-space:nowrap'></th><td style='padding:3px 8px;border-bottom:1px solid #eee;white-space:pre-wrap;word-break:break-all'></td>"; (tr.children[0] as HTMLElement).textContent = k; (tr.children[1] as HTMLElement).textContent = v || "-"; t.appendChild(tr); }
  out.appendChild(t); diProps();
}
function diProps() {
  const f = ($("diprop") as HTMLInputElement).value.toLowerCase(); const box = $("diprops"); box.textContent = "";
  Object.keys(props).sort().filter(k => !f || k.toLowerCase().includes(f) || props[k].toLowerCase().includes(f)).forEach(k => { const d = document.createElement("div"); d.textContent = k + " = " + props[k]; box.appendChild(d); });
}
$("difresh").onclick = deviceInfo; ($("diprop") as HTMLInputElement).oninput = diProps;
$("dicopy").onclick = () => navigator.clipboard.writeText(Object.keys(props).sort().map(k => k + "=" + props[k]).join("\n")).then(() => log("properties copied"));

// ======== framebuffer / screenshot ========
const fbCanvas = $("fbcanvas") as HTMLCanvasElement;
$("fbgrab").onclick = async () => {
  try {
    const f: any = await adb!.framebuffer();
    fbCanvas.width = f.width; fbCanvas.height = f.height;
    const ctx = fbCanvas.getContext("2d")!; const img = ctx.createImageData(f.width, f.height);
    const bytes = f.bpp / 8, d: Uint8Array = f.data;
    const ch = (v: number, off: number, len: number) => len ? Math.round(((v >>> off) & ((1 << len) - 1)) * 255 / ((1 << len) - 1)) : 255;
    for (let i = 0, px = f.width * f.height; i < px; i++) {
      let v = 0; for (let b = 0; b < bytes; b++) v |= d[i * bytes + b] << (8 * b);
      v >>>= 0;
      img.data[i * 4] = ch(v, f.red_offset, f.red_length); img.data[i * 4 + 1] = ch(v, f.green_offset, f.green_length);
      img.data[i * 4 + 2] = ch(v, f.blue_offset, f.blue_length); img.data[i * 4 + 3] = f.alpha_length ? ch(v, f.alpha_offset, f.alpha_length) : 255;
    }
    ctx.putImageData(img, 0, 0); log("framebuffer: " + f.width + "x" + f.height + " " + f.bpp + "bpp");
  } catch (e) { log("framebuffer failed (" + e + "). Newer Android blocks it: use Screenshot (screencap)."); }
};
$("fbshot").onclick = async () => {
  try {
    const root = ($("fbroot") as HTMLInputElement).checked;
    const png = await shBytes(root ? "su -c 'screencap -p'" : "screencap -p");
    const bmp = await createImageBitmap(new Blob([png as any], { type: "image/png" }));
    fbCanvas.width = bmp.width; fbCanvas.height = bmp.height; fbCanvas.getContext("2d")!.drawImage(bmp, 0, 0); log("screenshot: " + bmp.width + "x" + bmp.height);
  } catch (e) { log("screenshot failed: " + e); }
};
$("fbsave").onclick = () => fbCanvas.toBlob(b => { if (!b) return; const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = "screenshot.png"; a.click(); });

// ======== bug report ========
$("bgo").onclick = async () => {
  try {
    const st = $("bstatus"); st.textContent = "querying...";
    const br = await BugReport.queryCapabilities(adb!);
    const { type, stream } = br.automatic((c, t) => { st.textContent = "progress " + c + "/" + t; });
    st.textContent = "generating " + type + " (can take a minute)...";
    await saveStream(type === "bugreportz" ? "bugreport.zip" : "bugreport.txt", stream as any);
    st.textContent = "done";
  } catch (e) { $("bstatus").textContent = "failed: " + e; log("bugreport failed: " + e); }
};

// ======== TCP/IP ========
async function tcpRefresh() {
  try {
    const a = await adb!.tcpip.getListenAddresses();
    const ip = await readText((await adb!.subprocess.noneProtocol.spawn("ip -o -4 addr show wlan0 2>&1")).output);
    $("tcpinfo").textContent = JSON.stringify(a, null, 2) + "\nWi-Fi: " + (ip || "(none)");
  } catch (e) { $("tcpinfo").textContent = "failed: " + e; }
}
$("tcp-refresh").onclick = tcpRefresh;
$("tcp-set").onclick = async () => { try { log("tcpip: " + await adb!.tcpip.setPort(+($("tcpport") as HTMLInputElement).value || 5555) + " (device will restart adbd; USB connection will drop)"); } catch (e) { log("tcpip failed: " + e); } };
$("tcp-off").onclick = async () => { try { log("tcpip off: " + await adb!.tcpip.disable()); } catch (e) { log("tcpip failed: " + e); } };

// ======== reverse tunnels ========
async function rvList() {
  try {
    const l = await adb!.reverse.list(); const box = $("rvbox"); box.textContent = "";
    if (!l.length) box.textContent = "(no reverse tunnels)";
    for (const t of l) { const d = document.createElement("div"); d.textContent = t.remoteName + " -> " + t.localName + "  "; const b = document.createElement("button"); b.textContent = "Remove"; b.onclick = async () => { await adb!.reverse.remove(t.remoteName); rvList(); }; d.appendChild(b); box.appendChild(d); }
  } catch (e) { $("rvbox").textContent = "failed: " + e; }
}
$("rvl").onclick = rvList;
$("rvall").onclick = async () => { if (confirm("Remove ALL reverse tunnels (includes gnirehtet and scrcpy)?")) { try { await adb!.reverse.removeAll(); rvList(); } catch (e) { log("remove failed: " + e); } } };

// refresh info tabs after connect
const prevOnConnect = (window as any).__fmOnConnect;
(window as any).__fmOnConnect = () => { prevOnConnect?.(); deviceInfo(); tcpRefresh(); rvList(); };

// ======== packet log (ADB protocol packets, like app.webadb.com/packet-log) ========
type Pkt = { t: number; dir: "in" | "out"; cmd: string; a0: number; a1: number; len: number; head: Uint8Array };
let pkts: Pkt[] = []; let pkTotal = 0; let pkDirty = false; let pkSel: Pkt | undefined;
const cmdName = (c: number) => String.fromCharCode(c & 255, (c >> 8) & 255, (c >> 16) & 255, (c >> 24) & 255);
const AUTH_NAMES: Record<number, string> = { 1: "TOKEN (device asks host to sign)", 2: "SIGNATURE (host answers)", 3: "RSAPUBLICKEY (host offers its key -> phone shows Allow prompt)" };
let pkAuthNote = "";
function recordPacket(dir: "in" | "out", p: any) {
  if (!p) return;
  pkTotal++;
  const cmd = cmdName(p.command >>> 0);
  const payload: Uint8Array = p.payload instanceof Uint8Array ? p.payload : new Uint8Array(0);
  if (cmd === "AUTH") pkAuthNote = (dir === "in" ? "device -> host: " : "host -> device: ") + (AUTH_NAMES[p.arg0] ?? "type " + p.arg0);
  if (cmd === "CNXN") pkAuthNote = (dir === "in" ? "device accepted connection (CNXN). Authorized." : "host sent CNXN");
  if (!($("pkcap") as HTMLInputElement).checked) return;
  pkts.push({ t: Date.now(), dir, cmd, a0: p.arg0 >>> 0, a1: p.arg1 >>> 0, len: payload.length, head: payload.slice(0, 256) });
  if (pkts.length > 5000) pkts = pkts.slice(-4000);
  if (!pkDirty) { pkDirty = true; requestAnimationFrame(pkRender); }
}
function logConnection(conn: any) {
  try {
    const rd = conn.readable.pipeThrough(new TransformStream({ transform(p: any, c: any) { try { recordPacket("in", p); } catch {} c.enqueue(p); } }));
    const ts = new TransformStream({ transform(p: any, c: any) { try { recordPacket("out", p?.value); } catch {} c.enqueue(p); } });
    ts.readable.pipeTo(conn.writable).catch(() => {});
    return { readable: rd, writable: ts.writable };
  } catch (e) { log("packet log disabled: " + e); return conn; }
}
const hexdump = (b: Uint8Array) => { let o = ""; for (let i = 0; i < b.length; i += 16) { const r = b.subarray(i, i + 16); o += i.toString(16).padStart(4, "0") + "  " + [...r].map(x => x.toString(16).padStart(2, "0")).join(" ").padEnd(48) + " " + [...r].map(x => x >= 32 && x < 127 ? String.fromCharCode(x) : ".").join("") + "\n"; } return o; };
const asciiOf = (b: Uint8Array) => [...b.subarray(0, 60)].map(x => x >= 32 && x < 127 ? String.fromCharCode(x) : ".").join("");
function pkVisible() {
  const c = ($("pkcmd") as HTMLSelectElement).value, d = ($("pkdir") as HTMLSelectElement).value, t = ($("pktext") as HTMLInputElement).value.toLowerCase();
  return pkts.filter(p => (!c || p.cmd === c) && (!d || p.dir === d) && (!t || asciiOf(p.head).toLowerCase().includes(t) || p.cmd.toLowerCase().includes(t)));
}
function pkRender() {
  pkDirty = false;
  const rows = pkVisible().slice(-400); const body = $("pkbody"); body.textContent = "";
  const t0 = pkts.length ? pkts[0].t : 0;
  for (const p of rows) {
    const tr = document.createElement("tr"); tr.style.cssText = "cursor:pointer;color:" + (p.dir === "in" ? "#06c" : "#080") + (pkSel === p ? ";background:#ffe" : "");
    [((p.t - t0) / 1000).toFixed(3), p.dir === "in" ? "<- in" : "-> out", p.cmd, String(p.a0), String(p.a1), String(p.len), asciiOf(p.head)].forEach(x => { const td = document.createElement("td"); td.style.cssText = "padding:1px 6px;border-bottom:1px solid #eee;white-space:nowrap;font:12px monospace"; td.textContent = x; tr.appendChild(td); });
    tr.onclick = () => { pkSel = p; $("pkdetail").textContent = p.cmd + " " + p.dir + " arg0=" + p.a0 + " arg1=" + p.a1 + " payload=" + p.len + " bytes" + (p.len > 256 ? " (first 256 shown)" : "") + "\n\n" + hexdump(p.head); pkRender(); };
    body.appendChild(tr);
  }
  $("pkcount").textContent = pkts.length + " stored / " + pkTotal + " total packets" + (pkAuthNote ? " | last handshake: " + pkAuthNote : "");
  if (($("pkscroll") as HTMLInputElement).checked) $("pkwrap").scrollTop = $("pkwrap").scrollHeight;
}
["pkcmd", "pkdir"].forEach(id => ($(id) as HTMLSelectElement).onchange = pkRender);
($("pktext") as HTMLInputElement).oninput = pkRender;
$("pkclear").onclick = () => { pkts = []; pkTotal = 0; pkSel = undefined; $("pkdetail").textContent = ""; pkRender(); };
$("pksave").onclick = () => {
  const out = pkVisible().map(p => ({ time: new Date(p.t).toISOString(), dir: p.dir, cmd: p.cmd, arg0: p.a0, arg1: p.a1, length: p.len, payloadHex: [...p.head].map(x => x.toString(16).padStart(2, "0")).join("") }));
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: "application/json" })); a.download = "adb-packets.json"; a.click();
};
setInterval(() => { if (pkAuthNote) $("pkcount").textContent = pkts.length + " stored / " + pkTotal + " total packets | last handshake: " + pkAuthNote; }, 1000);

// ======== suggestions: scrcpy extras ========
async function pasteToPhone() {
  try { const t = await navigator.clipboard.readText(); if (!t) return log("clipboard is empty"); if (!scrcpy?.controller) return log("start scrcpy first"); await scrcpy.controller.injectText(t); log("pasted " + t.length + " chars"); }
  catch (e) { log("paste failed: " + e); }
}
$("scpaste").onclick = pasteToPhone;
$("scshot").onclick = () => { const c = $("screen") as HTMLCanvasElement; if (!vw) return log("start scrcpy first"); c.toBlob(b => { if (!b) return; const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = "phone-" + Date.now() + ".png"; a.click(); }); };
let rec: MediaRecorder | undefined; let recChunks: Blob[] = [];
$("screc").onclick = () => {
  const btn = $("screc");
  if (rec) { rec.stop(); return; }
  if (!vw) return log("start scrcpy first");
  const stream = ($("screen") as HTMLCanvasElement).captureStream(30);
  const mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find(m => MediaRecorder.isTypeSupported(m));
  rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 }); recChunks = [];
  rec.ondataavailable = e => e.data.size && recChunks.push(e.data);
  rec.onstop = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(recChunks, { type: "video/webm" })); a.download = "phone-recording-" + Date.now() + ".webm"; a.click(); rec = undefined; btn.textContent = "Record"; log("recording saved"); };
  rec.start(1000); btn.textContent = "Stop recording"; log("recording...");
};
let displayOff = false;
$("scoff").onclick = async () => { if (!scrcpy?.controller) return log("start scrcpy first"); displayOff = !displayOff; try { await scrcpy.controller.setScreenPowerMode(displayOff ? AndroidScreenPowerMode.Off : AndroidScreenPowerMode.Normal); $("scoff").textContent = displayOff ? "Phone screen on" : "Phone screen off"; } catch (e) { log("screen power: " + e); } };

// ======== suggestions: quick settings ========
const QS: [string, string, string][] = [
  ["Wi-Fi", "svc wifi enable", "svc wifi disable"],
  ["Mobile data", "svc data enable", "svc data disable"],
  ["Bluetooth", "svc bluetooth enable", "svc bluetooth disable"],
  ["Airplane mode", "cmd connectivity airplane-mode enable", "cmd connectivity airplane-mode disable"],
  ["Stay awake while charging", "svc power stayon true", "svc power stayon false"],
  ["Show touches", "settings put system show_touches 1", "settings put system show_touches 0"],
  ["Pointer location overlay", "settings put system pointer_location 1", "settings put system pointer_location 0"],
  ["Auto-rotate", "settings put system accelerometer_rotation 1", "settings put system accelerometer_rotation 0"],
  ["Animations", "settings put global window_animation_scale 1; settings put global transition_animation_scale 1; settings put global animator_duration_scale 1", "settings put global window_animation_scale 0; settings put global transition_animation_scale 0; settings put global animator_duration_scale 0"],
  ["Dark mode", "cmd uimode night yes", "cmd uimode night no"],
  ["Do not disturb", "cmd notification set_dnd on", "cmd notification set_dnd off"],
  ["Battery saver", "settings put global low_power 1", "settings put global low_power 0"],
];
const qsBox = $("qsbox");
for (const [label, on, off] of QS) {
  const d = document.createElement("div"); d.style.cssText = "padding:3px 0;border-bottom:1px solid #eee";
  const sp = document.createElement("span"); sp.style.cssText = "display:inline-block;width:240px"; sp.textContent = label; d.appendChild(sp);
  for (const [t, c] of [["On", on], ["Off", off]] as const) { const b = document.createElement("button"); b.textContent = t; b.onclick = async () => { if (!adb) return log("connect a device first"); try { const o = await sh(c + " 2>&1"); log(label + " " + t + (o ? ": " + o : ": ok")); } catch (e) { log(label + " failed: " + e); } }; d.appendChild(b); }
  qsBox.appendChild(d);
}
const qsRun = async (c: string, label: string) => { if (!adb) return log("connect a device first"); try { const o = await sh(c + " 2>&1"); log(label + (o ? ": " + o : ": ok")); } catch (e) { log(label + " failed: " + e); } };
($("qsbright") as HTMLInputElement).onchange = e => qsRun("settings put system screen_brightness_mode 0; settings put system screen_brightness " + (e.target as HTMLInputElement).value, "brightness");
($("qstimeout") as HTMLSelectElement).onchange = e => qsRun("settings put system screen_off_timeout " + (e.target as HTMLSelectElement).value, "screen timeout");
$("qsdens").onclick = () => { const v = ($("qsdensv") as HTMLInputElement).value; if (v) qsRun("wm density " + (+v), "density"); };
$("qsdensr").onclick = () => qsRun("wm density reset", "density reset");
$("qssize").onclick = () => { const v = ($("qssizev") as HTMLInputElement).value.trim(); if (/^\d+x\d+$/.test(v)) qsRun("wm size " + v, "size"); else log("size must look like 1080x2400"); };
$("qssizer").onclick = () => qsRun("wm size reset", "size reset");
$("qstext").onclick = () => { const v = ($("qstextv") as HTMLInputElement).value; if (v) qsRun("input text " + q(v.replace(/ /g, "%s")), "send text"); };
$("qsurl").onclick = () => { const v = ($("qsurlv") as HTMLInputElement).value.trim(); if (v) qsRun("am start -a android.intent.action.VIEW -d " + q(v), "open url"); };
$("qsdial").onclick = () => { const v = ($("qsdialv") as HTMLInputElement).value.trim(); if (v) qsRun("am start -a android.intent.action.DIAL -d " + q("tel:" + v), "dial"); };

// ======== suggestions: apps manager ========
type App = { pkg: string; path: string };
let apps: App[] = [];
async function appsLoad() {
  if (!adb) return log("connect a device first");
  const o = await readText((await adb.subprocess.noneProtocol.spawn("pm list packages -f " + (chk("appssys") ? "" : "-3") + " 2>&1")).output);
  apps = o.split("\n").map(l => /^package:(.+)=([^=]+)$/.exec(l.trim())).filter(Boolean).map(m => ({ path: m![1], pkg: m![2] })).sort((a, b) => a.pkg.localeCompare(b.pkg));
  appsRender();
}
function appsRender() {
  const f = ($("appsfilter") as HTMLInputElement).value.toLowerCase(); const box = $("appslist"); box.textContent = "";
  const list = apps.filter(a => !f || a.pkg.toLowerCase().includes(f)).slice(0, 300);
  $("appscount").textContent = list.length + " shown / " + apps.length + " total";
  for (const a of list) {
    const d = document.createElement("div"); d.style.cssText = "padding:3px 0;border-bottom:1px solid #eee;font-size:13px";
    const n = document.createElement("span"); n.style.cssText = "display:inline-block;min-width:300px;font-family:monospace;word-break:break-all"; n.textContent = a.pkg; d.appendChild(n);
    const btn = (t: string, fn: () => Promise<unknown>) => { const b = document.createElement("button"); b.textContent = t; b.onclick = async () => { try { await fn(); } catch (e) { log(t + " failed: " + e); } }; d.appendChild(b); };
    btn("Open", async () => log("open " + a.pkg + ": " + await sh("monkey -p " + a.pkg + " -c android.intent.category.LAUNCHER 1 2>&1 | tail -1")));
    btn("Stop", async () => { await sh("am force-stop " + a.pkg); log("stopped " + a.pkg); });
    btn("Clear data", async () => { if (confirm("Clear ALL data of " + a.pkg + "?")) log("clear " + a.pkg + ": " + await sh("pm clear " + a.pkg)); });
    btn("Disable", async () => log("disable " + a.pkg + ": " + await sh("pm disable-user --user 0 " + a.pkg + " 2>&1")));
    btn("Enable", async () => log("enable " + a.pkg + ": " + await sh("pm enable " + a.pkg + " 2>&1")));
    btn("Extract APK", async () => {
      const paths = (await sh("pm path " + a.pkg)).split("\n").map(l => l.replace(/^package:/, "").trim()).filter(Boolean);
      for (const [i, pth] of paths.entries()) { const sync = await adb!.sync(); try { await saveStream(a.pkg + (paths.length > 1 ? "-" + (pth.split("/").pop() ?? i) : ".apk"), sync.read(pth) as any); } finally { await sync.dispose(); } }
      log("extracted " + paths.length + " file(s) of " + a.pkg);
    });
    btn("Uninstall", async () => { if (confirm("Uninstall " + a.pkg + "?")) { log("uninstall " + a.pkg + ": " + await sh("pm uninstall " + a.pkg + " 2>&1")); apps = apps.filter(x => x !== a); appsRender(); } });
    box.appendChild(d);
  }
}
$("appsload").onclick = appsLoad; ($("appsfilter") as HTMLInputElement).oninput = appsRender;

// ======== suggestions: remember settings + auto-connect ========
for (const id of ["scq", "scb", "scf", "scc"]) {
  const el = $(id) as HTMLSelectElement; const v = localStorage.getItem("wa_" + id); if (v) el.value = v;
  el.addEventListener("change", () => localStorage.setItem("wa_" + id, el.value));
}
for (const id of ["scbc", "scfc"]) { const c = $(id) as HTMLInputElement; const v = localStorage.getItem("wa_" + id); if (v) c.value = v; c.addEventListener("input", () => localStorage.setItem("wa_" + id, c.value)); }
{ const c = $("scbc") as HTMLInputElement; const v = localStorage.getItem("wa_scbc"); if (v) c.value = v; c.addEventListener("input", () => localStorage.setItem("wa_scbc", c.value)); }
const ac = $("autoconn") as HTMLInputElement; ac.checked = localStorage.getItem("wa_autoconn") === "1";
ac.onchange = () => localStorage.setItem("wa_autoconn", ac.checked ? "1" : "0");
async function tryAuto() { if (!ac.checked || adb || !mgr) return; const d = await mgr.getDevices(); if (d.length === 1) { log("auto-connecting to " + d[0].name); connectDevice(d[0]); } }
navigator.usb?.addEventListener("connect", () => setTimeout(tryAuto, 800));
setTimeout(tryAuto, 300);

// ======== suggestions 2: command runner ========
let runProc: any;
const rout = $("rout") as HTMLElement;
const histKey = "wa_hist", snipKey = "wa_snips";
const loadJ = <T,>(k: string, d: T): T => { try { return JSON.parse(localStorage.getItem(k) ?? "") as T; } catch { return d; } };
function renderRunLists() {
  const hist = loadJ<string[]>(histKey, []); const hs = $("rhist") as HTMLSelectElement; hs.textContent = "";
  hs.appendChild(new Option("History...", ""));
  hist.forEach(h => hs.appendChild(new Option(h.length > 70 ? h.slice(0, 70) + "..." : h.replace(/\n/g, " ; "), h)));
  const snips = loadJ<Record<string, string>>(snipKey, {}); const box = $("rsnips"); box.textContent = "";
  for (const [name, cmd] of Object.entries(snips)) {
    const b = document.createElement("button"); b.textContent = name; b.onclick = () => { ($("rcmd") as HTMLTextAreaElement).value = cmd; };
    const x = document.createElement("button"); x.textContent = "x"; x.title = "delete snippet"; x.onclick = () => { delete snips[name]; localStorage.setItem(snipKey, JSON.stringify(snips)); renderRunLists(); };
    box.appendChild(b); box.appendChild(x); box.appendChild(document.createTextNode(" "));
  }
}
($("rhist") as HTMLSelectElement).onchange = e => { const v = (e.target as HTMLSelectElement).value; if (v) ($("rcmd") as HTMLTextAreaElement).value = v; };
$("rsave").onclick = () => { const c = ($("rcmd") as HTMLTextAreaElement).value.trim(); if (!c) return; const n = prompt("Snippet name"); if (!n) return; const sn = loadJ<Record<string, string>>(snipKey, {}); sn[n] = c; localStorage.setItem(snipKey, JSON.stringify(sn)); renderRunLists(); };
$("runbtn").onclick = async () => {
  const script = ($("rcmd") as HTMLTextAreaElement).value.trim(); if (!script || !adb) return;
  const hist = loadJ<string[]>(histKey, []).filter(h => h !== script); hist.unshift(script); localStorage.setItem(histKey, JSON.stringify(hist.slice(0, 30))); renderRunLists();
  rout.textContent = "";
  try {
    runProc = await adb.subprocess.noneProtocol.spawn(chk("rroot") ? "su -c " + q(script) + " 2>&1" : "sh -c " + q(script) + " 2>&1");
    ($("rstop") as HTMLButtonElement).disabled = false;
    const r = runProc.output.getReader(); const d = new TextDecoder();
    for (;;) { const { done, value } = await r.read(); if (done) break; rout.textContent += d.decode(value, { stream: true }); if (rout.textContent!.length > 400000) rout.textContent = rout.textContent!.slice(-300000); rout.scrollTop = rout.scrollHeight; }
    rout.textContent += "\n[finished]";
  } catch (e) { rout.textContent += "\n[error: " + e + "]"; }
  runProc = undefined; ($("rstop") as HTMLButtonElement).disabled = true;
};
$("rstop").onclick = async () => { try { await runProc?.kill(); } catch {} };
$("rcopy").onclick = () => navigator.clipboard.writeText(rout.textContent ?? "");
$("rcmd").addEventListener("keydown", e => { if ((e as KeyboardEvent).ctrlKey && (e as KeyboardEvent).key === "Enter") $("runbtn").click(); });
if (!Object.keys(loadJ<Record<string, string>>(snipKey, {})).length) localStorage.setItem(snipKey, JSON.stringify({
  "Top apps by memory": "dumpsys meminfo | head -40", "Wi-Fi info": "dumpsys wifi | grep -iE 'ssid|rssi|frequency|link speed' | head", "Battery": "dumpsys battery",
  "Disk usage": "df -h", "Network": "ip addr; ip route", "Running services": "dumpsys activity services | head -60", "Current app": "dumpsys window | grep -E 'mCurrentFocus|mFocusedApp'" }));
renderRunLists();

// ======== suggestions 2: monitor ========
type Series = { name: string; color: string; data: number[] };
const HIST = 90;
const charts: Record<string, Series[]> = { cpu: [{ name: "CPU %", color: "#d33", data: [] }], mem: [{ name: "RAM used %", color: "#36c", data: [] }], temp: [{ name: "Battery C", color: "#c60", data: [] }, { name: "Battery %", color: "#2a2", data: [] }], net: [{ name: "Down KB/s", color: "#07a", data: [] }, { name: "Up KB/s", color: "#a07", data: [] }] };
function drawChart(id: string, fixedMax?: number) {
  const c = $("mon-" + id) as HTMLCanvasElement; const g = c.getContext("2d")!; const W = c.width, H = c.height; g.clearRect(0, 0, W, H);
  g.fillStyle = "#fafafa"; g.fillRect(0, 0, W, H);
  const all = charts[id].flatMap(x => x.data); const max = fixedMax ?? Math.max(1, ...all) * 1.15;
  g.strokeStyle = "#ddd"; g.lineWidth = 1; for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo(0, H * i / 4); g.lineTo(W, H * i / 4); g.stroke(); }
  let lx = 6;
  for (const sr of charts[id]) {
    g.strokeStyle = sr.color; g.lineWidth = 2; g.beginPath();
    sr.data.forEach((v, i) => { const x = i * W / (HIST - 1), y = H - Math.min(1, v / max) * (H - 18) - 4; i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
    g.fillStyle = sr.color; g.font = "12px sans-serif"; const last = sr.data.length ? sr.data[sr.data.length - 1].toFixed(1) : "-"; const t = sr.name + " " + last; g.fillText(t, lx, 12); lx += g.measureText(t).width + 14;
  }
}
let monTimer: number | undefined; let prevCpu: [number, number] | undefined; let prevNet: [number, number, number] | undefined;
const push = (id: string, i: number, v: number) => { const d = charts[id][i].data; d.push(v); if (d.length > HIST) d.shift(); };
async function monTick() {
  if (!adb) return;
  try {
    const out = await readText((await adb.subprocess.noneProtocol.spawn("sh -c " + q("head -1 /proc/stat; echo ==; head -3 /proc/meminfo; echo ==; cat /proc/net/dev; echo ==; dumpsys battery") + " 2>&1")).output);
    const [stat, mem, net, bat] = out.split("==\n");
    const cp = stat.trim().split(/\s+/).slice(1).map(Number); const tot = cp.reduce((a, b) => a + b, 0), idle = cp[3] + (cp[4] || 0);
    if (prevCpu) { const dt = tot - prevCpu[0], di = idle - prevCpu[1]; if (dt > 0) push("cpu", 0, 100 * (1 - di / dt)); } prevCpu = [tot, idle];
    const mv = (k: string) => +(new RegExp(k + ":\\s+(\\d+)").exec(mem)?.[1] ?? 0); const mt = mv("MemTotal"), ma = mv("MemAvailable") || mv("MemFree"); if (mt) push("mem", 0, 100 * (1 - ma / mt));
    let rx = 0, tx = 0; for (const l of net.split("\n")) { const m = /^\s*([\w.@-]+):\s*(\d+)(?:\s+\d+){7}\s+(\d+)/.exec(l); if (m && m[1] !== "lo") { rx += +m[2]; tx += +m[3]; } }
    const now = Date.now(); if (prevNet) { const dt = (now - prevNet[0]) / 1000; push("net", 0, Math.max(0, (rx - prevNet[1]) / 1024 / dt)); push("net", 1, Math.max(0, (tx - prevNet[2]) / 1024 / dt)); } prevNet = [now, rx, tx];
    const lvl = +(/level: (\d+)/.exec(bat)?.[1] ?? NaN), tmp = +(/temperature: (\d+)/.exec(bat)?.[1] ?? NaN);
    if (!isNaN(tmp)) push("temp", 0, tmp / 10); if (!isNaN(lvl)) push("temp", 1, lvl);
    drawChart("cpu", 100); drawChart("mem", 100); drawChart("temp", 100); drawChart("net");
  } catch (e) { log("monitor: " + e); }
}
$("monstart").onclick = () => {
  if (monTimer) { clearInterval(monTimer); monTimer = undefined; $("monstart").textContent = "Start monitor"; return; }
  prevCpu = undefined; prevNet = undefined; $("monstart").textContent = "Stop monitor"; monTick(); monTimer = window.setInterval(monTick, +($("monint") as HTMLSelectElement).value);
};
["cpu", "mem", "temp", "net"].forEach(id => drawChart(id, id === "net" ? undefined : 100));
$("psload").onclick = async () => {
  try {
    const o = await readText((await adb!.subprocess.noneProtocol.spawn("ps -A -o PID,RSS,NAME 2>&1 | sort -k2 -n -r | head -40")).output);
    const box = $("pslist"); box.textContent = "";
    for (const l of o.split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(l); if (!m) continue;
      const d = document.createElement("div"); d.style.cssText = "font:12px monospace;padding:1px 0";
      d.textContent = m[1].padStart(6) + "  " + (+m[2] / 1024).toFixed(1).padStart(8) + " MB  " + m[3] + "  ";
      const b = document.createElement("button"); b.textContent = "Kill"; b.onclick = async () => log("kill " + m[1] + ": " + (await sh("kill -9 " + m[1] + " 2>&1") || "sent")); d.appendChild(b); box.appendChild(d);
    }
  } catch (e) { log("ps failed: " + e); }
};

// ======== suggestions 2: on-device screen recorder (screenrecord) ========
let frBusy = false;
$("frstart").onclick = async () => {
  if (frBusy || !adb) return;
  frBusy = true; const st = $("frstatus");
  const secs = Math.max(1, Math.min(10800, +($("frsecs") as HTMLInputElement).value || 30)), mb = +($("frmb") as HTMLInputElement).value || 20, size = ($("frsize") as HTMLSelectElement).value;
  const file = "/data/local/tmp/rec_" + Date.now() + ".mp4";
  try {
    st.textContent = "recording " + secs + "s ... (Stop now to finish early)";
    const out = await readText((await adb.subprocess.noneProtocol.spawn("screenrecord --bit-rate " + Math.round(mb * 1e6) + (size ? " --size " + size : "") + " --time-limit " + secs + " " + file + " 2>&1")).output);
    if (out) log("screenrecord: " + out);
    st.textContent = "downloading...";
    const sync = await adb.sync(); try { await saveStream("screenrecord-" + Date.now() + ".mp4", sync.read(file) as any); } finally { await sync.dispose(); }
    await sh("rm -f " + file); st.textContent = "saved";
  } catch (e) { st.textContent = "failed: " + e; log("screenrecord failed: " + e); }
  frBusy = false;
};
$("frstop").onclick = async () => { try { await sh("pkill -2 screenrecord 2>&1 || killall -2 screenrecord 2>&1"); } catch (e) { log("stop failed: " + e); } };

// ======== suggestions 2: logcat presets + dark theme ========
document.querySelectorAll<HTMLElement>("[data-lcp]").forEach(b => b.onclick = () => { const [f, l] = b.dataset.lcp!.split("::"); ($("lcfilter") as HTMLInputElement).value = f; if (l) ($("lclvl") as HTMLSelectElement).value = l; lcRender(); });
const darkOn = () => document.documentElement.classList.toggle("dark", localStorage.getItem("wa_dark") === "1");
darkOn();
$("darktoggle").onclick = () => { localStorage.setItem("wa_dark", localStorage.getItem("wa_dark") === "1" ? "0" : "1"); darkOn(); };

// ======== mouse + keyboard shortcuts (configurable) ========
type Bind = { combo: string; action: string; arg: string; on: boolean };
const KB_ACTIONS: [string, string, boolean][] = [
  ["back", "Back", false], ["home", "Home", false], ["recents", "Recents", false], ["power", "Power button", false],
  ["volup", "Volume up", false], ["voldown", "Volume down", false], ["mute", "Mute", false], ["wake", "Wake", false], ["sleep", "Sleep", false],
  ["rotate", "Rotate screen", false], ["notif", "Open notifications", false], ["qs", "Open quick settings", false], ["collapse", "Close panels", false],
  ["shot", "Screenshot (mirror)", false], ["record", "Start/stop recording", false], ["full", "Toggle full screen", false],
  ["paste", "Paste clipboard", false], ["scroff", "Phone screen off/on", false],
  ["keycode", "Send Android keycode (number)", true], ["text", "Type text", true], ["shell", "Run shell command", true], ["url", "Open URL", true],
];
const DEFAULT_BINDS: Bind[] = [
  { combo: "Alt+B", action: "back", arg: "", on: true }, { combo: "Alt+H", action: "home", arg: "", on: true }, { combo: "Alt+A", action: "recents", arg: "", on: true },
  { combo: "Alt+P", action: "power", arg: "", on: true }, { combo: "Alt+ArrowUp", action: "volup", arg: "", on: true }, { combo: "Alt+ArrowDown", action: "voldown", arg: "", on: true },
  { combo: "Alt+O", action: "rotate", arg: "", on: true }, { combo: "Alt+N", action: "notif", arg: "", on: true }, { combo: "Alt+S", action: "shot", arg: "", on: true },
  { combo: "Alt+Enter", action: "full", arg: "", on: true },
];
const kbState: { keys: boolean; mouse: boolean; typing: boolean; binds: Bind[] } = { keys: true, mouse: true, typing: true, binds: DEFAULT_BINDS.map(b => ({ ...b })) };
try { const st = JSON.parse(localStorage.getItem("wa_kb") ?? "null"); if (st) { kbState.keys = st.keys !== false; kbState.mouse = st.mouse !== false; kbState.typing = st.typing !== false; if (Array.isArray(st.binds)) kbState.binds = st.binds; } } catch {}
const kbSave = () => localStorage.setItem("wa_kb", JSON.stringify(kbState));
const comboOf = (e: KeyboardEvent): string => {
  if (["Control", "Alt", "Shift", "Meta", "AltGraph"].includes(e.key)) return "";
  const k = e.code.startsWith("Key") ? e.code.slice(3) : e.code.startsWith("Digit") ? e.code.slice(5) : e.key === " " ? "Space" : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  return [e.ctrlKey ? "Ctrl" : "", e.altKey ? "Alt" : "", e.shiftKey ? "Shift" : "", e.metaKey ? "Meta" : "", k].filter(Boolean).join("+");
};
async function runAction(a: string, arg: string) {
  const c = scrcpy?.controller;
  const key = (code: number) => (c ? press(code) : sh("input keyevent " + code).then(() => {}));
  try {
    switch (a) {
      case "back": return key(AndroidKeyCode.AndroidBack); case "home": return key(AndroidKeyCode.AndroidHome); case "recents": return key(AndroidKeyCode.AndroidAppSwitch);
      case "power": return key(26); case "volup": return key(24); case "voldown": return key(25); case "mute": return key(164); case "wake": return key(224); case "sleep": return key(223);
      case "rotate": return c ? c.rotateDevice() : log("start scrcpy first");
      case "notif": return c ? c.expandNotificationPanel() : void (await sh("cmd statusbar expand-notifications"));
      case "qs": return c ? c.expandSettingPanel() : void (await sh("cmd statusbar expand-settings"));
      case "collapse": return c ? c.collapseNotificationPanel() : void (await sh("cmd statusbar collapse"));
      case "shot": $("scshot").click(); return; case "record": $("screc").click(); return; case "full": $("scfull").click(); return;
      case "paste": return pasteToPhone(); case "scroff": $("scoff").click(); return;
      case "keycode": return key(+arg || 0);
      case "text": return c ? c.injectText(arg) : log("start scrcpy first");
      case "shell": log("[shortcut] " + (await sh(arg + " 2>&1") || "ok")); return;
      case "url": await sh("am start -a android.intent.action.VIEW -d " + q(arg)); return;
    }
  } catch (e) { log("shortcut failed: " + e); }
}
let capturing: ((combo: string) => void) | undefined;
document.addEventListener("keydown", e => {
  if (capturing) { e.preventDefault(); e.stopPropagation(); if (e.key === "Escape") { capturing(""); capturing = undefined; return; } const c = comboOf(e); if (c) { capturing(c); capturing = undefined; } return; }
  if (!kbState.keys || !adb) return;
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable || t.closest?.(".xterm"))) return;
  const c = comboOf(e); if (!c) return;
  const b = kbState.binds.find(x => x.on && x.combo === c);
  if (b) { e.preventDefault(); e.stopPropagation(); runAction(b.action, b.arg); }
}, true);
function kbRender() {
  ($("ksmouse") as HTMLInputElement).checked = kbState.mouse; ($("kskeys") as HTMLInputElement).checked = kbState.keys; ($("kstype") as HTMLInputElement).checked = kbState.typing;
  const box = $("ksrows"); box.textContent = "";
  kbState.binds.forEach((b, i) => {
    const row = document.createElement("div"); row.style.cssText = "padding:3px 0;border-bottom:1px solid #eee";
    const on = document.createElement("input"); on.type = "checkbox"; on.checked = b.on; on.title = "enabled"; on.onchange = () => { b.on = on.checked; kbSave(); };
    const key = document.createElement("button"); key.textContent = b.combo || "(set key)"; key.style.minWidth = "130px";
    key.onclick = () => { key.textContent = "press keys... (Esc = cancel)"; capturing = c => { if (c) { b.combo = c; kbSave(); } kbRender(); }; };
    const sel = document.createElement("select"); KB_ACTIONS.forEach(([v, l]) => sel.appendChild(new Option(l, v))); sel.value = b.action;
    const arg = document.createElement("input"); arg.value = b.arg; arg.style.width = "220px";
    const needsArg = () => KB_ACTIONS.find(a => a[0] === sel.value)?.[2] ?? false;
    const sync = () => { arg.style.display = needsArg() ? "" : "none"; arg.placeholder = sel.value === "keycode" ? "e.g. 24" : sel.value === "shell" ? "shell command" : sel.value === "url" ? "https://..." : "text"; };
    sel.onchange = () => { b.action = sel.value; sync(); kbSave(); }; arg.oninput = () => { b.arg = arg.value; kbSave(); }; sync();
    const del = document.createElement("button"); del.textContent = "Delete"; del.onclick = () => { kbState.binds.splice(i, 1); kbSave(); kbRender(); };
    [on, document.createTextNode(" "), key, document.createTextNode(" "), sel, document.createTextNode(" "), arg, document.createTextNode(" "), del].forEach(n => row.appendChild(n));
    box.appendChild(row);
  });
}
($("ksmouse") as HTMLInputElement).onchange = e => { kbState.mouse = (e.target as HTMLInputElement).checked; kbSave(); };
($("kskeys") as HTMLInputElement).onchange = e => { kbState.keys = (e.target as HTMLInputElement).checked; kbSave(); };
($("kstype") as HTMLInputElement).onchange = e => { kbState.typing = (e.target as HTMLInputElement).checked; kbSave(); };
$("ksadd").onclick = () => { kbState.binds.push({ combo: "", action: "shell", arg: "", on: true }); kbSave(); kbRender(); };
$("ksreset").onclick = () => { if (confirm("Reset all keyboard shortcuts to the defaults?")) { kbState.binds = DEFAULT_BINDS.map(b => ({ ...b })); kbSave(); kbRender(); } };
kbRender();
