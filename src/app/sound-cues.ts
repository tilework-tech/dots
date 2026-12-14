/**
 * The sound director: turns the battle effects' per-frame events (see
 * `render/effects.ts`) into a few sound cues for `audio.ts` to synthesize. A melee
 * produces dozens of hits a second; playing each would be a wall of noise, so hits and
 * deaths are rate-limited into a rhythm whose loudness follows how much happened.
 * Pure (no Web Audio), so what the player hears is testable.
 */

import type { SideId } from '../core/matchdef';

export type SoundKind = 'hit' | 'death' | 'capture' | 'win' | 'lose' | 'empty' | 'locked' | 'alarm'
  /** Menu foley: a sheet of paper moving, a knock on the table, and the short brass sting. */
  | 'paper' | 'tap' | 'sting';

export interface SoundCue {
  kind: SoundKind;
  /** 0..1 loudness before the master volume. */
  gain: number;
  /** Playback-rate multiplier (1 is the sound's base pitch). */
  pitch: number;
}

/** The parts of a frame's effect events the director listens to. */
export interface SoundEvents {
  hits: number;
  deaths: number;
  ownDeaths: number;
  captures: readonly { side: SideId }[];
  /** Units the mission needs (wagons, wounded…) lost this frame. */
  preciousLosses?: number;
}

/** Shortest gaps between two contact ticks and between two death pops, in seconds. */
const HIT_GAP = 0.045;
const DEATH_GAP = 0.06;
/** How far repeated cues wander in pitch (±, as a fraction). */
const PITCH_SPREAD = 0.09;
/** Our own losses sound this much lower than a kill. */
const OWN_LOSS_PITCH = 0.72;
/** Shortest gap between two alarms (s): a burst of losses rings once. */
const ALARM_GAP = 0.6;

export class SoundDirector {
  private lastHit = -Infinity;
  private lastDeath = -Infinity;
  private lastAlarm = -Infinity;
  private pendingHits = 0;
  private pendingKills = 0;
  private pendingLosses = 0;
  private step = 0;
  private resolved = false;

  constructor(private readonly localSide: SideId) {}

  /** The cues to play for one frame's events at `time` seconds. */
  frame(events: SoundEvents, time: number): SoundCue[] {
    const cues: SoundCue[] = [];
    this.pendingHits += events.hits;
    this.pendingKills += events.deaths - events.ownDeaths;
    this.pendingLosses += events.ownDeaths;

    if (this.pendingHits > 0 && time - this.lastHit >= HIT_GAP) {
      cues.push({ kind: 'hit', gain: loudness(this.pendingHits, 0.22, 0.6), pitch: this.wander() });
      this.pendingHits = 0;
      this.lastHit = time;
    }
    if (this.pendingKills + this.pendingLosses > 0 && time - this.lastDeath >= DEATH_GAP) {
      // A frame with both plays the loss: hearing your own side fall matters more.
      const ours = this.pendingLosses > 0;
      const count = this.pendingKills + this.pendingLosses;
      cues.push({ kind: 'death', gain: loudness(count, 0.45, 0.95), pitch: this.wander() * (ours ? OWN_LOSS_PITCH : 1) });
      this.pendingKills = 0;
      this.pendingLosses = 0;
      this.lastDeath = time;
    }
    if ((events.preciousLosses ?? 0) > 0 && time - this.lastAlarm >= ALARM_GAP) {
      cues.push({ kind: 'alarm', gain: 0.9, pitch: 1 });
      this.lastAlarm = time;
    }
    for (const c of events.captures) {
      const ours = c.side === this.localSide;
      cues.push({ kind: 'capture', gain: ours ? 0.85 : 0.7, pitch: ours ? 1 : 0.75 });
    }
    return cues;
  }

  /** The sting for the match's end (once): a win for our side, otherwise a loss. */
  result(winner: SideId | null): SoundCue[] {
    if (this.resolved) return [];
    this.resolved = true;
    return [{ kind: winner === this.localSide ? 'win' : 'lose', gain: 1, pitch: 1 }];
  }

  /** A deterministic pitch walk round 1 (golden-ratio steps), so repeats never drone. */
  private wander(): number {
    this.step = (this.step + 0.618034) % 1;
    return 1 + (this.step * 2 - 1) * PITCH_SPREAD;
  }
}

/** Loudness growing with the log of a count, from `base` for one to at most `max`. */
function loudness(count: number, base: number, max: number): number {
  return Math.min(max, base * (1 + Math.log2(Math.max(1, count)) * 0.35));
}
