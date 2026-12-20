/** The CSI ridge plot: one line per subcarrier, newest sample at the right edge. */
import { Channel, HISTORY, SUBCARRIERS, RATE } from './csi';
import { GOLD, CRIMSON, LINE } from './draw';

export type Trace = 'amplitude' | 'phase';
const FONT = "'Archivo Variable', 'Segoe UI', sans-serif";

export class Strip {
  private ctx: CanvasRenderingContext2D;
  /** The waveform is kept as a ring bitmap: each new sample adds one short segment per line, so cost stays flat. */
  private ring = document.createElement('canvas');
  private pen = this.ring.getContext('2d')!;
  private drawn = -1; private key = '';
  private palette = Array.from({ length: SUBCARRIERS }, (_, k) => {
    const u = k / (SUBCARRIERS - 1), mix = (a: number, b: number): number => Math.round(a + (b - a) * u);
    return `rgb(${mix(120, 244)},${mix(86, 196)},${mix(48, 124)})`;
  });
  constructor(private canvas: HTMLCanvasElement) { this.ctx = canvas.getContext('2d')!; }

  /** `frac` is the part of a sample elapsed since the last one, for smooth scrolling. */
  draw(ch: Channel, link: number, trace: Trace, frac: number, mark: number | null): void {
    const { canvas, ctx, ring } = this, dpr = Math.min(1.5, devicePixelRatio || 1), w = canvas.clientWidth, h = canvas.clientHeight;
    const l = ch.links[link]; if (!w || !h) return;
    const W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    if (!l) return;
    const dx = w / (HISTORY - 8), span = dx * HISTORY;
    const key = [W, H, link, trace].join();
    if (key !== this.key) { this.key = key; ring.width = Math.round(span * dpr); ring.height = H; this.drawn = -1; }
    this.extend(ch, trace === 'amplitude' ? l.amp : l.phase, trace === 'amplitude' ? 0.36 : 0.18, h, dx, ring.width / span);

    ctx.strokeStyle = LINE; ctx.lineWidth = 1; ctx.beginPath();
    for (let sec = 1; sec < HISTORY / RATE; sec++) { const x = Math.round(w - sec * RATE * dx) + 0.5; ctx.moveTo(x, 0); ctx.lineTo(x, h - 20); }
    ctx.stroke();
    ctx.fillStyle = '#9A9AA4'; ctx.font = `500 12px ${FONT}`; ctx.textBaseline = 'bottom'; ctx.textAlign = 'center';
    for (let sec = 1; sec < HISTORY / RATE; sec++) ctx.fillText(`${sec} s ago`, w - sec * RATE * dx, h - 2);
    ctx.textAlign = 'right'; ctx.fillText('now', w - 4, h - 2);

    // Two copies of the ring, placed so the newest sample meets the right edge.
    const newest = ch.count - 1, head = (newest % HISTORY) * dx, at = w + dx * (1 - frac) - head;
    ctx.drawImage(ring, at, 0, span, h); ctx.drawImage(ring, at - span, 0, span, h);
    if (mark !== null && mark > ch.count - HISTORY) {
      const x = w + (mark - newest + 1 - frac) * dx;
      ctx.fillStyle = 'rgba(239,68,68,.16)'; ctx.fillRect(x, 0, RATE * dx, h - 20);
      ctx.fillStyle = CRIMSON; ctx.fillRect(x - 1, 0, 2, h - 20);
      ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.font = `620 13px ${FONT}`; ctx.fillText('Impact', x + 7, 3);
    }
    ctx.fillStyle = GOLD; ctx.fillRect(w - 2, h * 0.2 - 6, 2, h * 0.68 - 10);
  }

  /** Plain signal-strength chart, for sources that have one number instead of 48 subcarriers. */
  drawSignal(points: { t: number; dbm: number }[], now: number, seconds: number): void {
    const { canvas, ctx } = this, dpr = Math.min(1.5, devicePixelRatio || 1), w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    const W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    this.key = '';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    ctx.font = `500 12px ${FONT}`; ctx.fillStyle = '#9A9AA4'; ctx.strokeStyle = LINE; ctx.lineWidth = 1;
    const x = (t: number): number => w - (now - t) / seconds * w;
    ctx.textBaseline = 'bottom'; ctx.beginPath();
    for (let s = 10; s < seconds; s += 10) { ctx.moveTo(x(now - s), 0); ctx.lineTo(x(now - s), h - 20); ctx.textAlign = 'center'; ctx.fillText(`${s} s ago`, x(now - s), h - 2); }
    ctx.textAlign = 'right'; ctx.fillText('now', w - 4, h - 2);
    if (!points.length) { ctx.stroke(); return; }
    const all = points.map(p => p.dbm), mid = Math.round((Math.max(...all) + Math.min(...all)) / 2), half = Math.max(5, (Math.max(...all) - Math.min(...all)) / 2 + 2);
    const y = (v: number): number => (h - 20) / 2 - (v - mid) / half * ((h - 20) / 2 - 12);
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (const v of [mid - 4, mid, mid + 4]) { ctx.moveTo(62, y(v)); ctx.lineTo(w, y(v)); ctx.fillText(`${v} dBm`, 8, y(v)); }
    ctx.stroke();
    ctx.save(); ctx.beginPath(); ctx.rect(62, 0, w, h); ctx.clip();
    ctx.strokeStyle = GOLD; ctx.lineWidth = 2.5; ctx.lineJoin = 'round'; ctx.beginPath();
    points.forEach((p, i) => { if (i) ctx.lineTo(x(p.t), y(points[i - 1]!.dbm)); ctx.lineTo(x(p.t), y(p.dbm)); });
    ctx.lineTo(w, y(points[points.length - 1]!.dbm)); ctx.stroke(); ctx.restore();
  }

  /** Draw every sample that arrived since the last call into the ring. */
  private extend(ch: Channel, buf: Float32Array, size: number, h: number, dx: number, sx: number): void {
    const last = ch.count - 1; let from = this.drawn;
    if (from < 0 || from > last || last - from >= HISTORY - 4) from = Math.max(0, last - HISTORY + 4);
    if (from >= last) return;
    const c = this.pen, top = h * 0.2, gap = (h * 0.68 - 22) / (SUBCARRIERS - 1), limit = h * 0.17, gain = h * size, span = HISTORY * dx;
    const y = (i: number, k: number): number => top + k * gap - limit * Math.tanh(buf[(i % HISTORY) * SUBCARRIERS + k]! * gain / limit);
    c.setTransform(sx, 0, 0, this.ring.height / h, 0, 0);
    const x0 = (from % HISTORY) * dx, len = (last - from) * dx, clear = x0 + 1;      // wipe just ahead of the pen
    c.clearRect(clear, 0, len + 4 * dx, h); c.clearRect(clear - span, 0, len + 4 * dx, h);
    c.lineWidth = 1.1; c.lineJoin = 'round';
    for (let k = 0; k < SUBCARRIERS; k++) {
      c.strokeStyle = this.palette[k]!; c.beginPath();
      for (const off of x0 + len > span ? [0, -span] : [0]) {
        c.moveTo(x0 + off, y(from, k));
        for (let i = from + 1; i <= last; i++) c.lineTo(x0 + off + (i - from) * dx, y(i, k));
      }
      c.stroke();
    }
    this.drawn = last;
  }
}
