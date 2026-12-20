/** Three-note alert chime, synthesised so there is no audio file to load. */
export class Chime {
  muted = false;
  private ctx: AudioContext | null = null;
  private timer = 0;

  /** Browsers only allow sound after a click or key press, so call this from one. */
  unlock(): void {
    this.ctx ??= new AudioContext();
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }
  start(): void { this.stop(); this.ring(); this.timer = window.setInterval(() => this.ring(), 2600); }
  stop(): void { clearInterval(this.timer); }

  /** Short cue for the movement test, so the user need not watch the screen: rising means walk, falling means stop. */
  cue(up: boolean): void { this.ring(up ? [[520, 0], [780, 0.18]] : [[780, 0], [520, 0.18]], true); }

  private ring(notes: readonly (readonly [number, number])[] = [[880, 0], [660, 0.2], [880, 0.4]], always = false): void {
    const a = this.ctx;
    if ((this.muted && !always) || !a || a.state !== 'running') return;
    for (const [freq, at] of notes) {
      const t = a.currentTime + at, osc = a.createOscillator(), gain = a.createGain();
      osc.type = 'sine'; osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.16, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      osc.connect(gain).connect(a.destination); osc.start(t); osc.stop(t + 0.55);
    }
  }
}
