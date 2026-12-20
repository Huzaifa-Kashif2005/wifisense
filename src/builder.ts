/**
 * Builds a house out of scanned rooms. Wi-Fi gives two things per room: how strong the router is there, and how
 * different its mix of networks is from every other room's. The builder cuts one rectangle into rooms again and again
 * and keeps the cut where rooms that sound alike touch and rooms with a strong signal sit near the router.
 * Sizes come from the kind of room in its name. Wall positions are an estimate, because signal strength cannot measure them.
 */
import { Door, Plan, Pt, Wall, clamp, dist } from './plan';

export interface Part { name: string; dbm: number }
export interface Box { x: number; y: number; w: number; h: number }
/** A house is cut in two, and each half again, until every piece is a room. Leaves are room names. */
export type Cut = string | { across: boolean; a: Cut; b: Cut };
interface Laid { boxes: Map<string, Box>; cuts: { wall: Pt; end: Pt }[]; outer: Box }

export type Kind = 'living' | 'kitchen' | 'bed' | 'bath' | 'hall' | 'dining' | 'office' | 'other';
const WORDS: [Kind, RegExp][] = [
  ['bath', /bath|toilet|\bwc\b|shower|wash/i], ['bed', /bed|guest|kid|master|nursery/i], ['kitchen', /kitchen|pantry/i], ['hall', /hall|corridor|entr|lobby|passage|stair/i],
  ['dining', /dining/i], ['living', /living|lounge|drawing|family|\btv\b|sitting/i], ['office', /office|study|work|computer/i],
];
export const kindOf = (name: string): Kind => WORDS.find(([, w]) => w.test(name))?.[0] ?? 'other';
/** Usual floor area in square metres. */
const AREA: Record<Kind, number> = { living: 22, kitchen: 12, bed: 14, bath: 6.5, hall: 8, dining: 12, office: 10, other: 12 };
const MAX = { w: 11.8, h: 7.8 }, MID: Pt = { x: 6, y: 4 }, SHAPE = 1.4;

const centre = (b: Box): Pt => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const leaves = (c: Cut): string[] => typeof c === 'string' ? [c] : [...leaves(c.a), ...leaves(c.b)];
const area = (c: Cut): number => leaves(c).reduce((s, n) => s + AREA[kindOf(n)], 0);

function lay(tree: Cut): Laid {
  const total = area(tree); let w = Math.sqrt(total * SHAPE), h = total / w;
  const k = Math.min(1, MAX.w / w, MAX.h / h); w *= k; h *= k;
  const outer = { x: MID.x - w / 2, y: MID.y - h / 2, w, h }, boxes: Laid['boxes'] = new Map(), cuts: Laid['cuts'] = [];
  const place = (c: Cut, b: Box): void => {
    if (typeof c === 'string') { boxes.set(c, b); return; }
    const s = area(c.a) / (area(c.a) + area(c.b));
    if (c.across) { const y = b.y + b.h * s; cuts.push({ wall: { x: b.x, y }, end: { x: b.x + b.w, y } }); place(c.a, { ...b, h: b.h * s }); place(c.b, { ...b, y, h: b.h * (1 - s) }); }
    else { const x = b.x + b.w * s; cuts.push({ wall: { x, y: b.y }, end: { x, y: b.y + b.h } }); place(c.a, { ...b, w: b.w * s }); place(c.b, { ...b, x, w: b.w * (1 - s) }); }
  };
  place(tree, outer);
  return { boxes, cuts, outer };
}
/** The stretch of wall two rooms share, or null. */
function shared(p: Box, q: Box): { a: Pt; b: Pt; len: number } | null {
  const E = 0.01, x0 = Math.max(p.x, q.x), x1 = Math.min(p.x + p.w, q.x + q.w), y0 = Math.max(p.y, q.y), y1 = Math.min(p.y + p.h, q.y + q.h);
  if (Math.abs(x1 - x0) < E && y1 - y0 > E) return { a: { x: x0, y: y0 }, b: { x: x0, y: y1 }, len: y1 - y0 };
  if (Math.abs(y1 - y0) < E && x1 - x0 > E) return { a: { x: x0, y: y0 }, b: { x: x1, y: y0 }, len: x1 - x0 };
  return null;
}
/** Indoor path loss: -40 dBm at 1 m, 30 dB per tenfold distance. */
const fromRouter = (dbm: number): number => clamp(10 ** ((-40 - dbm) / 30), 0.8, 9);
/** Misfit between two sets of distances when only their proportions matter, 0 when they agree. */
function misfit(have: number[], want: number[]): number {
  let hw = 0, ww = 0, hh = 0; have.forEach((h, i) => { hw += h * want[i]!; ww += want[i]! ** 2; hh += h * h; });
  return hh ? 1 - hw * hw / (ww * hh || 1) : 0;
}
function judge(tree: Cut, parts: Part[], apart: number[][], near: number): number {
  const { boxes } = lay(tree), box = parts.map(p => boxes.get(p.name)!), mid = box.map(centre), have: number[] = [], want: number[] = [];
  for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) { have.push(dist(mid[i]!, mid[j]!)); want.push(Math.max(1, apart[i]![j]!)); }
  let cost = misfit(have, want) * 8, hall = 0;
  const others = parts.map((_, i) => i).filter(i => i !== near);
  if (others.length > 1) cost += misfit(others.map(i => dist(mid[i]!, mid[near]!)), others.map(i => fromRouter(parts[i]!.dbm))) * 5;
  parts.forEach((p, i) => {
    const b = box[i]!, long = Math.max(b.w / b.h, b.h / b.w), isHall = kindOf(p.name) === 'hall'; cost += 0.35 * Math.max(0, long - (isHall ? 4 : 1.6)) ** 2;
    if (isHall) box.forEach((q, j) => { if (j !== i && (shared(b, q)?.len ?? 0) > 0.9) hall++; });
  });
  return cost - hall * 0.06;
}

/** Same rooms in, same house out. */
function dice(seed: number): () => number { let s = seed; return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function grow(names: string[], rnd: () => number): Cut {
  if (names.length === 1) return names[0]!;
  const k = 1 + Math.floor(rnd() * (names.length - 1)); return { across: rnd() < 0.5, a: grow(names.slice(0, k), rnd), b: grow(names.slice(k), rnd) };
}
const swapped = (c: Cut, p: string, q: string): Cut => typeof c === 'string' ? (c === p ? q : c === q ? p : c) : { across: c.across, a: swapped(c.a, p, q), b: swapped(c.b, p, q) };
function nudge(c: Cut, at: number, act: (n: Exclude<Cut, string>) => Cut): Cut {           // change the at-th cut
  let i = 0; const go = (n: Cut): Cut => { if (typeof n === 'string') return n; if (i++ === at) return act(n); return { across: n.across, a: go(n.a), b: go(n.b) }; };
  return go(c);
}
const drop = (c: Cut, keep: Set<string>): Cut | null => {
  if (typeof c === 'string') return keep.has(c) ? c : null;
  const a = drop(c.a, keep), b = drop(c.b, keep); return a && b ? { across: c.across, a, b } : a ?? b;
};
const renamed = (c: Cut, from: string, to: string): Cut => typeof c === 'string' ? (c === from ? to : c) : { across: c.across, a: renamed(c.a, from, to), b: renamed(c.b, from, to) };

function search(parts: Part[], apart: number[][], near: number): Cut {
  const rnd = dice(7), names = parts.map(p => p.name), n = names.length; let best: Cut = names[0]!, low = Infinity;
  for (let run = 0; run < (n < 3 ? 4 : n < 6 ? 24 : 12); run++) {
    let tree = grow([...names].sort(() => rnd() - 0.5), rnd), cost = judge(tree, parts, apart, near);
    for (let i = 0; i < 90 * n; i++) {
      const r = rnd(), at = Math.floor(rnd() * (n - 1));
      const next = r < 0.5 ? swapped(tree, names[Math.floor(rnd() * n)]!, names[Math.floor(rnd() * n)]!)
        : nudge(tree, at, c => r < 0.7 ? { ...c, across: !c.across } : r < 0.82 ? { across: c.across, a: c.b, b: c.a } : grow(leaves(c).sort(() => rnd() - 0.5), rnd));
      const v = judge(next, parts, apart, near); if (v < cost + 0.12 * rnd() * (1 - i / (90 * n)) ** 2) { tree = next; cost = v; }
      if (cost < low - 1e-9) { low = cost; best = tree; }
    }
  }
  return best;
}

const KEY = 'wifisense.house.v1';
export class HouseBuilder {
  boxes = new Map<string, Box>();
  router: Pt = { ...MID };
  private tree: Cut | null = null;
  /** True once the user has rearranged rooms. New rooms are then fitted around what is there. */
  private own = false;
  constructor(private store: Storage | null) {
    try { const s = JSON.parse(store?.getItem(KEY) ?? 'null') as { tree: Cut; own: boolean } | null; if (s?.tree) { this.tree = s.tree; this.own = s.own === true; } } catch { /* build afresh */ }
  }
  private save(): void { try { this.store?.setItem(KEY, JSON.stringify({ tree: this.tree, own: this.own })); } catch { /* not saved */ } }
  clear(): void { this.tree = null; this.own = false; this.save(); }
  swap(a: string, b: string): void { if (this.tree) { this.tree = swapped(this.tree, a, b); this.own = true; this.save(); } }
  rename(from: string, to: string): void { if (this.tree) { this.tree = renamed(this.tree, from, to); this.save(); } }

  /** Work out where rooms go. Call after a scan; `fresh` means the scans changed. */
  arrange(parts: Part[], apart: (i: number, j: number) => number, fresh: boolean): void {
    if (!parts.length) { this.tree = null; this.own = false; this.boxes.clear(); this.save(); return; }
    const names = parts.map(p => p.name), m = parts.map((_, i) => parts.map((__, j) => i === j ? 0 : apart(i, j))), near = parts.reduce((b, p, i) => p.dbm > parts[b]!.dbm ? i : b, 0);
    let tree: Cut | null = null; try { tree = this.tree && drop(this.tree, new Set(names)); } catch { /* damaged save */ }
    const has = new Set(tree ? leaves(tree) : []), missing = names.filter(n => !has.has(n));
    if (!tree || (!this.own && (fresh || missing.length))) tree = search(parts, m, near);
    else for (const name of missing) {
      const inTree = new Set([...leaves(tree), name]), idx = parts.map((_, i) => i).filter(i => inTree.has(names[i]!)), some = idx.map(i => parts[i]!), sub = idx.map(i => idx.map(j => m[i]![j]!));
      const close = some.reduce((b, p, i) => p.dbm > some[b]!.dbm ? i : b, 0), old: Cut = tree; let low = Infinity;
      const beside = (c: Cut, put: (n: Cut) => Cut): void => {
        for (const across of [true, false]) for (const first of [true, false]) {
          const t = put(first ? { across, a: name, b: c } : { across, a: c, b: name }), v = judge(t, some, sub, close); if (v < low) { low = v; tree = t; }
        }
        if (typeof c !== 'string') { beside(c.a, n => put({ ...c, a: n })); beside(c.b, n => put({ ...c, b: n })); }
      };
      beside(old, n => n);
    }
    this.tree = tree; this.save();
    const { boxes, outer } = lay(tree!); this.boxes = boxes;
    const home = boxes.get(names[near]!)!, mid = centre(outer), inset = (v: number, lo: number, len: number): number => clamp(v, lo + Math.min(0.6, len / 2), lo + len - Math.min(0.6, len / 2));
    this.router = { x: inset(mid.x, home.x, home.w), y: inset(mid.y, home.y, home.h) };
    if (boxes.size === 1) { this.router = { x: home.x + home.w * 0.9, y: home.y + home.h * 0.16 }; return; }
    const desk = this.spot(names[near]!);                                           // the laptop needs its own place in the router's room
    if (dist(desk, this.router) < 1.1) this.router = { x: inset(desk.x < mid.x ? Infinity : -Infinity, home.x, home.w), y: inset(desk.y <= mid.y ? Infinity : -Infinity, home.y, home.h) };
  }
  /** How close the 3D view can start, 1 for a house that fills the plan. */
  get zoom(): number { if (!this.tree) return 1; const { w, h } = lay(this.tree).outer; return clamp(Math.max(w / 11.4, h / 7.6) + 0.04, 0.58, 1); }
  /** Where the laptop stands in a room. */
  spot(name: string): Pt {
    const b = this.boxes.get(name); if (!b) return { x: this.router.x + 2, y: this.router.y };
    if (this.boxes.size === 1) return { x: b.x + b.w * 0.17, y: b.y + b.h * 0.72 };           // a lone room has furniture in the middle
    const c = centre(b), lean = (v: number, half: number, to: number): number => v + clamp(to - v, -1, 1) * Math.max(0, half - 0.75) * 0.6;   // toward the middle of the house, clear of furniture on the outer walls
    return { x: lean(c.x, b.w / 2, MID.x), y: lean(c.y, b.h / 2, MID.y) };
  }
  roomAt(p: Pt): string | null { for (const [n, b] of this.boxes) if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) return n; return null; }

  plan(laptop: Pt): Plan {
    const out: Plan = { walls: [], doors: [], tx: { ...this.router }, rx: [{ id: 1, ...laptop }], labels: [], furnished: false };
    if (!this.tree) return out;
    const { boxes, cuts, outer: o } = lay(this.tree); let id = 1;
    const wall = (a: Pt, b: Pt, ext: boolean): void => { out.walls.push({ id: id++, a, b, ext }); };
    const p = [{ x: o.x, y: o.y }, { x: o.x + o.w, y: o.y }, { x: o.x + o.w, y: o.y + o.h }, { x: o.x, y: o.y + o.h }];
    p.forEach((a, i) => wall({ ...a }, { ...p[(i + 1) % 4]! }, true)); for (const c of cuts) wall({ ...c.wall }, { ...c.end }, false);
    for (const [name, b] of boxes) { const y = b.y + b.h / 2, off = Math.min(0.75, b.h * 0.24); out.labels.push({ name, x: b.x + b.w / 2, y: this.spot(name).y > y + 0.05 ? y - off * 0.8 : y + off }); }   // on the far side from the laptop
    out.doors = this.doors(out.walls, boxes, o, () => id++);
    out.outfit = [...boxes].map(([name, b]) => ({ kind: kindOf(name), ...b }));
    return out;
  }
  /** One door per room into the rest of the house, through the hall where there is one, and a front door. */
  private doors(walls: Wall[], boxes: Map<string, Box>, o: Box, id: () => number): Door[] {
    const rank: Record<Kind, number> = { hall: 0, living: 1, dining: 2, kitchen: 3, other: 3, office: 4, bed: 5, bath: 7 }, names = [...boxes.keys()], out: Door[] = [];
    const add = (s: { a: Pt; b: Pt; len: number }, at: number, w: number): void => {
      const c = { x: s.a.x + (s.b.x - s.a.x) * at, y: s.a.y + (s.b.y - s.a.y) * at };
      for (const q of walls) {
        const flat = Math.abs(q.a.y - q.b.y) < 0.001, on = flat ? Math.abs(c.y - q.a.y) < 0.01 && c.x > Math.min(q.a.x, q.b.x) && c.x < Math.max(q.a.x, q.b.x) : Math.abs(c.x - q.a.x) < 0.01 && c.y > Math.min(q.a.y, q.b.y) && c.y < Math.max(q.a.y, q.b.y);
        if (on) { out.push({ id: id(), wall: q.id, t: dist(c, q.a) / dist(q.a, q.b), w }); return; }
      }
    };
    const ways: { i: number; j: number; s: { a: Pt; b: Pt; len: number }; cost: number }[] = [];
    names.forEach((n, i) => names.forEach((m, j) => { const s = j > i ? shared(boxes.get(n)!, boxes.get(m)!) : null; if (s && s.len > 0.8) { const r = [rank[kindOf(n)], rank[kindOf(m)]]; ways.push({ i, j, s, cost: Math.min(...r) * 3 + Math.max(...r) }); } }));
    const group = names.map((_, i) => i);
    for (const w of ways.sort((p, q) => p.cost - q.cost)) {
      const a = group[w.i]!, b = group[w.j]!; if (a === b) continue;
      group.forEach((g, i) => { if (g === b) group[i] = a; }); add(w.s, w.s.len > 2.2 ? 0.3 : 0.5, Math.min(0.9, w.s.len - 0.3));
    }
    const front = [...names].sort((p, q) => rank[kindOf(p)] - rank[kindOf(q)]).map(n => boxes.get(n)!).map(b => {
      const E = 0.01, y = Math.abs(b.y + b.h - o.y - o.h) < E ? b.y + b.h : Math.abs(b.y - o.y) < E ? b.y : null, x = Math.abs(b.x - o.x) < E ? b.x : Math.abs(b.x + b.w - o.x - o.w) < E ? b.x + b.w : null;
      return y !== null ? { a: { x: b.x, y }, b: { x: b.x + b.w, y }, len: b.w } : x !== null ? { a: { x, y: b.y }, b: { x, y: b.y + b.h }, len: b.h } : null;
    }).find(s => s && s.len > 1.3);
    if (front) add(front, 0.72, 1);
    return out;
  }
}
