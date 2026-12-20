/** Solid parts of the 3D house: walls cut at waist height, open doors and furniture, all as painted geometry ready to merge. */
import { BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry } from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { Plan, Wall, dist, lerp } from './plan';
import { Tone, outfit } from './outfit';

export const WALL_H = 1.2;
/** Places to sit, with their height. The figure sits on the floor anywhere else. */
export const SEATS = [{ x0: 0.2, x1: 1.3, y0: 4.5, y1: 6.9, h: 0.42 }, { x0: 9.95, x1: 11.9, y0: 1.2, y1: 2.9, h: 0.5 }];

/** Colour the top faces and the sides separately, so cut walls read like a section drawing. */
function paint(g: BufferGeometry, side: number, top: number): BufferGeometry {
  const n = g.getAttribute('normal'), c = new Float32Array(n.count * 3), a = new Color(side), b = new Color(top);
  for (let i = 0; i < n.count; i++) (n.getY(i) > 0.9 ? b : a).toArray(c, i * 3);
  g.setAttribute('color', new BufferAttribute(c, 3)); g.deleteAttribute('uv');
  return g.index ? g.toNonIndexed() : g;
}
/** A soft-edged block. x and z are its back left corner, y its underside. */
export function box(x: number, z: number, w: number, d: number, y: number, h: number, side: number, top = side, r = 0.035): BufferGeometry {
  const g = new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.1, h / 2.1, d / 2.1)); g.translate(x + w / 2, y + h / 2, z + d / 2); return paint(g, side, top);
}
export function tube(x: number, z: number, r: number, y: number, h: number, side: number, top = side): BufferGeometry {
  const g = new CylinderGeometry(r, r, h, 24); g.translate(x, y + h / 2, z); return paint(g, side, top);
}

export function wallPart(w: Wall, from: number, to: number, hot: boolean): BufferGeometry {
  const len = dist(w.a, w.b) || 1, thick = w.ext ? 0.2 : 0.11, p = lerp(w.a, w.b, (from + to) / 2);
  const a = from === 0 ? thick / 2 : 0, b = to === 1 ? thick / 2 : 0, h = w.ext ? WALL_H + 0.015 : WALL_H;
  const g = new BoxGeometry((to - from) * len + a + b, h, thick); g.translate((b - a) / 2, h / 2, 0);
  g.rotateY(-Math.atan2(w.b.y - w.a.y, w.b.x - w.a.x)); g.translate(p.x, 0, p.y);
  return paint(g, hot ? 0x8a6230 : w.ext ? 0x3a3a45 : 0x34343e, hot ? 0xe0a150 : w.ext ? 0xd6d6de : 0x9c9ca8);
}
/** A door standing open, hinged at the same end as on the 2D plan. */
export function doorLeaf(w: Wall, t: number, width: number, hot: boolean): BufferGeometry {
  const c = lerp(w.a, w.b, t), long = width - 0.04, h = WALL_H - 0.1, g = new BoxGeometry(long, h, 0.045);
  g.translate(long / 2, h / 2 + 0.02, 0); g.rotateY(1.22); g.translate(-width / 2, 0, 0);
  g.rotateY(-Math.atan2(w.b.y - w.a.y, w.b.x - w.a.x)); g.translate(c.x, 0, c.y);
  return paint(g, hot ? 0xb47c38 : 0x4a3c2e, hot ? 0xe0a150 : 0x8a7050);
}

type Tones = readonly [number, number];
const SOFT: Tones = [0x4c4a52, 0x615f69], CUSHION: Tones = [0x5a5862, 0x74727e], WOOD: Tones = [0x4a3c2e, 0x69543d], PALE: Tones = [0x8d8d98, 0xb9b9c3], LINEN: Tones = [0xb9b9c3, 0xdcdce4];
const LEG = 0x2a2a31, CABINET = 0x3c3c46, DARK = 0x1a1a20;

const TONES: Record<Tone, Tones> = { soft: SOFT, cushion: CUSHION, wood: WOOD, pale: PALE, linen: LINEN, cabinet: [CABINET, CABINET], dark: [0x26262d, 0x26262d] };
/** Furniture of a house built from scans. */
export const outfitted = (plan: Plan): BufferGeometry[] => outfit(plan).map(b => box(b.x, b.y, b.w, b.d, b.from, b.tall, ...TONES[b.tone], b.r));

/** Furniture of the default house, in the same places as on the 2D plan. */
export function furniture(): BufferGeometry[] {
  const out: BufferGeometry[] = [], add = (...g: BufferGeometry[]): void => { out.push(...g); };
  // sofa
  add(box(0.2, 4.5, 1.05, 2.4, 0.06, 0.2, ...SOFT), box(0.2, 4.5, 0.26, 2.4, 0.06, 0.72, ...SOFT, 0.09));
  for (const z of [4.5, 6.68]) add(box(0.2, z, 1.05, 0.22, 0.06, 0.5, ...SOFT, 0.07));
  for (const z of [4.74, 5.71]) add(box(0.46, z, 0.77, 0.95, 0.24, 0.18, ...CUSHION, 0.07));
  // coffee table, TV unit and screen
  add(box(1.75, 5.1, 0.65, 1.2, 0.32, 0.06, ...WOOD, 0.02));
  for (const x of [1.83, 2.32]) for (const z of [5.18, 6.22]) add(tube(x, z, 0.022, 0, 0.33, LEG));
  add(box(5.12, 5.5, 0.34, 1.7, 0.08, 0.34, ...WOOD, 0.02), box(5.36, 5.62, 0.05, 1.46, 0.46, 0.72, 0x141419, 0x3a3a44, 0.015));
  // kitchen counter, sink, hob, fridge
  add(box(1.2, 0.14, 3.3, 0.6, 0, 0.86, CABINET, CABINET, 0.02), box(1.18, 0.12, 3.34, 0.65, 0.86, 0.05, ...PALE, 0.015), box(4.54, 0.14, 0.72, 0.68, 0, 1.16, 0x74747f, 0x8d8d98, 0.04));
  add(box(1.6, 0.24, 0.6, 0.38, 0.9, 0.02, 0x26262d, 0x26262d, 0.008), box(2.84, 0.22, 0.62, 0.46, 0.905, 0.015, DARK, DARK, 0.006));
  for (const x of [3, 3.3]) for (const z of [0.34, 0.56]) add(tube(x, z, 0.075, 0.918, 0.008, 0x3a3a44, 0x3f3f4a));
  // dining table and chairs
  add(box(2.55, 1.75, 1.25, 0.8, 0.69, 0.05, ...WOOD, 0.02)); for (const x of [2.63, 3.72]) for (const z of [1.83, 2.47]) add(tube(x, z, 0.028, 0, 0.7, WOOD[0]));
  for (const x of [2.85, 3.5]) for (const [z, back] of [[1.6, 1.46], [2.72, 2.84]] as const) {
    add(box(x - 0.19, z - 0.16, 0.38, 0.34, 0.41, 0.05, ...SOFT, 0.02), box(x - 0.19, back - 0.02, 0.38, 0.045, 0.44, 0.4, ...SOFT, 0.02));
    for (const dx of [-0.15, 0.15]) for (const dz of [-0.12, 0.14]) add(tube(x + dx, z + dz, 0.016, 0, 0.42, LEG));
  }
  // bed, nightstand, wardrobe
  add(box(10, 1.2, 1.88, 1.7, 0.08, 0.2, ...WOOD, 0.03), box(10.03, 1.23, 1.82, 1.64, 0.26, 0.2, ...PALE, 0.07), box(9.98, 1.2, 1.16, 1.7, 0.34, 0.16, 0x5f5d68, 0x777583, 0.07), box(11.82, 1.15, 0.07, 1.8, 0.06, 0.94, ...WOOD, 0.02));
  for (const z of [1.3, 2.1]) add(box(11.35, z, 0.42, 0.7, 0.44, 0.13, ...LINEN, 0.06));
  add(box(11.45, 3.05, 0.42, 0.42, 0, 0.46, ...WOOD, 0.02), box(7.3, 0.14, 2.1, 0.58, 0, 1.14, ...WOOD, 0.02));
  for (const x of [7.995, 8.695]) add(box(x, 0.715, 0.012, 0.012, 0.1, 0.95, 0x1c1712, 0x1c1712, 0.004));
  // bath
  for (const z of [7.15, 7.78]) add(box(7.05, z, 1.7, 0.1, 0, 0.54, ...PALE, 0.04));
  for (const x of [7.05, 8.65]) add(box(x, 7.15, 0.1, 0.73, 0, 0.54, ...PALE, 0.04));
  add(box(7.1, 7.2, 1.6, 0.62, 0, 0.2, ...PALE));
  // toilet, washbasin
  add(box(9.6, 5.35, 0.2, 0.5, 0, 0.78, ...PALE, 0.04), tube(9.36, 5.6, 0.2, 0.3, 0.1, ...PALE), tube(9.36, 5.6, 0.12, 0, 0.32, ...PALE));
  add(box(7.5, 5.02, 0.95, 0.45, 0, 0.72, CABINET, CABINET, 0.02), box(7.48, 5, 0.99, 0.49, 0.72, 0.05, ...PALE, 0.015), tube(7.97, 5.25, 0.17, 0.765, 0.01, 0x26262d, 0x2d2d35));
  return out;
}
