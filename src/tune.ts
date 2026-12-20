/**
 * Measures whether walking can be told from staying still in the user's own room. The test goes still, walk, still, walk.
 * A rule is learned from the first two parts and then judged on the last two, which it has not seen, so the score shown
 * to the user is an honest one. The rule is only kept if it does well enough.
 */
/** Movement shows when swing * a + crowd * b passes `on`, and clears below `off`. `caught` and `wrong` are shares from the check. */
export interface Tuned { a: number; b: number; on: number; off: number; caught: number; wrong: number }
interface Sample { swing: number; crowd: number }
export type TuneStep = { part: 'still' | 'walk'; round: 1 | 2; left: number; fresh: boolean } | { done: Tuned; kept: boolean };
export const PART_S = 30;
const SKIP = 8, LEAD = 10, GOOD_CAUGHT = 0.6, GOOD_WRONG = 0.2;

const mean = (v: number[]): number => v.reduce((a, b) => a + b, 0) / (v.length || 1);
const spread = (v: number[]): number => { const m = mean(v); return Math.sqrt(mean(v.map(x => (x - m) ** 2))); };
const share = (v: number[], over: number): number => v.filter(x => x > over).length / (v.length || 1);

/** Best threshold between two sets: middle of the widest stretch that separates them equally well. */
function cut(calm: number[], busy: number[]): { on: number; gain: number } {
  const all = [...new Set([...calm, ...busy])].sort((a, b) => a - b); let best = { on: Infinity, gain: -1, wide: 0 };
  for (let i = 0; i + 1 < all.length; i++) {
    const on = (all[i]! + all[i + 1]!) / 2, gain = share(busy, on) - share(calm, on), wide = all[i + 1]! - all[i]!;
    if (gain > best.gain + 1e-9 || (gain > best.gain - 1e-9 && wide > best.wide)) best = { on, gain, wide };
  }
  return best;
}
function learn(calm: Sample[], busy: Sample[]): Omit<Tuned, 'caught' | 'wrong'> {
  const scale = (k: keyof Sample, least: number): number => 1 / Math.max(least, spread(calm.map(s => s[k])));
  const ways: [number, number][] = [[1, 0], [0, 1], [scale('swing', 0.5), scale('crowd', 0.2)]]; let best = { a: 1, b: 0, on: Infinity, off: Infinity }, gain = -1;
  for (const [a, b] of ways) {
    const v = (s: Sample): number => s.swing * a + s.crowd * b, c = cut(calm.map(v), busy.map(v));
    if (c.gain > gain + 0.03) { gain = c.gain; best = { a, b, on: c.on, off: c.on - 0.2 * Math.max(0, c.on - mean(calm.map(v))) }; }
  }
  return best;
}

export class Tuner {
  private parts: Sample[][] = [[], [], [], []]; private at = -1; private next = 0;
  constructor(private start: number) {}
  push(now: number, swing: number, crowd: number | null): TuneStep {
    const t = now - this.start, i = t < LEAD + PART_S ? 0 : Math.floor((t - LEAD) / PART_S), fresh = i !== this.at; this.at = i;      // the first part is longer, to learn what is usual
    if (i < 4) {
      const end = LEAD + (i + 1) * PART_S, from = i ? LEAD + i * PART_S : LEAD;
      if (t > from + SKIP && now >= this.next) { this.next = now + 1; this.parts[i]!.push({ swing, crowd: crowd ?? 1 }); }        // skip what the window still remembers of the part before
      return { part: i % 2 ? 'walk' : 'still', round: i < 2 ? 1 : 2, left: Math.max(1, Math.ceil(end - t)), fresh };
    }
    const [c1, b1, c2, b2] = this.parts as [Sample[], Sample[], Sample[], Sample[]], rule = learn(c1, b1), hit = (s: Sample): number => s.swing * rule.a + s.crowd * rule.b;
    const caught = share(b2.map(hit), rule.on), wrong = share(c2.map(hit), rule.on), kept = caught >= GOOD_CAUGHT && wrong <= GOOD_WRONG;
    return { done: { ...(kept ? learn([...c1, ...c2], [...b1, ...b2]) : rule), caught, wrong }, kept };
  }
}
