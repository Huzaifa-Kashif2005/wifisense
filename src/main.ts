/** Wires the simulation, live bridge, detection and interface together. */
import { animate } from 'motion/mini';
import { createIcons, Cable, ChevronUp, Cpu, DoorOpen, Eraser, Move, Pause, PencilRuler, Play, ShieldCheck, Undo2, Volume2, VolumeX, X } from 'lucide';
import { House, Plan, Pt, clamp, dist } from './plan';
import { Channel, HISTORY, RATE, SUBCARRIERS, perlin } from './csi';
import { Player, SCENARIOS, ScenarioId } from './scenario';
import { FallEngine, FallEvent, RoomState, Status, confidence, DROP_THRESHOLD, MOTION_THRESHOLD, NOISE_FLOOR, STILL_NEEDED } from './detect';
import { Field, View } from './field';
import { PlanLayer, Scene, GOLD } from './draw';
import { Strip, Trace } from './strip';
import { Editor, Tool } from './editor';
import { Bridge, Frame } from './bridge';
import { Chime } from './chime';
import { RoomFinder } from './rooms';
import { HouseBuilder } from './builder';
import { Tuner, Tuned } from './tune';
import { Crowd } from './crowd';
import { espTrace, laptopTrace, TRACE_BOX } from './why';
import { House3D } from './house3d';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
/** Real seconds. Live readings use this, because the simulation clock slows down in a background tab. */
const wall = (): number => performance.now() / 1000;
const DT = 1 / RATE, GAUGE_MAX = 3.2;
const calm = matchMedia('(prefers-reduced-motion: reduce)');

createIcons({ icons: { Cable, ChevronUp, Cpu, DoorOpen, Eraser, Move, Pause, PencilRuler, Play, ShieldCheck, Undo2, Volume2, VolumeX, X } });

const house = new House(Editor.load()), channel = new Channel(), player = new Player(), engine = new FallEngine(), chime = new Chime();
const field = new Field($<HTMLCanvasElement>('field')), plan = new PlanLayer($<HTMLCanvasElement>('plan')), strip = new Strip($<HTMLCanvasElement>('csi'));

let live = false, playing = true, speed = 1, now = 0, pending = 0;
let trace: Trace = 'amplitude', pinned: number | null = null, shown = 0;
let alert: FallEvent | null = null, impactMark: number | null = null;
let rooms: RoomState[] = [], glow: number[] = [], outside: RoomState = vacant();
let stillFor = 0, occupied = -1, activity = 0, breath = { bpm: 0, quality: 0 }, moving = false;

function vacant(): RoomState { return { status: 'Vacant', variance: NOISE_FLOOR, confidence: 0.97, emptyFor: 99 }; }

/* ---------- live hardware ---------- */

const mean = new Float32Array(SUBCARRIERS), phaseMean = new Float32Array(SUBCARRIERS);
const devNow = new Float32Array(SUBCARRIERS), phaseNow = new Float32Array(SUBCARRIERS);
/** Signal-strength history for the laptop mode: one point per change, in dashboard seconds. */
let signal: { t: number; dbm: number }[] = [];
const SIGNAL_SPAN = 60;
/** Laptop mode: movement shows when the swing passes quiet + this many dB, and clears at 80% of that. */
const SENSE = { low: 3, medium: 1.8, high: 0.9 } as const;
type Sense = keyof typeof SENSE;
const SENSE_KEY = 'wifisense.sensitivity';
let sense: Sense = 'medium';
try { const s = localStorage.getItem(SENSE_KEY); if (s && s in SENSE) sense = s as Sense; } catch { /* storage unavailable: start at medium */ }
/** Threshold measured in the user's own room. Replaces the sensitivity setting until one is chosen again. */
const TUNED_KEY = 'wifisense.tuned.v2';
let tuned: Tuned | null = null, tuner: Tuner | null = null;
try { const t = JSON.parse(localStorage.getItem(TUNED_KEY) ?? 'null') as Tuned | null; if (t && [t.a, t.b, t.on, t.off, t.caught, t.wrong].every(Number.isFinite)) tuned = t; } catch { /* none saved */ }
/** True after a failed movement test: showing guesses there would be wrong as often as right, so movement stays off. */
const FAILED_KEY = 'wifisense.movement-off';
let failed = false; try { failed = localStorage.getItem(FAILED_KEY) === '1' && !tuned; } catch { /* not saved */ }
function setFailed(v: boolean): void { failed = v; try { if (v) localStorage.setItem(FAILED_KEY, '1'); else localStorage.removeItem(FAILED_KEY); } catch { /* not saved */ } }
function setTuned(t: Tuned | null): void { tuned = t; try { if (t) localStorage.setItem(TUNED_KEY, JSON.stringify(t)); else localStorage.removeItem(TUNED_KEY); } catch { /* not saved */ } }
/** How unusual all nearby networks are right now, 1 being normal. */
const crowd = new Crowd(); let stir = 1;
let frame: Frame | null = null, node = 0, fallLatched = false, lastMotion = -1e9;
const covered = new Set<number>();

/** Stretch or squeeze any subcarrier count onto the 48 rows of the display. */
const resample = (src: number[], k: number): number => {
  const p = k / (SUBCARRIERS - 1) * (src.length - 1), i = Math.floor(p);
  return src[i]! + ((src[i + 1] ?? src[i]!) - src[i]!) * (p - i);
};

function onFrame(f: Frame): void {
  const first = frame === null; frame = f;
  node = clamp(Math.round(f.node ?? 1) - 1, 0, channel.links.length - 1); covered.add(node);
  if (f.source === 'rssi') {
    if (f.nets) crowd.hear(wall(), f.nets);
    const on = wall() - lastMotion < 0.6, swing = f.spreadDb ?? 0, others = crowd.score(wall()), k = on ? 0.8 : 1; stir = others ?? 1;
    // Tested rule when there is one. Otherwise the router's signal must swing and the other networks agree, or all of them must be well off.
    const over = tuned ? (swing * tuned.a + stir * tuned.b - (on ? tuned.off : tuned.on)) / (tuned.a || tuned.b)
      : Math.max(stir > 1.2 * k || others === null ? swing - ((f.quietDb ?? 1) + SENSE[sense]) * k : -1, stir - (1.6 + SENSE[sense] / 2) * k);
    f.motionScore = over > 0 && !f.learningMs && !failed ? clamp(0.35 + over / 4, 0, 1) : 0;
    if (signal.at(-1)?.dbm !== f.rssi) signal.push({ t: wall(), dbm: f.rssi });
    while (signal.length > 1 && signal[1]!.t < wall() - SIGNAL_SPAN) signal.shift();
    devNow.fill(0); if (f.motionScore > 0.25) lastMotion = wall();
    if (tuner) tuneStep(swing, others);
    if (first) { pinned = 0; if (auto) openMap(); paintControls(); paintBridge(); }
    if (f.nets && ownPlan) {
      const before = finder.current;
      if (finder.hear(performance.now(), f.nets, f.rssi)) {
        if (finder.motion === 'still' && finder.current !== before) { if (before) { settledAt = wall(); say(`Laptop is now in ${finder.current!.name}.`); } }
        stand();
      }
    }
    if (finder.scan) scanStep();
    return;                                   // too coarse for breathing or falls, so never feed those
  }
  let level = 0;
  for (let k = 0; k < SUBCARRIERS; k++) { const v = resample(f.subcarriers, k); mean[k]! += (v - mean[k]!) * (first ? 1 : 0.01); level += Math.abs(mean[k]!); }
  level = level / SUBCARRIERS || 1;
  for (let k = 0; k < SUBCARRIERS; k++) {
    devNow[k] = (resample(f.subcarriers, k) - mean[k]!) / level;
    if (f.phase) { const p = resample(f.phase, k); phaseMean[k]! += (p - phaseMean[k]!) * (first ? 1 : 0.01); phaseNow[k] = p - phaseMean[k]!; }
  }
  if (f.motionScore > 0.25) lastMotion = wall();
  if (f.fallFlag && !fallLatched && !alert) {
    const exact = f.x !== undefined && f.y !== undefined, at = exact ? { x: f.x!, y: f.y! } : sensorSpot();
    raise({
      at, room: roomName(house.roomAt(at)), when: new Date(), peak: f.dropVelocity ?? null,
      duration: f.impactMs === undefined ? null : f.impactMs / 1000, approximate: !exact, sample: channel.count,
    });
  }
  fallLatched = f.fallFlag;
}
/* ---------- automatic map (laptop mode) ---------- */

const AUTO_KEY = 'wifisense.automap';
let disk: Storage | null = null;
try { disk = localStorage; } catch { /* storage unavailable */ }
const finder = new RoomFinder(disk), builder = new HouseBuilder(disk);
let auto = disk?.getItem(AUTO_KEY) !== 'off';
/** The user's own floorplan, set aside while the house built from Wi-Fi is showing. Null when it is not. */
let ownPlan: Plan | null = null, settledAt = -1e9, target: Pt = { x: 8, y: 4 };
/** Which controls show under that house, and the room being dragged and the one under it. */
let bar: 'home' | 'name' | 'scan' | 'pick' | 'arrange' = 'home', held: string | null = null, over: string | null = null;

function openMap(): void {
  if (ownPlan) return;
  ownPlan = house.plan; finder.restart(); editor.cancel(); editor.tool = 'move'; bar = 'home';
  syncMap(false, true);
}
function closeMap(): void {
  if (!ownPlan) return;
  house.plan = ownPlan; ownPlan = null; finder.scan = null; held = over = null; bar = 'home'; house.rebuild(); model?.start(1); editorChanged();
}
/** Build the house again from the scanned rooms. `fresh` after a scan, `jump` to skip sliding the laptop across. */
function syncMap(fresh: boolean, jump = false): void {
  const list = finder.rooms, from = house.plan.rx[0] ?? target;
  builder.arrange(list.map(r => ({ name: r.name, dbm: r.dbm })), (i, j) => finder.apart(list[i]!, list[j]!), fresh);
  stand(); house.plan = builder.plan(jump ? target : from); house.rebuild(); model?.start(builder.zoom); editorChanged();
}
function stand(): void { if (finder.current || !finder.rooms.length) target = builder.spot(finder.current?.name ?? ''); paintControls(); }
function setAuto(on: boolean): void {
  auto = on; try { disk?.setItem(AUTO_KEY, on ? 'on' : 'off'); } catch { /* not saved */ }
  if (on && weak()) openMap(); else closeMap();
  paintControls();
}
/** Slide the laptop to its room. */
function glide(): void {
  const r = house.plan.rx[0]; if (!ownPlan || !r) return;
  const d = dist(r, target); if (d < 0.004) return;
  const k = calm.matches || d < 0.02 ? 1 : 0.06;
  r.x += (target.x - r.x) * k; r.y += (target.y - r.y) * k; house.version++; channel.retune(house);
}
/** Movement cannot be judged while the laptop is carried, nor until its window of readings is clean again. */
const unsettled = (): boolean => ownPlan !== null && (finder.scan !== null || (finder.rooms.length > 0 && (finder.motion !== 'still' || wall() - settledAt < 9)));

/* Scanning: name the room, then collect readings while walking around in it. */
const USUAL = ['Living Room', 'Kitchen', 'Bedroom', 'Bathroom', 'Hallway'];
function setBar(next: typeof bar): void {
  bar = next; held = over = null;
  if (next === 'name') {
    $('scan-names').replaceChildren(); $<HTMLInputElement>('scan-name').value = '';
    const beds = finder.rooms.filter(r => /^bedroom/i.test(r.name)).length;
    for (const n of USUAL.map(n => n === 'Bedroom' && beds ? `Bedroom ${beds + 1}` : n).filter(n => !finder.named(n))) button($('scan-names'), n, 'tool', {}, () => startScan(n));
  }
  if (next === 'pick') { $('pick-names').replaceChildren(); for (const r of finder.rooms) button($('pick-names'), r.name, 'tool', {}, () => { finder.correct(r); settledAt = wall(); setBar('home'); stand(); say(`Thanks. This signal now counts as ${r.name}.`); }); }
  paintControls();
}
function startScan(name: string): void { if (!name.trim()) return; finder.begin(performance.now(), name); setBar('scan'); scanStep(); }
function scanStep(): void {
  const left = finder.left(performance.now()), name = finder.scan!.name;
  if (left === null) { finder.scan = null; setBar('home'); say('Too few Wi-Fi networks were heard here. Try again in another part of the room.', 9000); return; }
  if (left > 0) { put('scan-text', `Scanning ${name}. Put the laptop down and walk around the room. ${left} s`); return; }
  const { room, like } = finder.finish(); settledAt = wall(); bar = 'home'; syncMap(true);
  say(like ? `${room.name} sounds a lot like ${like.name} on Wi-Fi, so they may get mixed up. Scan both again with the laptop further from the shared wall.`
    : finder.rooms.length === 1 ? `${room.name} is built. Carry the laptop to the next room and scan it.` : `${room.name} added. The house now has ${finder.rooms.length} rooms.`, like ? 14000 : 7000);
}
let sureTimer = 0;
function paintBar(): void {
  const on = ownPlan !== null && tuner === null && !tuneResult, some = finder.rooms.length > 0;
  for (const b of ['home', 'name', 'scan', 'pick', 'arrange'] as const) $(`bar-${b}`).hidden = !on || bar !== b;
  put('home-text', some ? '' : 'Carry the laptop into a room, then scan it'); $('home-text').hidden = some; put('scan', some ? 'Scan another room' : 'Scan this room');
  $('wrong').hidden = $('arrange').hidden = finder.rooms.length < 2; $('forget').hidden = !some;
}

const bridge = new Bridge(onFrame, () => {
  const on = bridge.state !== 'off' && bridge.state !== 'blocked';
  if (on !== live) setLive(on);
  paintBridge();
});

/** One link cannot give a position, so use the middle of the sensor's room. */
function sensorSpot(): Pt {
  if (ownPlan) { const r = house.plan.rx[0]!; return { x: r.x, y: r.y }; }
  const r = house.plan.rx[node] ?? house.plan.tx, i = house.roomAt(r), room = house.rooms[i];
  return room ? { x: room.at.x, y: room.at.y } : { x: r.x, y: r.y };
}
const weak = (): boolean => live && frame?.source === 'rssi';
const roomName = (i: number): string => house.rooms[i]?.name ?? 'Outside walls';

/** True while the outcome of the movement test is on screen. */
let tuneResult = false;
function stopTuning(): void { tuner = null; tuneResult = false; $('tunebar').hidden = true; put('tune-stop', 'Cancel'); paintControls(); }
function tuneStep(swing: number, others: number | null): void {
  const s = tuner!.push(wall(), swing, others);
  if ('part' in s) {
    if (s.fresh) { bridge.mark(s.part); chime.cue(s.part === 'walk'); }
    put('tune-text', s.part === 'still' ? `Stand still, away from the laptop. ${s.left} s` : `Walk back and forth between router and laptop. ${s.left} s`);
    put('tune-round', `Round ${s.round} of 2. A rising sound means walk, a falling sound means stop.`); return;
  }
  bridge.mark('end'); chime.cue(false); tuner = null; tuneResult = true; const { caught, wrong } = s.done, pc = (v: number): string => `${Math.round(v * 100)}%`;
  setTuned(s.kept ? s.done : null); setFailed(!s.kept);
  put('tune-text', s.kept ? `Works here: ${pc(caught)} of your walking was caught` : 'Movement cannot be seen reliably from here');
  put('tune-round', s.kept ? `It showed movement ${pc(wrong)} of the time while you stood still.`
    : `It caught ${pc(caught)} of your walking and showed movement ${pc(wrong)} of the time while you stood still. Movement is now off, so it will not show false alarms. Try another spot, or pick a sensitivity to turn it back on.`);
  put('tune-stop', 'Done'); paintControls();
}
function setLive(on: boolean): void {
  if (tuner) stopTuning();
  closeMap();
  live = on; frame = null; signal = []; crowd.clear(); if (!on) pinned = null; covered.clear(); lastMotion = -1e9; devNow.fill(0); phaseNow.fill(0);
  playing = true; restart(); player.load(player.id); paintControls();
}

/* ---------- simulation step ---------- */

function restart(): void {
  dismiss(false); channel.clear(live); engine.reset(); stillFor = 0; occupied = -1; impactMark = null; activity = 0; moving = false;
  rooms = house.rooms.map(vacant); glow = rooms.map(() => 0); outside = vacant(); breath = { bpm: 0, quality: 0 };
}

function step(): void {
  now += DT;
  const before = occupied;
  if (live) stepLive(); else stepReplay();
  if (channel.count % 6 === 0 || occupied !== before) classify();
}

function stepReplay(): void {
  const b = player.body;
  player.step(DT, engine.phase !== 'Monitoring' || alert !== null);
  channel.simulate(house, b, now);
  const v = channel.peakVariance;
  moving = v > (moving ? MOTION_THRESHOLD * 0.8 : MOTION_THRESHOLD);
  stillFor = moving ? 0 : stillFor + DT;
  if (b.present) { const r = house.roomAt(b); if (r >= 0 || !house.onWall(b)) occupied = r; } else occupied = -2;
  const measured = b.present ? Math.max(0, -b.vz) + Math.abs(perlin(now * 9, 5)) * 0.05 : Math.abs(perlin(now * 9, 5)) * 0.03;
  const hit = engine.step(DT, measured, v, channel.count);
  if (hit) raise({ at: { x: b.x, y: b.y }, room: roomName(occupied), when: new Date(), peak: hit.peak, duration: hit.duration, approximate: false, sample: hit.sample });
}

function stepLive(): void {
  const on = bridge.state === 'live';
  channel.ingest(node, on ? devNow : new Float32Array(SUBCARRIERS), on && frame?.phase ? phaseNow : null);
  moving = on && wall() - lastMotion < 0.6 && !unsettled();
  stillFor = moving ? 0 : stillFor + DT;
  occupied = !on ? -2 : ownPlan ? (finder.current ? house.rooms.findIndex(r => r.name === finder.current!.name) : -2) : house.roomAt(house.plan.rx[node] ?? house.plan.tx);
}

/** Ten times a second: turn the numbers into a status for every room. */
function classify(): void {
  const v = channel.peakVariance;
  if (channel.count % 30 === 0) breath = channel.breathing(stillFor);
  const recent = live ? wall() - lastMotion < 30 : player.body.present;
  const breathing = stillFor > 6 && breath.quality > 0.35;
  const there: Status = moving ? 'Active Motion' : weak() ? (failed ? 'Laptop Here' : 'No Movement') : breathing ? 'Breathing Detected' : recent ? 'Stationary' : 'Vacant';
  const read = (s: RoomState, mine: boolean, seed: number, seen: boolean): RoomState => {
    const status: Status = !seen ? 'Not covered' : mine ? there : 'Vacant';
    const variance = mine ? v : NOISE_FLOOR * (1 + 0.25 * perlin(now * 0.7, seed)) + v * 0.004;
    return { status, variance, confidence: confidence(status, variance, breath.quality), emptyFor: status === 'Vacant' ? s.emptyFor + 0.1 : 0 };
  };
  const seen = new Set([...covered].map(i => house.roomAt(house.plan.rx[i] ?? house.plan.tx)));
  rooms = house.rooms.map((_, i) => read(rooms[i] ?? vacant(), i === occupied, i + 2, !live || (ownPlan ? i === occupied : seen.has(i))));
  outside = read(outside, occupied === -1, 40, !live);
  const want = moving ? (live ? frame?.motionScore ?? 0 : clamp(0.35 + Math.log10(v / MOTION_THRESHOLD) * 0.35, 0.3, 1)) : 0;
  activity += (want - activity) * 0.2;
  if (pinned === null && !live) { const b = channel.busiest; if ((channel.links[b]?.variance ?? 0) > (channel.links[shown]?.variance ?? 0) * 1.8) shown = b; }
  else shown = live ? node : pinned!;
}

/* ---------- alerts ---------- */

const put = (id: string, text: string): void => { const e = $(id); if (e.textContent !== text) e.textContent = text; };
const clock = (d: Date): string => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function raise(e: FallEvent): void {
  alert = e; impactMark = e.sample; $<HTMLDialogElement>('modal').close();      // never hide an alert behind a dialog
  put('a-time', clock(e.when)); put('a-room', e.approximate ? `${e.room} (approx.)` : e.room);
  put('a-peak', e.peak === null ? 'Not sent' : `${e.peak.toFixed(1)} m/s`); put('a-dur', e.duration === null ? 'Not sent' : `${e.duration.toFixed(2)} s`);
  const box = $('alert'); box.hidden = false; $('topline').hidden = true;
  if (!calm.matches) animate(box, { opacity: [0, 1], transform: ['translateY(-14px)', 'translateY(0px)'] }, { duration: 0.28, ease: [0.2, 0.8, 0.2, 1] });
  chime.start();
}
function dismiss(byUser: boolean): void {
  if (!alert) return;
  const room = alert.room; alert = null; chime.stop(); $('alert').hidden = true; $('topline').hidden = false;
  engine.reset(`Last fall, ${room}, confirmed safe at ${clock(new Date())}`);
  if (byUser) { if (player.id === 'drag') player.body.setPose('stand'); say(`Marked safe at ${clock(new Date())}.`); }
}

let toastTimer = 0;
function say(message: string, ms = 4200): void {
  const t = $('toast'); t.textContent = message; t.hidden = false; clearTimeout(toastTimer);
  if (!calm.matches) animate(t, { opacity: [0, 1] }, { duration: 0.18 });
  toastTimer = window.setTimeout(() => { t.hidden = true; }, ms);
}

/* ---------- editor ---------- */

function editorChanged(): void {
    channel.retune(house); field.retrace(house);
    rooms.length = glow.length = house.rooms.length;
    for (let i = 0; i < rooms.length; i++) { rooms[i] ??= vacant(); glow[i] ??= 0; }
    pinned = pinned !== null && pinned < channel.links.length ? pinned : null; shown = Math.min(shown, channel.links.length - 1); node = Math.min(node, channel.links.length - 1);
    buildRooms(); buildLinks(); paintControls();
}
const editor = new Editor(house, {
  changed: editorChanged,
  say,
  person: () => !live && player.id === 'drag' && player.body.present ? player.body : null,
  carry: p => { player.held = p !== null; if (p) player.target = { x: clamp(p.x, -1.2, 13.2), y: clamp(p.y, -1.2, 9.2) }; },
});

/** The 3D house. Stays null when the browser has no WebGL, and the flat plan is used instead. */
let model: House3D | null = null;
try { model = new House3D($<HTMLCanvasElement>('model'), $<HTMLCanvasElement>('plan'), field); } catch { $('viewbar').hidden = true; }
const DIM_KEY = 'wifisense.view';
let solid = model !== null && disk?.getItem(DIM_KEY) !== '2d';
function setSolid(on: boolean): void {
  solid = on && model !== null; try { disk?.setItem(DIM_KEY, solid ? '3d' : '2d'); } catch { /* not saved */ }
  $('model').hidden = !solid; $('field').hidden = solid; plan.refresh(); model?.refresh(); fit(); cursor(); paintControls();
}

const surface = $<HTMLCanvasElement>('plan');
let quality = 1;
let view: View = { quality, scale: 60, ox: 0, oy: 0, w: 0, h: 0, dpr: 1 };
function fit(): void {
  const w = surface.clientWidth, h = surface.clientHeight, wide = matchMedia('(min-width: 64rem)').matches;
  const side = wide ? $('hud').offsetWidth + 24 : 6, top = $('dragbar').hidden ? 44 : 100, bottom = $('dock').offsetHeight + 16;
  const scale = Math.max(8, Math.min((w - side * 2) / 12.9, (h - top - bottom) / 9.2));
  view = { quality, scale, w, h, dpr: Math.min(1.5, devicePixelRatio || 1, quality < 1 ? 1 : 2), ox: w / 2 - 6 * scale, oy: top + (h - top - bottom) / 2 - 4 * scale };
  if (solid) model?.fit(w, h, side - (wide ? 14 : 0), top, bottom);
}
const toPlan = (e: PointerEvent): Pt => { const r = surface.getBoundingClientRect(); if (solid) return model!.toPlan(e.clientX - r.left, e.clientY - r.top, editor.dragging); return { x: (e.clientX - r.left - view.ox) / view.scale, y: (e.clientY - r.top - view.oy) / view.scale }; };
const reach = (e: PointerEvent): number => (e.pointerType === 'touch' ? 20 : 9) / (solid ? model!.scale : view.scale);

/** In the house built from Wi-Fi, the pointer only swaps rooms, and only while arranging them. */
function dragRoom(e: PointerEvent, phase: 'down' | 'move' | 'up'): boolean {
  if (!ownPlan) return false;
  const at = bar === 'arrange' ? builder.roomAt(toPlan(e)) : null;
  if (phase === 'down' && at) { held = at; surface.setPointerCapture(e.pointerId); }
  if (held) over = at;
  if (phase === 'up') { if (held && over && over !== held) { builder.swap(held, over); say(`Swapped ${held} and ${over}.`); syncMap(false); } held = over = null; }
  surface.style.cursor = held ? 'grabbing' : at || solid ? 'grab' : 'default';
  return true;
}
/** Turning the 3D view: drag an empty spot or use the right button. Two fingers zoom. */
let turning: number | null = null, spread = 0;
const fingers = new Map<number, Pt>();
function turn(e: PointerEvent): void { turning = e.pointerId; surface.setPointerCapture(e.pointerId); surface.style.cursor = 'grabbing'; }
function pinch(): number { const [a, b] = [...fingers.values()]; return a && b ? dist(a, b) : 0; }
surface.addEventListener('pointerdown', e => {
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (solid && fingers.size === 2) { if (ownPlan) held = over = null; else editor.cancel(); spread = pinch(); turn(e); return; }
  if (solid && e.button === 2) { turn(e); return; }
  if (e.button !== 0) return;
  if (dragRoom(e, 'down')) { if (solid && held === null) turn(e); return; }
  surface.setPointerCapture(e.pointerId); const idle = solid && editor.tool === 'move'; editor.down(toPlan(e), reach(e)); cursor();
  if (idle && !editor.dragging) turn(e);
});
surface.addEventListener('pointermove', e => {
  const from = fingers.get(e.pointerId); if (from) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (turning !== null) {
    if (fingers.size > 1) { const now = pinch(); if (now && spread) model!.zoom(spread / now); spread = now; }
    else if (from && e.pointerId === turning) model!.orbit(e.clientX - from.x, e.clientY - from.y);
    return;
  }
  if (dragRoom(e, 'move')) return; editor.move(toPlan(e), reach(e)); cursor();
});
/** Ends a turn. True when there was one. */
function settle(e: PointerEvent): boolean {
  fingers.delete(e.pointerId); if (turning === null) return false;
  if (fingers.size) { turning = [...fingers.keys()][0]!; return true; }
  turning = null; cursor(); paintControls(); return true;
}
surface.addEventListener('pointerup', e => { if (settle(e) || dragRoom(e, 'up')) return; editor.up(); cursor(); });
surface.addEventListener('pointercancel', e => { held = over = null; if (!settle(e) && !ownPlan) editor.cancel(); });
surface.addEventListener('contextmenu', e => { if (solid) e.preventDefault(); });
surface.addEventListener('wheel', e => { if (!solid) return; e.preventDefault(); model!.zoom(Math.exp(clamp(e.deltaY, -120, 120) * 0.0012)); paintControls(); }, { passive: false });
surface.addEventListener('pointerleave', () => editor.leave());
function cursor(): void {
  surface.style.cursor = editor.tool === 'wall' || editor.tool === 'door' || (editor.tool === 'sensor' && !editor.hover) ? 'crosshair'
    : !editor.hover ? (solid ? 'grab' : 'default') : editor.tool === 'erase' ? 'pointer' : editor.dragging ? 'grabbing' : 'grab';
}

/* ---------- controls ---------- */

const pressed = (sel: string, test: (b: HTMLButtonElement) => boolean): void => document.querySelectorAll<HTMLButtonElement>(sel).forEach(b => b.setAttribute('aria-pressed', String(test(b))));
const button = (host: HTMLElement, text: string, cls: string, data: Record<string, string>, act: () => void): HTMLButtonElement => {
  const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.className = cls; Object.assign(b.dataset, data); b.onclick = act; host.append(b); return b;
};

function choose(id: ScenarioId): void {
  if (live) bridge.close();
  restart(); player.load(id); playing = true; paintControls();
}
SCENARIOS.forEach(s => button($('scenarios'), s.name, 'scenario', { id: s.id }, () => choose(s.id)));
[0.5, 1, 2].forEach(v => button($('speeds'), `${v}x`, '', { v: String(v) }, () => { speed = v; paintControls(); }));

function buildLinks(): void {
  const host = $('links'); host.replaceChildren();
  button(host, 'Auto', '', { link: 'auto' }, () => { pinned = null; paintControls(); }).title = 'Follow the link with the most activity';
  channel.links.forEach((_, i) => { button(host, String(i + 1), '', { link: String(i) }, () => { pinned = shown = i; paintControls(); }).title = `Router to Sensor ${i + 1}`; });
}

function paintControls(): void {
  pressed('.scenario', b => !live && b.dataset.id === player.id);
  pressed('#speeds button', b => Number(b.dataset.v) === speed);
  pressed('[data-trace]', b => b.dataset.trace === trace);
  pressed('[data-link]', b => b.dataset.link === (live ? String(node) : pinned === null ? 'auto' : String(pinned)));
  pressed('[data-sense]', b => !tuned && !failed && b.dataset.sense === sense);
  put('sense-label', tuned ? `${Math.round(tuned.caught * 100)}% caught` : failed ? 'Movement off' : 'Not tested'); put('tune', tuned || failed ? 'Test again' : 'Test movement');
  pressed('[data-tool]', b => b.dataset.tool === editor.tool);
  pressed('[data-dim]', b => (b.dataset.dim === '3d') === solid); $('recentre').hidden = !solid || !model!.moved;
  $('play').setAttribute('aria-pressed', String(!playing)); $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  document.querySelectorAll<HTMLButtonElement>('#speeds button, #links button').forEach(b => { b.disabled = live; });
  $('mute').setAttribute('aria-pressed', String(chime.muted)); $('mute').setAttribute('aria-label', chime.muted ? 'Unmute alert sound' : 'Mute alert sound');
  $<HTMLButtonElement>('undo').disabled = !editor.canUndo;
  $('tools').hidden = ownPlan !== null || tuner !== null || tuneResult; paintBar(); $('automap').hidden = !weak() || ownPlan !== null;
  const bar = $('dragbar'), hide = live || player.id !== 'drag';
  if (bar.hidden !== hide) { bar.hidden = hide; fit(); }
}

function setTool(t: Tool): void { if (ownPlan) return; editor.tool = t; editor.leave(); cursor(); paintControls(); }
document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach(b => { b.onclick = () => setTool(b.dataset.tool as Tool); });
document.querySelectorAll<HTMLButtonElement>('[data-trace]').forEach(b => { b.onclick = () => { trace = b.dataset.trace as Trace; paintControls(); }; });
document.querySelectorAll<HTMLButtonElement>('[data-sense]').forEach(b => {
  b.onclick = () => { sense = b.dataset.sense as Sense; setTuned(null); setFailed(false); try { localStorage.setItem(SENSE_KEY, sense); } catch { /* not saved */ } paintControls(); };
});
document.querySelectorAll<HTMLButtonElement>('[data-dim]').forEach(b => { b.onclick = () => setSolid(b.dataset.dim === '3d'); });
$('recentre').onclick = () => { model!.reset(); paintControls(); };
$('myplan').onclick = () => setAuto(false); $('automap').onclick = () => setAuto(true);
$('tune').onclick = () => { if (!weak()) return; tuner = new Tuner(wall()); tuneResult = false; $('tunebar').hidden = false; paintControls(); };
$('tune-stop').onclick = () => { if (tuner) bridge.mark('end'); stopTuning(); };
$('scan').onclick = () => { if (finder.motion === 'blind') say('Too few Wi-Fi networks nearby to tell rooms apart.'); else setBar('name'); };
$('scan-form').onsubmit = e => { e.preventDefault(); startScan($<HTMLInputElement>('scan-name').value.slice(0, 24)); };
$('wrong').onclick = () => setBar('pick'); $('arrange').onclick = () => setBar('arrange');
document.querySelectorAll<HTMLButtonElement>('[data-back]').forEach(b => { b.onclick = () => { finder.scan = null; setBar('home'); }; });
$('forget').onclick = () => {                                                  // scans take effort, so ask once more
  if (!sureTimer) { put('forget', 'Erase all scans?'); sureTimer = window.setTimeout(() => { sureTimer = 0; put('forget', 'Start over'); }, 4000); return; }
  clearTimeout(sureTimer); sureTimer = 0; put('forget', 'Start over'); finder.forget(); syncMap(false, true); say('All scans erased.');
};
const togglePlay = (): void => { playing = !playing; paintControls(); };
const toggleMute = (): void => { chime.muted = !chime.muted; paintControls(); };
const trip = (): void => { player.held = false; if (!live && player.body.present && !alert) { player.target = null; player.body.fall(); } };
$('play').onclick = togglePlay; $('mute').onclick = toggleMute; $('trip').onclick = trip; $('safe').onclick = () => dismiss(true);
$('pose').onclick = () => player.body.setPose(player.body.pose === 'stand' ? 'sit' : 'stand');
$('undo').onclick = () => editor.undo(); $('clear').onclick = () => editor.clear(); $('reset').onclick = () => editor.reset();

$('fold').onclick = () => {
  const b = $('fold'), body = $('hud-body'), open = b.getAttribute('aria-expanded') !== 'true';
  b.setAttribute('aria-expanded', String(open)); b.setAttribute('aria-label', open ? 'Collapse telemetry' : 'Expand telemetry');
  if (open) body.hidden = false;
  const full = `${body.scrollHeight}px`, done = (): void => { body.style.height = ''; if (b.getAttribute('aria-expanded') === 'false') body.hidden = true; };
  if (calm.matches) done(); else animate(body, { height: open ? ['0px', full] : [full, '0px'], opacity: open ? [0, 1] : [1, 0] }, { duration: 0.24, ease: 'easeOut' }).then(done);
};

addEventListener('pointerdown', () => chime.unlock()); addEventListener('keydown', () => chime.unlock());
addEventListener('keydown', e => {
  const t = e.target as HTMLElement;
  if (t.closest('input, dialog')) return;
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && key === 'z') { e.preventDefault(); if (!ownPlan) editor.undo(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const tools: Record<string, Tool> = { v: 'move', w: 'wall', d: 'door', s: 'sensor', e: 'erase' };
  if (key === ' ') { if (!t.closest('button')) { e.preventDefault(); togglePlay(); } }
  else if (key === 'escape' && !ownPlan) { editor.cancel(); setTool('move'); }
  else if (key === 'f') trip();
  else if (key === 'm') toggleMute();
  else if (key === '2' || key === '3') setSolid(key === '3');
  else if (solid && key.startsWith('arrow') && !t.closest('button')) { e.preventDefault(); model!.orbit(key === 'arrowleft' ? -24 : key === 'arrowright' ? 24 : 0, key === 'arrowup' ? 24 : key === 'arrowdown' ? -24 : 0); paintControls(); }
  else if (tools[key]) setTool(tools[key]);
});

/* ---------- connect dialog ---------- */

const modal = $<HTMLDialogElement>('modal'), why = $<HTMLDialogElement>('why'), own = $<HTMLDialogElement>('own');
function open(d: HTMLDialogElement): void { modal.close(); why.close(); own.close(); d.showModal(); if (!calm.matches) animate(d, { opacity: [0, 1], transform: ['scale(.98)', 'scale(1)'] }, { duration: 0.16, ease: [0.22, 1, 0.36, 1] }); }
$('connect').onclick = $('w-connect').onclick = () => { paintBridge(); open(modal); };
$('notice-why').onclick = $('m-why').onclick = () => open(why);
/** The laptop reader listens here. The page it serves connects to itself; the public website reaches the same reader on the visitor's computer. */
const READER = 'ws://localhost:8099';
$('mine').onclick = $('m-mine').onclick = () => {
  if (location.protocol === 'http:' && location.hostname === 'localhost') { modal.close(); bridge.connect(`ws://${location.host}`); return; }     // the program is already running
  // One click downloads the program. It opens the live page by itself, so there is nothing else to set up.
  const windows = /Windows NT/.test(navigator.userAgent); $('o-windows').hidden = !windows;
  put('o-title', windows ? 'Open WiFiSense.exe' : 'You need a Windows laptop');
  put('o-lead', windows ? 'It is in your downloads. Open it, and your own Wi-Fi appears in a new tab.' : 'Browsers cannot read Wi-Fi, so WiFiSense uses a small Windows program for it. Open this page on a Windows laptop to try it.');
  put('o-state', 'Already open? You can also show your Wi-Fi on this page.'); open(own); if (windows) $('o-get').click();
};
$('o-go').onclick = () => { $<HTMLInputElement>('m-url').value = READER; bridge.connect(READER); };
$('o-close').onclick = () => own.close(); own.onclick = e => { if (e.target === own) own.close(); };
$('w-close').onclick = () => why.close(); why.onclick = e => { if (e.target === why) why.close(); };
for (const [id, art] of [['w-laptop', laptopTrace()], ['w-esp', espTrace()]] as const) { $(id).setAttribute('viewBox', TRACE_BOX); $(id).innerHTML = art; }

/** Says that an ESP32 is more accurate, once for the simulation and once for the laptop's own Wi-Fi. Each stays closed after the user closes it. */
type About = 'replay' | 'laptop';
const aboutKey = (a: About): string => `wifisense.notice.${a}`, closed = new Set<About>();
for (const a of ['replay', 'laptop'] as const) try { if (localStorage.getItem(aboutKey(a))) closed.add(a); } catch { /* storage unavailable: show it */ }
const about = (): About | null => weak() ? 'laptop' : live ? null : 'replay';
function paintNotice(): void {
  const a = about(); $('notice').hidden = a === null || closed.has(a); if (a === null) return;
  $('notice-text').innerHTML = a === 'laptop' ? "<strong>An ESP32 sensor is more accurate than this laptop's Wi-Fi.</strong> It reads the signal many times a second. A laptop gives one number every few seconds."
    : '<strong>You are watching a simulation.</strong> For live sensing, an ESP32 sensor is more accurate than a laptop.';
}
$('notice-close').onclick = () => { const a = about(); if (a) { closed.add(a); try { localStorage.setItem(aboutKey(a), '1'); } catch { /* not saved */ } } paintNotice(); $('connect').focus(); };
$('m-close').onclick = () => modal.close();
$('m-off').onclick = () => { bridge.close(); modal.close(); };
$('m-form').onsubmit = e => { e.preventDefault(); bridge.connect($<HTMLInputElement>('m-url').value); };
modal.onclick = e => { if (e.target === modal) modal.close(); };

function paintBridge(): void {
  const s = bridge.state, badge = $('badge');
  badge.dataset.live = String(s === 'live');
  badge.lastElementChild!.textContent = s === 'live' ? (weak() ? 'LIVE LAPTOP WI-FI' : 'LIVE HARDWARE') : live ? 'WAITING FOR SENSOR' : 'SIMULATED REPLAY';
  put('m-state', bridge.detail || 'Not connected. The app is playing simulated recordings.');
  $('m-off').hidden = !live; put('m-go', live ? 'Reconnect' : 'Connect');
  put('csi-title', weak() ? 'Signal strength' : `CSI, ${SUBCARRIERS} subcarriers`); $('trace').hidden = $('links').hidden = weak(); $('sense').hidden = !weak();
  $('connect').lastChild!.textContent = live ? 'Sensor' : 'Connect Sensor'; $('mine').hidden = live; paintNotice();
  if (own.open && live) { if (s === 'live') own.close(); else put('o-state', s === 'retrying' ? 'WiFiSense.exe is not answering. Check that its window is open, and press Allow if the browser asks.' : 'Looking for WiFiSense.exe on this computer.'); }
}

/* ---------- panels ---------- */

interface Row { drop: HTMLElement; el: HTMLElement; name: HTMLInputElement; state: HTMLElement; bar: HTMLElement; variance: HTMLElement; conf: HTMLElement }
let rows: Row[] = [];
function buildRooms(): void {
  const host = $('rooms'), names = [...house.rooms.map(r => r.name), 'Outside walls'];
  if (rows.length === names.length && !host.contains(document.activeElement)) { rows.forEach((r, i) => { r.name.value = names[i]!; }); return; }
  if (rows.length === names.length) return;
  host.replaceChildren();
  rows = names.map((name, i) => {
    const el = document.createElement('div'), last = i === names.length - 1; el.className = 'room';
    el.innerHTML = '<div class="pair"><input maxlength="24"><span class="state"></span><button type="button" class="drop" hidden>Remove</button></div><div class="gauge"><i></i></div><div class="pair sub"><span></span><span></span></div>';
    const input = el.querySelector('input')!, [variance, conf] = [...el.querySelectorAll<HTMLElement>('.sub span')] as [HTMLElement, HTMLElement];
    input.value = name; input.readOnly = last; input.id = `room-${i}`; input.ariaLabel = last ? 'Outside walls' : 'Room name'; if (last) input.tabIndex = -1; else input.title = 'Click to rename';
    input.onchange = () => {
      const from = house.rooms[i]?.name ?? '';
      if (!ownPlan) editor.rename(i, input.value);
      else if (finder.rename(from, input.value)) { builder.rename(from, input.value.trim()); syncMap(false); }
      else if (input.value.trim()) say('Another room already has that name.');
      input.value = house.rooms[i]?.name ?? input.value; };
    input.onkeydown = e => { if (e.key === 'Enter') input.blur(); };
    const drop = el.querySelector('button')!; drop.onclick = () => { const n = house.rooms[i]?.name; if (n) { finder.remove(n); syncMap(false); say(`${n} removed.`); } };
    host.append(el);
    return { drop, el, name: input, state: el.querySelector<HTMLElement>('.state')!, bar: el.querySelector<HTMLElement>('.gauge i')!, variance, conf };
  });
}

function text(e: HTMLElement, v: string): void { if (e.textContent !== v) e.textContent = v; }

function paintPanels(): void {
  [...rooms, outside].forEach((s, i) => {
    const r = rows[i]; if (!r) return;
    r.el.hidden = ownPlan !== null && i === rows.length - 1; r.drop.hidden = r.state.hidden = false; if (bar === 'arrange' && ownPlan) r.state.hidden = true; else r.drop.hidden = true;
    const fallen = alert !== null && alert.room === roomName(i);
    r.el.dataset.on = String(s.status !== 'Vacant' && s.status !== 'Not covered' && s.status !== 'No Movement' && s.status !== 'Laptop Here'); r.el.dataset.fall = String(fallen);
    text(r.state, fallen ? 'Fall detected' : s.status);
    r.bar.style.transform = `scaleX(${clamp(Math.log10(s.variance / NOISE_FLOOR) / 2.6 + 0.03, 0.02, 1)})`;
    const off = s.status === 'Not covered';
    text(r.variance, off ? (!ownPlan ? 'No sensor here' : finder.motion === 'still' ? 'Laptop is not here' : 'Finding the laptop') : `Variance ${(s.variance * 1000).toFixed(s.variance > 0.01 ? 1 : 2)}`);
    if (weak() && !off) { text(r.variance, `Swing ${(frame?.spreadDb ?? 0).toFixed(1)} dB`); text(r.conf, failed ? 'Movement is off' : 'Rough estimate'); r.bar.style.transform = `scaleX(${clamp((frame?.spreadDb ?? 0) / 8, 0.02, 1)})`; return; }
    text(r.conf, off ? '' : `${Math.round(s.confidence * 100)}% confidence`);
  });

  const b = player.body, here = occupied === -1 ? outside : rooms[occupied], where = roomName(occupied);
  let line: string;
  if (live && bridge.state !== 'live') line = location.protocol === 'https:' ? 'Waiting for this computer. Press Allow if the browser asks' : 'Waiting for the sensor';
  else if (ownPlan && finder.scan) line = `Scanning ${finder.scan.name}`;
  else if (ownPlan && finder.motion === 'blind') line = 'Too few Wi-Fi networks nearby to tell rooms apart';
  else if (ownPlan && finder.rooms.length && finder.motion === 'moving') line = 'Laptop is moving';
  else if (ownPlan && finder.rooms.length && finder.motion === 'starting') line = 'Finding which room the laptop is in';
  else if (ownPlan && finder.strange && !moving) line = `This spot is not scanned yet. Closest match: ${where}`;
  else if (ownPlan && unsettled()) line = `Laptop is in ${where}. Settling`;
  else if (weak()) line = frame!.learningMs ? `Learning your quiet signal. Stay still for ${Math.ceil(frame!.learningMs / 1000)} s` : moving ? `${tuned ? 'Movement' : 'Possible movement'} near the laptop${here ? `, in ${where}` : ''}` : failed ? (here && ownPlan ? `Laptop is in ${where}` : 'Movement is off. It failed the test here') : here && ownPlan ? `No movement in ${where}` : 'No movement seen';
  else if (!here || here.status === 'Vacant') line = live ? 'No movement near the sensor' : 'No one home. The signal is flat.';
  else if (occupied === -1) line = moving ? 'Movement outside the walls' : 'Someone is standing outside the walls';
  else if (here.status === 'Active Motion') line = live ? `Movement in ${where}` : player.id === 'intruder' ? `Unexpected movement in ${where}` : b.speed > 0.1 ? `Walking in ${where}` : `Movement in ${where}`;
  else if (here.status === 'Breathing Detected') line = `Breathing in ${where}, ${Math.round(breath.bpm)} per minute`;
  else line = `Someone is still in ${where}`;
  put('status', playing ? line : `Paused. ${line}`);

  const still = engine.phase === 'Checking stillness';
  put('f-phase', live ? (alert ? 'Fall detected' : 'Sensor decides') : engine.phase); $('f-phase').style.color = alert ? 'var(--color-crimson)' : ''; $('b-rate').dataset.on = String(here?.status === 'Breathing Detected' && !weak());
  $('f-bar').style.transform = `scaleX(${live ? 0 : clamp(engine.velocity / GAUGE_MAX, 0, 1)})`;
  put('f-speed', live ? 'Falls come from the sensor\'s fallFlag' : `Dropping ${engine.velocity.toFixed(2)} m/s`);
  put('f-still', live ? '' : still ? `Still ${engine.still.toFixed(1)} of ${STILL_NEEDED} s` : `Limit ${DROP_THRESHOLD} m/s`);
  put('f-note', live ? '' : engine.note);

  const found = here?.status === 'Breathing Detected';
  put('b-rate', found ? `${Math.round(breath.bpm)} per minute` : moving ? 'Masked by motion' : 'None found');
  put('b-note', found ? `Chest movement seen in ${where}` : moving ? 'Needs a few seconds of stillness' : here && here.status !== 'Vacant' ? 'Someone is still, listening for breath' : 'Micro-variance is at the noise floor');
  if (weak()) {
    put('f-phase', 'Off'); put('f-speed', 'Signal strength cannot show falls'); put('f-still', ''); put('b-rate', 'Off'); put('b-note', 'Needs an ESP32 sensor');
  }
  $('b-wave').hidden = weak();
  if (!weak()) breathWave(found);

  const spare = house.rooms.filter((_, i) => (rooms[i]?.emptyFor ?? 0) > 8 && alert?.room !== roomName(i)).map(r => r.name);
  put('e-count', house.rooms.length ? `${spare.length} of ${house.rooms.length} rooms` : 'No rooms');
  put('e-note', spare.length ? `Lights and AC can power down: ${spare.join(', ')}` : house.rooms.length ? 'Rooms qualify after 8 seconds empty' : 'Draw walls to enclose a room');
  const l = channel.links[shown], rssi = live ? frame?.rssi : l?.rssi;
  if (weak()) { put('csi-note', `Router to laptop, ${frame!.rssi} dBm${ownPlan && finder.networks ? `, ${finder.networks} networks` : ''}`); put('e-count', 'Off'); put('e-note', 'Cannot tell an empty room from a still person'); }
  else put('csi-note', `Router to Sensor ${shown + 1}${rssi !== undefined && Number.isFinite(rssi) ? `, ${Math.round(rssi)} dBm` : ''}${trace === 'phase' && live && !frame?.phase ? '. Sensor sends no phase' : ''}`);
}

/** Smoothed average of the shown link, magnified so millimetre movement is visible. */
function breathWave(found: boolean): void {
  const c = $<HTMLCanvasElement>('b-wave'), w = c.clientWidth, h = c.clientHeight, l = channel.links[shown]; if (!w || !l) return;
  const dpr = Math.min(2, devicePixelRatio || 1); c.width = w * dpr; c.height = h * dpr;
  const x = c.getContext('2d')!; x.scale(dpr, dpr); x.strokeStyle = found ? GOLD : '#6A6A75'; x.lineWidth = 1.5; x.beginPath();
  const n = 96, per = 4, pts: number[] = [];
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < per; j++) { const at = channel.count - 1 - (n - 1 - i) * per - j; if (at >= 0 && at > channel.count - HISTORY) for (let k = 0; k < 16; k++) s += l.amp[(at % HISTORY) * SUBCARRIERS + k]!; }
    pts.push(s / per / 16);
  }
  const mid = pts.reduce((a, b) => a + b, 0) / n, span = Math.max(0.03, ...pts.map(p => Math.abs(p - mid)));
  pts.forEach((p, i) => x.lineTo(i / (n - 1) * w, h / 2 - (p - mid) / span * (h / 2 - 3)));
  x.stroke();
}

/* ---------- frame loop ---------- */

let last = performance.now(), painted = 0, wave = 0, slow = 0;
function tick(t: number): void {
  const real = Math.min(0.1, (t - last) / 1000); last = t;
  slow = clamp(slow + (real > 0.019 && real < 0.1 ? 2 : -1), 0, 120);   // mostly late frames for a while: trade sharpness for speed. Longer gaps are a hidden tab
  if (slow === 120 && quality > (solid ? 0.75 : 0.5)) { quality -= 0.25; slow = 0; fit(); }
  if (playing) { const rate = live ? 1 : speed; pending += real * rate; if (!calm.matches) wave += real * rate; }
  while (pending >= DT) { step(); pending -= DT; }
  render();
  if (t - painted > 120) { painted = t; paintPanels(); }
  requestAnimationFrame(tick);
}

function render(): void {
  if (surface.clientWidth !== view.w || surface.clientHeight !== view.h) fit();
  glide();
  const b = player.body, seen = !live && b.present ? b : null, zone = live && bridge.state === 'live' ? sensorSpot() : null;
  rooms.forEach((s, i) => { let want = s.status === 'Vacant' || s.status === 'Not covered' || s.status === 'No Movement' || s.status === 'Laptop Here' || alert ? 0 : s.status === 'Active Motion' ? 1 : 0.6, name = house.rooms[i]?.name; if (held !== null && (name === held || name === over)) want = 1; glow[i]! += (want - (glow[i] ?? 0)) * 0.08; });
  const focus = seen ?? (activity > 0.05 ? zone : null), scene: Scene = {
    house, channel, view, rooms, glow, body: seen, link: shown, activity, alert, time: wave, still: calm.matches, hover: editor.hover, draft: editor.draft,
    ghostDoor: editor.ghostDoor, editing: editor.tool !== 'move' || editor.dragging, grab: player.id === 'drag' && !live && !player.held, zone, laptop: weak(), carried: ownPlan !== null && finder.motion === 'moving', rate: playing ? (live ? 1 : speed) : 0,
  };
  if (solid) model!.draw(scene, focus); else { field.draw(view, house, focus, activity, wave); plan.draw(scene); }
  if (weak()) strip.drawSignal(signal, wall(), SIGNAL_SPAN); else strip.draw(channel, shown, trace, pending / DT, impactMark);
}

$('f-mark').style.left = `${DROP_THRESHOLD / GAUGE_MAX * 100}%`;
channel.retune(house); field.retrace(house); buildRooms(); buildLinks(); setTool('move'); setSolid(solid); paintBridge();
choose('mobility');
new ResizeObserver(fit).observe(surface);
document.addEventListener('visibilitychange', () => { slow = 0; if (!document.hidden && quality < 1) { quality = 1; fit(); } });
void document.fonts?.ready.then(fit);
for (let i = 0; i < HISTORY; i++) step();     // start with a full waveform on screen
paintPanels();
// Opened by the laptop Wi-Fi launcher: connect straight to the server that sent this page. The public website reaches the same reader on this computer.
if (location.hash === '#laptop') { if (location.protocol === 'http:') bridge.connect(`ws://${location.host}`); else if (location.protocol === 'https:') bridge.connect(READER); }
requestAnimationFrame(tick);

/** Rehearsal and test handle: jump ahead by a number of simulated seconds. */
Object.assign(window, { wifisense: { stats: () => ({ ...model?.stats, quality }), advance: (seconds: number) => { for (let i = 0; i < seconds * RATE; i++) step(); render(); paintPanels(); }, read: () => ({ rooms: house.rooms.map((r, i) => [r.name, rooms[i]?.status, rooms[i]?.variance]), outside: outside.status, occupied, variance: channel.links.map(l => l.variance), phase: engine.phase, alert, breath, stillFor, count: channel.count, view, plan: house.plan, x: player.body.x, y: player.body.y }) } });
