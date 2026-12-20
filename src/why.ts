/** Two drawn traces for the "Why an ESP32" window: the same eight seconds of someone walking past, as each device would see it. */
const W = 240, H = 96, SECONDS = 8;
/** How strongly the person disturbs the signal at time t: they cross the path between seconds 2 and 6. */
const near = (t: number): number => Math.exp(-(((t - 4) / 1.5) ** 2));
const ripple = (t: number, k: number): number => near(t) * (Math.sin(t * 9 + k * 0.5) + 0.5 * Math.sin(t * 15.5 - k * 0.8));
const line = (pts: [number, number][], cls: string): string => `<polyline class="${cls}" points="${pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')}"/>`;

/** A laptop: one number, refreshed at 0, 3 and 6 seconds, so the crossing falls between readings. */
export function laptopTrace(): string {
  const at = [0, 3, 6, SECONDS], level = [50, 46, 49, 49], pts: [number, number][] = [];
  at.forEach((t, i) => { const x = t / SECONDS * W; if (i) pts.push([x, level[i - 1]!]); pts.push([x, level[i]!]); });
  return line(pts, 'trace-dim') + at.slice(0, 3).map((t, i) => `<path class="trace-dot" d="M${Math.max(3, t / SECONDS * W)},${level[i]}h0"/>`).join('');
}
/** An ESP32: many channels, each read many times a second. */
export function espTrace(): string {
  let out = '';
  for (let k = 0; k < 12; k++) { const pts: [number, number][] = []; for (let x = 0; x <= W; x += 2) { const t = x / W * SECONDS; pts.push([x, 14 + k * 6.2 + ripple(t, k) * 5.5 + Math.sin(t * 2 + k) * 0.6]); } out += line(pts, 'trace-gold'); }
  return out;
}
export const TRACE_BOX = `0 0 ${W} ${H}`;
