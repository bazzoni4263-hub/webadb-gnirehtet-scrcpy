// Serves /web on :8080 and bridges WebSocket (:8081) <-> gnirehtet relay TCP (127.0.0.1:31416)
const http = require('http'), fs = require('fs'), path = require('path'), net = require('net');
const { WebSocketServer } = require('ws');
const web = path.join(__dirname, '..', 'web');
http.createServer((req, res) => {
  const f = path.join(web, req.url === '/' ? 'index.html' : path.normalize(req.url).replace(/^(\.\.[\/\\])+/, ''));
  fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); return res.end('nf'); }
    res.writeHead(200, {'Content-Type': f.endsWith('.html') ? 'text/html' : 'application/octet-stream'}); res.end(d); });
}).listen(8080);
const wss = new WebSocketServer({ port: 8081 });
wss.on('connection', ws => {
  const tcp = net.connect(31416, '127.0.0.1');
  tcp.on('data', d => ws.readyState === 1 && ws.send(d));
  tcp.on('close', () => ws.close()); tcp.on('error', () => ws.close());
  ws.on('message', d => tcp.write(d));
  ws.on('close', () => tcp.destroy());
});
console.log('web :8080, ws bridge :8081');
