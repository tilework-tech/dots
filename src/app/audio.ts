/**
 * Game sound: synthesizes the {@link SoundCue}s the sound director picks with Web Audio
 * oscillators, filtered noise and gain envelopes. A sampled score shares the context. Everything runs
 * through one compressor and a master gain, and at most {@link MAX_VOICES} sounds play
 * at once (extra cues are dropped). Browsers start an `AudioContext` suspended until a
 * user gesture, so the context is created and resumed from the first pointer or key
 * press (and resumed again when the tab comes back, for iOS's interrupted state).
 */

import type { SoundCue, SoundKind, SoundEvents } from './sound-cues';
import { subscribeFlankHits } from '../render/effects';
import type { FxPrefs } from './fx-settings';
import type { Music } from './music';
import type { Scene } from './score';

export interface GameAudio {
  play(cues: readonly SoundCue[]): void;
  settings(prefs: FxPrefs): void;
  scene(scene: Scene): void;
  observe(events: SoundEvents): void;
  dialogue(speaking: boolean): void;
}

/** Most sounds playing at once. */
const MAX_VOICES = 8;
/** Master volume after the compressor. */
const MASTER_GAIN = 0.6;

export function createGameAudio(initial: FxPrefs): GameAudio {
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  /** The bus every voice connects to (the compressor in front of the master gain). */
  let input: AudioNode | null = null;
  let noise: AudioBuffer | null = null;
  let { muted, music: enabled } = initial;
  const params = new URLSearchParams(location.search);
  const allowMusic = import.meta.env.MODE !== 'test' && !navigator.webdriver
    && !('__DOTS_NO_ANALYTICS__' in window) && !location.pathname.includes('/design/trailer/')
    && !params.has('trailer') && !params.has('replay');
  let scene: Scene | null = 'menu';
  let speaking = false;
  let music: Music | undefined;
  let loading = false;

  function syncMusic(): void {
    if (!allowMusic || !ctx || !input || scene === null) return;
    if (muted || !enabled) {
      music?.stop();
    } else if (music) {
      music.start(scene);
    } else if (!loading) {
      loading = true;
      const context = ctx, destination = input;
      import('./music').then(module => module.loadMusic(context, destination)).then(player => {
        music = player;
        music.duck(speaking);
        syncMusic();
      }).catch(() => { loading = false; }); // A later gesture can retry without interrupting effects.
    }
  }

  let voices = 0;

  function unlock(): void {
    if (ctx === null) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctor === undefined) return;
      ctx = new Ctor();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 12;
      comp.ratio.value = 8;
      comp.attack.value = 0.002;
      comp.release.value = 0.2;
      master = ctx.createGain();
      master.gain.value = muted ? 0 : MASTER_GAIN;
      comp.connect(master).connect(ctx.destination);
      input = comp;
      noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.4), ctx.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    if (!music) syncMusic();
    if (ctx.state !== 'running') ctx.resume().catch(() => { /* not a gesture iOS accepts; the next press retries */ });
  }
  for (const type of ['pointerdown', 'keydown', 'touchend'] as const) window.addEventListener(type, unlock, { capture: true });
  document.addEventListener('visibilitychange', () => {
    if (!ctx) return;
    (document.hidden ? ctx.suspend() : ctx.resume()).catch(() => { /* retried on the next press */ });
  });

  const bus = (): AudioNode => input!;

  /** A gain envelope: rise in `attack` s to `peak`, fall exponentially over `decay` s. */
  function envelope(at: number, peak: number, attack: number, decay: number): GainNode {
    const g = ctx!.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
    return g;
  }

  function tone(at: number, type: OscillatorType, from: number, to: number, peak: number, attack: number, decay: number, filterHz?: number): AudioScheduledSourceNode {
    const osc = ctx!.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, at);
    if (to !== from) osc.frequency.exponentialRampToValueAtTime(to, at + attack + decay);
    let node: AudioNode = osc;
    if (filterHz !== undefined) {
      const lp = ctx!.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = filterHz;
      node = node.connect(lp);
    }
    node.connect(envelope(at, peak, attack, decay)).connect(bus());
    osc.start(at);
    osc.stop(at + attack + decay + 0.02);
    return osc;
  }

  function hiss(at: number, centre: number, q: number, peak: number, decay: number): AudioScheduledSourceNode {
    const src = ctx!.createBufferSource();
    src.buffer = noise;
    const bp = ctx!.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = centre;
    bp.Q.value = q;
    src.connect(bp).connect(envelope(at, peak, 0.001, decay)).connect(bus());
    src.start(at, Math.random() * 0.3);
    src.stop(at + decay + 0.02);
    return src;
  }

  /** Schedule one cue; returns the nodes whose end frees its voice. */
  function synth(kind: SoundKind | 'flank', gain: number, pitch: number, at: number): AudioScheduledSourceNode[] {
    switch (kind) {
      case 'flank':
        return [
          tone(at, 'triangle', 980, 310, 0.48 * gain, 0.002, 0.11),
          tone(at + 0.045, 'square', 1470, 620, 0.12 * gain, 0.002, 0.08, 2800),
          hiss(at, 3800, 2, 0.3 * gain, 0.055),
        ];
      case 'hit':
        return [hiss(at, 2600 * pitch, 1.4, 0.55 * gain, 0.035)];
      case 'death':
        return [
          tone(at, 'triangle', 540 * pitch, 120 * pitch, 0.7 * gain, 0.003, 0.13),
          hiss(at, 1200 * pitch, 0.8, 0.35 * gain, 0.06),
        ];
      case 'capture':
        return [
          tone(at, 'sine', 660 * pitch, 660 * pitch, 0.4 * gain, 0.006, 0.7),
          tone(at + 0.09, 'sine', 990 * pitch, 990 * pitch, 0.32 * gain, 0.006, 0.8),
        ];
      case 'win':
        return [523, 659, 784, 1047].map((f, i) => tone(at + i * 0.11, 'triangle', f, f, 0.45 * gain, 0.008, i === 3 ? 1.1 : 0.35));
      case 'lose':
        return [392, 370, 330, 247].map((f, i) => tone(at + i * 0.2, 'square', f, f, 0.18 * gain, 0.01, i === 3 ? 1.2 : 0.4, 900));
      case 'empty':
        return [tone(at, 'square', 120, 95, 0.22 * gain, 0.005, 0.16, 500)];
      case 'alarm':
        return [tone(at, 'square', 880, 880, 0.2 * gain, 0.004, 0.12, 2400), tone(at + 0.15, 'square', 622, 622, 0.2 * gain, 0.004, 0.2, 2400)];
      case 'paper':
        return [hiss(at, 1900 * pitch, 0.7, 0.32 * gain, 0.12), hiss(at + 0.05, 3200 * pitch, 1.1, 0.16 * gain, 0.09)];
      case 'tap':
        return [tone(at, 'triangle', 230 * pitch, 160 * pitch, 0.42 * gain, 0.002, 0.06, 1400), hiss(at, 3400, 2.5, 0.12 * gain, 0.015)];
      case 'sting':
        return [147, 220, 294].map((f, i) => tone(at + i * 0.16, 'sawtooth', f, f, 0.2 * gain, 0.03, i === 2 ? 1.2 : 0.45, 1100));
      case 'locked':
        return [tone(at, 'square', 1500, 1500, 0.12 * gain, 0.002, 0.03, 3000), tone(at + 0.07, 'square', 1100, 1100, 0.12 * gain, 0.002, 0.04, 3000)];
    }
  }

  function playVoice(nodes: AudioScheduledSourceNode[]): void {
    voices++;
    let left = nodes.length;
    for (const node of nodes) node.onended = () => { if (--left === 0) voices--; };
  }

  // BattleEffects publishes visible impacts; this page-lifetime subscriber shares
  // the same unlocked context, mute setting and voice budget as ordinary cues.
  let lastFlank = -Infinity;
  subscribeFlankHits(hit => {
    if (muted || ctx === null || ctx.state !== 'running' || voices >= MAX_VOICES) return;
    if (ctx.currentTime - lastFlank < 0.18) return;
    lastFlank = ctx.currentTime;
    playVoice(synth('flank', Math.min(1, 0.65 + hit.strength * 0.35), 1, ctx.currentTime + 0.005));
  });

  return {
    play(cues) {
      if (!cues.length) return;
      const at = (ctx?.currentTime ?? 0) + 0.005;
      for (const cue of cues) {
        if (cue.kind === 'win' || cue.kind === 'lose') {
          scene = null;
          speaking = false;
          if (music && enabled && !muted && ctx?.state === 'running') {
            music.stop(cue.kind, at);
            continue;
          }
          music?.stop();
        }
        if (muted || ctx?.state !== 'running') continue;
        // Stings always play; the rest give way once every voice is busy.
        if (voices >= MAX_VOICES && cue.kind !== 'win' && cue.kind !== 'lose') continue;
        const nodes = synth(cue.kind, cue.gain, cue.pitch, at);
        // A voice is busy until every node of its sound has ended.
        playVoice(nodes);
      }
    },
    observe(events) { music?.observe(events); },
    scene(next) {
      scene = next;
      speaking = false;
      music?.duck(false);
      syncMusic();
    },
    dialogue(next) {
      if (next === speaking) return;
      speaking = next;
      music?.duck(next);
    },
    settings(next) {
      muted = next.muted;
      enabled = next.music;
      if (scene === null && (!enabled || muted)) music?.stop();
      syncMusic();
      if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : MASTER_GAIN, ctx.currentTime, 0.02);
    },
  };
}
