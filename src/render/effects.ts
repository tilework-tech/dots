/**
 * Render-only battle effects: hit flashes, death pops, battlefield stains, capture
 * bursts and a kill-rate screen shake. Each frame the app hands {@link BattleEffects}
 * the simulation's live arrays; it copies what it needs (id → hp, position, side; point
 * owners) and diffs that against the previous frame to find what happened. The sim
 * exposes no event list, and the effects never write to it, so lockstep, replays and
 * goldens are untouched. Cosmetic randomness comes from a hash of the dot id, not
 * `Math.random`, so a replay looks the same every time.
 */

import type { CapturePoint } from '../core/capture';
import type { Dot } from '../core/dot';
import type { SideId } from '../core/matchdef';
import type { Vec2 } from '../core/vec2';
import { worldLengthToScreen, worldToScreenInto, type Camera } from './camera';
import { rgbaStyle, sideRgb } from './colors';
import type { Canvas2D } from './renderer';

/** The parts of the simulation the effects read. */
export interface EffectsSnapshot {
  dots: readonly Dot[];
  capturePoints: readonly CapturePoint[];
  /** Whether a dot that left the field was evacuated (the simulation's own record); absent means none was. */
  wasEvacuated?(dotId: number): boolean;
  /**
   * How many times the simulation has replaced the whole board. When given, a change
   * is the only thing read as a reset; when absent, a mass vanishing is taken for one.
   */
  getBoardResets?(): number;
}

/** A visible bonus-damage impact, published only by the presentation observer. */
export interface FlankHit { strength: number; time: number }
const flankListeners = new Set<(hit: FlankHit) => void>();

/** The page's audio subscribes once; no simulation or replay state travels back. */
export function subscribeFlankHits(listener: (hit: FlankHit) => void): () => void {
  flankListeners.add(listener);
  return () => { flankListeners.delete(listener); };
}

/** What changed since the previous frame, for sound and other listeners. */
export interface EffectEvents {
  /** Dots (seen by the viewer) that lost health. */
  hits: number;
  /** Dots (seen by the viewer) that died. */
  deaths: number;
  /** Deaths among the viewer's own side. */
  ownDeaths: number;
  /** Capture points that changed hands, with their new owner. */
  captures: { side: SideId }[];
  /** Precious units (see {@link BattleEffectsOptions.isPrecious}) lost this frame. */
  preciousLosses: number;
}

/** What the viewer can see; defaults to everything. */
export interface EffectsViewer {
  /** Whether a dot is drawn for the viewer now (the app passes `fog.shouldRender`). Own dots are always seen. */
  canSee?(dot: Dot): boolean;
}

export interface BattleEffectsOptions {
  /** The viewer's side: its own dots are always seen. */
  localSide: SideId;
  /** Screen shake on (default true). */
  shake?: boolean;
  /**
   * Units whose loss costs the viewer the mission (the app passes its own civilians and
   * wounded: wagons, stragglers, the Ridge wounded). They are ringed in red while under
   * attack, marked where lost, and pointed to from the screen edge when out of view.
   */
  isPrecious?: (dot: Dot) => boolean;
}

/** How long a hit flash stays on a dot, in seconds. */
const FLASH_SECONDS = 0.09;
/**
 * A dot flashes once it has lost this share of its health since its last flash, and
 * no sooner than `FLASH_COOLDOWN` seconds after it. Every dot in a melee loses a sliver
 * every tick, so flashing on every loss would hold the whole front line white; chunks
 * make it twinkle, and the twinkle is densest where the fighting is hardest.
 */
const FLASH_DAMAGE_SHARE = 0.18;
const FLASH_COOLDOWN = 0.28;
/** Bonus impacts stay legible at phone fit zoom, independently of dot size. */
const FLANK_COOLDOWN = 0.3;
const FLANK_TAG_SECONDS = 0.9;
const FLANK_RGB = '211, 113, 12';
const MAX_FLANK_TAGS = 8;
/** A death pop's ring: lifetime (s) and how far it grows past the dot, in CSS px. */
const POP_SECONDS = 0.32;
const POP_GROWTH_PX = 15;
/** The bright core a death flashes before the ring spreads: lifetime (s) and size relative to the dot. */
const CORE_SECONDS = 0.14;
const CORE_SCALE = 1.9;
/** A death's sparks: count, lifetime (s) and speed range (CSS px/s). */
const SPARKS_PER_DEATH = 5;
const SPARK_SECONDS = 0.42;
const SPARK_SPEED = [40, 95] as const;
/** Particle pool size (sparks + rings + bursts); new ones are dropped once it is full. */
const MAX_PARTICLES = 300;
/** Most stains kept; the oldest are overwritten past this. */
const MAX_STAINS = 600;
/** A stain's opacity and its size relative to the dead dot. */
const STAIN_ALPHA = 0.26;
const STAIN_SCALE = 1.05;
/** Capture burst: lifetime (s), and how far its ring grows relative to the point's radius. */
const BURST_SECONDS = 0.9;
const BURST_GROWTH = 0.9;
const BURST_SPARKS = 14;
/**
 * When more than this share of the board, and at least `RESET_MIN` dots, vanish in one
 * frame it is a reset (the assault round change), not a battle. The floor keeps the last
 * few dots of a small fight, dying together, from reading as a reset.
 */
const RESET_SHARE = 0.5;
const RESET_MIN = 8;

/** How long a precious unit stays ringed after its last hit, and how long a loss mark lasts (s). */
const ALARM_SECONDS = 1.6;
const LOSS_MARK_SECONDS = 6;
/** The alert red, as `r, g, b` (the same pencil red as refused orders). */
const ALERT_RGB = '196, 48, 43';
/** A flash's and a death core's colours, as `r, g, b`. */
const FLASH_RGB = '255, 255, 255';
const CORE_RGB = '255, 252, 240';
/** The canvas's "solid line" dash pattern. */
const SOLID: number[] = [];
/** Scratch screen points for the draw passes (projected into, never kept). */
const at = { x: 0, y: 0 };

/** The open battlefield on screen (camera pixels): where alerts count as in view. */
export interface AlertView { x: number; y: number; width: number; height: number }

/**
 * A red arrowhead on the inside of the screen edge, pointing at an off-screen point (x, y)
 * from the screen's centre; nothing when the point is on screen.
 */
function drawEdgeArrow(ctx: Canvas2D, view: AlertView, x: number, y: number, alpha: number, pixelRatio: number): void {
  const inset = 14 * pixelRatio;
  if (x >= view.x && y >= view.y && x <= view.x + view.width && y <= view.y + view.height) return;
  const cx = view.x + view.width / 2, cy = view.y + view.height / 2;
  const dx = x - cx, dy = y - cy;
  // Scale the centre→point ray until it meets the inset rectangle.
  const k = Math.min(
    dx !== 0 ? Math.abs((view.width / 2 - inset) / dx) : Infinity,
    dy !== 0 ? Math.abs((view.height / 2 - inset) / dy) : Infinity,
  );
  const ax = cx + dx * k, ay = cy + dy * k;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const s = 9 * pixelRatio;
  ctx.fillStyle = rgbaStyle(ALERT_RGB, alpha);
  ctx.beginPath();
  ctx.moveTo(ax + ux * s, ay + uy * s);
  ctx.lineTo(ax - ux * s * 0.6 - uy * s * 0.7, ay - uy * s * 0.6 + ux * s * 0.7);
  ctx.lineTo(ax - ux * s * 0.6 + uy * s * 0.7, ay - uy * s * 0.6 - ux * s * 0.7);
  ctx.fill();
}

/** Kill rate (per second) below which nothing shakes, and the rate at which it saturates. */
const SHAKE_KILLS_MIN = 2.5;
const SHAKE_KILLS_FULL = 14;
/** Kill-rate smoothing time constant (s). */
const KILL_RATE_TAU = 0.6;
/** Trauma lost per second, and the largest offset at full trauma (CSS px). */
const TRAUMA_DECAY = 1.4;
const SHAKE_MAX_PX = 7;

interface Seen { flanked: number; manoeuvre: boolean; group: number; id: number; slot: number; precious: boolean; x: number; y: number; hp: number; maxHp: number; side: SideId; radius: number; wild: boolean; visible: boolean }

/**
 * One frame's dots by id, in the order they were added (one record per id; a repeated
 * id rewrites its record in place). Records and the id index are reused from frame to
 * frame, so a snapshot of a whole battle allocates nothing once warmed up.
 */
class Snapshot {
  /** The records in use are `list[0..size)`. */
  readonly list: Seen[] = [];
  size = 0;
  private readonly byId: (Seen | undefined)[] = [];

  reset(): void {
    // Records past `size` stay in `list` for reuse; `get` rejects them by position.
    this.size = 0;
  }

  get(id: number): Seen | undefined {
    const seen = this.byId[id];
    return seen !== undefined && seen.id === id && seen.slot < this.size ? seen : undefined;
  }

  has(id: number): boolean {
    return this.get(id) !== undefined;
  }

  /** The record for `id` to fill in: its existing one this frame, else a fresh slot. */
  add(id: number): Seen {
    const existing = this.get(id);
    if (existing !== undefined) return existing;
    const slot = this.size++;
    const seen = this.list[slot] ?? (this.list[slot] = { flanked: 0, manoeuvre: false, group: id, id, slot, precious: false, x: 0, y: 0, hp: 0, maxHp: 0, side: '', radius: 0, wild: false, visible: false });
    seen.id = id;
    seen.slot = slot;
    this.byId[id] = seen;
    return seen;
  }
}

interface Particle {
  kind: 'spark' | 'ring' | 'burst' | 'core';
  born: number;
  life: number;
  x: number;
  y: number;
  /** Spark velocity in CSS px/s (screen space, applied after projection). */
  vx: number;
  vy: number;
  /** Ring/burst: starting radius in world units. */
  r0: number;
  /** Ring: growth in CSS px; burst: growth as a multiple of r0. */
  grow: number;
  rgb: string;
}

const stainStyles = new Map<string, string>();
/** A stain colour's fill style (one string per colour for the whole match). */
function stainStyle(rgb: string): string {
  let style = stainStyles.get(rgb);
  if (style === undefined) stainStyles.set(rgb, style = `rgba(${rgb}, ${STAIN_ALPHA})`);
  return style;
}

/** A small integer hash → [0, 1), for stable per-dot cosmetic variation. */
function hash01(n: number): number {
  let x = (n | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

export class BattleEffects {
  /** Whether the screen shakes; the app's setting writes this. */
  shakeEnabled: boolean;
  private readonly localSide: SideId;
  private readonly isPrecious: (dot: Dot) => boolean;
  /** Precious dots under attack: id → when their red ring ends. */
  private readonly alarms = new Map<number, number>();
  /** Where precious dots were lost, and when. */
  private lossMarks: { x: number; y: number; at: number }[] = [];
  /** Last frame's dots by id, and the map this frame's are written into (swapped each frame). */
  private prev = new Snapshot();
  private next = new Snapshot();
  /** Last frame's capture points, by index: id and owner. */
  private readonly prevPointIds: string[] = [];
  private readonly prevOwners: (SideId | null)[] = [];
  private prevPointCount = 0;
  /** Alert targets of the current draw (reused records; `alertCount` are live). */
  private readonly alertTargets: { x: number; y: number; alpha: number }[] = [];
  /** The stain colours in first-appearance order, rebuilt only when a stain is added. */
  private readonly stainColours: string[] = [];
  private stainColoursStale = false;
  private primed = false;
  private prevResets: number | undefined;
  private readonly flashes = new Map<number, number>();
  private readonly flankFlashes = new Map<number, number>();
  private readonly flankTags = new Map<number, { id: number; until: number }>();
  private lastFlank = -Infinity;
  /** Per dot: health lost since its last flash, and when that flash was. */
  private readonly wear = new Map<number, { lost: number; lastFlash: number }>();
  private readonly particles: Particle[] = [];
  private readonly stains: { x: number; y: number; r: number; rgb: string }[] = [];
  private stainNext = 0;
  private killRate = 0;
  private trauma = 0;
  private lastTime = 0;

  constructor(options: BattleEffectsOptions) {
    this.localSide = options.localSide;
    this.shakeEnabled = options.shake ?? true;
    this.isPrecious = options.isPrecious ?? (() => false);
  }

  /**
   * Losses-in-the-making, above everything on the field: a pulsing red ring round each
   * precious unit under attack, a red cross ringed where one was lost (fading over
   * {@link LOSS_MARK_SECONDS}), and for either one out of view a red arrowhead on the
   * edge of the open battlefield (`view`, in the camera's pixels: the canvas below the HUD
   * bar) pointing at it.
   */
  drawAlerts(ctx: Canvas2D, cam: Camera, view: AlertView, dots: readonly Dot[], time: number, pixelRatio = 1): void {
    const pulse = 0.5 + 0.5 * Math.sin(time * Math.PI * 2 * 2.5);
    let targets = 0;
    for (const d of dots) {
      const until = this.alarms.get(d.id);
      if (until === undefined || until <= time) continue;
      const p = worldToScreenInto(cam, d.pos, at);
      const fade = Math.min(1, (until - time) / 0.5);
      const alpha = fade * (0.55 + 0.4 * pulse);
      const r = Math.max(worldLengthToScreen(cam, d.radius), 2 * pixelRatio) + (6 + 3 * pulse) * pixelRatio;
      ctx.setLineDash(SOLID);
      ctx.strokeStyle = rgbaStyle(ALERT_RGB, alpha);
      ctx.lineWidth = 2.5 * pixelRatio;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.stroke();
      this.alertTarget(targets++, p.x, p.y, alpha);
    }
    let kept = 0;
    for (const m of this.lossMarks) if (time - m.at < LOSS_MARK_SECONDS) this.lossMarks[kept++] = m;
    this.lossMarks.length = kept;
    for (const m of this.lossMarks) {
      const age = time - m.at;
      if (age < 0) continue;
      const alpha = 0.9 * (1 - age / LOSS_MARK_SECONDS);
      const p = worldToScreenInto(cam, m, at);
      const d = 5 * pixelRatio;
      ctx.setLineDash(SOLID);
      ctx.strokeStyle = rgbaStyle(ALERT_RGB, alpha);
      ctx.lineWidth = 2.5 * pixelRatio;
      ctx.beginPath();
      ctx.moveTo(p.x - d, p.y - d); ctx.lineTo(p.x + d, p.y + d);
      ctx.moveTo(p.x + d, p.y - d); ctx.lineTo(p.x - d, p.y + d);
      ctx.stroke();
      ctx.lineWidth = 1.5 * pixelRatio;
      ctx.beginPath();
      ctx.arc(p.x, p.y, d * 2.2, 0, Math.PI * 2);
      ctx.stroke();
      if (age < LOSS_MARK_SECONDS / 2) this.alertTarget(targets++, p.x, p.y, alpha);
    }
    for (let i = 0; i < targets; i++) {
      const t = this.alertTargets[i]!;
      drawEdgeArrow(ctx, view, t.x, t.y, t.alpha, pixelRatio);
    }
  }

  private alertTarget(i: number, x: number, y: number, alpha: number): void {
    const t = this.alertTargets[i] ?? (this.alertTargets[i] = { x: 0, y: 0, alpha: 0 });
    t.x = x; t.y = y; t.alpha = alpha;
  }

  /**
   * Compare the simulation with the previous frame and start the effects for what
   * changed, for what the `viewer` sees. Reads only; never writes to `state`.
   */
  observe(state: EffectsSnapshot, time: number, viewer: EffectsViewer = {}): EffectEvents {
    const events: EffectEvents = { hits: 0, deaths: 0, ownDeaths: 0, captures: [], preciousLosses: 0 };
    this.advance(time);
    const next = this.next;
    next.reset();
    for (const d of state.dots) {
      const visible = d.side === this.localSide || (viewer.canSee?.(d) ?? true);
      const seen = next.add(d.id);
      seen.precious = this.isPrecious(d);
      seen.x = d.pos.x; seen.y = d.pos.y; seen.hp = d.hp; seen.maxHp = d.maxHp; seen.side = d.side; seen.radius = d.radius;
      seen.wild = d.wild === true; seen.visible = visible;
      seen.flanked = d.flanked ?? 0; seen.manoeuvre = d.front !== undefined;
      seen.group = d.cohesionGroupId ?? d.id;
    }

    if (this.primed) {
      let flankStrength = 0;
      for (let i = 0; i < next.size; i++) {
        const now = next.list[i]!;
        const id = now.id;
        const was = this.prev.get(id);
        if (!was || !(now.hp < was.hp - 1e-9)) continue;
        if (now.precious) this.alarms.set(id, time + ALARM_SECONDS);
        // A falling display value may be leftover pressure. Announce only health loss
        // with a maintained/rising WS3 hook; weaker blows during decay can go unannounced.
        if (now.visible && was.visible && now.manoeuvre && now.flanked >= 0.15 && now.flanked >= was.flanked
          && time - (this.flankFlashes.get(id) ?? -Infinity) >= FLANK_COOLDOWN) {
          this.flankFlashes.set(id, time);
          for (const [group, tag] of this.flankTags) if (tag.until <= time) this.flankTags.delete(group);
          if (this.flankTags.has(now.group) || this.flankTags.size < MAX_FLANK_TAGS) {
            this.flankTags.set(now.group, { id, until: time + FLANK_TAG_SECONDS });
          }
          flankStrength = Math.max(flankStrength, now.flanked);
        }
        const w = this.wear.get(id) ?? { lost: 0, lastFlash: -Infinity };
        w.lost += was.hp - now.hp;
        this.wear.set(id, w);
        if (now.visible && w.lost >= FLASH_DAMAGE_SHARE * now.maxHp && time - w.lastFlash >= FLASH_COOLDOWN) {
          this.flashes.set(id, time + FLASH_SECONDS);
          w.lost = 0;
          w.lastFlash = time;
          events.hits++;
        }
      }
      if (flankStrength > 0 && time - this.lastFlank >= FLANK_COOLDOWN) {
        this.lastFlank = time;
        for (const listener of flankListeners) listener({ strength: flankStrength, time });
      }
      for (const id of this.wear.keys()) if (!next.has(id)) this.wear.delete(id);
      for (const id of this.flankFlashes.keys()) if (!next.has(id)) this.flankFlashes.delete(id);
      let gone = 0;
      for (let i = 0; i < this.prev.size; i++) if (!next.has(this.prev.list[i]!.id)) gone++;
      for (const id of this.flashes.keys()) if (!next.has(id)) this.flashes.delete(id);
      for (const id of this.alarms.keys()) if (!next.has(id)) this.alarms.delete(id);
      const resets = state.getBoardResets?.();
      const reset = resets !== undefined ? resets !== this.prevResets : gone >= RESET_MIN && gone > this.prev.size * RESET_SHARE;
      if (gone > 0 && !reset) {
        for (let i = 0; i < this.prev.size; i++) {
          const was = this.prev.list[i]!;
          const id = was.id;
          if (next.has(id) || !was.visible || state.wasEvacuated?.(id) === true) continue;
          this.die(id, was, time);
          events.deaths++;
          if (was.precious) {
            events.preciousLosses++;
            this.lossMarks.push({ x: was.x, y: was.y, at: time });
          }
          if (was.side === this.localSide) events.ownDeaths++;
        }
      }
      for (let i = 0; i < state.capturePoints.length; i++) {
        const p = state.capturePoints[i]!;
        if (reset) continue;
        const before = this.ownerBefore(i, p.id);
        if (before !== undefined && p.owner !== before && p.owner !== null) {
          this.burst(p, time);
          events.captures.push({ side: p.owner });
        }
      }
    }

    // Kill rate: an exponentially smoothed count of deaths per second.
    const dt = Math.max(1e-3, time - this.lastTime);
    const k = Math.exp(-dt / KILL_RATE_TAU);
    this.killRate = this.killRate * k + (events.deaths / KILL_RATE_TAU);
    const target = Math.min(1, Math.max(0, (this.killRate - SHAKE_KILLS_MIN) / (SHAKE_KILLS_FULL - SHAKE_KILLS_MIN)));
    if (target > this.trauma) this.trauma = target;
    if (events.captures.length) this.addTrauma(0.25);

    this.next = this.prev;
    this.prev = next;
    this.prevResets = state.getBoardResets?.();
    const points = state.capturePoints;
    for (let i = 0; i < points.length; i++) {
      this.prevPointIds[i] = points[i]!.id;
      this.prevOwners[i] = points[i]!.owner;
    }
    this.prevPointCount = points.length;
    this.primed = true;
    this.lastTime = time;
    return events;
  }

  /** The owner a capture point had last frame (undefined when it was not there, at that index). */
  private ownerBefore(index: number, id: string): SideId | null | undefined {
    if (index >= this.prevPointCount || this.prevPointIds[index] !== id) return undefined;
    return this.prevOwners[index];
  }

  /** Add a one-off jolt (0..1) — a capture, the match's end. */
  addTrauma(amount: number): void {
    this.trauma = Math.min(1, this.trauma + amount);
  }

  /** The screen offset to draw with now, in CSS pixels (zero when shake is off). */
  shakeOffset(time: number): Vec2 {
    this.advance(time);
    if (!this.shakeEnabled || this.trauma <= 0) return { x: 0, y: 0 };
    const amp = this.trauma * this.trauma * SHAKE_MAX_PX;
    // Smooth pseudo-noise: incommensurate sines, so the motion wobbles rather than jitters.
    const x = Math.sin(time * 47.3) * 0.6 + Math.sin(time * 83.9 + 1.3) * 0.4;
    const y = Math.sin(time * 53.1 + 2.1) * 0.6 + Math.sin(time * 71.7 + 0.4) * 0.4;
    return { x: x * amp, y: y * amp };
  }

  /** Persistent marks where dots died; draw under the units. */
  drawStains(ctx: Canvas2D, cam: Camera): void {
    if (!this.stains.length) return;
    // One path per colour keeps hundreds of stains to a handful of fills.
    if (this.stainColoursStale) {
      this.stainColours.length = 0;
      for (const s of this.stains) if (!this.stainColours.includes(s.rgb)) this.stainColours.push(s.rgb);
      this.stainColoursStale = false;
    }
    for (const rgb of this.stainColours) {
      ctx.fillStyle = stainStyle(rgb);
      ctx.beginPath();
      for (const s of this.stains) {
        if (s.rgb !== rgb) continue;
        const p = worldToScreenInto(cam, s, at);
        const r = Math.max(1, worldLengthToScreen(cam, s.r));
        ctx.moveTo(p.x + r, p.y);
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      }
      ctx.fill();
    }
  }

  /**
   * Flashes on live dots, then death pops and capture bursts. `pixelRatio` turns the
   * effects' CSS-pixel sizes into the canvas's device pixels.
   */
  drawOver(ctx: Canvas2D, cam: Camera, dots: readonly Dot[], time: number, pixelRatio = 1): void {
    this.advance(time);
    if (this.flashes.size) {
      for (const d of dots) {
        const until = this.flashes.get(d.id);
        if (until === undefined || this.prev.get(d.id)?.visible !== true) continue;
        if (until <= time) { this.flashes.delete(d.id); continue; }
        const a = Math.min(1, (until - time) / FLASH_SECONDS);
        const p = worldToScreenInto(cam, d.pos, at);
        const r = Math.max(1.5 * pixelRatio, worldLengthToScreen(cam, d.radius) * 1.2);
        ctx.fillStyle = rgbaStyle(FLASH_RGB, 0.35 + 0.6 * a);
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // Angular amber impacts cannot be confused with the ordinary round white twinkle.
    for (const d of dots) {
      const born = this.flankFlashes.get(d.id);
      const until = (born ?? -Infinity) + 0.16;
      if (until <= time || this.prev.get(d.id)?.visible !== true) continue;
      const p = worldToScreenInto(cam, d.pos, at);
      const r = Math.max(6 * pixelRatio, worldLengthToScreen(cam, d.radius) * 1.8);
      ctx.strokeStyle = rgbaStyle(FLANK_RGB, Math.min(1, (until - time) / 0.08));
      ctx.lineWidth = 2.5 * pixelRatio;
      ctx.setLineDash(SOLID);
      ctx.beginPath();
      ctx.moveTo(p.x - r, p.y - r); ctx.lineTo(p.x + r, p.y + r);
      ctx.moveTo(p.x + r, p.y - r); ctx.lineTo(p.x - r, p.y + r);
      ctx.stroke();
    }
    const font = ctx.font, align = ctx.textAlign, baseline = ctx.textBaseline;
    for (const [group, tag] of this.flankTags) {
      if (tag.until <= time) { this.flankTags.delete(group); continue; }
      const d = dots.find(d => d.id === tag.id);
      if (d === undefined || this.prev.get(d.id)?.visible !== true) continue;
      const p = worldToScreenInto(cam, d.pos, at);
      const x = p.x, y = p.y - 18 * pixelRatio;
      ctx.fillStyle = 'rgba(255, 248, 220, 0.96)';
      ctx.fillRect(x - 33 * pixelRatio, y - 13 * pixelRatio, 66 * pixelRatio, 18 * pixelRatio);
      ctx.fillStyle = 'rgb(130, 58, 0)';
      ctx.font = `${12 * pixelRatio}px sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      ctx.fillText?.('Flank hit!', x, y);
    }
    ctx.font = font; ctx.textAlign = align; ctx.textBaseline = baseline;
    for (const q of this.particles) {
      const t = (time - q.born) / q.life;
      if (t < 0 || t >= 1) continue;
      const fade = 1 - t;
      const p = worldToScreenInto(cam, q, at);
      if (q.kind === 'core') {
        const r = Math.max(2.5 * pixelRatio, worldLengthToScreen(cam, q.r0) * CORE_SCALE) * (1 + 0.3 * t);
        ctx.fillStyle = rgbaStyle(CORE_RGB, 0.95 * fade);
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
      } else if (q.kind === 'spark') {
        const s = (time - q.born) * pixelRatio;
        // Sparks slow as they fly (ease-out), so they burst then hang.
        const ease = 1 - (1 - t) * (1 - t);
        const x = p.x + q.vx * s * (1 - ease / 2);
        const y = p.y + q.vy * s * (1 - ease / 2);
        ctx.fillStyle = rgbaStyle(q.rgb, fade);
        ctx.beginPath();
        ctx.arc(x, y, Math.max(0.8, 1.6 * pixelRatio * fade + 0.4), 0, Math.PI * 2);
        ctx.fill();
      } else {
        const base = worldLengthToScreen(cam, q.r0);
        const grow = q.kind === 'ring' ? q.grow * pixelRatio : base * q.grow;
        const ease = 1 - (1 - t) * (1 - t) * (1 - t);
        const r = base + grow * ease;
        ctx.strokeStyle = rgbaStyle(q.rgb, fade * (q.kind === 'ring' ? 0.95 : 0.85));
        ctx.lineWidth = (q.kind === 'ring' ? 2.5 : 3) * pixelRatio * (0.4 + 0.6 * fade);
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(1, r), 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }

  /** Drop expired particles and decay trauma up to `time`. */
  private advance(time: number): void {
    const dt = time - (this.decayedAt ?? time);
    this.decayedAt = time;
    if (dt > 0) this.trauma = Math.max(0, this.trauma - TRAUMA_DECAY * dt);
    if (this.particles.length) {
      let w = 0;
      for (const q of this.particles) if (time - q.born < q.life) this.particles[w++] = q;
      this.particles.length = w;
    }
  }
  private decayedAt: number | undefined;

  private die(id: number, was: Seen, time: number): void {
    const rgb = was.wild ? '176, 128, 52' : sideRgb(was.side);
    const stain = { x: was.x, y: was.y, r: was.radius * STAIN_SCALE * (0.85 + 0.3 * hash01(id)), rgb };
    if (this.stains.length < MAX_STAINS) this.stains.push(stain);
    else { this.stains[this.stainNext] = stain; this.stainNext = (this.stainNext + 1) % MAX_STAINS; }
    this.stainColoursStale = true;
    this.spawn({ kind: 'core', born: time, life: CORE_SECONDS, x: was.x, y: was.y, vx: 0, vy: 0, r0: was.radius, grow: 0, rgb });
    this.spawn({ kind: 'ring', born: time, life: POP_SECONDS, x: was.x, y: was.y, vx: 0, vy: 0, r0: was.radius, grow: POP_GROWTH_PX, rgb });
    const turn = hash01(id * 7 + 1) * Math.PI * 2;
    for (let i = 0; i < SPARKS_PER_DEATH; i++) {
      const angle = turn + (i / SPARKS_PER_DEATH) * Math.PI * 2 + (hash01(id * 13 + i) - 0.5) * 0.9;
      const speed = SPARK_SPEED[0] + (SPARK_SPEED[1] - SPARK_SPEED[0]) * hash01(id * 31 + i);
      this.spawn({ kind: 'spark', born: time, life: SPARK_SECONDS * (0.75 + 0.5 * hash01(id + i * 3)), x: was.x, y: was.y,
        vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, r0: 0, grow: 0, rgb });
    }
  }

  private burst(p: CapturePoint, time: number): void {
    const rgb = sideRgb(p.owner!);
    this.spawn({ kind: 'burst', born: time, life: BURST_SECONDS, x: p.pos.x, y: p.pos.y, vx: 0, vy: 0, r0: p.radius, grow: BURST_GROWTH, rgb });
    this.spawn({ kind: 'burst', born: time + 0.12, life: BURST_SECONDS, x: p.pos.x, y: p.pos.y, vx: 0, vy: 0, r0: p.radius * 0.6, grow: BURST_GROWTH * 1.3, rgb });
    for (let i = 0; i < BURST_SPARKS; i++) {
      const angle = (i / BURST_SPARKS) * Math.PI * 2;
      this.spawn({ kind: 'spark', born: time, life: 0.7, x: p.pos.x, y: p.pos.y, vx: Math.cos(angle) * 120, vy: Math.sin(angle) * 120, r0: 0, grow: 0, rgb });
    }
  }

  private spawn(q: Particle): void {
    if (this.particles.length < MAX_PARTICLES) this.particles.push(q);
  }
}
