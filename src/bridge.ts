/** Live hardware bridge: reads ESP32 CSI frames from a WebSocket and reconnects if the link drops. */
export interface Frame {
  timestamp: number; rssi: number; subcarriers: number[]; motionScore: number; fallFlag: boolean;
  /** Optional extras for richer firmware. `node` is the 1-based sensor number; x and y are metres on the plan. */
  node?: number; phase?: number[]; x?: number; y?: number; dropVelocity?: number; impactMs?: number;
  /** 'rssi' marks a source that only knows overall signal strength, such as a laptop's own Wi-Fi card. */
  source?: 'rssi'; spreadDb?: number; wideDb?: number; quietDb?: number; learningMs?: number;
  /** Nearby networks heard just now: scrambled id to dBm. */
  nets?: Record<string, number>;
}
export type BridgeState = 'off' | 'connecting' | 'live' | 'silent' | 'retrying' | 'blocked';

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const nums = (v: unknown): v is number[] => Array.isArray(v) && v.length > 0 && v.length <= 1024 && v.every(num);

/** Validate one message. Returns the frame, or a sentence saying what is wrong with it. */
export function parseFrame(raw: string): Frame | string {
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return 'The sensor sent a message that is not valid JSON.'; }
  if (typeof data !== 'object' || data === null) return 'The sensor sent a message that is not a JSON object.';
  const o = data as Record<string, unknown>;
  if (!nums(o.subcarriers)) return 'Frames need "subcarriers", a list of numbers.';
  const score = num(o.motionScore) ? o.motionScore : 0;
  const f: Frame = {
    timestamp: num(o.timestamp) ? o.timestamp : Date.now(), rssi: num(o.rssi) ? o.rssi : NaN, subcarriers: o.subcarriers,
    motionScore: Math.min(1, Math.max(0, score > 1 ? score / 100 : score)),
    fallFlag: o.fallFlag === true || o.fallFlag === 1,
  };
  if (o.source === 'rssi') { f.source = 'rssi'; f.spreadDb = num(o.spreadDb) ? o.spreadDb : 0; f.wideDb = num(o.wideDb) ? o.wideDb : f.spreadDb; f.quietDb = num(o.quietDb) ? o.quietDb : 0.5; f.learningMs = num(o.learningMs) ? o.learningMs : 0;
    if (typeof o.nets === 'object' && o.nets !== null && Object.values(o.nets).every(num)) f.nets = o.nets as Record<string, number>;
  }
  if (num(o.node)) f.node = o.node;
  if (nums(o.phase)) f.phase = o.phase;
  if (num(o.x) && num(o.y)) { f.x = o.x; f.y = o.y; }
  if (num(o.dropVelocity)) f.dropVelocity = o.dropVelocity;
  if (num(o.impactMs)) f.impactMs = o.impactMs;
  return f;
}

export class Bridge {
  state: BridgeState = 'off'; detail = ''; frames = 0;
  private ws: WebSocket | null = null; private url = ''; private last = 0; private retry = 0; private bad = '';

  constructor(private onFrame: (f: Frame) => void, private onChange: () => void) {
    // A hosted page may be sandboxed: the browser refuses the socket and reports it here.
    document.addEventListener('securitypolicyviolation', e => {
      if (this.state === 'off' || !e.violatedDirective.startsWith('connect-src')) return;
      this.close();
      this.set('blocked', 'This hosted page may not open outside connections. Open wifisense.html from your computer to connect a sensor.');
    });
    setInterval(() => {
      if (this.state === 'live' && performance.now() - this.last > 3000) this.set('silent', this.bad || 'Connected, but no frames for 3 seconds. Check that the sensor is sending.');
    }, 1000);
  }

  connect(url: string): void {
    this.close(); this.url = url.trim(); this.frames = 0;
    if (!/^wss?:\/\/[^\s/]+/i.test(this.url)) { this.set('off', 'Enter an address that starts with ws:// or wss://'); return; }
    if (location.protocol === 'https:' && /^ws:\/\/(?!localhost|127\.0\.0\.1|\[::1\])/i.test(this.url)) {
      this.set('off', 'A secure page can only use wss:// addresses. Put the sensor behind a tunnel, or open the file locally.'); return;
    }
    this.open('connecting', 'Connecting');
  }

  private open(state: BridgeState, detail: string): void {
    this.set(state, detail);
    let ws: WebSocket;
    try { ws = new WebSocket(this.url); } catch { this.set('off', 'The browser rejected that address. Check it for typos.'); return; }
    this.ws = ws;
    ws.onopen = () => { if (this.ws === ws) this.set('silent', 'Connected. Waiting for the first frame.'); };
    ws.onmessage = e => {
      if (this.ws !== ws || typeof e.data !== 'string') return;
      const f = parseFrame(e.data);
      if (typeof f === 'string') { if (this.bad !== f) { this.bad = f; if (this.state !== 'live') this.set('silent', f); } return; }
      this.bad = ''; this.last = performance.now(); this.frames++;
      if (this.state !== 'live') this.set('live', 'Receiving frames');
      this.onFrame(f);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      const detail = `No answer from ${this.url}. Trying again every 2 seconds.${location.protocol === 'https:' ? ' If the browser asked to reach devices on this computer, choose Allow.' : ''}`;
      this.set('retrying', detail);
      this.retry = window.setTimeout(() => this.open('retrying', detail), 2000);
    };
  }

  /** Tell the laptop reader which part of the movement test is running, so it can keep a recording of it. */
  mark(part: string): void { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(`part:${part}`); }
  close(): void {
    clearTimeout(this.retry); const ws = this.ws; this.ws = null; ws?.close(); this.bad = ''; this.set('off', '');
  }
  private set(s: BridgeState, d: string): void { this.state = s; this.detail = d; this.onChange(); }
}
