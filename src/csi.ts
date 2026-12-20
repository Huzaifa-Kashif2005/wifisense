/**
 * Channel model. Each TX–RX link is a sum of paths, evaluated per subcarrier:
 *   H(f) = shadow · Σ static paths + Σ body scatterers · exp(-j2π·Δ/λ(f)) + noise
 * where Δ is the extra length of the bounced path over the direct one. A walking body sweeps Δ
 * through many wavelengths (fast fringes); breathing moves it a few millimetres (slow ripple).
 */
import { House, Pt, clamp, dist, MAX_RX } from './plan';
import type { Body } from './scenario';

export const SUBCARRIERS = 48, HISTORY = 480, RATE = 60;
export const LAMBDA = 0.123;
const C = 299_792_458, F0 = 2.437e9, SPACING = 312_500 * (56 / SUBCARRIERS), TAU = Math.PI * 2;
const RADIO_Z = 1.0, NOISE = 0.011;

/** Deterministic smooth 1-D gradient noise, range roughly -1..1. */
export function perlin(x: number, seed: number): number {
  const i = Math.floor(x), f = x - i;
  const grad = (n: number): number => { const s = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453; return (s - Math.floor(s)) * 2 - 1; };
  const u = f * f * f * (f * (f * 6 - 15) + 10);
  return 2 * (grad(i) * f * (1 - u) + grad(i + 1) * (f - 1) * u);
}
const gauss = (): number => (Math.random() + Math.random() + Math.random() - 1.5) * 1.155;

export interface Link {
  len: number; lossDb: number; rssi: number;
  /** Extra path length of a bounce off the body, in metres. */
  excess: number;
  amp: Float32Array; phase: Float32Array;   // HISTORY × SUBCARRIERS ring buffers
  base: Float32Array;                        // slow high-pass state
  variance: number;
  reS: Float32Array; imS: Float32Array; norm: number;
}

export class Channel {
  links: Link[] = [];
  /** Samples written so far; the newest column is (count - 1) % HISTORY. */
  count = 0;
  private readonly breath = new Breath();

  retune(house: House): void {
    const { tx, rx } = house.plan;
    this.links = rx.slice(0, MAX_RX).map((r, i) => {
      const old = this.links[i], len = Math.max(0.3, dist(tx, r)), lossDb = house.lossDb(tx.x, tx.y, r.x, r.y);
      const reS = new Float32Array(SUBCARRIERS), imS = new Float32Array(SUBCARRIERS);
      let sum = 0;
      for (let k = 0; k < SUBCARRIERS; k++) {
        const f = F0 + (k - SUBCARRIERS / 2) * SPACING;
        let re = 1, im = 0;
        for (let p = 1; p <= 4; p++) {           // furniture and wall echoes, fixed per link
          const extra = 1.3 * p + 2.1 * Math.abs(Math.sin(r.id * 12.9 + p * 4.1)), g = 0.34 / p;
          const a = -TAU * extra * f / C;
          re += g * Math.cos(a); im += g * Math.sin(a);
        }
        reS[k] = re; imS[k] = im; sum += Math.hypot(re, im);
      }
      return {
        len, lossDb, rssi: 18 - 40 - 20 * Math.log10(len) - lossDb, excess: Infinity, variance: old?.variance ?? 0,
        amp: old?.amp ?? new Float32Array(HISTORY * SUBCARRIERS), phase: old?.phase ?? new Float32Array(HISTORY * SUBCARRIERS),
        base: old?.base ?? new Float32Array(SUBCARRIERS), reS, imS, norm: sum / SUBCARRIERS,
      };
    });
  }

  /** Forget detection state. `wave` also blanks the plotted history. */
  clear(wave: boolean): void {
    for (const l of this.links) { if (wave) { l.amp.fill(0); l.phase.fill(0); } l.base.fill(0); l.variance = 0; }
    this.breath.reset();
  }

  /** Simulate one sample on every link. */
  simulate(house: House, body: Body, time: number): void {
    const { tx, rx } = house.plan, col = this.count % HISTORY;
    this.links.forEach((l, i) => {
      const r = rx[i]; if (!r) return;
      const parts = body.present ? scatterers(body, time) : [];
      const lossRel = body.present
        ? house.lossDb(tx.x, tx.y, body.x, body.y) + house.lossDb(body.x, body.y, r.x, r.y) - l.lossDb : 0;
      const wall = 10 ** (-lossRel / 20);
      l.excess = body.present ? dist(tx, body) + dist(body, r) - l.len : Infinity;
      // Standing in the first Fresnel zone blocks part of the direct path.
      const shadow = 1 - (body.present ? 0.45 * Math.exp(-((l.excess / (LAMBDA / 2)) ** 2)) * clamp(body.z, 0.15, 1) : 0);
      const drift = 1 + 0.006 * perlin(time * 0.07, r.id);
      // The chest swells about 5 mm toward every radio, shortening the torso's bounce path.
      const chest = 0.007 * Math.sin(TAU * body.breathHz * time);
      const paths = parts.map((p, n) => {
        const d1 = Math.hypot(p.x - tx.x, p.y - tx.y, p.z - RADIO_Z), d2 = Math.hypot(p.x - r.x, p.y - r.y, p.z - RADIO_Z);
        return { d: d1 + d2 - l.len - (n === 0 ? chest : 0), g: clamp(p.rcs * l.len * wall / (Math.max(d1, 0.6) * Math.max(d2, 0.6)), 0, 0.75) };
      });
      const jolt = body.impulse * 0.55 * clamp(wall, 0.25, 1);
      let energy = 0;
      for (let k = 0; k < SUBCARRIERS; k++) {
        const w = TAU * (F0 + (k - SUBCARRIERS / 2) * SPACING) / C;
        let re = l.reS[k]! * shadow * drift, im = l.imS[k]! * shadow * drift;
        for (const p of paths) { re += p.g * Math.cos(w * p.d); im -= p.g * Math.sin(w * p.d); }
        if (jolt > 0.002) { re += jolt * Math.sin(time * 71 + k * 0.5) * (0.6 + 0.4 * gauss()); im += jolt * Math.cos(time * 53 + k * 0.31); }
        re += NOISE * l.norm * gauss(); im += NOISE * l.norm * gauss();
        const sr = l.reS[k]!, si = l.imS[k]!, mag0 = Math.hypot(sr, si);
        const dev = (Math.hypot(re, im) - mag0) / l.norm;
        l.amp[col * SUBCARRIERS + k] = dev;
        l.phase[col * SUBCARRIERS + k] = Math.atan2(im * sr - re * si, re * sr + im * si);
        energy += highpass(l, k, dev);
      }
      settle(l, energy);
    });
    this.finish();
  }

  /** Store one measured frame from hardware on a single link; other links stay silent. */
  ingest(index: number, dev: ArrayLike<number>, phase: ArrayLike<number> | null): void {
    const col = this.count % HISTORY;
    this.links.forEach((l, i) => {
      let energy = 0;
      for (let k = 0; k < SUBCARRIERS; k++) {
        const v = i === index ? dev[k] ?? 0 : 0;
        l.amp[col * SUBCARRIERS + k] = v;
        l.phase[col * SUBCARRIERS + k] = i === index && phase ? phase[k] ?? 0 : 0;
        energy += highpass(l, k, v);
      }
      settle(l, energy);
    });
    this.finish();
  }

  private finish(): void {
    if (this.count % 6 === 0) this.breath.push(this.links, this.count % HISTORY);
    this.count++;
  }

  get peakVariance(): number { return this.links.reduce((m, l) => Math.max(m, l.variance), 0); }
  /** Link with the strongest disturbance. */
  get busiest(): number { return this.links.reduce((m, l, i) => l.variance > (this.links[m]?.variance ?? 0) ? i : m, 0); }
  breathing(stillFor: number): { bpm: number; quality: number } { return this.breath.estimate(stillFor); }
}

function highpass(l: Link, k: number, v: number): number {
  const b = l.base[k]! + (v - l.base[k]!) * 0.2;   // ~0.08 s time constant: passes gait, rejects breathing
  l.base[k] = b;
  return (v - b) ** 2;
}
function settle(l: Link, energy: number): void { l.variance += (energy / SUBCARRIERS - l.variance) * 0.05; }

interface Scatterer { x: number; y: number; z: number; rcs: number }

/** Torso plus two swinging limbs. */
function scatterers(b: Body, t: number): Scatterer[] {
  const hx = Math.cos(b.heading), hy = Math.sin(b.heading);
  const gait = Math.min(1, b.speed) * 0.3, swing = Math.sin(TAU * 0.95 * t) * gait;
  return [
    { x: b.x, y: b.y, z: b.z, rcs: 0.34 },
    { x: b.x + swing * hx - 0.2 * hy, y: b.y + swing * hy + 0.2 * hx, z: b.z * 0.7, rcs: 0.1 },
    { x: b.x - swing * hx + 0.2 * hy, y: b.y - swing * hy - 0.2 * hx, z: b.z * 0.7, rcs: 0.1 },
  ];
}

/** Periodogram over 0.13–0.5 Hz on four subcarrier groups per link, sampled at 10 Hz. */
class Breath {
  private series: number[][] = [];
  reset(): void { this.series = []; }

  push(links: Link[], col: number): void {
    const groups = 4, per = SUBCARRIERS / groups;
    links.forEach((l, i) => {
      for (let g = 0; g < groups; g++) {
        let s = 0;
        for (let k = 0; k < per; k++) s += l.amp[col * SUBCARRIERS + g * per + k]!;
        const row = this.series[i * groups + g] ??= [];
        row.push(s / per); if (row.length > 160) row.shift();
      }
    });
    this.series.length = links.length * groups;
  }

  estimate(stillFor: number): { bpm: number; quality: number } {
    const n = Math.min(160, Math.floor((stillFor - 0.6) * 10));
    if (n < 40) return { bpm: 0, quality: 0 };
    const freqs = Array.from({ length: 38 }, (_, i) => 0.13 + i * 0.01), power = freqs.map(() => 0);
    let total = 1e-9;
    for (const row of this.series) {
      if (!row || row.length < n) continue;
      const s = row.slice(-n), mean = s.reduce((a, b) => a + b, 0) / n;
      let slope = 0, den = 0;
      s.forEach((v, i) => { const x = i - (n - 1) / 2; slope += x * (v - mean); den += x * x; });
      slope /= den;
      const win = s.map((v, i) => (v - mean - slope * (i - (n - 1) / 2)) * (0.5 - 0.5 * Math.cos(TAU * i / (n - 1))));
      for (const v of win) total += v * v;
      freqs.forEach((f, j) => {
        let re = 0, im = 0;
        win.forEach((v, i) => { re += v * Math.cos(TAU * f * i / 10); im += v * Math.sin(TAU * f * i / 10); });
        power[j]! += (re * re + im * im) * 2 / n;
      });
    }
    const best = power.indexOf(Math.max(...power)), active = this.series.length || 1;
    const snr = total / (active * n) / 6e-6;        // against the averaged noise floor
    return { bpm: freqs[best]! * 60, quality: clamp(power[best]! / total * 1.4, 0, 1) * clamp((snr - 1.6) / 2, 0, 1) };
  }
}

/** Semi-minor axis of the n-th Fresnel ellipse for a link of length d. */
export function fresnelRadii(d: number, n: number): { a: number; b: number } {
  const a = (d + n * LAMBDA / 2) / 2;
  return { a, b: Math.sqrt(Math.max(0, a * a - d * d / 4)) };
}
export const midpoint = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
