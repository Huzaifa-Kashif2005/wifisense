/**
 * Furniture for a house built from scans, so each room can be told apart at a glance. It follows the room's name
 * (a bed for a bedroom, a counter for a kitchen) and stands against a wall without a door, an outer one where it can. It is not measured.
 */
import { Plan, Pt, dist, lerp } from './plan';
import type { Box, Kind } from './builder';

export type Tone = 'soft' | 'cushion' | 'wood' | 'pale' | 'linen' | 'cabinet' | 'dark';
/** A block: plan position and size, then how high it starts and how tall it is. `line` marks the ones drawn on the flat plan. */
export interface Block { x: number; y: number; w: number; d: number; from: number; tall: number; tone: Tone; r: number; line: boolean }
/** Along the wall, away from the wall, width, depth, underside, height. */
type Piece = [number, number, number, number, number, number, Tone, number?, boolean?];
interface Set { wide: number; deep: number; pieces: Piece[] }

const bed: Piece[] = [
  [0, 0, 1.6, 0.07, 0.06, 0.94, 'wood', 0.02], [0, 0.07, 1.6, 1.95, 0.08, 0.2, 'wood', 0.03, true], [0.03, 0.1, 1.54, 1.9, 0.26, 0.2, 'pale', 0.07], [0, 0.85, 1.6, 1.18, 0.34, 0.16, 'cushion', 0.07, true],
  [0.1, 0.14, 0.64, 0.42, 0.44, 0.13, 'linen', 0.06, true], [0.86, 0.14, 0.64, 0.42, 0.44, 0.13, 'linen', 0.06, true], [1.72, 0.02, 0.42, 0.42, 0, 0.46, 'wood', 0.02, true],
];
const sofa: Piece[] = [
  [0, 0, 2.2, 0.95, 0.06, 0.2, 'soft', 0.035, true], [0, 0, 2.2, 0.25, 0.06, 0.72, 'soft', 0.09, true], [0, 0, 0.2, 0.95, 0.06, 0.5, 'soft', 0.07], [2, 0, 0.2, 0.95, 0.06, 0.5, 'soft', 0.07],
  [0.22, 0.24, 0.87, 0.68, 0.24, 0.18, 'cushion', 0.07, true], [1.11, 0.24, 0.87, 0.68, 0.24, 0.18, 'cushion', 0.07, true],
];
const SETS: Partial<Record<Kind, Set[]>> = {                                     // roomiest first; the first one that fits is used
  bed: [{ wide: 2.14, deep: 2.05, pieces: bed }, { wide: 1.6, deep: 2.05, pieces: bed.slice(0, -1) }],
  living: [{ wide: 2.2, deep: 1.95, pieces: [...sofa, [0.5, 1.35, 1.2, 0.6, 0.3, 0.08, 'wood', 0.02, true]] }, { wide: 2.2, deep: 0.95, pieces: sofa }],
  kitchen: [{ wide: 2.8, deep: 0.7, pieces: [[0, 0, 2.1, 0.6, 0, 0.86, 'cabinet', 0.02, true], [0, 0, 2.12, 0.64, 0.86, 0.05, 'pale', 0.015], [0.25, 0.1, 0.55, 0.36, 0.9, 0.02, 'dark', 0.008, true], [1.2, 0.08, 0.6, 0.46, 0.905, 0.015, 'dark', 0.006, true], [2.14, 0, 0.66, 0.68, 0, 1.16, 'pale', 0.04, true]] }],
  bath: [
    { wide: 2.4, deep: 0.75, pieces: [[0, 0, 1.6, 0.74, 0, 0.5, 'pale', 0.06, true], [0.1, 0.1, 1.4, 0.54, 0.49, 0.02, 'dark', 0.008, true], [1.85, 0, 0.5, 0.18, 0, 0.78, 'pale', 0.04, true], [1.92, 0.2, 0.36, 0.44, 0, 0.42, 'pale', 0.1, true]] },
    { wide: 1.6, deep: 0.75, pieces: [[0, 0, 1.6, 0.74, 0, 0.5, 'pale', 0.06, true], [0.1, 0.1, 1.4, 0.54, 0.49, 0.02, 'dark', 0.008, true]] },
  ],
  office: [{ wide: 1.5, deep: 1.3, pieces: [[0, 0, 1.5, 0.68, 0.7, 0.05, 'wood', 0.02, true], [0.04, 0.06, 0.05, 0.56, 0, 0.7, 'dark', 0.01], [1.41, 0.06, 0.05, 0.56, 0, 0.7, 'dark', 0.01], [0.45, 0.12, 0.6, 0.05, 0.8, 0.36, 'dark', 0.015, true], [0.52, 0.8, 0.46, 0.44, 0.4, 0.07, 'soft', 0.03, true], [0.52, 1.2, 0.46, 0.06, 0.44, 0.5, 'soft', 0.02]] }],
  dining: [{ wide: 2, deep: 1.7, pieces: [[0.2, 0.45, 1.6, 0.85, 0.69, 0.05, 'wood', 0.02, true], [0.9, 0.72, 0.2, 0.3, 0, 0.69, 'wood', 0.02], ...[0.4, 1.15].flatMap((u): Piece[] => [[u, 0.12, 0.42, 0.4, 0.41, 0.05, 'soft', 0.02, true], [u, 1.24, 0.42, 0.4, 0.41, 0.05, 'soft', 0.02, true]])] }],
};

/** Every room's furniture. Outer walls are tried first, longest free stretch first, keeping doorways clear. */
export function outfit(plan: Plan): Block[] {
  const doors: Pt[] = plan.doors.flatMap(d => { const w = plan.walls.find(x => x.id === d.wall); return w ? [lerp(w.a, w.b, d.t)] : []; }), out: Block[] = [];
  const all = plan.outfit ?? [], x0 = Math.min(...all.map(r => r.x)), y0 = Math.min(...all.map(r => r.y)), x1 = Math.max(...all.map(r => r.x + r.w)), y1 = Math.max(...all.map(r => r.y + r.h));
  for (const r of all) {
    const outer = [r.y - y0, x1 - r.x - r.w, y1 - r.y - r.h, r.x - x0].map(d => d < 0.01);
    const sides = [0, 1, 2, 3].map(side => freeRun(r, side, doors)).sort((a, b) => Number(outer[b.side]) - Number(outer[a.side]) || b.len - a.len);
    for (const set of SETS[r.kind] ?? []) {
      const at = sides.find(s => s.len >= set.wide && (s.side % 2 ? r.w : r.h) >= set.deep + 0.75); if (!at) continue;
      const slack = at.len - set.wide, shift = at.from + (at.atCorner ? Math.min(slack, 0.1) : slack / 2);
      for (const [u, v, w, d, from, tall, tone, round, line] of set.pieces) {
        const a = u + shift, e = v + 0.12, b = at.side === 0 ? { x: r.x + a, y: r.y + e, w, d } : at.side === 2 ? { x: r.x + a, y: r.y + r.h - e - d, w, d } : at.side === 1 ? { x: r.x + r.w - e - d, y: r.y + a, w: d, d: w } : { x: r.x + e, y: r.y + a, w: d, d: w };
        out.push({ ...b, from, tall, tone, r: round ?? 0.03, line: line ?? false });
      }
      break;
    }
  }
  return out;
}
/** Longest stretch of one side (0 top, 1 right, 2 bottom, 3 left) that no door opens onto. */
function freeRun(r: Box, side: number, doors: Pt[]): { side: number; from: number; len: number; atCorner: boolean } {
  const flat = side % 2 === 0, full = flat ? r.w : r.h, c = side === 0 ? r.y : side === 1 ? r.x + r.w : side === 2 ? r.y + r.h : r.x;
  const stops = doors.filter(d => Math.abs((flat ? d.y : d.x) - c) < 0.05).map(d => (flat ? d.x - r.x : d.y - r.y)).filter(t => t > -0.1 && t < full + 0.1).sort((a, b) => a - b);
  let best = { side, from: 0.12, len: 0, atCorner: true }, from = 0.12;
  for (const s of [...stops, Infinity]) { const to = s === Infinity ? full - 0.12 : s - 0.6; if (to - from > best.len) best = { side, from, len: to - from, atCorner: stops.length > 0 }; from = s + 0.6; }
  // a door on a neighbouring wall close to this corner would open into the furniture
  for (const d of doors) for (const end of [0, 1]) {
    const corner = flat ? { x: r.x + end * r.w, y: c } : { x: c, y: r.y + end * r.h };
    if (Math.abs((flat ? d.x : d.y) - (flat ? corner.x : corner.y)) < 0.05 && dist(d, corner) < 1.2) { if (end) best = { ...best, len: Math.min(best.len, full - 0.95 - best.from) }; else { const cut = Math.max(0, 0.95 - best.from); best = { ...best, from: best.from + cut, len: best.len - cut }; } }
  }
  return best;
}
