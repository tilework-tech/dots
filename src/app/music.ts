import { assetUrl } from './deploy';
import { BAR_SECONDS, TaikoScore, ending, type Scene, type Stroke } from './score';
import type { SoundEvents } from './sound-cues';

// Four two-second slots per drum (soft pair, loud pair), then six seconds of room.
const offset = { kick: 0, floor: 8, low: 16, room: 24 };

export class Drums {
  private readonly mix: GainNode;
  private air?: AudioBufferSourceNode;
  private readonly room: GainNode;
  constructor(private ctx: BaseAudioContext, private kit: AudioBuffer, destination: AudioNode) {
    this.mix = ctx.createGain();
    this.mix.connect(destination);
    this.room = ctx.createGain();
    this.room.gain.value = 0;
    this.room.connect(this.mix);
  }

  duck(speaking: boolean, at: number, immediate = false): void {
    if (immediate) {
      this.mix.gain.setValueAtTime(1, at);
      return;
    }
    this.mix.gain.setTargetAtTime(speaking ? 0.24 : 1, at, speaking ? 0.045 : 0.22);
  }

  ambience(menu: boolean, at: number): void {
    if (menu === !!this.air) return;
    this.room.gain.cancelScheduledValues(at);
    this.room.gain.setTargetAtTime(menu ? 0.045 : 0, at, 0.12);
    if (menu) {
      const air = this.ctx.createBufferSource();
      air.buffer = this.kit;
      air.loop = true;
      air.loopStart = offset.room;
      air.loopEnd = offset.room + 6;
      air.connect(this.room);
      air.start(at, offset.room);
      this.air = air;
    } else {
      this.air?.stop(at + 0.7);
      this.air = undefined;
    }
  }

  play(notes: Stroke[], at: number) {
    return notes.map(note => {
      const source = this.ctx.createBufferSource();
      source.buffer = this.kit;
      source.playbackRate.value = note.rate;
      const gain = this.ctx.createGain();
      gain.gain.value = note.gain;
      source.connect(gain).connect(this.mix);
      source.start(at + note.time, offset[note.drum] + note.take * 2, 1.99);
      return { source, gain };
    });
  }
}

export async function loadMusic(ctx: AudioContext, destination: AudioNode): Promise<Music> {
  const response = await fetch(assetUrl(import.meta.env.BASE_URL, 'audio/drums.mp3'));
  if (!response.ok) throw Error('Drum kit unavailable');
  const kit = await ctx.decodeAudioData(await response.arrayBuffer());
  return new Music(ctx, kit, destination);
}

export class Music {
  private score = new TaikoScore();
  private drums: Drums;
  private output: GainNode;
  private scene: Scene = 'menu';
  private timer: number | undefined;
  private nextBar = 0;
  private pending = new Map<AudioBufferSourceNode, GainNode>();

  constructor(private ctx: AudioContext, kit: AudioBuffer, destination: AudioNode) {
    this.output = ctx.createGain();
    this.output.gain.value = 0;
    this.output.connect(destination);
    this.drums = new Drums(ctx, kit, this.output);
  }

  observe(events: SoundEvents): void {
    if (this.timer !== undefined) this.score.observe(events);
  }

  duck(speaking: boolean): void {
    this.drums.duck(speaking, this.ctx.currentTime);
  }

  start(scene: Scene): void {
    if (this.scene !== scene) {
      this.scene = scene;
      this.score = new TaikoScore();
    }
    if (this.timer !== undefined) return;
    this.output.gain.setTargetAtTime(1, this.ctx.currentTime, 0.01);
    this.nextBar = this.ctx.currentTime + 0.04;
    this.schedule();
  }

  // One wake-up per bar. The audio clock spaces individual strokes, even through a slow frame.
  private schedule = (): void => {
    const now = this.ctx.currentTime;
    if (now >= this.nextBar - 0.25) {
      if (this.nextBar < now) this.nextBar = now + 0.02;
      this.drums.ambience(this.scene === 'menu', this.nextBar);
      this.play(this.score.bar(this.scene), this.nextBar);
      this.nextBar += BAR_SECONDS;
    }
    this.timer = window.setTimeout(this.schedule, Math.max(100, (this.nextBar - now - 0.2) * 1000));
  };

  private play(notes: Stroke[], at: number): void {
    for (const { source, gain } of this.drums.play(notes, at)) {
      this.pending.set(source, gain);
      source.onended = () => this.pending.delete(source);
    }
  }

  stop(result?: 'win' | 'lose', at = this.ctx.currentTime): void {
    window.clearTimeout(this.timer);
    this.timer = undefined;
    this.score = new TaikoScore();
    for (const [source, gain] of this.pending) {
      gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.003);
      source.stop(this.ctx.currentTime + 0.018);
    }
    this.pending.clear();
    this.drums.ambience(false, at);
    if (result) {
      this.drums.duck(false, at, true);
      this.play(ending(result), at);
    } else this.output.gain.setTargetAtTime(0, at, 0.01);
  }
}
