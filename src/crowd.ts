/**
 * Movement from every nearby network, not only the router. A person in the room disturbs many signals a little, while a
 * chance jump usually hits one. Each network is compared with its own recent past, in units of its own usual wobble.
 */
const NOW = 8, PAST = 120, LEAST = 4;
const middle = (v: number[]): number => { v.sort((a, b) => a - b); const n = v.length; return n % 2 ? v[n >> 1]! : (v[n / 2 - 1]! + v[n / 2]!) / 2; };

export class Crowd {
  private heard = new Map<string, { t: number; v: number }[]>();
  clear(): void { this.heard.clear(); }
  hear(now: number, nets: Record<string, number>): void {
    for (const id in nets) { const h = this.heard.get(id); if (h) h.push({ t: now, v: nets[id]! }); else this.heard.set(id, [{ t: now, v: nets[id]! }]); }
    for (const [id, h] of this.heard) { while (h[0] && h[0].t < now - PAST) h.shift(); if (!h.length) this.heard.delete(id); }
  }
  /** About 1 when everything is as usual, more when many networks are off. Null until enough has been heard. */
  score(now: number): number | null {
    let sum = 0, n = 0;
    for (const h of this.heard.values()) {
      const past = h.filter(p => p.t < now - NOW).map(p => p.v); if (past.length < LEAST) continue;
      const mid = middle(past), usual = Math.max(1, 1.48 * middle(past.map(v => Math.abs(v - mid)))); if (mid < -82) continue;
      for (const p of h) if (p.t >= now - NOW) { sum += Math.min(4, Math.abs(p.v - mid) / usual); n++; }
    }
    return n >= 3 ? sum / n : null;
  }
}
