/**
 * Character dialogue in a match: which line shows, whether the solo campaign is paused
 * for it, and what the latest order points at. DOM-free and wall-clock driven; the sim
 * only records what was said (`Simulation.getDialogue`), so pausing is the app simply
 * not ticking — the battle, replays and checksums are unchanged.
 *
 * Pause rules (read the critical orders, then straight back to the action):
 * - only an order marked `pause` pauses (a mission's opening, the Hunt's lessons), and only
 *   where the match can pause (solo campaign, not online, not a replay) and the player has
 *   not switched pausing off;
 * - every other order is shown over play, for longer than chatter;
 * - an order already paused for (the same words) never pauses again.
 *
 * Input hand-off: a pause never takes a gesture from the player. An order that would
 * pause while they are pressing or dragging, or within {@link CHAIN_GRACE} of the last
 * pause closing, is held back — shown, but play goes on — until they let go and that
 * moment has passed, and at most {@link HOLD_BACK_LIMIT} after it was said. A tap is
 * not taken as "continue" within {@link TAP_GUARD} of a line opening or being shown
 * whole, so a double tap cannot skip a line unread.
 */

import type { DialogueEntry, DialogueLine, DialogueTarget, Simulation, Vec2 } from '../core/index';

export type { DialogueTarget };

/** Wall seconds after a pause closes during which a new order is held back, so the next press reaches the map. */
export const CHAIN_GRACE = 0.75;
/** Longest wall time an order is held back for a gesture before it pauses anyway. */
export const HOLD_BACK_LIMIT = 1.5;
/** Wall seconds after a line opens or is shown whole during which a tap does not continue. */
export const TAP_GUARD = 0.35;
/** Characters typed per second. */
export const TYPING_RATE = 60;
/** Wall seconds an unpaused order and a chatter line stay up once typed, plus a little per word. */
const ORDER_SECONDS = 7;
const CHATTER_SECONDS = 3;
const PER_WORD = 0.2;

export interface DialogueSpeaker { name: string; portrait?: string; enemy?: boolean }

export interface DialogueOptions {
  /** Whether this match may pause at all (solo campaign; never online or in a replay). */
  canPause: boolean;
  /** The player's setting. */
  pauseForOrders: boolean;
  cast: Readonly<Record<string, DialogueSpeaker>>;
  /** Characters per second; `Infinity` shows each line whole. */
  typingRate?: number;
}

/** When new lines arrive: wall seconds, and whether the player is mid-press or drag (missing means not). */
export interface DialogueMoment { now: number; holding?: boolean }

export interface DialogueView {
  speaker: string;
  name: string;
  portrait: string | null;
  enemy: boolean;
  /** The whole line, and as much of it as is typed so far. */
  text: string;
  shown: string;
  order: boolean;
  /** The match is paused until the player continues. */
  blocking: boolean;
  line: number;
  lines: number;
}

interface Exchange {
  lines: DialogueLine[];
  order: boolean;
  blocking: boolean;
  /** Will pause once the player's gesture and the moment after the last pause are over. */
  heldBack: boolean;
  index: number;
  lineStart: number;
  revealed: boolean;
}

const orderKey = (lines: readonly DialogueLine[]): string => lines.map(l => `${l.speaker}:${l.text}`).join('\n');

const words = (text: string): number => text.trim().split(/\s+/).length;
const titleCase = (id: string): string => id.charAt(0).toUpperCase() + id.slice(1);

export class DialogueDirector {
  private readonly options: DialogueOptions;
  private pauseForOrders: boolean;
  private current: Exchange | null = null;
  private readonly queue: Exchange[] = [];
  private target: DialogueTarget | null = null;
  private pauseStart: number | null = null;
  private pausedTotal = 0;
  private pauseCount = 0;
  /** Wall time the last pause closed. */
  private pauseClosedAt: number | null = null;
  /** When the current exchange was said, for {@link HOLD_BACK_LIMIT}. */
  private heldSince = 0;
  /** Wall time of the last thing a tap could be meant for: a line opening, a reveal, a pause starting. */
  private lastShownAt = -Infinity;
  private readonly pausedFor = new Set<string>();

  constructor(options: DialogueOptions) {
    this.options = options;
    this.pauseForOrders = options.pauseForOrders;
  }

  get blocking(): boolean { return this.current?.blocking === true; }
  /** An order is waiting to pause (held back for a gesture or the moment after a pause). */
  private get heldBackOrder(): boolean { return this.current?.heldBack === true; }
  /** How many times play has paused for orders. */
  get pauses(): number { return this.pauseCount; }

  /** Wall seconds spent paused so far, counting a pause still open at `now`. */
  pausedSeconds(now: number): number {
    return this.pausedTotal + (this.pauseStart === null ? 0 : now - this.pauseStart);
  }

  /** The latest order's target, kept until another order replaces it. */
  focus(): DialogueTarget | null { return this.target; }

  receive(entries: readonly DialogueEntry[], at: DialogueMoment): void {
    for (const entry of entries) {
      if (entry.order) this.target = entry.target;
      const exchange: Exchange = { lines: entry.lines, order: entry.order, blocking: false, heldBack: false, index: 0, lineStart: at.now, revealed: false };
      if (this.blocking || this.heldBackOrder) {
        const pauses = this.shouldPause(entry);
        exchange.blocking = pauses && this.blocking;
        exchange.heldBack = pauses && !this.blocking;
        this.queue.push(exchange);
        continue;
      }
      const pause = this.shouldPause(entry);
      if (!pause && !entry.order && this.current?.order === true) {
        this.queue.push(exchange);
        continue;
      }
      this.queue.length = 0;
      this.current = exchange;
      this.lastShownAt = at.now;
      if (!pause) continue;
      exchange.heldBack = true;
      this.heldSince = at.now;
      this.update(at.now, at.holding === true);
    }
  }

  /**
   * Called each frame with whether the player is mid-press or drag: starts a held-back
   * order's pause once they let go and the moment after the last pause has passed, or
   * once it has waited {@link HOLD_BACK_LIMIT}. True while play is paused.
   */
  update(now: number, holding: boolean): boolean {
    const current = this.current;
    if (current === null || !current.heldBack) return this.blocking;
    const chained = this.pauseClosedAt !== null && now - this.pauseClosedAt < CHAIN_GRACE;
    if ((holding || chained) && now - this.heldSince < HOLD_BACK_LIMIT) return false;
    for (const exchange of [current, ...this.queue]) {
      if (!exchange.heldBack) continue;
      exchange.heldBack = false;
      exchange.blocking = true;
      this.pausedFor.add(orderKey(exchange.lines));
    }
    this.pauseStart = now;
    this.pauseCount += 1;
    this.lastShownAt = now;
    return true;
  }

  /** The player's setting changed; switching it off releases an open pause and leaves its line up. */
  setPauseForOrders(on: boolean, now: number): void {
    this.pauseForOrders = on;
    if (on || this.current === null || !(this.current.blocking || this.current.heldBack)) return;
    const wasBlocking = this.current.blocking;
    for (const exchange of [this.current, ...this.queue]) { exchange.blocking = false; exchange.heldBack = false; }
    this.current.lineStart = now;
    this.current.revealed = true;
    if (!wasBlocking) return;
    this.closePause(now);
  }

  /** A tap, click, Space or Enter: show the line whole, or go on to the next, or close. */
  advance(now: number): void {
    const current = this.current;
    if (current === null || current.heldBack || now - this.lastShownAt < TAP_GUARD) return;
    this.lastShownAt = now;
    if (!current.revealed && this.typed(current, now) < current.lines[current.index]!.text.length) {
      current.revealed = true;
      return;
    }
    if (current.index + 1 < current.lines.length) {
      current.index += 1;
      current.lineStart = now;
      current.revealed = false;
      return;
    }
    this.next(now);
  }

  view(now: number): DialogueView | null {
    this.expire(now);
    const current = this.current;
    if (current === null) return null;
    const line = current.lines[current.index]!;
    const speaker = this.options.cast[line.speaker];
    const typed = this.typed(current, now);
    return {
      speaker: line.speaker,
      name: speaker?.name ?? titleCase(line.speaker),
      portrait: speaker?.portrait ?? null,
      enemy: speaker?.enemy === true,
      text: line.text,
      shown: line.text.slice(0, typed),
      order: current.order,
      blocking: current.blocking,
      line: current.index + 1,
      lines: current.lines.length,
    };
  }

  private shouldPause(entry: DialogueEntry): boolean {
    if (!this.options.canPause || !this.pauseForOrders || !entry.order) return false;
    if (this.pausedFor.has(orderKey(entry.lines))) return false;
    return entry.pause;
  }

  private typed(exchange: Exchange, now: number): number {
    const length = exchange.lines[exchange.index]!.text.length;
    const rate = this.options.typingRate ?? TYPING_RATE;
    if (exchange.revealed || !Number.isFinite(rate)) return length;
    return Math.max(0, Math.min(length, Math.floor((now - exchange.lineStart) * rate)));
  }

  /** Move an unpaused exchange on once each line has been up long enough. */
  private expire(now: number): void {
    for (let current = this.current; current !== null && !current.blocking && !current.heldBack; current = this.current) {
      const text = current.lines[current.index]!.text;
      const rate = this.options.typingRate ?? TYPING_RATE;
      const typing = Number.isFinite(rate) ? text.length / rate : 0;
      const ends = current.lineStart + typing + (current.order ? ORDER_SECONDS : CHATTER_SECONDS) + PER_WORD * words(text);
      if (now < ends) return;
      if (current.index + 1 < current.lines.length) {
        current.index += 1;
        current.lineStart = ends;
        current.revealed = false;
        continue;
      }
      this.next(ends);
    }
  }

  /** Close the current exchange and start the next queued one at `now`. */
  private next(now: number): void {
    const wasBlocking = this.blocking;
    // Orders waiting in this pause come before chatter said alongside them.
    const nextOrder = wasBlocking ? this.queue.findIndex(e => e.blocking) : -1;
    const following = (nextOrder >= 0 ? this.queue.splice(nextOrder, 1)[0] : this.queue.shift()) ?? null;
    if (following !== null) following.lineStart = now;
    this.current = following;
    if (following !== null) this.lastShownAt = now;
    if (wasBlocking && !this.blocking) this.closePause(now);
  }

  private closePause(now: number): void {
    if (this.pauseStart === null) return;
    this.pausedTotal += now - this.pauseStart;
    this.pauseStart = null;
    this.pauseClosedAt = now;
  }
}

/** An order's highlight: a ring, or for a rectangular region an outline of that rectangle. */
export interface FocusRing { pos: Vec2; radius: number; rect?: { width: number; height: number } }

/** Where to draw an order's highlight: a marked region, a living authored unit, or a capture point. */
export function focusRing(target: DialogueTarget, sim: Pick<Simulation, 'regions' | 'dots' | 'capturePoints'>): FocusRing | null {
  if ('regionId' in target) {
    const region = sim.regions.find(r => r.id === target.regionId);
    if (region === undefined) return null;
    if (region.shape === 'circle') return { pos: { ...region.pos }, radius: region.radius };
    return { pos: { ...region.pos }, radius: Math.min(region.width, region.height) / 2, rect: { width: region.width, height: region.height } };
  }
  if ('entityId' in target) {
    const dot = sim.dots.find(d => d.entityId === target.entityId && d.hp > 0);
    return dot === undefined ? null : { pos: { ...dot.pos }, radius: 6 };
  }
  const point = sim.capturePoints.find(p => p.id === target.pointId);
  return point === undefined ? null : { pos: { ...point.pos }, radius: point.radius };
}

/**
 * Run up to `steps` ticks one at a time, calling `afterTick` after each; stop as soon as
 * it reports an order is open, so play pauses on the very tick the order was said.
 */
export function runDialogueTicks(driver: { runFrame(sim: Simulation, dt: number, maxTicks: number): number }, sim: Simulation, dt: number, steps: number, afterTick: () => boolean): number {
  let executed = 0;
  while (executed < steps) {
    const ran = driver.runFrame(sim, dt, 1);
    if (ran === 0) break;
    executed += ran;
    if (afterTick()) break;
  }
  return executed;
}

/** `localStorage` key for {@link DialogueSettings}. */
export const DIALOGUE_SETTINGS_KEY = 'dots.dialogue';

export interface DialogueSettings { pauseForOrders: boolean }

export function parseDialogueSettings(raw: string | null): DialogueSettings {
  if (raw === null) return { pauseForOrders: true };
  try {
    const parsed: unknown = JSON.parse(raw);
    return { pauseForOrders: !(typeof parsed === 'object' && parsed !== null && (parsed as { pauseForOrders?: unknown }).pauseForOrders === false) };
  } catch {
    return { pauseForOrders: true };
  }
}

export function serializeDialogueSettings(settings: DialogueSettings): string {
  return JSON.stringify({ pauseForOrders: settings.pauseForOrders });
}
