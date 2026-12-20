/**
 * 3D view: the plan as an architect's cut-away model, lit by its own Wi-Fi. The router's wave is computed per pixel on every
 * surface in world space, with the same wall-loss maps as the 2D field, so crests climb the walls and fade behind them.
 * The zones that sense movement are true Fresnel ellipsoids between the router and each sensor.
 */
import {
  AdditiveBlending, BackSide, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, CylinderGeometry, DataTexture, DirectionalLight, DoubleSide,
  Float32BufferAttribute, FrontSide, Group, HemisphereLight, LinearFilter, LineBasicMaterial, LineSegments, Material, Mesh, MeshBasicMaterial, MeshLambertMaterial, Object3D,
  PCFShadowMap, PerspectiveCamera, Plane, PlaneGeometry, PointLight, Raycaster, RedFormat, Scene as World, ShaderMaterial, SphereGeometry, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GH, GW, Pt, clamp, dist, lerp } from './plan';
import { fresnelRadii, LAMBDA } from './csi';
import { CRIMSON, GOLD, Scene } from './draw';
import { Figure } from './figure';
import { BH, BW, Field, TXH, TXW } from './field';
import { SEATS, WALL_H, box, doorLeaf, furniture, outfitted, tube, wallPart } from './model';

const FONT = "'Archivo Variable', Archivo, 'Segoe UI', system-ui, sans-serif";
const SENSOR_H = 1.05, ROUTER_H = 1, LAPTOP_H = 0.62, OBSIDIAN = 0x08080a, GOLD_HEX = 0xe0a150;
const HOME = { az: 0.3, el: 0.8, zoom: 1, x: 6, z: 4 };
const EL_MIN = 0.18, EL_MAX = 1.5;

/** Wave field shared by every lit surface. Walls sample half a step in front of themselves, so each side gets its own room's signal. */
const FIELD_GLSL = `
uniform vec3 fTx, fBody; uniform float fT, fOn, fAct, fGround;
uniform sampler2D fLossTx, fLossBody, fGlow, fHome;
varying vec3 vW; varying vec3 vN;
const float FK = 6.28318 / 0.52;
vec3 wifi(){
  vec2 uv = (vW.xz + vN.xz * .14 + 2.05) / vec2(16., 12.);
  vec2 e = smoothstep(vec2(-.12), vec2(.12), uv) * (1. - smoothstep(vec2(.88), vec2(1.12), uv));
  float r = distance(vW, fTx), q = distance(vW, fBody);
  float a = texture2D(fLossTx, uv).r / (1. + .2 * r), b = texture2D(fLossBody, uv).r * exp(-q * .5) * fOn * (.35 + .65 * fAct);
  float p1 = FK * r - fT * 4.2, p2 = FK * (distance(fTx, fBody) + q) - fT * 4.2;
  float c1 = pow(.5 + .5 * cos(p1), 7.), c2 = pow(.5 + .5 * cos(p2), 5.);
  float v = a * a * .15 + c1 * a * .26 + b * (.14 + .55 * c2) + sqrt(a * b) * (.5 + .5 * cos(p1 - p2)) * .16;
  float g = texture2D(fGlow, uv).r;
  vec3 gold = mix(vec3(.60, .36, .13), vec3(.96, .73, .40), clamp(v * 1.6, 0., 1.));
  vec3 c = (gold * v * .95 + vec3(.88, .63, .31) * g * .17) * e.x * e.y;
  return c * c * 1.25 + c * .06;
}`;

export class House3D {
  private renderer: WebGLRenderer;
  private world = new World(); private camera = new PerspectiveCamera(26, 1, 1, 90); private ray = new Raycaster();
  private ctx: CanvasRenderingContext2D;
  private txTex = DATA(TXW, TXH); private bodyTex = DATA(BW, BH); private seenTx = -1;
  private glow = sheet(); private home = sheet(); private glowKey = ''; private homeKey = '';
  private u = {
    fTx: { value: new Vector3() }, fBody: { value: new Vector3() }, fT: { value: 0 }, fOn: { value: 0 }, fAct: { value: 0 },
    fLossTx: { value: this.txTex }, fLossBody: { value: this.bodyTex }, fGlow: { value: this.glow.tex }, fHome: { value: this.home.tex },
  };
  private solid = this.lit(new MeshLambertMaterial({ vertexColors: true }), 0);
  private fixed = new Group(); private links = new Group(); private gear = new Group(); private ghost = new Group();
  private figure = new Figure(new MeshLambertMaterial({ color: GOLD, emissive: 0x4a2c0c }), new MeshLambertMaterial({ color: 0xffe9d2, emissive: 0x5c4a3a }));
  private aura = new PointLight(0xffb968, 0, 4.2, 1.4);
  private rings = [ripple(), ripple(), ripple()]; private marks = alertMarks(); private grid = gridLines();
  private bounce = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false }));
  private built = ''; private linked = ''; private geared = ''; private ghosted = ''; private labelled = '';
  private last = performance.now();
  /** The camera, and where it is easing to. */
  private cam = { ...HOME }; private goal = { ...HOME };
  private reach = 30; private shift = 0; private size = new Vector2(1, 1); private focused = false; private frame = 0;
  /** Height of whatever the pointer picked, so dragging it does not jump. */
  private held = 0;

  constructor(canvas: HTMLCanvasElement, private overlay: HTMLCanvasElement, private field: Field) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setClearColor(OBSIDIAN); this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = PCFShadowMap; this.renderer.shadowMap.autoUpdate = false;
    this.ctx = overlay.getContext('2d')!;
    const key = new DirectionalLight(0xf4efe8, 1.5); key.position.set(1.5, 13, -3); key.target.position.set(6, 0, 4.4); key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024); key.shadow.radius = 3; key.shadow.bias = -0.0012; key.shadow.normalBias = 0.03;
    Object.assign(key.shadow.camera, { left: -10, right: 10, top: 9, bottom: -9, near: 2, far: 26 });
    const fill = new DirectionalLight(0xaab2cc, 0.55); fill.position.set(4, 5, 14);      // keeps the near walls from going black
    const ground = new Mesh(new PlaneGeometry(70, 70), this.lit(new MeshLambertMaterial(), 1));
    ground.rotation.x = -Math.PI / 2; ground.position.set(6, 0, 4); ground.receiveShadow = true;
    this.bounce.geometry.setAttribute('position', new Float32BufferAttribute(new Float32Array(3 * 32), 3)); this.bounce.frustumCulled = false;
    this.world.add(key, key.target, fill, new HemisphereLight(0xb9bfd6, 0x2a2420, 1), this.aura, ground, this.fixed, this.links, this.gear, this.ghost, this.figure.root, ...this.rings, this.bounce, this.marks, this.grid);
  }

  /** Add the wave field to an ordinary lit material. */
  private lit(m: MeshLambertMaterial, ground: number): MeshLambertMaterial {
    m.onBeforeCompile = s => {
      Object.assign(s.uniforms, this.u, { fGround: { value: ground } });
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW; varying vec3 vN;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = (modelMatrix * vec4(transformed, 1.)).xyz; vN = normalize(mat3(modelMatrix) * normal);');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\n${FIELD_GLSL}`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          if (fGround > .5) {
            vec2 huv = (vW.xz + 2.05) / vec2(16., 12.); float home = huv.x > 0. && huv.y > 0. && huv.x < 1. && huv.y < 1. ? texture2D(fHome, huv).r : 0.;
            diffuseColor.rgb = mix(vec3(.0085, .0085, .0105), vec3(.036, .036, .043), smoothstep(.3, .7, home));
          }`)
        .replace('#include <opaque_fragment>', `outgoingLight += wifi();
          if (fGround > .5) outgoingLight = mix(vec3(.00242, .00242, .00304), outgoingLight, 1. - smoothstep(6.5, 15., distance(vW.xz, vec2(6., 4.))));
          #include <opaque_fragment>`);
    };
    return m;
  }

  /* ---------- building the model ---------- */

  private clear(g: Group): void {
    for (const c of [...g.children]) {
      c.traverse(o => { if (o instanceof Mesh || o instanceof LineSegments) { (o.geometry as BufferGeometry).dispose(); if (o.material !== this.solid) (o.material as Material).dispose(); } });
      g.remove(c);
    }
  }
  private merged(parts: BufferGeometry[], name = ''): Mesh { const m = new Mesh(mergeGeometries(parts), this.solid); m.castShadow = m.receiveShadow = true; m.name = name; return m; }

  private build(s: Scene): void {
    const plan = s.house.plan, hot = s.hover?.kind === 'wall' ? s.hover.id : s.hover?.kind === 'door' ? -s.hover.id : 0;
    const shape = JSON.stringify([s.house.plan.walls, s.house.plan.doors, s.house.plan.furnished]), key = `${shape}|${hot}`;
    if (key === this.built) return;
    this.built = key; this.clear(this.fixed); if (shape !== this.homeKey) { this.homeKey = shape; this.paintHome(s); }
    const parts = plan.walls.flatMap(w => {
      const out: BufferGeometry[] = []; let from = 0;
      for (const [a, b] of [...s.house.gaps(w), [1, 1] as const]) { if (a - from > 0.004) out.push(wallPart(w, from, a, w.id === hot)); from = Math.max(from, b); }
      return out;
    });
    for (const d of plan.doors) { const w = plan.walls.find(x => x.id === d.wall); if (w) parts.push(doorLeaf(w, d.t, d.w, d.id === -hot)); }
    if (parts.length) this.fixed.add(this.merged(parts, 'walls'));
    if (plan.furnished) this.fixed.add(this.merged(furniture()));
    const extra = outfitted(plan); if (extra.length) this.fixed.add(this.merged(extra));
  }
  /** Which part of the ground is floor. */
  private paintHome(s: Scene): void {
    const c = this.home.ctx; c.fillStyle = '#000'; c.fillRect(0, 0, GW, GH); this.home.tex.needsUpdate = true;
    for (const r of s.house.rooms) c.drawImage(r.mask, 0, 0);
    const d = c.getImageData(0, 0, GW, GH); for (let i = 0; i < d.data.length; i += 4) d.data[i] = d.data[i]! > 110 ? 255 : 0;
    c.putImageData(d, 0, 0);
  }

  /** Fresnel ellipsoids and the direct ray. Brightness drops at every wall they pass through. */
  private buildLinks(s: Scene): void {
    const { tx, rx } = s.house.plan, key = `${s.house.version}|${s.laptop}`; if (key === this.linked) return;
    this.linked = key; this.clear(this.links);
    rx.forEach((r, i) => {
      if (s.laptop && i > 0) return;
      const top = s.laptop ? LAPTOP_H + 0.1 : SENSOR_H, d = Math.max(0.3, Math.hypot(dist(tx, r), top - ROUTER_H)), group = new Group(), walls = s.house.crossings(tx, r);
      const pass = (t: number): number => { let db = 0; for (const w of walls) if (t > w.t) db += w.db; return Math.max(0.16, 10 ** (-db / 20)); };
      for (let n = 1; n <= 3; n++) {
        const f = fresnelRadii(d, n), g = new SphereGeometry(1, 28, n === 1 ? 56 : 40); g.rotateZ(-Math.PI / 2); g.scale(f.a, f.b, f.b);
        const p = g.getAttribute('position'), a = new Float32Array(p.count); for (let k = 0; k < p.count; k++) a[k] = pass(p.getX(k) / d + 0.5);
        g.setAttribute('pass', new BufferAttribute(a, 1));
        for (const side of n === 1 ? [BackSide, FrontSide] : [FrontSide]) group.add(new Mesh(g, shell(n, side)));
      }
      const steps = 120, at = new Float32Array(steps * 6), along = new Float32Array(steps * 2), a = new Float32Array(steps * 2);
      for (let k = 0; k < steps; k++) for (const e of [0, 1]) { const t = (k + e) / steps, j = k * 2 + e; at[j * 3] = (t - 0.5) * d; along[j] = t * d; a[j] = pass(t); }
      const ray = new BufferGeometry(); ray.setAttribute('position', new BufferAttribute(at, 3)); ray.setAttribute('along', new BufferAttribute(along, 1)); ray.setAttribute('pass', new BufferAttribute(a, 1));
      group.add(new LineSegments(ray, new ShaderMaterial({
        transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: { t: { value: 0 }, k: { value: 1 } },
        vertexShader: 'attribute float along,pass;varying float vA,vP;void main(){vA=along;vP=pass;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
        fragmentShader: 'varying float vA,vP;uniform float t,k;void main(){float d=step(fract((vA-t)*3.2),.5);gl_FragColor=vec4(vec3(1.,.82,.54)*vP*k*d,1.);}',
      })));
      const from = new Vector3(tx.x, ROUTER_H, tx.y), to = new Vector3(r.x, top, r.y);
      group.position.copy(from).lerp(to, 0.5); group.quaternion.setFromUnitVectors(new Vector3(1, 0, 0), to.sub(from).normalize());
      this.links.add(group);
    });
  }

  /** Router, sensors and the laptop. */
  private buildGear(s: Scene): void {
    const { tx, rx } = s.house.plan, hov = s.hover?.kind === 'tx' ? 'tx' : s.hover?.kind === 'rx' ? s.hover.id : '', key = [s.house.version, s.laptop, s.link, hov].join('|');
    if (key === this.geared) return;
    this.geared = key; this.clear(this.gear);
    const bright = (parts: BufferGeometry[]): Mesh => new Mesh(mergeGeometries(parts), new MeshBasicMaterial({ vertexColors: true }));
    const halo = (p: Pt): void => { const m = new Mesh(new CylinderGeometry(0.34, 0.34, 0.03, 48, 1, true), new MeshBasicMaterial({ color: 0xffffff, side: DoubleSide })); m.position.set(p.x, 0.03, p.y); this.gear.add(m); };
    this.gear.add(this.merged([tube(tx.x, tx.y, 0.03, 0, ROUTER_H - 0.08, 0x55555f), tube(tx.x, tx.y, 0.17, 0, 0.03, 0x3a3a44), box(tx.x - 0.2, tx.y - 0.13, 0.4, 0.26, ROUTER_H - 0.08, 0.08, 0xe0e0e8, 0xffffff, 0.03)], 'tx'));
    this.gear.add(bright([box(tx.x - 0.1, tx.y + 0.128, 0.2, 0.012, ROUTER_H - 0.05, 0.018, GOLD_HEX, GOLD_HEX, 0.005), ...[-0.15, 0.15].map(x => tube(tx.x + x, tx.y - 0.09, 0.014, ROUTER_H, 0.3, GOLD_HEX))]));
    if (hov === 'tx') halo(tx);
    rx.forEach((r, i) => {
      if (s.laptop && i > 0) return;
      if (s.laptop) {                                                   // built facing +x at the origin, then turned toward the router
        const face = -Math.atan2(tx.y - r.y, tx.x - r.x), place = (g: BufferGeometry): BufferGeometry => { g.rotateY(face); g.translate(r.x, LAPTOP_H, r.y); return g; };
        const lid = (g: BufferGeometry): BufferGeometry => { g.rotateZ(0.28); g.translate(-0.18, 0.02, 0); return place(g); };
        this.gear.add(this.merged([
          place(box(-0.3, -0.42, 0.6, 0.84, -0.05, 0.05, 0x4a3c2e, 0x69543d, 0.015)), tube(r.x, r.y, 0.035, 0, LAPTOP_H - 0.05, 0x3a3a44), tube(r.x, r.y, 0.22, 0, 0.03, 0x3a3a44),
          place(box(-0.18, -0.26, 0.36, 0.52, 0, 0.024, 0x9c9ca8, 0xb9b9c3, 0.01)), lid(box(-0.012, -0.26, 0.024, 0.52, 0, 0.36, 0xb9b9c3, 0xd6d6de, 0.008)),
        ], 'rx'), bright([lid(box(0.013, -0.235, 0.006, 0.47, 0.025, 0.31, GOLD_HEX, GOLD_HEX, 0.002))]));
      } else {
        this.gear.add(this.merged([tube(r.x, r.y, 0.022, 0, SENSOR_H - 0.06, 0x55555f), tube(r.x, r.y, 0.12, 0, 0.025, 0x3a3a44), box(r.x - 0.15, r.y - 0.15, 0.3, 0.3, SENSOR_H - 0.06, 0.1, 0x2a2a32, 0x3a3a45, 0.03)], 'rx'),
          bright([box(r.x - 0.075, r.y - 0.075, 0.15, 0.15, SENSOR_H + 0.035, 0.02, i === s.link ? GOLD_HEX : 0xe6e6ec, undefined, 0.008)]));
      }
      if (hov === r.id) halo(r);
    });
  }

  /** Walls, doors and corners that are being placed. */
  private buildGhost(s: Scene): void {
    const key = JSON.stringify([s.draft, s.ghostDoor && [s.ghostDoor.wall.id, s.ghostDoor.t], s.hover?.kind === 'corner' ? s.hover.at : 0]); if (key === this.ghosted) return;
    this.ghosted = key; this.clear(this.ghost);
    const show = (g: BufferGeometry): Mesh => { const m = new Mesh(g, new MeshBasicMaterial({ color: GOLD, transparent: true, opacity: 0.7 })); this.ghost.add(m); return m; };
    if (s.draft && dist(s.draft.a, s.draft.b) > 0.02) show(wallPart({ id: 0, ...s.draft, ext: false }, 0, 1, true));
    if (s.ghostDoor) show(doorLeaf(s.ghostDoor.wall, s.ghostDoor.t, 0.9, true));
    if (s.hover?.kind === 'corner') show(new CylinderGeometry(0.13, 0.13, WALL_H + 0.08, 24)).position.set(s.hover.at.x, (WALL_H + 0.08) / 2, s.hover.at.y);
  }

  /* ---------- camera ---------- */

  /** Closest distance at which the whole house fits between the panels. */
  fit(w: number, h: number, side: number, top: number, bottom: number): void {
    if (!w || !h) return;
    this.size.set(w, h); this.camera.aspect = w / h; this.camera.clearViewOffset();
    const corners: Vector3[] = []; for (const x of [-0.3, 12.3]) for (const z of [-0.3, 8.3]) for (const y of [0, WALL_H]) corners.push(new Vector3(x, y, z));
    let near = 8, far = 80, y0 = 0, y1 = 0;
    for (let i = 0; i < 18; i++) {
      const mid = (near + far) / 2; this.aim({ ...HOME, zoom: mid }, 1); let x = 0; y0 = 1; y1 = -1;
      for (const b of corners) { const p = b.clone().project(this.camera); x = Math.max(x, Math.abs(p.x)); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
      if (x < 1 - side * 2 / w && (y1 - y0) / 2 * h < h - top - bottom) far = mid; else near = mid;
    }
    this.reach = far; this.shift = (top - bottom) / 2 + (y0 + y1) / 4 * h;
  }
  private aim(p: typeof HOME, reach: number): void {
    const c = this.camera, d = reach * p.zoom;
    c.position.set(p.x + Math.sin(p.az) * Math.cos(p.el) * d, Math.sin(p.el) * d, p.z + Math.cos(p.az) * Math.cos(p.el) * d); c.lookAt(p.x, 0, p.z); c.updateProjectionMatrix(); c.updateMatrixWorld();
  }
  orbit(dx: number, dy: number): void { this.goal.az -= dx * 0.006; this.goal.el = clamp(this.goal.el + dy * 0.005, EL_MIN, EL_MAX); }
  zoom(by: number): void { this.goal.zoom = clamp(this.goal.zoom * by, 0.35, 1.6); }
  reset(): void { const turns = Math.round((this.goal.az - HOME.az) / (2 * Math.PI)) * 2 * Math.PI; this.goal = { ...HOME, zoom: this.base, az: HOME.az + turns }; }
  private base = 1;
  /** Starting distance: 1 shows the default house, less moves in on a smaller one. */
  start(zoom: number): void { if (Math.abs(this.goal.zoom - this.base) < 0.02) this.goal.zoom = zoom; this.base = zoom; }
  /** True when the user has turned or zoomed away from the starting view. */
  get moved(): boolean { const g = this.goal, a = g.az - HOME.az; return Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) > 0.02 || Math.abs(g.el - HOME.el) > 0.02 || (!this.focused && Math.abs(g.zoom - this.base) > 0.02); }

  /* ---------- pointer ---------- */

  /** Plan position under the pointer. Walls, devices and the person are picked where they are seen, everything else on the floor. */
  toPlan(x: number, y: number, holding: boolean): Pt {
    this.ray.setFromCamera(new Vector2(x / this.size.x * 2 - 1, 1 - y / this.size.y * 2), this.camera);
    if (!holding) {
      const who = this.figure.root, seen: Object3D[] = [...this.fixed.children, ...this.gear.children].filter(c => c.name); if (who.visible) seen.push(who);
      const hit = this.ray.intersectObjects(seen, true)[0]; this.held = hit?.point.y ?? 0;
      if (hit) {
        let o: Object3D | null = hit.object; while (o && o !== who) o = o.parent;
        return o ? { x: who.position.x, y: who.position.z } : { x: hit.point.x, y: hit.point.z };
      }
    }
    const p = this.ray.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), -this.held), new Vector3());
    return p ? { x: p.x, y: p.z } : { x: 99, y: 99 };
  }
  /** Screen pixels per metre around the middle of the house. */
  get scale(): number { return this.size.y / (2 * Math.tan(this.camera.fov * Math.PI / 360) * this.reach * this.cam.zoom); }

  /* ---------- drawing ---------- */

  draw(s: Scene, focus: Pt | null): void {
    const t = performance.now(), dt = Math.min(0.1, (t - this.last) / 1000); this.last = t;
    const v = s.view, ratio = Math.min(1.1, devicePixelRatio || 1) * v.quality, size = this.renderer.getSize(new Vector2());
    if (size.x !== v.w || size.y !== v.h || this.renderer.getPixelRatio() !== ratio) { this.renderer.setPixelRatio(ratio); this.renderer.setSize(v.w, v.h, false); }
    this.follow(s, dt);
    this.build(s); this.buildLinks(s); this.buildGear(s); this.buildGhost(s); this.grid.visible = s.editing;
    this.textures(s, focus);
    const u = this.u, tx = s.house.plan.tx, b = s.body?.present ? s.body : null;
    u.fTx.value.set(tx.x, ROUTER_H, tx.y); if (focus) u.fBody.value.set(focus.x, b ? 0.25 + b.z * 0.75 : 0.7, focus.y);
    u.fT.value = s.time; u.fOn.value = focus ? 1 : 0; u.fAct.value = s.activity;
    s.channel.links.forEach((l, i) => {
      const hot = Math.min(1, Math.sqrt(l.variance / 0.02)), power = (i === s.link ? 0.85 : 0.36) + 0.25 * hot;
      for (const m of (this.links.children[i]?.children ?? []) as Mesh<BufferGeometry, ShaderMaterial>[]) { const q = m.material.uniforms; q.k!.value = power; if (q.hot) q.hot.value = hot; if (q.t) q.t.value = s.still ? 0 : s.time * 0.9; }
    });
    this.bounces(s, b); this.person(s, b, dt);
    this.renderer.shadowMap.needsUpdate = this.frame++ % 2 === 0;       // every other frame is enough for a walking pace
    this.renderer.render(this.world, this.camera); this.labels(s);
  }

  /** Ease the camera. A fall pulls it toward the person, and dismissing the alert lets it back out. */
  private follow(s: Scene, dt: number): void {
    const g = this.goal, e = s.alert;
    if (e && !this.focused) { this.focused = true; g.x = 6 + (e.at.x - 6) * 0.5; g.z = 3.1 + (e.at.y - 4) * 0.5;      // a little high, so the alert panel does not cover it
      g.zoom = Math.min(g.zoom, 0.78 * this.base); }
    if (!e && this.focused) { this.focused = false; g.x = HOME.x; g.z = HOME.z; g.zoom = Math.max(g.zoom, this.base); }
    const k = s.still ? 1 : 1 - Math.exp(-dt * (this.focused ? 2.6 : 9));
    for (const f of ['az', 'el', 'zoom', 'x', 'z'] as const) this.cam[f] += (g[f] - this.cam[f]) * k;
    this.camera.setViewOffset(s.view.w, s.view.h, 0, -this.shift, s.view.w, s.view.h); this.aim(this.cam, this.reach);
  }

  private textures(s: Scene, focus: Pt | null): void {
    const f = this.field, load = (t: DataTexture, from: Uint8Array): void => { (t.image.data as Uint8Array).set(from); t.needsUpdate = true; };
    if (f.txVersion !== this.seenTx) { this.seenTx = f.txVersion; load(this.txTex, f.txData); }
    if (focus && f.follow(s.house, focus)) load(this.bodyTex, f.bodyData);
    const key = `${this.homeKey}|${s.glow.map(g => g.toFixed(2)).join()}`; if (key === this.glowKey) return;
    this.glowKey = key; const c = this.glow.ctx; c.globalAlpha = 1; c.fillStyle = '#000'; c.fillRect(0, 0, GW, GH);
    s.house.rooms.forEach((r, i) => { const g = s.glow[i] ?? 0; if (g > 0.01) { c.globalAlpha = Math.min(1, g); c.drawImage(r.mask, 0, 0); } });
    this.glow.tex.needsUpdate = true;
  }

  /** The path off the body, while it is close enough to disturb a link. */
  private bounces(s: Scene, b: Scene['body']): void {
    const p = this.bounce.geometry.getAttribute('position'), { tx, rx } = s.house.plan; let n = 0, hot = 0;
    if (b) s.channel.links.forEach((l, i) => {
      const r = rx[i], h = Math.min(1, Math.sqrt(l.variance / 0.02)); if (!r || h < 0.15 || l.excess > LAMBDA * 4 || n > 28) return;
      const y = 0.2 + b.z * 0.85; hot = Math.max(hot, h);
      for (const [px, py, pz] of [[tx.x, ROUTER_H, tx.y], [b.x, y, b.y], [b.x, y, b.y], [r.x, SENSOR_H, r.y]] as const) p.setXYZ(n++, px, py, pz);
    });
    this.bounce.visible = n > 0; this.bounce.geometry.setDrawRange(0, n); p.needsUpdate = true; this.bounce.material.opacity = 0.4 * hot;
  }

  private ring(i: number, at: Pt | null, color: string, reach: number, alpha: number, t: number, solid = 0): void {
    const m = this.rings[i]!, u = m.material.uniforms; m.visible = at !== null && alpha > 0.02; if (!at) return;
    m.position.set(at.x, 0.015, at.y); m.scale.setScalar(reach); (u.c!.value as Color).set(color).convertLinearToSRGB(); u.t!.value = t; u.a!.value = alpha; u.solid!.value = solid;
  }
  private person(s: Scene, b: Scene['body'], dt: number): void {
    const f = this.figure, e = s.alert, beat = s.still ? 0.5 : 0.5 + 0.5 * Math.sin(this.last / 1000 * 6), t = s.still ? 0.5 : s.time;
    f.root.visible = b !== null; f.cloth.color.set(e ? CRIMSON : GOLD); f.cloth.emissive.set(e ? 0x5a1010 : 0x4a2c0c);
    if (b) {
      const seat = s.house.plan.furnished ? SEATS.find(q => b.x > q.x0 && b.x < q.x1 && b.y > q.y0 && b.y < q.y1)?.h ?? 0 : 0;
      f.pose(b, dt * s.rate, seat, s.still ? 0 : Math.sin(s.time * Math.PI * 2 * b.breathHz));
    }
    const at = e?.at ?? b ?? s.zone; this.aura.visible = at !== null;
    if (at) { this.aura.position.set(at.x, b ? 0.5 + b.z * 0.6 : 0.9, at.y); this.aura.color.set(e ? CRIMSON : 0xffb968); this.aura.intensity = e ? 3 + 2 * beat : b ? 1.3 + 2.2 * s.activity : 2.6 * s.activity; }
    const me = s.carried ? s.house.plan.rx[0] ?? null : null;
    this.ring(0, e ? null : b, GOLD, 1.5, 0.25 + 0.6 * s.activity, t * 0.35);
    this.ring(1, e ? null : me ?? s.zone, me ? '#FFFFFF' : GOLD, me ? 1.2 : 2.4, me ? 0.9 : 0.8 * s.activity, t * 0.4);
    this.ring(2, e?.at ?? null, CRIMSON, 2, 1, s.still ? 0.5 : this.last / 2000, 0.6 + 0.4 * beat);
    this.marks.visible = e !== null; if (e) this.marks.position.set(e.at.x, 0, e.at.y);
  }

  /* ---------- names, drawn flat over the model ---------- */

  private labels(s: Scene): void {
    const v = s.view, W = Math.round(v.w * v.dpr), H = Math.round(v.h * v.dpr), c = this.ctx, { tx, rx } = s.house.plan;
    const spot = (x: number, y: number, z: number): { x: number; y: number } => { const p = new Vector3(x, y, z).project(this.camera); return { x: (p.x + 1) / 2 * v.w, y: (1 - p.y) / 2 * v.h }; };
    const b = s.body?.present ? s.body : null, head = b && spot(b.x, 0.3 + b.z * 1.45, b.y), feet = b && spot(b.x, 0, b.y);
    const key = [W, H, head && `${Math.round(head.x / 6)},${Math.round(head.y / 6)}`, ...this.camera.matrixWorldInverse.elements.map(e => e.toFixed(3)), s.house.version, s.link, s.laptop, s.alert?.room, document.fonts?.status, JSON.stringify(s.draft), ...s.rooms.map(r => r.status)].join('|');
    if (key === this.labelled) return;
    this.labelled = key; if (this.overlay.width !== W || this.overlay.height !== H) { this.overlay.width = W; this.overlay.height = H; }
    c.setTransform(v.dpr, 0, 0, v.dpr, 0, 0); c.clearRect(0, 0, v.w, v.h); c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round'; c.lineWidth = 4; c.strokeStyle = 'rgba(8,8,10,.85)';
    /** Space already used by a name, so names never cover each other while the house turns. */
    const used: { x: number; y: number; w: number; h: number }[] = [];
    const write = (txt: string, x: number, y: number, px: number, weight: number, color: string): void => { c.font = `${weight} ${px}px ${FONT}`; c.fillStyle = color; c.strokeText(txt, x, y); c.fillText(txt, x, y); };
    const width = (txt: string, px: number, weight: number): number => { c.font = `${weight} ${px}px ${FONT}`; return c.measureText(txt).width + 8; };
    /** The first offset that leaves the name clear, or null. */
    const clear = (x: number, y: number, w: number, h: number, offsets: number[]): number | null => {
      for (const dy of offsets) if (!used.some(u => Math.abs(u.x - x) * 2 < u.w + w && Math.abs(u.y - y - dy) * 2 < u.h + h)) { used.push({ x, y: y + dy, w, h }); return dy; }
      return null;
    };
    const scale = this.scale, px = clamp(scale * 0.24, 12, 19), small = clamp(scale * 0.18, 11, 14), sub = Math.max(12, px * 0.82), tall = px * 2.4;
    s.house.rooms.map((r, i) => ({ r, st: s.rooms[i] })).sort((a, b) => Number(b.r.name === s.alert?.room) - Number(a.r.name === s.alert?.room)).forEach(({ r, st }) => {
      if (!st) return;
      const here = st.status !== 'Vacant' && st.status !== 'Not covered' && st.status !== 'No Movement' && st.status !== 'Laptop Here', fallen = s.alert?.room === r.name, state = fallen ? 'Fall detected' : st.status;
      const spotted = fallen && s.alert ? spot(s.alert.at.x, 0, s.alert.at.y + (s.house.rooms[s.house.roomAt({ x: s.alert.at.x, y: s.alert.at.y + 1.3 })]?.name === r.name || s.house.rooms[s.house.roomAt({ x: s.alert.at.x, y: s.alert.at.y - 1.3 })]?.name !== r.name ? 1.3 : -1.3)) : spot(r.at.x, 0, r.at.y);      // keep clear of the alert ring
      const wide = Math.max(width(r.name, px, 600), width(state, sub, 500)) / 2, below = feet ? feet.y + px * 0.9 : 0;
      const under = head && feet && !fallen && Math.abs(head.x - spotted.x) < wide + px && below > spotted.y && head.y < spotted.y + px * 2;       // sit under the person's feet rather than behind them
      const at = under ? { x: spotted.x, y: below } : spotted;
      const dy = clear(at.x, at.y + px * 0.55, Math.max(width(r.name, px, 600), width(state, sub, 500)), tall, [0, tall * 0.5, -tall * 0.5, tall, -tall]); if (dy === null) return;
      write(r.name, at.x, at.y + dy, px, 600, '#FFFFFF'); write(state, at.x, at.y + dy + px * 1.15, sub, 500, fallen ? CRIMSON : here ? GOLD : '#A3A3AE');
    });
    if (scale > 34) {                                                   // small screens keep the devices and drop their names
      const device = (txt: string, x: number, top: number, z: number, weight: number, color: string): void => {
        const a = spot(x, top, z), dy = clear(a.x, a.y, width(txt, small, weight), small * 1.3, [-small - 3, small + 9]); if (dy !== null) write(txt, a.x, a.y + dy, small, weight, color);
      };
      device('Router', tx.x, ROUTER_H + 0.3, tx.y, 600, GOLD);
      rx.forEach((r, i) => { if (!s.laptop || i === 0) device(s.laptop ? 'Laptop' : `Sensor ${i + 1}`, r.x, s.laptop ? LAPTOP_H + 0.38 : SENSOR_H, r.y, 500, i === s.link ? GOLD : '#E6E6EC'); });
    }
    if (s.draft && dist(s.draft.a, s.draft.b) > 0.2) { const p = lerp(s.draft.a, s.draft.b, 0.5), a = spot(p.x, WALL_H, p.y); write(`${dist(s.draft.a, s.draft.b).toFixed(1)} m`, a.x, a.y - 14, 14, 600, '#FFFFFF'); }
  }
  /** Draw the names again after the 2D plan has used the same layer. */
  refresh(): void { this.labelled = ''; this.last = performance.now(); }
  /** Test handle: work in the last frame and where the camera is. */
  get stats(): object { const { calls, triangles } = this.renderer.info.render; return { calls, triangles, ...this.cam }; }
}

/* ---------- small parts ---------- */

function DATA(w: number, h: number): DataTexture {
  const t = new DataTexture(new Uint8Array(w * h), w, h, RedFormat); t.minFilter = t.magFilter = LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true; return t;
}
/** A small canvas, one pixel per plan cell, read by the surface shader. */
function sheet(): { ctx: CanvasRenderingContext2D; tex: CanvasTexture } {
  const c = document.createElement('canvas'); c.width = GW; c.height = GH;
  const tex = new CanvasTexture(c); tex.flipY = false; tex.generateMipmaps = false; tex.minFilter = LinearFilter;
  return { ctx: c.getContext('2d', { willReadFrequently: true })!, tex };
}
/** A translucent shell that is brightest at its rim, so its volume reads from any angle. */
function shell(n: number, side: typeof FrontSide | typeof BackSide): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, side, blending: AdditiveBlending, uniforms: { k: { value: 1 }, hot: { value: 0 }, n: { value: n } },
    vertexShader: 'attribute float pass;varying float vP;varying vec3 vNn,vV;void main(){vP=pass;vec4 m=modelViewMatrix*vec4(position,1.);vNn=normalize(normalMatrix*normal);vV=normalize(-m.xyz);gl_Position=projectionMatrix*m;}',
    fragmentShader: 'varying float vP;varying vec3 vNn,vV;uniform float k,hot,n;void main(){float rim=pow(1.-abs(dot(normalize(vNn),normalize(vV))),3.2);float v=n<1.5?rim*.5+.035+.16*hot:rim*(.2/n);gl_FragColor=vec4(vec3(.94,.70,.40)*v*k*vP,1.);}',
  });
}
/** Rings spreading over the floor from whatever is moving. */
function ripple(): Mesh<PlaneGeometry, ShaderMaterial> {
  const m = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({
    transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: { c: { value: new Color() }, t: { value: 0 }, a: { value: 0 }, solid: { value: 0 } },
    vertexShader: 'varying vec2 vP;void main(){vP=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `varying vec2 vP;uniform vec3 c;uniform float t,a,solid;void main(){float r=length(vP);if(r>1.)discard;float u=(r-.12)/.88,f=fract((u-t)*3.),w=.12;
      float ring=smoothstep(1.-w*2.,1.-w,f)*(1.-smoothstep(1.-w,1.,f))*step(0.,u)*pow(1.-max(u,0.),1.3),s=solid*(1.-smoothstep(.012,.035,abs(r-.45)));
      gl_FragColor=vec4(c*(ring*a+s+.12*a*pow(1.-r,2.)),1.);}`,
  }));
  m.rotation.x = -Math.PI / 2; m.renderOrder = 2; m.visible = false; return m;
}
function alertMarks(): Mesh {
  const parts = [0, 1, 2, 3].map(i => { const g = new BoxGeometry(0.34, 0.03, 0.05); g.translate(1.2, 0.02, 0); g.rotateY(i * Math.PI / 2); return g; });
  const m = new Mesh(mergeGeometries(parts), new MeshBasicMaterial({ color: CRIMSON })); m.visible = false; return m;
}
function gridLines(): LineSegments {
  const p: number[] = [];
  for (let x = -1; x <= 13; x += 0.5) p.push(x, 0.008, -1, x, 0.008, 9);
  for (let y = -1; y <= 9; y += 0.5) p.push(-1, 0.008, y, 13, 0.008, y);
  const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(p, 3));
  const l = new LineSegments(g, new LineBasicMaterial({ color: 0x3a3a46 })); l.visible = false; return l;
}
