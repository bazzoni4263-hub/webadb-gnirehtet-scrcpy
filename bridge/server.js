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
    res.writeHead(200, { 'Content-Type': rel.endsWith('.html') ? 'text/html' : rel.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' });
    res.end(d);
  });
});

const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', ws => {
  const tcp = net.connect(31416, '127.0.0.1');
  tcp.on('data', d => ws.readyState === 1 && ws.send(d));
  tcp.on('close', () => ws.close());
  tcp.on('error', () => ws.close());
  ws.on('message', d => tcp.write(d));
  ws.on('close', () => tcp.destroy());
  ws.on('error', () => tcp.destroy());
});
server.listen(8080, () => console.log('listening on 8080 (ui + /ws)'));
