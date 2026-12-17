import { Adb, AdbDaemonTransport } from "@yume-chan/adb";
import { AdbDaemonWebUsbDeviceManager, type AdbDaemonWebUsbDevice } from "@yume-chan/adb-daemon-webusb";
import AdbWebCredentialStore from "@yume-chan/adb-credential-web";
import { AdbScrcpyClient, AdbScrcpyOptions3_3_3 } from "@yume-chan/adb-scrcpy";
import { WebCodecsVideoDecoder, BitmapVideoFrameRenderer } from "@yume-chan/scrcpy-decoder-webcodecs";

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const logEl = $("log");
const log = (m: string) => { logEl.textContent += m + "\n"; logEl.scrollTop = logEl.scrollHeight; console.log(m); };
const BCAST = "am broadcast -a com.genymobile.gnirehtet.";
const CMP = " -n com.genymobile.gnirehtet/.GnirehtetControlReceiver";
const SERVER_PATH = "/data/local/tmp/scrcpy-server.jar";
const SERVER_VERSION = "3.3.3";

let adb: Adb | undefined;
let scrcpy: AdbScrcpyClient<any> | undefined;
let decoder: WebCodecsVideoDecoder | undefined;
const mgr = AdbDaemonWebUsbDeviceManager.BROWSER;
const buttons = ["i", "s", "x", "m", "ms"];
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
    log(await sh(BCAST + "START" + CMP + " --esa dnsServers 8.8.8.8"));
    log("gnirehtet started: accept the VPN dialog on the phone. Keep this tab open.");
  } catch (e) { log("start failed: " + e); }
};
$("x").onclick = async () => { try { log(await sh(BCAST + "STOP" + CMP)); } catch (e) { log("stop failed: " + e); } };

// ---- scrcpy (screen mirror) ----
$("m").onclick = async () => {
  try {
    if (!WebCodecsVideoDecoder.isSupported) return log("WebCodecs not supported in this browser");
    if (scrcpy) { log("already mirroring"); return; }
    log("pushing scrcpy server...");
    const bytes = new Uint8Array(await (await fetch("/scrcpy-server-v" + SERVER_VERSION)).arrayBuffer());
    await AdbScrcpyClient.pushServer(adb!, new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } }) as any, SERVER_PATH);
    const options = new AdbScrcpyOptions3_3_3({ audio: false, control: false, maxSize: 1024, videoBitRate: 4_000_000 } as any);
    log("starting scrcpy...");
    scrcpy = await AdbScrcpyClient.start(adb!, SERVER_PATH, options);
    scrcpy.output.pipeTo(new WritableStream({ write: (l: string) => { log("[scrcpy] " + l); } }) as any).catch(() => {});
    const video = await scrcpy.videoStream;
    const canvas = $("screen") as HTMLCanvasElement;
    decoder = new WebCodecsVideoDecoder({ codec: video.metadata.codec, renderer: new BitmapVideoFrameRenderer(canvas) });
    video.stream.pipeTo(decoder.writable).catch(e => log("video stream ended: " + e));
    scrcpy.exited.then(() => { log("scrcpy stopped"); scrcpy = undefined; });
    log("mirroring (view only)");
  } catch (e) { log("scrcpy failed: " + e); scrcpy = undefined; }
};
$("ms").onclick = async () => { try { await scrcpy?.close(); decoder?.dispose(); scrcpy = undefined; log("scrcpy closed"); } catch (e) { log("stop failed: " + e); } };
