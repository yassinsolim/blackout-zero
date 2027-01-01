import type { Vec3 } from '../engine/math';
import type { WeaponId } from '../weapons/defs';
import {
  SFX_NAMES, SHOT_VOICES, synthAmbience, synthGroan, synthImpulse, synthSfx, synthShot, type Samples, type SfxName,
} from './synth';

const MAX_VOICES = 40;
const GROANS = 6;

/**
 * Spatial playback of the synthesised bank. Nothing exists until `unlock()` runs inside a user
 * gesture, as browsers require.
 */
export class Audio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private reverb!: GainNode;
  private readonly bank = new Map<string, AudioBuffer>();
  private ambience: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private voices = 0;
  private volume = 0.8;
  /** Sounds started since load; part of the diagnostics snapshot. */
  played = 0;

  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -14;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.14;
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(limiter).connect(ctx.destination);
    const convolver = ctx.createConvolver();
    const sr = ctx.sampleRate;
    const ir = ctx.createBuffer(2, Math.floor(1.5 * sr), sr);
    ir.copyToChannel(synthImpulse(1.5, sr, 1), 0);
    ir.copyToChannel(synthImpulse(1.5, sr, 2), 1);
    convolver.buffer = ir;
    this.reverb = ctx.createGain();
    this.reverb.gain.value = 0.3;
    this.reverb.connect(convolver).connect(this.master);
  }

  get ready(): boolean {
    return this.ctx !== null;
  }

  get state(): string {
    return this.ctx?.state ?? 'locked';
  }

  /** Renders the whole bank in small slices so loading never blocks a frame for long. */
  async prepare(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || this.bank.size) return;
    const sr = ctx.sampleRate;
    const jobs: [string, () => Samples][] = [];
    (Object.keys(SHOT_VOICES) as WeaponId[]).forEach((id, i) => {
      jobs.push([`shot-${id}`, () => synthShot(SHOT_VOICES[id], sr, false, i + 1)]);
      jobs.push([`shot-${id}+`, () => synthShot(SHOT_VOICES[id], sr, true, i + 1)]);
    });
    for (const n of SFX_NAMES) jobs.push([n, () => synthSfx(n, sr)]);
    for (let i = 0; i < GROANS; i++) jobs.push([`groan-${i}`, () => synthGroan(i + 1, sr)]);
    for (const k of ['wind', 'rain'] as const) jobs.push([`amb-${k}`, () => synthAmbience(k, sr)]);
    let start = performance.now();
    for (const [name, make] of jobs) {
      const samples = make();
      const buffer = ctx.createBuffer(1, samples.length, sr);
      buffer.copyToChannel(samples, 0);
      this.bank.set(name, buffer);
      if (performance.now() - start > 24) {
        await new Promise((r) => setTimeout(r));
        start = performance.now();
      }
    }
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03);
  }

  /** Room size: wet for the bunker, drier for the yard. */
  setRoom(wet: number, bed: 'wind' | 'rain' | null): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.reverb.gain.value = wet;
    if (this.ambience) {
      const { src, gain } = this.ambience;
      gain.gain.setTargetAtTime(0, ctx.currentTime, 0.2);
      src.stop(ctx.currentTime + 1);
      this.ambience = null;
    }
    const buffer = bed && this.bank.get(`amb-${bed}`);
    if (!buffer) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(bed === 'rain' ? 0.3 : 0.35, ctx.currentTime, 0.8);
    src.connect(gain).connect(this.master);
    src.start();
    this.ambience = { src, gain };
  }

  listener(pos: Vec3, forward: Vec3): void {
    const l = this.ctx?.listener;
    if (!l) return;
    if (l.positionX) {
      l.positionX.value = pos.x;
      l.positionY.value = pos.y;
      l.positionZ.value = pos.z;
      l.forwardX.value = forward.x;
      l.forwardY.value = forward.y;
      l.forwardZ.value = forward.z;
    } else {
      // Firefox only has the older setters.
      l.setPosition(pos.x, pos.y, pos.z);
      l.setOrientation(forward.x, forward.y, forward.z, 0, 1, 0);
    }
  }

  /** Plays at a place in the world, or in the player's head when `at` is null. */
  play(name: SfxName, at: Vec3 | null = null, gain = 1, rate = 1): void {
    this.start(name, at, gain, rate);
  }

  shot(id: WeaponId, upgraded: boolean, at: Vec3 | null): void {
    this.start(upgraded ? `shot-${id}+` : `shot-${id}`, at, at ? 1.1 : 0.62, 0.96 + Math.random() * 0.08);
  }

  groan(at: Vec3, rate: number): void {
    this.start(`groan-${Math.floor(Math.random() * GROANS)}`, at, 0.8, rate * (0.9 + Math.random() * 0.2));
  }

  private start(name: string, at: Vec3 | null, gain: number, rate: number): void {
    const ctx = this.ctx;
    const buffer = this.bank.get(name);
    if (!ctx || !buffer || ctx.state !== 'running' || this.voices >= MAX_VOICES) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(g);
    let out: AudioNode = g;
    if (at) {
      const p = ctx.createPanner();
      p.panningModel = 'equalpower';
      p.distanceModel = 'inverse';
      p.refDistance = 4;
      p.rolloffFactor = 1.25;
      p.positionX.value = at.x;
      p.positionY.value = at.y;
      p.positionZ.value = at.z;
      g.connect(p);
      out = p;
    }
    out.connect(this.master);
    out.connect(this.reverb);
    this.voices++;
    this.played++;
    src.onended = () => {
      this.voices--;
      out.disconnect();
    };
    src.start();
  }

  suspend(): void {
    void this.ctx?.suspend();
  }

  resume(): void {
    void this.ctx?.resume();
  }
}
