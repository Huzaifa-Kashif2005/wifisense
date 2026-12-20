/** The simulated occupant and the scripted recordings it follows. */
import { Pt, BOUNDS, clamp } from './plan';

export type ScenarioId = 'empty' | 'mobility' | 'intruder' | 'fall' | 'drag';
type Pose = 'stand' | 'sit' | 'lie';
type Step = { go: [number, number]; v: number } | { pose: Pose } | { wait: number } | { fall: true } | { at: [number, number]; pose?: Pose } | { gone: number };

const HEIGHT: Record<Pose, number> = { stand: 1.0, sit: 0.62, lie: 0.15 };
const FALL_TIME = 0.6;

export class Body implements Pt {
  x = 0; y = 0; z = 1; vx = 0; vy = 0; vz = 0;
  heading = 0; speed = 0; present = false; pose: Pose = 'stand';
  readonly breathHz = 0.25;
  /** Floor vibration and limb motion after an impact; decays exponentially. */
  impulse = 0;
  private falling = -1; private from = 1; private ease = 1; private easeTime = 1;

  place(x: number, y: number, pose: Pose = 'stand'): void {
    Object.assign(this, { x, y, z: HEIGHT[pose], vx: 0, vy: 0, vz: 0, speed: 0, present: true, pose, impulse: 0, falling: -1, ease: 1 });
  }
  setPose(p: Pose): void {
    if (p === this.pose) return;
    this.from = this.z; this.ease = 0; this.easeTime = this.pose === 'lie' ? 2.2 : 1.2; this.pose = p; this.falling = -1;
  }
  fall(): void {
    if (!this.present || this.pose === 'lie') return;
    this.pose = 'lie'; this.from = this.z; this.falling = 0; this.ease = 1;
  }
  get moving(): boolean { return this.ease < 1 || this.falling >= 0; }

  /** Move toward a target at up to v m/s. Returns true on arrival. */
  walk(to: Pt, v: number, dt: number): boolean {
    const dx = to.x - this.x, dy = to.y - this.y, d = Math.hypot(dx, dy);
    if (d < 0.03) { this.vx = this.vy = 0; return true; }
    const s = Math.min(v, d / dt);
    this.vx += (dx / d * s - this.vx) * 0.25; this.vy += (dy / d * s - this.vy) * 0.25;
    this.x += dx / d * s * dt; this.y += dy / d * s * dt;
    const want = Math.atan2(dy, dx), turn = Math.atan2(Math.sin(want - this.heading), Math.cos(want - this.heading));
    this.heading += turn * Math.min(1, dt * 9);
    return false;
  }

  step(dt: number): void {
    const z0 = this.z;
    if (this.falling >= 0) {
      this.falling += dt;
      const u = Math.min(1, this.falling / FALL_TIME);
      this.z = this.from - (this.from - HEIGHT.lie) * u * u;          // accelerating drop
      this.x = clamp(this.x + Math.cos(this.heading) * dt * 0.7 * u, BOUNDS.x0, BOUNDS.x1);
      this.y = clamp(this.y + Math.sin(this.heading) * dt * 0.7 * u, BOUNDS.y0, BOUNDS.y1);
      this.impulse = Math.max(this.impulse, u * 0.45);
      if (u >= 1) { this.impulse = 1; this.falling = -1; }
    } else if (this.ease < 1) {
      this.ease = Math.min(1, this.ease + dt / this.easeTime);
      const u = this.ease * this.ease * (3 - 2 * this.ease);
      this.z = this.from + (HEIGHT[this.pose] - this.from) * u;
    }
    this.vz = (this.z - z0) / dt;
    if (this.falling < 0) this.impulse *= Math.exp(-dt / 0.32);
    this.speed = Math.hypot(this.vx, this.vy);
  }
}

export const SCENARIOS: { id: ScenarioId; name: string; steps: Step[] }[] = [
  { id: 'empty', name: 'Empty House', steps: [{ gone: 30 }] },
  {
    id: 'mobility', name: 'Normal Mobility', steps: [
      { at: [3.2, 5.2] }, { go: [4.4, 4.2], v: 0.9 }, { go: [4.4, 2.2], v: 1.1 }, { go: [3.0, 1.15], v: 1.0 }, { wait: 2.5 },
      { go: [4.6, 1.7], v: 1.0 }, { go: [6.25, 1.7], v: 1.1 }, { go: [6.25, 3.9], v: 1.2 }, { go: [7.6, 3.9], v: 1.1 },
      { go: [9.5, 3.5], v: 1.0 }, { go: [10.2, 2.6], v: 0.8 }, { pose: 'sit' }, { wait: 12 }, { pose: 'stand' }, { wait: 1.4 },
      { go: [9.2, 3.8], v: 1.0 }, { go: [7.6, 3.9], v: 1.1 }, { go: [6.25, 3.9], v: 1.1 }, { go: [6.25, 4.5], v: 1.1 },
      { go: [4.6, 4.5], v: 1.1 }, { go: [1.9, 4.5], v: 1.0 }, { go: [1.0, 5.6], v: 0.7 }, { pose: 'sit' }, { wait: 11 }, { pose: 'stand' }, { wait: 1.3 },
      { go: [3.2, 5.2], v: 1.0 },
    ],
  },
  {
    id: 'intruder', name: 'Through-Wall Intruder', steps: [
      { at: [1.2, -0.6] }, { go: [7.5, -0.6], v: 2.6 }, { wait: 1.2 }, { go: [12.7, -0.6], v: 2.8 }, { go: [12.7, 5.8], v: 2.8 },
      { go: [11.05, 5.7], v: 1.8 }, { wait: 1.5 }, { go: [11.05, 4.2], v: 1.6 }, { go: [8.0, 3.9], v: 2.4 }, { wait: 1 },
      { go: [6.25, 3.9], v: 2.2 }, { go: [6.25, 4.5], v: 2.2 }, { go: [3.0, 4.5], v: 2.6 }, { go: [3.4, 7.2], v: 2.4 }, { wait: 1.2 },
      { go: [4.4, 4.5], v: 2.8 }, { go: [6.25, 4.5], v: 2.8 }, { go: [6.25, 8.7], v: 3.0 }, { go: [-0.7, 8.7], v: 3.0 }, { gone: 4 },
    ],
  },
  {
    id: 'fall', name: 'Elderly Fall Event', steps: [
      { at: [2.1, 4.7] }, { go: [1.0, 5.5], v: 0.8 }, { pose: 'sit' }, { wait: 1.5 }, { pose: 'stand' }, { wait: 1.4 },
      { go: [2.2, 4.5], v: 0.9 }, { go: [6.25, 4.5], v: 0.95 }, { go: [6.25, 6.3], v: 0.9 }, { go: [8.0, 6.5], v: 0.85 }, { fall: true },
      { pose: 'stand' }, { wait: 3 }, { go: [6.25, 6.3], v: 0.5 }, { go: [6.25, 4.5], v: 0.5 }, { go: [2.7, 4.7], v: 0.6 }, { wait: 2 },
    ],
  },
  { id: 'drag', name: 'Interactive Drag Mode', steps: [] },
];

export class Player {
  readonly body = new Body();
  id: ScenarioId = 'fall';
  /** Where the user is dragging the person, in drag mode. */
  target: Pt | null = null;
  /** False once the pointer lets go; the person still walks to where they were dropped. */
  held = false;
  private index = 0; private timer = 0;

  load(id: ScenarioId): void {
    this.id = id; this.index = 0; this.timer = 0; this.target = null;
    this.body.present = false; this.body.impulse = 0; this.body.vx = this.body.vy = 0;
    if (id === 'drag') this.body.place(3.2, 5.2);
  }

  /** `down` is true while a fall is being confirmed or its alert is open: the person stays put. */
  step(dt: number, down: boolean): void {
    const b = this.body;
    if (this.id === 'drag') {
      if (this.target) { if (b.pose !== 'stand' && !b.moving) b.setPose('stand'); if (b.walk(this.target, 3.2, dt) && !this.held) this.target = null; }
      else b.vx = b.vy = 0;
    } else this.follow(dt, down);
    b.step(dt);
  }

  private follow(dt: number, down: boolean): void {
    const steps = SCENARIOS.find(s => s.id === this.id)!.steps, s = steps[this.index], b = this.body;
    if (!s) { this.index = 0; return; }
    const next = (): void => { this.index = (this.index + 1) % steps.length; this.timer = 0; };
    if (b.pose === 'lie' && !('fall' in s) && !('pose' in s)) {    // fall triggered by hand mid-script
      b.vx = b.vy = 0;
      if (!down && !b.moving) b.setPose('stand');
      return;
    }
    this.timer += dt;
    if ('go' in s) { if (b.pose === 'stand' && !b.moving && b.walk({ x: s.go[0], y: s.go[1] }, s.v, dt)) next(); }
    else if ('at' in s) { b.place(s.at[0], s.at[1], s.pose); next(); }
    else if ('wait' in s) { b.vx = b.vy = 0; if (this.timer >= s.wait) next(); }
    else if ('gone' in s) { b.present = false; b.vx = b.vy = 0; if (this.timer >= s.gone) next(); }
    else if ('pose' in s) { b.vx = b.vy = 0; b.setPose(s.pose); if (!b.moving) next(); }
    else { b.vx = b.vy = 0; if (this.timer <= dt * 1.5) b.fall(); else if (this.timer > 5 && !down) next(); }
  }
}
