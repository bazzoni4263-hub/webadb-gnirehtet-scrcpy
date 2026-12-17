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
const buttons = ["i", "s", "x", "m", "ms", "kb", "kh", "kr", "rot", "sh"];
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
