import type { Spell } from '../logic/GestureMath';

// Each spell hums on its own note; the hoops ring up a pentatonic scale.
const HUM: Record<Exclude<Spell, 'none'>, number> = { lift: 220, push: 146.83, pull: 164.81 };
const BELLS = [523.25, 659.25, 783.99, 880, 1046.5, 1318.5];

/**
 * Everything you hear is made here with Web Audio: no sound files. Silent
 * until the first press or key, as browsers require.
 */
export class Sound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private wet!: GainNode;
  private humGain!: GainNode;
  private humFilter!: BiquadFilterNode;
  private humOscs: OscillatorNode[] = [];
  private noise!: AudioBuffer;
  private current: Spell = 'none';
  public muted = false;

  /** Call from a user gesture. */
  public unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;

    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.7;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    this.master.connect(limiter).connect(ctx.destination);

    // A short feedback echo stands in for a room
    this.wet = ctx.createGain();
    this.wet.gain.value = 0.28;
    const delay = ctx.createDelay(1);
    delay.delayTime.value = 0.19;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.38;
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 2600;
    this.wet.connect(delay).connect(tone).connect(feedback).connect(delay);
    tone.connect(this.master);

    // The hum: two detuned voices through a filter that opens with speed
    this.humFilter = ctx.createBiquadFilter();
    this.humFilter.type = 'lowpass';
    this.humFilter.frequency.value = 600;
    this.humFilter.Q.value = 6;
    this.humGain = ctx.createGain();
    this.humGain.gain.value = 0;
    this.humFilter.connect(this.humGain);
    this.humGain.connect(this.master);
    this.humGain.connect(this.wet);
    for (const [type, detune] of [['sawtooth', -7], ['triangle', 7], ['sine', 1200]] as const) {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.detune.value = detune;
      osc.frequency.value = HUM.lift;
      const g = ctx.createGain();
      g.gain.value = type === 'sawtooth' ? 0.25 : 0.5;
      osc.connect(g).connect(this.humFilter);
      osc.start();
      this.humOscs.push(osc);
    }
    const vibrato = ctx.createOscillator();
    vibrato.frequency.value = 5.2;
    const depth = ctx.createGain();
    depth.gain.value = 6;
    vibrato.connect(depth);
    for (const osc of this.humOscs) depth.connect(osc.detune);
    vibrato.start();

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    if (this.ctx) this.master.gain.setTargetAtTime(muted ? 0 : 0.7, this.ctx.currentTime, 0.05);
  }

  /** Every frame: which spell is running and how fast its object moves. */
  public update(spell: Spell, speed: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    if (spell !== this.current) {
      if (spell !== 'none') {
        for (const osc of this.humOscs) osc.frequency.setTargetAtTime(HUM[spell], t, 0.03);
        this.sparkle(spell);
      }
      this.humGain.gain.setTargetAtTime(spell === 'none' ? 0 : 0.16, t, spell === 'none' ? 0.12 : 0.04);
      this.current = spell;
    }
    if (spell !== 'none') {
      this.humFilter.frequency.setTargetAtTime(420 + Math.min(speed, 12) * 230, t, 0.08);
    }
  }

  /** A quick run of high notes as a spell starts. */
  private sparkle(spell: Spell) {
    const start = spell === 'push' ? 2 : spell === 'pull' ? 1 : 0;
    for (let k = 0; k < 3; k++) this.bell(BELLS[start + k] * 2, 0.05, k * 0.045, 0.35);
  }

  /** A hoop is cleared; `index` 0 to 2 climbs, and the last one rings a chord. */
  public chime(index: number, all: boolean) {
    if (!this.ctx) return;
    const notes = all ? [0, 2, 4, 5] : [index, index + 2];
    notes.forEach((n, k) => this.bell(BELLS[n], all ? 0.2 : 0.18, k * 0.07, all ? 2.4 : 1.4));
    this.whoosh(0.25);
  }

  /** Something hit the floor or a wall. */
  public thud(impact: number) {
    const ctx = this.ctx;
    if (!ctx || impact < 1.2) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 180 + impact * 40;
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.min(0.5, impact * 0.05), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    src.connect(filter).connect(g).connect(this.master);
    src.start(t, Math.random() * 0.2, 0.2);
  }

  /** A breath of air, as when the course is reset. */
  public whoosh(level: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 2;
    filter.frequency.setValueAtTime(400, t);
    filter.frequency.exponentialRampToValueAtTime(3200, t + 0.5);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + 0.12);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
    src.connect(filter).connect(g);
    g.connect(this.master);
    g.connect(this.wet);
    src.start(t);
    src.stop(t + 0.65);
  }

  private bell(freq: number, level: number, delay: number, decay: number) {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    g.connect(this.master);
    g.connect(this.wet);
    // A struck bar: the note and two inharmonic partials
    for (const [ratio, amp] of [[1, 1], [2.76, 0.35], [5.4, 0.12]]) {
      const osc = ctx.createOscillator();
      osc.frequency.value = freq * ratio;
      const pg = ctx.createGain();
      pg.gain.value = amp;
      osc.connect(pg).connect(g);
      osc.start(t);
      osc.stop(t + decay + 0.05);
    }
  }
}
