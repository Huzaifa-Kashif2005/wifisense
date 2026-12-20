// Runs WiFiSense on this laptop's own Wi-Fi, with no extra hardware.
// It reads the signal strength of your current connection, scores how unsteady it is, and serves the dashboard.
// Run: node tools/laptop-wifi.mjs [port]
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LEARN_MS = 20_000, WINDOW_MS = 6000, MEMORY = 180, OFFLINE_MS = 5000;

/**
 * Measures how far the router's signal ranged in the last 6 seconds, and what range is normal when nobody moves.
 * As soon as two real readings in a row agree, older ones are dropped, so movement clears early instead of waiting out the window.
 * A still room stays within about 2 dB. "Quiet" is the calmest third of the last 3 minutes, so moving during start-up does not spoil it.
 */
export class SwingMeter {
  #start = null; #seen = []; #ranges = []; #noted = 0; #calmFrom = 0; #heard = null;
  /** Forget recent readings after a real disconnection. */
  gap() { this.#seen = []; this.#heard = null; }
  /** `heard` is [time, dBm] of the last real reading from the router, when Windows gives one. */
  push(now, dbm, heard = null) {
    this.#start ??= now; this.#seen.push([now, dbm]);
    while (now - this.#seen[0][0] > WINDOW_MS) this.#seen.shift();
    if (heard && heard[0] !== this.#heard?.[0]) {
      if (this.#heard && Math.abs(heard[1] - this.#heard[1]) <= 1) this.#calmFrom = now;
      this.#heard = heard;
    }
    const range = seen => { const v = seen.map(s => s[1]); return Math.max(...v) - Math.min(...v); };
    const whole = range(this.#seen), spread = range(this.#seen.filter(s => s[0] >= this.#calmFrom));
    if (now - this.#noted >= 1000) { this.#noted = now; this.#ranges.push(whole); if (this.#ranges.length > MEMORY) this.#ranges.shift(); }
    const calm = [...this.#ranges].sort((a, b) => a - b)[Math.floor(this.#ranges.length / 3)] ?? 1;
    return { spread, whole, quiet: Math.min(2, Math.max(0.5, calm)), left: Math.max(0, LEARN_MS - (now - this.#start)) };
  }
}

function textFrame(text) {
  const body = Buffer.from(text), head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255]);
  return Buffer.concat([head, body]);
}

/** Short text messages from the page arrive masked. Returns null for anything else. */
export function readText(d) {
  const n = d[1] & 127; if ((d[0] & 0x0f) !== 1 || !(d[1] & 128) || n > 125 || d.length < 6 + n) return null;
  return Buffer.from(d.subarray(6, 6 + n).map((b, i) => b ^ d[2 + i % 4])).toString();
}

function main() {
  const port = Number(process.argv[2] ?? 8099), clients = new Set(), meter = new SwingMeter();
  const page = fileURLToPath(new URL('../wifisense.html', import.meta.url)), reader = fileURLToPath(new URL('./wifi-signal.ps1', import.meta.url));
  const allowed = new Set([`http://localhost:${port}`, `http://127.0.0.1:${port}`, 'null']);   // "null" is the page opened as a file
  let site = null;                                                                             // our own public website, the only one allowed to connect
  try { site = new URL(readFileSync(new URL('./site.txt', import.meta.url), 'utf8').trim()).origin; allowed.add(site); } catch { /* not published */ }

  // The movement test is kept in the temp folder (signal numbers and scrambled ids only), so a bad result can be looked into.
  let part = null, test = [];
  const note = text => {
    const next = /^part:(still|walk|end)$/.exec(text ?? '')?.[1]; if (!next) return;
    if (!part) test = [];
    part = next === 'end' ? null : next;
    if (!part && test.length) writeFile(join(tmpdir(), 'wifisense-last-test.json'), JSON.stringify(test)).catch(() => {});
  };

  const server = createServer(async (req, res) => {
    if (req.url !== '/') { res.writeHead(404).end(); return; }
    try { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(await readFile(page)); }
    catch { res.writeHead(500).end('wifisense.html is missing. It should sit next to the tools folder.'); }
  });
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key || !allowed.has(req.headers.origin)) { socket.destroy(); return; }          // other websites cannot read your signal
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    clients.add(socket);
    const drop = () => { clients.delete(socket); socket.destroy(); };
    socket.on('data', d => { if ((d[0] & 0x0f) === 8) drop(); else note(readText(d)); }).on('close', drop).on('error', drop);
  });
  server.on('error', e => { console.error(`Cannot use port ${port} (${e.code}). Try another: node tools/laptop-wifi.mjs 8123`); process.exit(1); });

  const ps = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', reader]);
  let offline = false, nets = null, heardAt = Date.now();
  ps.stderr.on('data', d => process.stderr.write(d));
  ps.on('error', () => { console.error('Could not start PowerShell. This mode needs Windows.'); process.exit(1); });
  ps.on('exit', () => { console.error('The Wi-Fi reader stopped.'); process.exit(1); });
  createInterface({ input: ps.stdout }).on('line', line => {
    if (line[0] === 'S') { nets = Object.fromEntries(line.slice(2).split(' ').filter(Boolean).map(n => n.split(',')).map(([id, dbm]) => [id, Number(dbm)])); return; }
    const [rssi, time, strength] = line.slice(2).split(' ').map(Number);
    if (!(rssi < 0)) {                                     // scanning blanks this for a moment, so only a long gap counts
      if (!offline && Date.now() - heardAt > OFFLINE_MS) { console.log('Not connected to Wi-Fi. Waiting.'); offline = true; meter.gap(); }
      return;
    }
    offline = false; heardAt = Date.now();
    const m = meter.push(Date.now(), rssi, time > 0 && strength < 0 ? [time, strength] : null);
    const msg = textFrame(JSON.stringify({
      source: 'rssi', timestamp: Date.now(), rssi, subcarriers: [rssi], motionScore: 0, fallFlag: false,
      spreadDb: +m.spread.toFixed(2), wideDb: +m.whole.toFixed(2), quietDb: +m.quiet.toFixed(2), learningMs: m.left, ...(nets && Object.keys(nets).length ? { nets } : {}),
    }));
    if (part && test.length < 4000) test.push({ t: Date.now(), part, r: rssi, s: +m.spread.toFixed(2), w: +m.whole.toFixed(2), q: +m.quiet.toFixed(2), ...(nets ? { n: nets } : {}) });
    nets = null;
    for (const s of clients) s.write(msg);
  });
  process.on('exit', () => ps.kill());
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(0));

  server.listen(port, '127.0.0.1', () => {
    const url = `http://localhost:${port}/#laptop`;
    console.log(`WiFiSense is reading this laptop's Wi-Fi.\nOpen ${url}\n${site ? `Or on the website: ${site}/#laptop\n` : ''}Keep this window open. Press Ctrl+C to stop.`);
    if (!process.env.WIFISENSE_NO_OPEN) spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore' });
  });
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
