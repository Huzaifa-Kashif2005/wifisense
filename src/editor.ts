/** Pointer tools for the floorplan, with undo and browser storage. */
import { Plan, Pt, Wall, House, defaultPlan, dist, lerp, project, touching, clamp, BOUNDS, MAX_RX, CORNER_REACH } from './plan';
import type { Hit } from './draw';

export type Tool = 'move' | 'wall' | 'door' | 'sensor' | 'erase';
const KEY = 'wifisense.plan.v1', DOOR = 0.9, MIN_DOOR_WALL = 1.1;

export interface EditorHooks {
  changed: () => void;
  say: (message: string) => void;
  /** The draggable person, or null when dragging is off. */
  person: () => Pt | null;
  carry: (to: Pt | null) => void;
}

export class Editor {
  tool: Tool = 'move';
  hover: Hit | null = null;
  draft: { a: Pt; b: Pt } | null = null;
  ghostDoor: { wall: Wall; t: number } | null = null;
  private undoStack: string[] = [];
  private before = '';
  private drag: { hit: Hit; move: (p: Pt) => void } | null = null;

  constructor(private house: House, private hooks: EditorHooks) {}

  static load(): Plan {
    try {
      const p = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Plan | null;
      if (p && Array.isArray(p.walls) && Array.isArray(p.doors) && Array.isArray(p.rx) && p.rx.length && p.tx && Array.isArray(p.labels)) return p;
    } catch { /* storage unavailable or unreadable: use the default house */ }
    return defaultPlan();
  }

  get canUndo(): boolean { return this.undoStack.length > 0; }
  get dragging(): boolean { return this.drag !== null || this.draft !== null; }
  private get plan(): Plan { return this.house.plan; }
  private id(): number { const p = this.plan; return Math.max(0, ...p.walls.map(w => w.id), ...p.doors.map(d => d.id), ...p.rx.map(r => r.id)) + 1; }
  private apply(): void { this.house.rebuild(); this.hooks.changed(); }
  private store(): void { try { localStorage.setItem(KEY, JSON.stringify(this.plan)); } catch { /* keep working without storage */ } }
  private begin(): void { this.before = JSON.stringify(this.plan); }
  private commit(): void {
    if (JSON.stringify(this.plan) === this.before) return;
    this.undoStack.push(this.before); if (this.undoStack.length > 60) this.undoStack.shift();
    this.store(); this.apply();
  }
  /** Run an edit as one undo step. */
  private edit(fn: () => void): void { this.begin(); fn(); this.commit(); }

  undo(): void { const s = this.undoStack.pop(); if (!s) return; this.house.plan = JSON.parse(s) as Plan; this.hover = null; this.store(); this.apply(); }
  clear(): void {
    this.edit(() => { Object.assign(this.plan, { walls: [], doors: [], labels: [], furnished: false }); });
    this.hooks.say('Walls cleared. Draw walls around a space to make a room.');
  }
  reset(): void { this.edit(() => { this.house.plan = defaultPlan(); }); this.hooks.say('Default house restored.'); }
  rename(room: number, name: string): void {
    const r = this.house.rooms[room], n = name.trim(); if (!r || !n || n === r.name) return;
    this.edit(() => {
      const l = this.plan.labels.find(x => this.house.roomAt(x) === room);
      if (l) l.name = n; else this.plan.labels.push({ name: n, x: r.at.x, y: r.at.y });
    });
  }

  private nearest(p: Pt, reach: number): { wall: Wall; t: number } | null {
    let best: { wall: Wall; t: number } | null = null, d = reach;
    for (const wall of this.plan.walls) { const q = project(p, wall.a, wall.b); if (q.d < d) { d = q.d; best = { wall, t: q.t }; } }
    return best;
  }

  private pick(p: Pt, reach: number): Hit | null {
    const me = this.hooks.person(), near = (a: Pt, r: number): boolean => dist(a, p) < Math.max(r, reach);
    if (this.tool === 'move' && me && near(me, 0.5)) return { kind: 'person' };
    const rx = this.plan.rx.find(r => near(r, 0.28));
    if (rx) return { kind: 'rx', id: rx.id };
    if (near(this.plan.tx, 0.28)) return { kind: 'tx' };
    if (this.tool === 'move') for (const w of this.plan.walls) for (const c of [w.a, w.b]) if (near(c, CORNER_REACH)) return { kind: 'corner', at: c };
    for (const d of this.plan.doors) {
      const w = this.plan.walls.find(x => x.id === d.wall); if (!w) continue;
      const q = project(p, w.a, w.b);
      if (q.d < Math.max(0.25, reach) && Math.abs(q.t - d.t) * dist(w.a, w.b) < d.w / 2) return { kind: 'door', id: d.id };
    }
    const n = this.nearest(p, Math.max(0.18, reach));
    return n && { kind: 'wall', id: n.wall.id };
  }

  /** Snap to corners, then walls, then a 10 cm grid; lines that are nearly square become square. */
  private snap(p: Pt, from?: Pt, skip: Pt[] = []): Pt {
    for (const w of this.plan.walls) for (const c of [w.a, w.b]) if (!skip.includes(c) && dist(c, p) < 0.28) return { ...c };
    let { x, y } = p;
    if (from) { const dx = Math.abs(x - from.x), dy = Math.abs(y - from.y); if (dy < dx * 0.14) y = from.y; else if (dx < dy * 0.14) x = from.x; }
    const q = { x: clamp(Math.round(x * 10) / 10, BOUNDS.x0, BOUNDS.x1), y: clamp(Math.round(y * 10) / 10, BOUNDS.y0, BOUNDS.y1) };
    const n = skip.length ? null : this.nearest(q, 0.22);
    return n ? lerp(n.wall.a, n.wall.b, n.t) : q;
  }
  /** Keep a door fully inside its wall. */
  private seat(w: Wall, t: number, width: number): number { const m = Math.min(0.5, (width / 2 + 0.1) / (dist(w.a, w.b) || 1)); return clamp(t, m, 1 - m); }

  down(p: Pt, reach: number): void {
    this.begin();
    const hit = this.pick(p, reach);
    if (hit?.kind === 'person') { this.drag = { hit, move: q => this.hooks.carry(q) }; return; }
    if (this.tool === 'wall') { const a = this.snap(p); this.draft = { a, b: a }; return; }
    if (this.tool === 'door') {
      const n = this.nearest(p, 0.6);
      if (!n) { this.hooks.say('Click on a wall to place a door.'); return; }
      if (dist(n.wall.a, n.wall.b) < MIN_DOOR_WALL) { this.hooks.say('That wall is too short for a door.'); return; }
      this.plan.doors.push({ id: this.id(), wall: n.wall.id, t: this.seat(n.wall, n.t, DOOR), w: DOOR }); this.ghostDoor = null; this.commit(); return;
    }
    if (this.tool === 'sensor' && hit?.kind !== 'rx' && hit?.kind !== 'tx') {
      if (this.plan.rx.length >= MAX_RX) { this.hooks.say(`The plan holds up to ${MAX_RX} sensors. Erase one to add another.`); return; }
      this.plan.rx.push({ id: this.id(), x: p.x, y: p.y }); this.commit(); return;
    }
    if (!hit) return;
    if (this.tool === 'erase') this.erase(hit);
    else this.drag = { hit, move: this.mover(hit, p) };
  }

  private erase(hit: Hit): void {
    const pl = this.plan;
    if (hit.kind === 'tx') { this.hooks.say('The router cannot be erased. Use Move to drag it.'); return; }
    if (hit.kind === 'rx') {
      if (pl.rx.length === 1) { this.hooks.say('Keep at least one sensor.'); return; }
      pl.rx = pl.rx.filter(r => r.id !== hit.id);
    }
    if (hit.kind === 'door') pl.doors = pl.doors.filter(d => d.id !== hit.id);
    if (hit.kind === 'wall') { pl.walls = pl.walls.filter(w => w.id !== hit.id); pl.doors = pl.doors.filter(d => d.wall !== hit.id); }
    this.hover = null; this.commit();
  }

  private mover(hit: Hit, start: Pt): (p: Pt) => void {
    const pl = this.plan, put = (o: Pt, p: Pt): void => { o.x = clamp(p.x, BOUNDS.x0, BOUNDS.x1); o.y = clamp(p.y, BOUNDS.y0, BOUNDS.y1); };
    if (hit.kind === 'tx') return p => put(pl.tx, p);
    if (hit.kind === 'rx') { const r = pl.rx.find(x => x.id === hit.id)!; return p => put(r, p); }
    if (hit.kind === 'door') {
      const d = pl.doors.find(x => x.id === hit.id)!;
      return p => { const n = this.nearest(p, 0.7); if (n && dist(n.wall.a, n.wall.b) > d.w + 0.2) { d.wall = n.wall.id; d.t = this.seat(n.wall, n.t, d.w); } };
    }
    if (hit.kind === 'corner') {
      const at = { ...hit.at }, pts = pl.walls.flatMap(w => [w.a, w.b]).filter(c => dist(c, at) < 0.06);
      return p => { const q = this.snap(p, undefined, pts); for (const c of pts) put(c, q); };
    }
    const w = hit.kind === 'wall' ? pl.walls.find(x => x.id === hit.id) : undefined;
    if (!w) return () => undefined;
    const pts = [...new Set([...touching(pl, w), w.a, w.b])], from = pts.map(c => ({ ...c }));
    const flat = Math.abs(w.a.y - w.b.y) < 0.02, upright = Math.abs(w.a.x - w.b.x) < 0.02;
    return p => {                                          // square walls slide sideways so joined walls stay square
      const dx = flat ? 0 : Math.round((p.x - start.x) * 10) / 10, dy = upright ? 0 : Math.round((p.y - start.y) * 10) / 10;
      pts.forEach((c, i) => put(c, { x: from[i]!.x + dx, y: from[i]!.y + dy }));
    };
  }

  move(p: Pt, reach: number): void {
    if (this.drag) {
      this.drag.move(p); this.hover = this.drag.hit;
      if (this.drag.hit.kind !== 'person') this.apply();
      return;
    }
    if (this.draft) { this.draft.b = this.snap(p, this.draft.a); return; }
    this.ghostDoor = null; this.hover = null;
    if (this.tool === 'door') {
      const n = this.nearest(p, 0.6);
      if (n && dist(n.wall.a, n.wall.b) >= MIN_DOOR_WALL) this.ghostDoor = { wall: n.wall, t: this.seat(n.wall, n.t, DOOR) };
    } else if (this.tool !== 'wall') {
      const h = this.pick(p, reach);
      this.hover = this.tool === 'sensor' && h?.kind !== 'rx' && h?.kind !== 'tx' ? null : h;
    }
  }

  up(): void {
    if (this.drag) {
      const person = this.drag.hit.kind === 'person'; this.drag = null;
      if (person) this.hooks.carry(null); else this.commit();
    }
    if (this.draft) {
      const { a, b } = this.draft; this.draft = null;
      if (dist(a, b) >= 0.4) { this.plan.walls.push({ id: this.id(), a: { ...a }, b: { ...b }, ext: false }); this.commit(); }
      else this.hooks.say('Press and drag to draw a wall.');
    }
  }
  leave(): void { if (!this.dragging) { this.hover = null; this.ghostDoor = null; } }
  /** Abandon the gesture in progress and put things back. */
  cancel(): void {
    this.draft = null;
    if (this.drag?.hit.kind === 'person') this.hooks.carry(null);
    else if (this.drag) { this.house.plan = JSON.parse(this.before) as Plan; this.apply(); }
    this.drag = null; this.hover = null;
  }
}
