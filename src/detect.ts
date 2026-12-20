/** Turns channel statistics into room status, breathing, and fall events. */
import type { Pt } from './plan';
import { clamp } from './plan';

export type Status = 'Vacant' | 'Not covered' | 'No Movement' | 'Laptop Here' | 'Stationary' | 'Active Motion' | 'Breathing Detected';
export interface RoomState { status: Status; variance: number; confidence: number; emptyFor: number }

export const MOTION_THRESHOLD = 9e-5, NOISE_FLOOR = 3.2e-5;
/** Movement below this still counts as lying still, so settling echoes do not cancel a fall. */
export const STILL_THRESHOLD = 4.5e-4;
export const DROP_THRESHOLD = 1.2, STILL_NEEDED = 2.5;

export interface FallEvent { at: Pt; room: string; when: Date; peak: number | null; duration: number | null; approximate: boolean; sample: number }
export type FallPhase = 'Monitoring' | 'Drop seen' | 'Checking stillness' | 'Fall detected';

/** Drop → impact → stillness. Any step that does not match sends the engine back to monitoring. */
export class FallEngine {
  phase: FallPhase = 'Monitoring';
  velocity = 0; peak = 0; still = 0; note = 'No drops seen yet';
  private clock = 0; private burst = 0; private sit = 0; private sample = 0; private jolt = 0;

  reset(note = 'No drops seen yet'): void { this.phase = 'Monitoring'; this.velocity = this.peak = this.still = this.sit = 0; this.note = note; }

  /** Feed one sample. Returns the measured drop once a fall is confirmed. */
  step(dt: number, downward: number, variance: number, sample: number): { peak: number; duration: number; sample: number } | null {
    this.velocity += (Math.max(0, downward) - this.velocity) * 0.55;
    const v = this.velocity, moving = variance > STILL_THRESHOLD;
    this.clock += dt;
    // The impact lasts until the signal falls to a tenth of its burst.
    if (this.phase === 'Drop seen' || (this.phase === 'Checking stillness' && this.clock < 2.2)) {
      this.jolt = Math.max(this.jolt, variance);
      if (variance > this.jolt * 0.1) this.burst = this.clock;
    }
    switch (this.phase) {
      case 'Monitoring':
        if (v > DROP_THRESHOLD) { this.phase = 'Drop seen'; this.peak = v; this.clock = this.burst = this.jolt = this.sit = 0; this.sample = sample; }
        else if (v > 0.25) this.sit = Math.max(this.sit, v);
        else if (this.sit > 0 && v < 0.05) { this.note = `Sat down at ${this.sit.toFixed(1)} m/s, ignored`; this.sit = 0; }
        break;
      case 'Drop seen':
        this.peak = Math.max(this.peak, v);
        if (v < 0.3) { this.phase = 'Checking stillness'; this.still = 0; }
        break;
      case 'Checking stillness':
        if (moving) {
          this.still = 0;
          if (this.clock > 2.2) { this.phase = 'Monitoring'; this.note = `Drop at ${this.peak.toFixed(1)} m/s, then movement: not a fall`; }
        } else this.still += dt;
        if (this.still >= STILL_NEEDED) {
          this.phase = 'Fall detected'; this.note = `Peak drop ${this.peak.toFixed(1)} m/s, then no movement`;
          return { peak: this.peak, duration: this.burst, sample: this.sample };
        }
        break;
      case 'Fall detected': break;
    }
    return null;
  }
}

/** Confidence rises with how far the measurement sits from the decision threshold. */
export function confidence(status: Status, variance: number, breathQuality: number): number {
  switch (status) {
    case 'Active Motion': return clamp(0.78 + 0.065 * Math.log10(variance / MOTION_THRESHOLD + 1), 0, 0.99);
    case 'Breathing Detected': return clamp(0.7 + 0.28 * breathQuality, 0, 0.98);
    case 'Stationary': return 0.72;
    case 'Not covered': case 'No Movement': case 'Laptop Here': return 0;
    case 'Vacant': return clamp(0.985 - variance / MOTION_THRESHOLD * 0.06, 0.6, 0.99);
  }
}
