/**
 * Knows which room the laptop is in, from Wi-Fi alone. The user carries it to each room once and scans it there.
 * A scan keeps how strong every nearby network is in that room and how much it varies, so the laptop's room is
 * always one of the scanned ones. Rooms are never invented, and evidence builds up over several readings,
 * so one odd reading cannot change the answer.
 */
export type Print = Record<string, number>;
export interface ScannedRoom { id: number; name: string; samples: Print[]; dbm: number }
export type Motion = 'starting' | 'still' | 'moving' | 'blind';

export const SCAN_S = 30, SCAN_MIN = 6;
const KEY = 'wifisense.rooms.v1', KEEP = 80, MIN_COMMON = 5;
/** Readings from one spot are not independent, since a body or a turned laptop shifts many networks at once. This tempers them. */
const TEMPER = 0.7, STAY = 0.97, SURE = 0.9;
/** Usual wobble of one network in dB, how many readings that guess is worth, and how much a room leans on the average of all rooms. */
const NOISE = 3.5, TRUST = 8, PULL = 0.2;
/** Typical change in dB. Above LEFT the laptop was carried, below STEADY it has stopped. Above STRANGE no scanned room fits. */
const LEFT = 9, STEADY = 5, STRANGE = 10, TOLD = 5, PATIENCE = 40;

const middle = (v: number[]): number => { v.sort((p, q) => p - q); const n = v.length; return n % 2 ? v[n >> 1]! : (v[n / 2 - 1]! + v[n / 2]!) / 2; };
/** Typical difference in dB over networks heard in both. The median ignores a few wild readings. Null if too few match. */
export function difference(a: Print, b: Print): number | null {
  const d: number[] = [];
  for (const id in a) { const x = a[id]!, y = b[id]; if (y !== undefined && Math.max(x, y) > -84) d.push(Math.abs(x - y)); }
  return d.length < MIN_COMMON ? null : middle(d);
}
/** Median strength of every network in a set of readings. */
export function typical(readings: Print[]): Print {
  const by: Record<string, number[]> = {}, out: Print = {};
  for (const r of readings) for (const id in r) (by[id] ??= []).push(r[id]!);
  for (const id in by) out[id] = middle(by[id]!);
  return out;
}

type Known = Map<string, number>;
interface Model { mid: Print; nets: Map<string, { mean: number; sd: number }> }
/** What is known about each network from all rooms together. It fills in for the few readings a single room has. */
function pool(all: Print[]): Known {
  const by = new Map<string, number[]>(); for (const s of all) for (const id in s) { const v = by.get(id); if (v) v.push(s[id]!); else by.set(id, [s[id]!]); }
  return new Map([...by].map(([id, v]) => [id, v.reduce((a, b) => a + b, 0) / v.length]));
}
function learn(samples: Print[], known: Known): Model {
  const nets: Model['nets'] = new Map();
  for (const [id, k] of known) {
    const v = samples.filter(s => id in s).map(s => s[id]!), n = v.length, own = n ? v.reduce((a, b) => a + b, 0) / n : 0, mean = (own * n + k * PULL) / (n + PULL);
    const noise = (v.reduce((a, b) => a + (b - own) ** 2, 0) + TRUST * NOISE ** 2) / (n + TRUST);
    nets.set(id, { mean, sd: Math.sqrt(noise + NOISE ** 2 / (n + PULL)) });
  }
  return { mid: typical(samples), nets };
}
/**
 * How well a reading fits a room, as a log likelihood. Windows lists only the few networks it just heard, often a single one,
 * so a missing network says nothing and is skipped. Heavy tails keep one wild reading from deciding.
 */
function fit(p: Print, m: Model): number {
  let sum = 0;
  for (const id in p) { const n = m.nets.get(id); if (n) { const z = (p[id]! - n.mean) / n.sd; sum -= 4.5 * Math.log(1 + z * z / 8) + Math.log(n.sd); } }
  return sum * TEMPER;
}

export class RoomFinder {
  rooms: ScannedRoom[] = [];
  motion: Motion = 'starting';
  /** Room the laptop is in, or null when it is being carried or nothing is scanned yet. */
  current: ScannedRoom | null = null;
  /** How sure the choice is, 0..1, and whether the spot looks like none of the scanned rooms. */
  sure = 0; strange = false; networks = 0;
  scan: { name: string; from: number; got: Print[]; dbm: number[] } | null = null;
  private models = new Map<number, Model>(); private known: Known = new Map(); private belief = new Map<number, number>();
  private heard: { t: number; nets: Print }[] = []; private lastOk = 0; private away = 0; private rest = 0; private odd = 0;
  /** Signal when the user last named the room. While it stays like this, only lasting evidence can overrule them. */
  private told: Print | null = null; private against = 0;

  constructor(private store: Storage | null) {
    try {
      const saved = JSON.parse(store?.getItem(KEY) ?? '[]') as ScannedRoom[];
      if (Array.isArray(saved)) this.rooms = saved.filter(r => r && typeof r.name === 'string' && Array.isArray(r.samples) && r.samples.length && Number.isFinite(r.dbm));
    } catch { /* unreadable: start without rooms */ }
    this.relearn();
  }
  save(): void { try { this.store?.setItem(KEY, JSON.stringify(this.rooms)); } catch { /* keep working without storage */ } }
  private relearn(): void { this.known = pool(this.rooms.flatMap(r => r.samples)); this.models = new Map(this.rooms.map(r => [r.id, learn(r.samples, this.known)])); }
  /** Forget readings in progress, e.g. when the feed restarts. */
  restart(): void { this.motion = 'starting'; this.current = null; this.scan = null; this.heard = []; this.lastOk = 0; this.doubt(); }
  private doubt(): void { this.belief.clear(); this.sure = this.away = this.rest = this.odd = 0; this.strange = false; }
  forget(): void { this.rooms = []; this.relearn(); this.restart(); this.save(); }
  remove(name: string): void {
    this.rooms = this.rooms.filter(r => r.name !== name); this.relearn(); this.doubt(); this.current = null; this.motion = 'starting'; this.save();
  }
  rename(from: string, to: string): boolean {
    const r = this.named(from), name = to.trim(); if (!r || !name || (this.named(name) ?? r) !== r) return false;
    r.name = name; this.save(); return true;
  }
  named(name: string): ScannedRoom | undefined { return this.rooms.find(r => r.name.toLowerCase() === name.trim().toLowerCase()); }

  /** Typical signal difference between two rooms, in dB. */
  apart(a: ScannedRoom, b: ScannedRoom): number { return difference(this.models.get(a.id)!.mid, this.models.get(b.id)!.mid) ?? 12; }

  /* ---------- scanning a room ---------- */

  begin(now: number, name: string): void { this.scan = { name: name.trim(), from: now, got: [], dbm: [] }; }
  /** Seconds left, and 0 once there is enough. Null when the networks stopped arriving. */
  left(now: number): number | null {
    const s = this.scan; if (!s) return 0;
    const age = (now - s.from) / 1000; if (age < SCAN_S) return Math.ceil(SCAN_S - age);
    return s.got.length >= SCAN_MIN ? 0 : age > SCAN_S * 3 ? null : 1;
  }
  /** Keep the scan. Scanning the same name again adds to it. Returns the room it is easily confused with, if any. */
  finish(): { room: ScannedRoom; like: ScannedRoom | null } {
    const s = this.scan!, old = this.named(s.name), dbm = middle(s.dbm); this.scan = null;
    const room = old ?? { id: Math.max(0, ...this.rooms.map(r => r.id)) + 1, name: s.name, samples: [], dbm };
    if (old) old.dbm = (old.dbm + dbm) / 2; else this.rooms.push(room);
    room.samples = [...room.samples, ...s.got].slice(-KEEP); this.relearn(); this.settle(room); this.save();
    return { room, like: this.rival(room) };
  }
  /** Groups of readings that fit another room as well as their own (each judged without itself) mean the two are hard to tell apart. */
  private rival(room: ScannedRoom): ScannedRoom | null {
    const all = room.samples, groups = Math.max(2, Math.floor(all.length / 5)), wrong = new Map<ScannedRoom, number>(), sum = (g: Print[], m: Model): number => g.reduce((s, p) => s + fit(p, m), 0);
    for (let g = 0; g < groups; g++) {
      const mine = all.filter((_, i) => i % groups === g), own = sum(mine, learn(all.filter((_, i) => i % groups !== g), this.known));
      for (const r of this.rooms) if (r !== room && sum(mine, this.models.get(r.id)!) > own - 0.7) wrong.set(r, (wrong.get(r) ?? 0) + 1);
    }
    const worst = [...wrong].sort((a, b) => b[1] - a[1])[0];
    return worst && worst[1] >= groups / 2 ? worst[0] : null;
  }
  /** The user says which room this is. Recent readings are added to it, so the same mistake is less likely. */
  correct(room: ScannedRoom): void {
    room.samples = [...room.samples, ...this.heard.map(h => h.nets)].slice(-KEEP); this.relearn(); this.settle(room); this.told = typical(this.heard.map(h => h.nets)); this.against = 0; this.save();
  }
  private settle(room: ScannedRoom): void {
    this.doubt(); this.told = null; this.current = room; this.motion = 'still'; this.sure = 1; for (const r of this.rooms) this.belief.set(r.id, r === room ? 0.98 : 0.02 / Math.max(1, this.rooms.length - 1));
  }

  /* ---------- finding the laptop ---------- */

  /** Add freshly heard networks. Returns true when the room or its state changed. */
  hear(now: number, nets: Print, dbm: number): boolean {
    const was = `${this.motion}|${this.current?.id}|${this.strange}`;
    this.lastOk ||= now; this.heard.push({ t: now, nets }); while (this.heard[0]!.t < now - 30_000) this.heard.shift();
    this.networks = new Set(this.heard.flatMap(h => Object.keys(h.nets))).size;                 // over 30 s, because one reading may list a single network
    if (this.networks >= MIN_COMMON) this.lastOk = now;
    else if (this.motion !== 'blind' && now - this.lastOk <= 30_000 && this.rooms.length && !this.scan) { this.think(nets); return false; }
    else { if (now - this.lastOk > 30_000) { this.motion = 'blind'; this.current = null; } return was !== `${this.motion}|${this.current?.id}|${this.strange}`; }
    if (this.scan) { this.scan.got.push(nets); this.scan.dbm.push(dbm); return false; }
    if (!this.rooms.length) { this.motion = 'starting'; return false; }
    if (this.motion === 'blind') this.motion = 'starting';
    this.think(nets); this.follow(now, typical(this.heard.filter(h => h.t > now - 7000).map(h => h.nets)));
    return was !== `${this.motion}|${this.current?.id}|${this.strange}`;
  }
  /** Fold one reading into the running belief about every room. */
  private think(p: Print): void {
    const n = this.rooms.length, fits = this.rooms.map(r => fit(p, this.models.get(r.id)!)), top = Math.max(...fits); let sum = 0;
    const next = this.rooms.map((r, i) => {
      const b = this.belief.get(r.id) ?? 1 / n, prior = n === 1 ? 1 : b * STAY + (1 - b) * (1 - STAY) / (n - 1), v = prior * Math.exp(fits[i]! - top); sum += v; return v;
    });
    this.rooms.forEach((r, i) => this.belief.set(r.id, next[i]! / sum));
  }
  private follow(now: number, recent: Print): void {
    const best = this.rooms.reduce((a, b) => this.belief.get(b.id)! > this.belief.get(a.id)! ? b : a); this.sure = this.belief.get(best.id)!;
    const off = difference(typical(this.heard.slice(-6).map(h => h.nets)), this.models.get(best.id)!.mid);
    if (off !== null) this.odd = off >= STRANGE ? this.odd + 1 : 0; this.strange = this.odd >= 4;
    const before = typical(this.heard.filter(h => h.t <= now - 7000 && h.t > now - 16_000).map(h => h.nets)), shift = difference(recent, before);
    if (this.motion === 'still') {
      this.away = shift !== null && shift >= LEFT ? this.away + 1 : 0;
      if (this.away >= 2) { this.motion = 'moving'; this.told = null; this.away = this.rest = 0; } else if (best !== this.current && this.sure > SURE) {
        if (this.told && (difference(typical(this.heard.slice(-6).map(h => h.nets)), this.told) ?? 0) < TOLD && ++this.against < PATIENCE) return;
        this.current = best; this.told = null;
      }
      return;
    }
    this.rest = shift !== null && shift < STEADY ? this.rest + 1 : 0;
    if (this.sure > SURE && (this.rest >= 2 || (this.motion === 'starting' && this.heard.length >= 3))) { this.motion = 'still'; this.current = best; this.rest = 0; }
  }
}
