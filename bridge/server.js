// One port (8080): serves /web, serves the gnirehtet APK, and bridges
// WebSocket /ws <-> gnirehtet relay TCP 127.0.0.1:31416
const http = require('http'), fs = require('fs'), path = require('path'), net = require('net');
const { WebSocketServer } = require('ws');
const web = path.join(__dirname, '..', 'web');
const tools = path.join(__dirname, '..', 'tools');

function findApk(dir) {
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { const r = findApk(p); if (r) return r; }
      else if (e.name.endsWith('.apk')) return p;
    }
  } catch {}
  return null;
}

const server = http.createServer((req, res) => {
  if (req.url === '/gnirehtet.apk') {
    const apk = findApk(tools);
    if (!apk) { res.writeHead(404); return res.end('apk not found'); }
    res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': fs.statSync(apk).size });
    return fs.createReadStream(apk).pipe(res);
  }
  const rel = req.url === '/' ? 'index.html' : path.normalize(req.url.split('?')[0]).replace(/^(\.\.[\/\\])+/, '');
  fs.readFile(path.join(web, rel), (e, d) => {
    if (e) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': rel.endsWith('.html') ? 'text/html' : rel.endsWith('.css') ? 'text/css' : rel.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' });
    res.end(d);
  });
});

const wss = new WebSocketServer({ noServer: true });
const tss = new WebSocketServer({ noServer: true });
wss.on('connection', ws => {
  const tcp = net.connect(31416, '127.0.0.1');
  tcp.on('data', d => ws.readyState === 1 && ws.send(d));
  tcp.on('close', () => ws.close());
  tcp.on('error', () => ws.close());
  ws.on('message', d => tcp.write(d));
  ws.on('close', () => tcp.destroy());
  ws.on('error', () => tcp.destroy());
});
// Codespace terminal (pty via `script`). Protected by a random token in /tmp/term-token.
const crypto = require('crypto'), { spawn } = require('child_process');
const TOKEN = crypto.randomBytes(12).toString('hex');
fs.writeFileSync('/tmp/term-token', TOKEN, { mode: 0o600 });
server.on('upgrade', (req, sock, head) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/ws') return wss.handleUpgrade(req, sock, head, ws => wss.emit('connection', ws, req));
  if (u.pathname === '/term') {
    if (u.searchParams.get('token') !== TOKEN) { sock.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return sock.destroy(); }
    return tss.handleUpgrade(req, sock, head, ws => tss.emit('connection', ws, req));
  }
  sock.destroy();
});
tss.on('connection', (ws, req) => {
  const u = new URL(req.url, 'http://x');
  const cols = parseInt(u.searchParams.get('cols')) || 100, rows = parseInt(u.searchParams.get('rows')) || 30;
  const sh = spawn('script', ['-qfc', `stty cols ${cols} rows ${rows}; exec bash -il`, '/dev/null'],
    { cwd: path.join(__dirname, '..'), env: { ...process.env, TERM: 'xterm-256color' } });
  sh.stdout.on('data', d => ws.readyState === 1 && ws.send(d));
  sh.stderr.on('data', d => ws.readyState === 1 && ws.send(d));
  sh.on('close', () => ws.close());
  ws.on('message', d => sh.stdin.write(d));
  ws.on('close', () => sh.kill());
});
server.listen(8080, () => console.log('listening on 8080 (ui + /ws)'));
