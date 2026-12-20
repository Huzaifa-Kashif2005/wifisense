// Stand-in for an ESP32 bridge, for testing the Connect Sensor flow without hardware.
// Run: node tools/mock-esp32.mjs [port]. Sends 30 frames a second: motion, then stillness, then a fall every 30 s.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

const port = Number(process.argv[2] ?? 8080), clients = new Set();
const server = createServer((_req, res) => res.writeHead(426).end('WebSocket only\n'));

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  clients.add(socket);
  const drop = () => { clients.delete(socket); socket.destroy(); };
  socket.on('data', d => { if ((d[0] & 0x0f) === 8) drop(); }).on('close', drop).on('error', drop);
});

function textFrame(text) {
  const body = Buffer.from(text), head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255]);
  return Buffer.concat([head, body]);
}

const start = Date.now();
setInterval(() => {
  const t = (Date.now() - start) / 1000, c = t % 30;
  const impact = c >= 20 ? Math.exp(-(c - 20) / 0.4) : 0, motion = c < 8 ? 0.75 : impact;
  const subcarriers = Array.from({ length: 64 }, (_, k) => +(20 + 5 * Math.sin(k / 9)
    + motion * 6 * Math.sin(t * 21 + k * 0.12) + impact * 9 * Math.sin(t * 60 + k)
    + 0.5 * Math.sin(2 * Math.PI * 0.27 * t) + (Math.random() - 0.5) * 0.4).toFixed(2));
  const msg = textFrame(JSON.stringify({ timestamp: Date.now(), rssi: -52 + Math.round(Math.random() * 2), subcarriers, motionScore: +motion.toFixed(2), fallFlag: c >= 22.5 && c < 25 }));
  for (const s of clients) s.write(msg);
}, 33);

server.on('error', e => { console.error(`Cannot use port ${port} (${e.code}). Try another: node tools/mock-esp32.mjs 8099`); process.exit(1); });
server.listen(port, '127.0.0.1', () => console.log(`Mock sensor on ws://localhost:${port}`));
