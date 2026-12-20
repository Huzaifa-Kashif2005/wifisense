/** 2D layer over the radio field: rooms, walls, links, radios, the person, and alerts. */
import { House, Plan, Pt, Wall, dist, lerp, CORNER_REACH } from './plan';
import { outfit } from './outfit';
import { Channel, fresnelRadii, midpoint, LAMBDA } from './csi';
import type { Body } from './scenario';
import type { RoomState, FallEvent } from './detect';
import type { View } from './field';

export const GOLD = '#E0A150', CRIMSON = '#EF4444', LINE = '#1E1E24';
const FONT = "'Archivo Variable', Archivo, 'Segoe UI', system-ui, sans-serif";

export type Hit = { kind: 'tx' } | { kind: 'rx'; id: number } | { kind: 'person' } | { kind: 'corner'; at: Pt } | { kind: 'door'; id: number } | { kind: 'wall'; id: number };
export interface Scene {
  house: House; channel: Channel; view: View; rooms: RoomState[]; glow: number[];
  body: Body | null; link: number; activity: number; alert: FallEvent | null; time: number; still: boolean;
  hover: Hit | null; draft: { a: Pt; b: Pt } | null; ghostDoor: { wall: Wall; t: number } | null; editing: boolean; grab: boolean;
  zone: Pt | null;
  /** True when Sensor 1 is the laptop itself. */
  laptop: boolean;
  /** True while the laptop itself is being carried. */
  carried: boolean;
  /** Playback speed, 0 while paused. */
  rate: number;
}

export class PlanLayer {
  private ctx: CanvasRenderingContext2D;
  private readonly screen: CanvasRenderingContext2D;
  /** Walls, furniture and labels change rarely, so they are drawn once and reused until something does. */
  private fixed = document.createElement('canvas');
  private fixedCtx = this.fixed.getContext('2d')!; private key = '';
  /** Set the canvas up again after the 3D view has used it. */
  refresh(): void { this.key = ''; }
  constructor(private canvas: HTMLCanvasElement) { this.ctx = this.screen = canvas.getContext('2d')!; }

  draw(s: Scene): void {
    const { ctx, canvas } = this, v = s.view;
    const W = Math.round(v.w * v.dpr), H = Math.round(v.h * v.dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W, H);
    const k = v.dpr * v.scale;
    ctx.setTransform(k, 0, 0, k, v.ox * v.dpr, v.oy * v.dpr);      // from here on, units are metres
    this.glow(s);
    this.links(s);
    this.structure(s, W, H, k);
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(this.fixed, 0, 0); ctx.restore();
    if (s.zone && s.activity > 0.05 && !s.alert) this.ripples(s, s.zone, GOLD, 4, 2.2, 0.4, 0.7 * s.activity);
    const me = s.house.plan.rx[0];
    if (s.carried && me) this.ripples(s, me, '#FFFFFF', 3, 0.9, 0.9, 0.9);
    if (s.body?.present) this.person(s, s.body);
    if (s.alert) this.alert(s, s.alert);
    this.edits(s);
  }

  private structure(s: Scene, W: number, H: number, k: number): void {
    const key = [W, H, k, s.view.ox, s.view.oy, s.house.version, s.editing, JSON.stringify(s.hover), s.link, s.laptop, s.alert?.room, document.fonts?.status, ...s.rooms.map(r => r.status)].join('|');
    if (key === this.key) return;
    this.key = key; this.fixed.width = W; this.fixed.height = H;
    const c = this.ctx = this.fixedCtx; c.setTransform(k, 0, 0, k, s.view.ox * s.view.dpr, s.view.oy * s.view.dpr);
    if (s.editing) this.grid();
    if (s.house.plan.furnished) this.furniture();
    if (s.house.plan.outfit) this.outfit(s.house.plan);
    this.walls(s); this.labels(s); this.radios(s);
    this.ctx = this.screen;
  }

  private outfit(plan: Plan): void {
    const c = this.ctx; c.strokeStyle = 'rgba(190,190,205,.26)'; c.fillStyle = 'rgba(8,8,10,.35)'; c.lineWidth = 0.022;
    for (const b of outfit(plan)) if (b.line) { c.beginPath(); c.roundRect(b.x, b.y, b.w, b.d, 0.06); c.fill(); c.stroke(); }
  }

  private grid(): void {
    const c = this.ctx; c.strokeStyle = LINE; c.lineWidth = 0.012; c.beginPath();
    for (let x = -1; x <= 13; x += 0.5) { c.moveTo(x, -1); c.lineTo(x, 9); }
    for (let y = -1; y <= 9; y += 0.5) { c.moveTo(-1, y); c.lineTo(13, y); }
    c.stroke();
  }

  private glow(s: Scene): void {
    const c = this.ctx;
    s.house.rooms.forEach((r, i) => {
      const g = s.glow[i] ?? 0; if (g < 0.01) return;
      c.globalAlpha = g * 0.16; c.drawImage(r.mask, -2.05, -2.05, 16, 12);
    });
    c.globalAlpha = 1;
  }

  private furniture(): void {
    const c = this.ctx; c.strokeStyle = 'rgba(190,190,205,.26)'; c.fillStyle = 'rgba(8,8,10,.35)'; c.lineWidth = 0.022;
    const box = (x: number, y: number, w: number, h: number, r = 0.06): void => { c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); c.stroke(); };
    const round = (x: number, y: number, rx: number, ry = rx): void => { c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, 7); c.fill(); c.stroke(); };
    box(0.2, 4.5, 1.05, 2.4, 0.14); box(0.2, 4.5, 0.28, 2.4, 0.1); box(0.48, 4.75, 0.77, 0.95); box(0.48, 5.7, 0.77, 0.95);   // sofa
    box(1.75, 5.1, 0.65, 1.2); box(5.12, 5.5, 0.34, 1.7);                                              // coffee table, TV unit
    box(1.2, 0.14, 3.3, 0.6); box(4.5, 0.14, 0.75, 0.68); box(1.6, 0.24, 0.6, 0.38, 0.1);              // counter, fridge, sink
    for (const [x, y] of [[3.0, 0.32], [3.3, 0.32], [3.0, 0.58], [3.3, 0.58]] as const) round(x, y, 0.09);
    box(2.55, 1.75, 1.25, 0.8); for (const x of [2.85, 3.5]) { round(x, 1.6, 0.17, 0.12); round(x, 2.72, 0.17, 0.12); }   // table
    box(10.0, 1.2, 1.88, 1.7, 0.08); box(11.35, 1.3, 0.42, 0.7, 0.1); box(11.35, 2.1, 0.42, 0.7, 0.1);  // bed
    c.beginPath(); c.moveTo(11.1, 1.2); c.lineTo(11.1, 2.9); c.stroke();
    box(11.45, 3.05, 0.42, 0.42); box(7.3, 0.14, 2.1, 0.58);                                           // nightstand, wardrobe
    box(7.05, 7.15, 1.7, 0.72, 0.1); box(7.15, 7.24, 1.5, 0.54, 0.24);                                 // bath
    box(9.35, 5.35, 0.42, 0.5); round(9.2, 5.6, 0.26, 0.19); box(7.5, 5.02, 0.95, 0.45); round(7.97, 5.25, 0.24, 0.14);
  }

  /** Beam cone, three Fresnel ellipses and the direct ray, each fading at every wall it crosses. */
  private links(s: Scene): void {
    const c = this.ctx, { tx, rx } = s.house.plan;
    s.channel.links.forEach((l, i) => {
      const r = rx[i]; if (!r || (s.laptop && i > 0)) return;      // the laptop is the only receiver in that mode
      const d = Math.max(0.3, dist(tx, r)), hot = Math.min(1, Math.sqrt(l.variance / 0.02));
      const strength = (i === s.link ? 0.75 : 0.34) + 0.25 * hot, walls = s.house.crossings(tx, r);
      const fade = (alpha: number): CanvasGradient => {
        const g = c.createLinearGradient(0, 0, d, 0); let db = 0;
        const put = (t: number): void => g.addColorStop(t, `rgba(240,184,108,${alpha * strength * Math.max(0.16, 10 ** (-db / 20))})`);
        put(0);
        for (const x of walls) { put(x.t); db += x.db; put(x.t); }
        put(1);
        return g;
      };
      c.save(); c.translate(tx.x, tx.y); c.rotate(Math.atan2(r.y - tx.y, r.x - tx.x));
      c.fillStyle = fade(0.10); c.beginPath(); c.moveTo(0, 0); c.lineTo(d, -d * 0.085); c.arc(d, 0, d * 0.085, -Math.PI / 2, Math.PI / 2); c.closePath(); c.fill();
      for (let n = 1; n <= 3; n++) {
        const f = fresnelRadii(d, n); c.beginPath(); c.ellipse(d / 2, 0, f.a, f.b, 0, 0, 7);
        if (n === 1) { c.fillStyle = fade(0.10 + 0.22 * hot); c.fill(); }
        c.strokeStyle = fade(n === 1 ? 0.85 : 0.42 / n + 0.1); c.lineWidth = n === 1 ? 0.024 : 0.015; c.stroke();
      }
      c.strokeStyle = fade(0.9); c.lineWidth = 0.02; c.setLineDash([0.12, 0.1]); c.lineDashOffset = s.still ? 0 : -s.time * 0.9;
      c.beginPath(); c.moveTo(0, 0); c.lineTo(d, 0); c.stroke(); c.restore();
      if (hot > 0.15 && s.body?.present && l.excess < LAMBDA * 4) {     // bounce path while the body is near the link
        c.strokeStyle = `rgba(255,255,255,${0.35 * hot})`; c.lineWidth = 0.016; c.setLineDash([0.05, 0.08]);
        c.beginPath(); c.moveTo(tx.x, tx.y); c.lineTo(s.body.x, s.body.y); c.lineTo(r.x, r.y); c.stroke(); c.setLineDash([]);
      }
    });
  }

  private walls(s: Scene): void {
    const c = this.ctx; c.lineCap = 'square';
    const hot = s.hover?.kind === 'wall' ? s.hover.id : 0;
    for (const pass of [0, 1]) for (const w of s.house.plan.walls) {
      c.strokeStyle = pass === 0 ? '#08080A' : w.id === hot ? GOLD : w.ext ? '#C4C4CE' : '#85858F';
      c.lineWidth = (w.ext ? 0.15 : 0.085) + (pass === 0 ? 0.07 : 0);
      let from = 0; c.beginPath();
      for (const [a, b] of [...s.house.gaps(w), [1, 1] as const]) {
        if (a - from > 0.004) { const p = lerp(w.a, w.b, from), q = lerp(w.a, w.b, a); c.moveTo(p.x, p.y); c.lineTo(q.x, q.y); }
        from = Math.max(from, b);
      }
      c.stroke();
    }
    c.lineCap = 'butt';
    for (const d of s.house.plan.doors) {
      const w = s.house.plan.walls.find(x => x.id === d.wall);
      if (w) this.door(w, d.t, d.w, s.hover?.kind === 'door' && s.hover.id === d.id ? GOLD : 'rgba(170,170,184,.6)');
    }
  }

  private door(w: Wall, t: number, width: number, color: string): void {
    const c = this.ctx, p = lerp(w.a, w.b, t);
    c.save(); c.translate(p.x, p.y); c.rotate(Math.atan2(w.b.y - w.a.y, w.b.x - w.a.x));
    c.strokeStyle = color; c.lineWidth = 0.025; c.beginPath();
    c.moveTo(-width / 2, 0); c.lineTo(-width / 2, -width); c.arc(-width / 2, 0, width, -Math.PI / 2, 0); c.stroke(); c.restore();
  }

  private ripples(s: Scene, p: Pt, color: string, count: number, reach: number, rate: number, alpha: number): void {
    const c = this.ctx; c.strokeStyle = color;
    for (let i = 0; i < count; i++) {
      const u = s.still ? (i + 0.5) / count : (s.time * rate + i / count) % 1;
      c.globalAlpha = Math.min(1, alpha) * (1 - u) ** 1.5; c.lineWidth = 0.045 * (1 - u) + 0.01;
      c.beginPath(); c.arc(p.x, p.y, 0.25 + u * reach, 0, 7); c.stroke();
    }
    c.globalAlpha = 1;
  }

  private person(s: Scene, b: Body): void {
    const c = this.ctx, down = b.pose === 'lie' && !b.moving, color = s.alert ? CRIMSON : GOLD;
    if (!s.alert) this.ripples(s, b, GOLD, 3, 1.4, 0.55, 0.2 + 0.65 * s.activity);
    const halo = c.createRadialGradient(b.x, b.y, 0, b.x, b.y, 0.9);
    halo.addColorStop(0, s.alert ? 'rgba(239,68,68,.4)' : 'rgba(224,161,80,.45)'); halo.addColorStop(1, 'rgba(8,8,10,0)');
    c.fillStyle = halo; c.fillRect(b.x - 1, b.y - 1, 2, 2);
    c.save(); c.translate(b.x, b.y); c.rotate(b.heading); c.fillStyle = color; c.strokeStyle = '#08080A'; c.lineWidth = 0.03;
    if (down) {
      c.lineCap = 'round'; c.strokeStyle = color; c.lineWidth = 0.1; c.beginPath();
      c.moveTo(-0.15, 0.06); c.lineTo(-0.7, 0.14); c.moveTo(-0.15, -0.06); c.lineTo(-0.66, -0.2);
      c.moveTo(0.3, 0.15); c.lineTo(0.5, 0.42); c.moveTo(0.3, -0.15); c.lineTo(0.62, -0.36); c.stroke();
      c.beginPath(); c.roundRect(-0.25, -0.17, 0.62, 0.34, 0.12); c.fill(); c.fillStyle = '#fff'; c.beginPath(); c.arc(0.52, 0, 0.13, 0, 7); c.fill();
    } else {
      const swing = Math.sin(s.time * 6) * Math.min(1, b.speed) * 0.14;
      if (b.pose === 'stand') for (const k of [-1, 1]) { c.beginPath(); c.ellipse(swing * k, 0.11 * k, 0.13, 0.065, 0, 0, 7); c.fill(); }
      c.beginPath(); c.ellipse(0, 0, 0.14, 0.27, 0, 0, 7); c.fill(); c.stroke();
      c.fillStyle = '#fff'; c.beginPath(); c.arc(0.02, 0, 0.115, 0, 7); c.fill(); c.stroke();
    }
    c.restore();
    if (s.grab) { c.strokeStyle = '#fff'; c.lineWidth = 0.02; c.setLineDash([0.08, 0.08]); c.beginPath(); c.arc(b.x, b.y, 0.5, 0, 7); c.stroke(); c.setLineDash([]); }
  }

  private text(v: View, txt: string, at: Pt, px: number, weight: number, color: string, dy = 0): void {
    const c = this.ctx; c.save(); c.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
    c.font = `${weight} ${px}px ${FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round';
    c.strokeStyle = 'rgba(8,8,10,.85)'; c.lineWidth = 4; c.fillStyle = color;
    const x = at.x * v.scale + v.ox, y = at.y * v.scale + v.oy + dy;
    c.strokeText(txt, x, y); c.fillText(txt, x, y); c.restore();
  }

  private labels(s: Scene): void {
    const px = Math.max(12, Math.min(19, s.view.scale * 0.22));
    s.house.rooms.forEach((r, i) => {
      const st = s.rooms[i]; if (!st) return;
      const here = st.status !== 'Vacant' && st.status !== 'Not covered' && st.status !== 'No Movement' && st.status !== 'Laptop Here', fallen = s.alert?.room === r.name;
      const at = fallen && s.alert ? { x: s.alert.at.x, y: s.alert.at.y + 1.2 } : r.at;      // keep clear of the alert ring
      this.text(s.view, r.name, at, px, 620, '#FFFFFF');
      this.text(s.view, fallen ? 'Fall detected' : st.status, at, Math.max(11, px * 0.82), 500, fallen ? CRIMSON : here ? GOLD : '#9A9AA4', px * 1.15);
    });
  }

  private radios(s: Scene): void {
    const c = this.ctx, { tx, rx } = s.house.plan, hov = s.hover;
    const ring = (p: Pt, on: boolean): void => { if (!on) return; c.strokeStyle = '#fff'; c.lineWidth = 0.025; c.beginPath(); c.arc(p.x, p.y, 0.34, 0, 7); c.stroke(); };
    ring(tx, hov?.kind === 'tx');
    c.fillStyle = GOLD; c.strokeStyle = '#08080A'; c.lineWidth = 0.04;
    c.beginPath(); c.arc(tx.x, tx.y, 0.21, 0, 7); c.fill(); c.stroke();
    c.lineWidth = 0.032; c.lineCap = 'round';
    for (const r of [0.08, 0.135]) { c.beginPath(); c.arc(tx.x, tx.y + 0.07, r, -2.35, -0.79); c.stroke(); }
    c.fillStyle = '#08080A'; c.beginPath(); c.arc(tx.x, tx.y + 0.08, 0.025, 0, 7); c.fill(); c.lineCap = 'butt';
    const px = Math.max(11, s.view.scale * 0.15), off = s.view.scale * 0.19 + px * 0.75;
    const roomy = s.view.scale > 38;                 // small screens keep the symbols and drop their names
    if (roomy) this.text(s.view, 'Router', tx, px, 600, GOLD, -off);
    rx.forEach((r, i) => {
      if (s.laptop && i > 0) return;
      ring(r, hov?.kind === 'rx' && hov.id === r.id);
      const color = i === s.link ? GOLD : '#E6E6EC'; c.fillStyle = '#08080A'; c.strokeStyle = color; c.lineWidth = 0.035;
      c.beginPath(); c.roundRect(r.x - 0.16, r.y - 0.16, 0.32, 0.32, 0.05); c.fill(); c.stroke();
      c.fillStyle = color; c.fillRect(r.x - 0.06, r.y - 0.06, 0.12, 0.12);
      if (roomy) this.text(s.view, s.laptop && i === 0 ? 'Laptop' : `Sensor ${i + 1}`, r, px, 560, color, r.y > 1 ? -off : off);
    });
  }

  private alert(s: Scene, e: FallEvent): void {
    const c = this.ctx, t = performance.now() / 1000, beat = s.still ? 0.5 : 0.5 + 0.5 * Math.sin(t * 6);
    this.ripples({ ...s, time: t }, e.at, CRIMSON, 3, 1.9, 0.7, 1);
    c.strokeStyle = CRIMSON; c.lineWidth = 0.06; c.globalAlpha = 0.65 + 0.35 * beat;
    c.beginPath(); c.arc(e.at.x, e.at.y, 0.85 + 0.07 * beat, 0, 7); c.stroke(); c.globalAlpha = 1;
    c.lineWidth = 0.03; c.beginPath();
    for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { c.moveTo(e.at.x + x, e.at.y + y); c.lineTo(e.at.x + x * 1.3, e.at.y + y * 1.3); }
    c.stroke();
  }

  private edits(s: Scene): void {
    const c = this.ctx;
    if (s.hover?.kind === 'corner') { c.fillStyle = GOLD; c.beginPath(); c.arc(s.hover.at.x, s.hover.at.y, CORNER_REACH / 2, 0, 7); c.fill(); }
    if (s.ghostDoor) this.door(s.ghostDoor.wall, s.ghostDoor.t, 0.9, GOLD);
    if (s.draft) {
      const { a, b } = s.draft; c.strokeStyle = GOLD; c.lineWidth = 0.1; c.lineCap = 'round';
      c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke(); c.lineCap = 'butt';
      if (dist(a, b) > 0.2) this.text(s.view, `${dist(a, b).toFixed(1)} m`, midpoint(a, b), 14, 600, '#fff', -16);
    }
  }
}
