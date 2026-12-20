/** Floorplan model: walls, doors, radios, and the rooms those walls enclose. Units are metres. */
export interface Pt { x: number; y: number }
export interface Wall { id: number; a: Pt; b: Pt; ext: boolean }
/** A door lives on a wall: t is its centre along the wall (0..1), w its width. */
export interface Door { id: number; wall: number; t: number; w: number }
export interface Sensor extends Pt { id: number }
export interface Label extends Pt { name: string }
export interface Plan { walls: Wall[]; doors: Door[]; tx: Pt; rx: Sensor[]; labels: Label[]; furnished: boolean; outfit?: ({ kind: import('./builder').Kind } & import('./builder').Box)[] }
export interface Room { name: string; at: Pt; area: number; mask: HTMLCanvasElement }
export interface Crossing { t: number; db: number }

export const CELL = 0.1, GW = 160, GH = 120, ORIGIN = -2.05;
export const BOUNDS = { x0: -1.8, y0: -1.8, x1: 13.8, y1: 9.8 };
export const MAX_RX = 6;
/** Grab radius around a wall corner, in metres. */
export const CORNER_REACH = 0.22;

const LOSS_EXTERIOR = 7, LOSS_INTERIOR = 4, LOSS_DOOR = 1.5;

export const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);
export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** Position (0..1) of the point on segment ab nearest to p, and the distance to it. */
export function project(p: Pt, a: Pt, b: Pt): { t: number; d: number } {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1e-9;
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1);
  return { t, d: Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y) };
}

export function defaultPlan(): Plan {
  const w = (id: number, x1: number, y1: number, x2: number, y2: number, ext = false): Wall =>
    ({ id, a: { x: x1, y: y1 }, b: { x: x2, y: y2 }, ext });
  return {
    walls: [
      w(1, 0, 0, 12, 0, true), w(2, 12, 0, 12, 4.9, true), w(3, 9.9, 4.9, 12, 4.9, true),
      w(4, 9.9, 4.9, 9.9, 8, true), w(5, 0, 8, 9.9, 8, true), w(6, 0, 8, 0, 0, true),
      w(7, 5.6, 0, 5.6, 8), w(8, 6.9, 0, 6.9, 8), w(9, 0, 3.1, 5.6, 3.1), w(10, 6.9, 4.9, 9.9, 4.9),
    ],
    doors: [
      { id: 11, wall: 7, t: 1.7 / 8, w: 0.9 }, { id: 12, wall: 7, t: 4.5 / 8, w: 1.1 },
      { id: 13, wall: 8, t: 3.9 / 8, w: 0.9 }, { id: 14, wall: 8, t: 6.3 / 8, w: 0.8 },
      { id: 15, wall: 9, t: 4.4 / 5.6, w: 1.0 }, { id: 16, wall: 5, t: 6.25 / 9.9, w: 1.0 },
      { id: 17, wall: 3, t: 0.55, w: 1.0 },
    ],
    tx: { x: 5.1, y: 3.6 },
    rx: [{ id: 1, x: 11.5, y: 0.5 }, { id: 2, x: 0.5, y: 7.5 }, { id: 3, x: 9.5, y: 7.5 }, { id: 4, x: 0.5, y: 1.1 }],
    labels: [
      { name: 'Living Room', x: 3.5, y: 6.9 }, { name: 'Kitchen', x: 1.5, y: 2.2 }, { name: 'Hallway', x: 6.25, y: 2.6 },
      { name: 'Bedroom', x: 8.5, y: 2.2 }, { name: 'Bathroom', x: 8.4, y: 6.0 },
    ],
    furnished: true,
  };
}

const cellOf = (v: number): number => Math.floor((v - ORIGIN) / CELL);

/** Geometry derived from a plan. Rebuilt after every edit, then queried each frame. */
export class House {
  rooms: Room[] = [];
  /** Goes up on every edit, so drawing code knows when to refresh. */
  version = 0;
  /** Room index per grid cell; -1 is a wall or outside. */
  private grid = new Int16Array(GW * GH).fill(-1);
  private segs: { x1: number; y1: number; x2: number; y2: number; db: number; gaps: [number, number][] }[] = [];

  constructor(public plan: Plan) { this.rebuild(); }

  rebuild(): void {
    this.version++;
    this.segs = this.plan.walls.map(w => ({
      x1: w.a.x, y1: w.a.y, x2: w.b.x, y2: w.b.y, db: w.ext ? LOSS_EXTERIOR : LOSS_INTERIOR, gaps: this.gaps(w),
    }));
    this.findRooms();
  }

  /** Door openings along a wall as sorted [from, to] pairs in 0..1. */
  gaps(w: Wall): [number, number][] {
    const len = dist(w.a, w.b) || 1;
    return this.plan.doors.filter(d => d.wall === w.id)
      .map((d): [number, number] => [clamp(d.t - d.w / 2 / len, 0, 1), clamp(d.t + d.w / 2 / len, 0, 1)])
      .sort((p, q) => p[0] - q[0]);
  }

  /** Every wall the straight path p→q passes through, with its loss in dB. */
  crossings(p: Pt, q: Pt): Crossing[] {
    const out: Crossing[] = [];
    this.eachCrossing(p.x, p.y, q.x, q.y, (t, db) => out.push({ t, db }));
    return out.sort((a, b) => a.t - b.t);
  }

  lossDb(px: number, py: number, qx: number, qy: number): number {
    let sum = 0;
    this.eachCrossing(px, py, qx, qy, (_t, db) => { sum += db; });
    return sum;
  }

  private eachCrossing(px: number, py: number, qx: number, qy: number, hit: (t: number, db: number) => void): void {
    const rx = qx - px, ry = qy - py;
    for (const s of this.segs) {
      const sx = s.x2 - s.x1, sy = s.y2 - s.y1, den = rx * sy - ry * sx;
      if (Math.abs(den) < 1e-9) continue;
      const ox = s.x1 - px, oy = s.y1 - py;
      const t = (ox * sy - oy * sx) / den;
      if (t <= 0 || t >= 1) continue;
      const u = (ox * ry - oy * rx) / den;
      if (u < 0 || u > 1) continue;
      hit(t, s.gaps.some(g => u > g[0] && u < g[1]) ? LOSS_DOOR : s.db);
    }
  }

  /** Index of the room at a point, or -1 when it is on a wall or outside. */
  roomAt(p: Pt): number {
    const cx = cellOf(p.x), cy = cellOf(p.y);
    return cx < 0 || cy < 0 || cx >= GW || cy >= GH ? -1 : this.grid[cy * GW + cx] ?? -1;
  }

  /** True when a point sits on a wall line, so callers can keep the last known room in doorways. */
  onWall(p: Pt): boolean {
    return this.plan.walls.some(w => project(p, w.a, w.b).d < 0.16);
  }

  /** Rasterise walls (doors count as closed), flood-fill, and keep each enclosed region as a room. */
  private findRooms(): void {
    const WALL = -1, FREE = -2, g = this.grid.fill(FREE);
    for (const w of this.plan.walls) {
      const n = Math.ceil(dist(w.a, w.b) / (CELL / 3)) + 1;
      for (let i = 0; i <= n; i++) {
        const p = lerp(w.a, w.b, i / n), x = cellOf(p.x), y = cellOf(p.y);
        if (x >= 0 && y >= 0 && x < GW && y < GH) g[y * GW + x] = WALL;
      }
    }
    const flood = (start: number, mark: number): number[] => {
      const cells = [start]; g[start] = mark;
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i]!, x = c % GW;
        for (const n of [x > 0 ? c - 1 : -1, x < GW - 1 ? c + 1 : -1, c - GW, c + GW])
          if (n >= 0 && n < GW * GH && g[n] === FREE) { g[n] = mark; cells.push(n); }
      }
      return cells;
    };
    if (g[0] === FREE) flood(0, WALL);
    this.rooms = [];
    let unnamed = 0;
    for (let c = 0; c < GW * GH; c++) {
      if (g[c] !== FREE) continue;
      const idx = this.rooms.length, cells = flood(c, idx), area = cells.length * CELL * CELL;
      if (area < 0.8) { for (const k of cells) g[k] = WALL; continue; }
      const labels = this.plan.labels.filter(l => this.roomAt(l) === idx);
      const mid = { x: 0, y: 0 };
      for (const k of cells) { mid.x += k % GW; mid.y += Math.floor(k / GW); }
      mid.x = (mid.x / cells.length + 0.5) * CELL + ORIGIN; mid.y = (mid.y / cells.length + 0.5) * CELL + ORIGIN;
      const inside = this.roomAt(mid) === idx ? mid
        : { x: (cells[cells.length >> 1]! % GW + 0.5) * CELL + ORIGIN, y: (Math.floor(cells[cells.length >> 1]! / GW) + 0.5) * CELL + ORIGIN };
      this.rooms.push({
        name: labels[0]?.name ?? `Room ${String.fromCharCode(65 + unnamed++)}`,
        at: labels[0] ?? inside, area, mask: maskOf(cells),
      });
    }
  }
}

/** White one-pixel-per-cell mask grown by a cell so a room's glow reaches its walls. */
function maskOf(cells: number[]): HTMLCanvasElement {
  const c = document.createElement('canvas'); c.width = GW; c.height = GH;
  const ctx = c.getContext('2d')!; ctx.fillStyle = '#E0A150';
  for (const k of cells) ctx.fillRect(k % GW - 0.5, Math.floor(k / GW) - 0.5, 2, 2);
  return c;
}

/** Corners and wall ends that touch a wall, so moving it keeps the structure joined. */
export function touching(plan: Plan, wall: Wall): Pt[] {
  return plan.walls.flatMap(w => [w.a, w.b]).filter(p => project(p, wall.a, wall.b).d < 0.06);
}
