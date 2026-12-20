/** The jointed 3D person. Pose follows the simulated body: walking, sitting, falling and lying. */
import { CapsuleGeometry, Group, Mesh, MeshLambertMaterial, SphereGeometry } from 'three';
import { clamp } from './plan';
import type { Body } from './scenario';

const HIP = 0.92, THIGH = 0.42, SHIN = 0.44, UPPER = 0.29, FORE = 0.27;

export class Figure {
  readonly root = new Group();
  private readonly hips = new Group(); private readonly chest = new Group();
  private readonly legs: { thigh: Group; shin: Group }[] = []; private readonly arms: { upper: Group; fore: Group }[] = [];
  private sit = 0; private lie = 0; private walk = 0; private phase = 0; private low: 'sit' | 'lie' = 'sit'; private yaw = 0;

  /** Faces +x. `cloth` covers the body, `skin` the head. */
  constructor(readonly cloth: MeshLambertMaterial, skin: MeshLambertMaterial) {
    const limb = (r: number, len: number, parent: Group, y: number, z = 0): Group => {
      const g = new Group(); g.position.set(0, y, z);
      const m = new Mesh(new CapsuleGeometry(r, len, 4, 12), cloth); m.position.y = -len / 2; m.castShadow = true; g.add(m); parent.add(g); return g;
    };
    const part = (geo: CapsuleGeometry | SphereGeometry, mat: MeshLambertMaterial, parent: Group, y: number, sx = 1, sy = 1, sz = 1, x = 0): void => {
      const m = new Mesh(geo, mat); m.position.set(x, y, 0); m.scale.set(sx, sy, sz); m.castShadow = true; parent.add(m);
    };
    this.root.add(this.hips); this.hips.add(this.chest);
    part(new CapsuleGeometry(0.12, 0.08, 4, 14), cloth, this.hips, 0, 0.9, 1, 1.22);
    part(new CapsuleGeometry(0.135, 0.28, 5, 16), cloth, this.chest, 0.27, 0.86, 1, 1.3);
    part(new CapsuleGeometry(0.05, 0.08, 3, 10), skin, this.chest, 0.55);
    part(new SphereGeometry(0.115, 20, 16), skin, this.chest, 0.7, 1, 1.16, 0.92, 0.015);
    for (const s of [-1, 1]) {
      const thigh = limb(0.075, THIGH, this.hips, -0.03, s * 0.09), shin = limb(0.056, SHIN, thigh, -THIGH);
      const foot = new Mesh(new CapsuleGeometry(0.045, 0.13, 3, 10), cloth); foot.rotation.z = Math.PI / 2; foot.position.set(0.06, -SHIN - 0.015, 0); foot.castShadow = true; shin.add(foot);
      const upper = limb(0.048, UPPER, this.chest, 0.43, s * 0.205);
      this.legs.push({ thigh, shin }); this.arms.push({ upper, fore: limb(0.04, FORE, upper, -UPPER) });
    }
  }

  /** `seat` is the height of the furniture under the person, or 0 for the floor. `breath` is -1 to 1. */
  pose(b: Body, dt: number, seat: number, breath: number): void {
    if (b.pose !== 'stand') this.low = b.pose;
    const ease = 1 - Math.exp(-dt * 16);
    this.lie += ((this.low === 'lie' ? clamp((1 - b.z) / 0.85, 0, 1) : 0) - this.lie) * ease;
    this.sit += ((this.low === 'sit' ? clamp((1 - b.z) / 0.38, 0, 1) : 0) - this.sit) * ease;
    this.walk += (clamp(b.speed / 1.1, 0, 1.35) * (1 - this.lie) * (1 - this.sit) - this.walk) * (1 - Math.exp(-dt * 8));
    this.phase += dt * (3.2 + b.speed * 3.6);
    const { sit, lie, walk } = this, want = b.heading + (seat > 0 ? Math.PI * sit : 0);      // turn round to sit on furniture
    this.yaw += Math.atan2(Math.sin(want - this.yaw), Math.cos(want - this.yaw)) * (1 - Math.exp(-dt * 10));
    const seated = seat > 0 ? seat + 0.11 : 0.13, stand = HIP - 0.02 * walk + 0.022 * walk * Math.abs(Math.sin(this.phase));
    this.root.position.set(b.x, stand + (seated - stand) * sit + (0.15 - stand) * lie, b.y); this.root.rotation.y = -this.yaw;
    this.hips.rotation.z = -lie * Math.PI / 2;                        // pitch forward onto the floor
    this.chest.rotation.z = -0.05 * walk - 0.06 * sit; this.chest.scale.setScalar(1 + breath * 0.02);
    const bend = seat > 0 ? Math.PI / 2 : 0.12;
    this.legs.forEach(({ thigh, shin }, i) => {
      const s = Math.sin(this.phase + i * Math.PI), side = i ? 1 : -1;
      thigh.rotation.z = s * 0.55 * walk + sit * 1.5 + lie * (i ? 0.5 : -0.06); thigh.rotation.x = -side * (0.1 * sit + 0.16 * lie);
      shin.rotation.z = -(Math.max(0, Math.cos(this.phase + i * Math.PI)) * 0.85 * walk + sit * bend + lie * (i ? 0.95 : 0.12));
    });
    this.arms.forEach(({ upper, fore }, i) => {
      const s = Math.sin(this.phase + (1 - i) * Math.PI), side = i ? 1 : -1;
      upper.rotation.z = s * 0.5 * walk + sit * 0.5 + lie * (i ? 2.5 : 1.0); upper.rotation.x = -side * (0.12 + 0.5 * lie);
      fore.rotation.z = 0.15 + 0.35 * walk + sit * 0.75 + lie * 0.6;
    });
  }
}
