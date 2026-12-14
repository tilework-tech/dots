/**
 * The render palette. The game is deliberately minimalist ("no art beyond shape,
 * color, and motion"), so the whole visual language is a handful of colors: a
 * light warm-ivory paper background, muted static cover, and a distinct color per
 * side with a neutral for un-owned points. The render layer owns the canonical side palette
 * ({@link SIDE_COLORS}) — the match-setup builder imports it to stamp each side's
 * colour — so up to six sides read distinctly. All values are placeholder tuning
 * dials — the first visual choices, retuned once the game is played on a real
 * screen. (A future colour-blind retune of C–F is a known follow-up; the two
 * default sides A=blue / B=red are fixed.)
 */

import type { SideId } from '../core/matchdef';

export const COLORS = {
  /** Play-area background (light warm-ivory paper, so the dots read clearly on a phone). */
  background: '#f4f0e6',
  /** Static obstacle cover. */
  obstacle: '#d8d2c5',
  /** Un-owned / contested capture point (and any side outside the palette). */
  neutral: '#64748b',
  /** Wild animals (deer): an earthy ochre no side colour uses, so game never reads as a soldier. */
  wild: '#a0703c',
  /** Team A (the first default side). */
  teamA: '#3b82f6',
  /** Team B (the second default side). */
  teamB: '#ef4444',
  /** The grab-and-go selection ring drawn while the player holds and drags. */
  selection: '#253b58',
  /** Each moving dot's committed route overlay (dashed line + arrowhead), muted gray. */
  route: '#657384',
  /** Grab-all (double-tap) straight-move preview line and its destination marker (red). */
  grabAllPath: '#f87171',
  /** Canvas overlay text (menu / lobby / playground labels) and objective marks —
   *  near-black graphite for contrast on the light paper background. */
  hudText: '#26313b',
  /** Translucent paper scrim drawn behind a canvas overlay for legibility. */
  hudScrim: 'rgba(244, 240, 230, 0.92)',
  /**
   * High-salience warning amber for the canvas overlays (e.g. the playground's
   * validation-failure text) — distinct from both team reds/blue and the neutral so it
   * reads at a glance without relying on colour alone (the text carries the meaning).
   * The DOM HUD restates this hue as its own `--amber` for the OVERTIME accent.
   */
  hudWarning: '#f59e0b',
} as const;

/**
 * The canonical per-side colours, keyed by side id, for up to six sides. `A`/`B`
 * keep the two established defaults (blue / red) so the shipped two-side game is
 * unchanged; `C`–`F` are the four additional distinct hues. This is the single
 * source of truth for side colour — `src/app/setup.ts` imports it to assign each
 * `Side.color` — so a side always draws in the same colour the definition carries.
 */
export const SIDE_COLORS: Readonly<Record<SideId, string>> = {
  A: COLORS.teamA,
  B: COLORS.teamB,
  C: '#22c55e',
  D: '#eab308',
  E: '#a855f7',
  F: '#f97316',
};

/** What each side is called in a notice ("Red took Ashby"): its colour's name. */
export const SIDE_NAMES: Readonly<Record<SideId, string>> = {
  A: 'Blue',
  B: 'Red',
  C: 'Green',
  D: 'Yellow',
  E: 'Purple',
  F: 'Orange',
};

/**
 * The darkest a dot's fill dims to at zero health, as a fraction of its full side
 * color — kept above zero so a near-dead dot is still visible and its side hue
 * still reads. A placeholder tuning value.
 */
const MIN_HEALTH_BRIGHTNESS = 0.4;
/** Opacity of a fully-captured arena's tint; a placeholder tuning value. */
const MAX_ARENA_ALPHA = 0.35;

/** Parse a `#rrggbb` color into its decimal `[r, g, b]` channels. */
const channelCache = new Map<string, readonly [number, number, number]>();

function hexChannels(hex: string): readonly [number, number, number] {
  let channels = channelCache.get(hex);
  if (channels === undefined) {
    const n = hex.replace('#', '');
    channels = [parseInt(n.slice(0, 2), 16), parseInt(n.slice(2, 4), 16), parseInt(n.slice(4, 6), 16)];
    channelCache.set(hex, channels);
  }
  return channels;
}

/** `rgb(r, g, b)` strings by packed channels: a battle's dots share a few hundred shades. */
const rgbCache = new Map<number, string>();

/**
 * The solid color a side's dots (and owned points) are drawn in. A side outside
 * the palette falls back to the neutral color rather than an arbitrary one.
 */
export function teamColor(side: SideId): string {
  return SIDE_COLORS[side] ?? COLORS.neutral;
}

/** The color of a capture point's ownership ring; neutral while un-owned. */
export function ownerColor(owner: SideId | null): string {
  return owner === null ? COLORS.neutral : teamColor(owner);
}

/**
 * A dot's fill for its current health fraction (`hp / maxHp`): the full side color
 * at full health, darkening toward `MIN_HEALTH_BRIGHTNESS` of it as health drops,
 * so wounded dots read as visibly dimmer without losing their side hue. Keeps side
 * identity on the hue channel and puts health on brightness (they don't fight).
 */
export function healthShade(side: SideId, hpFraction: number): string {
  const f = Math.max(0, Math.min(1, hpFraction));
  if (f >= 1) return teamColor(side);
  const b = MIN_HEALTH_BRIGHTNESS + (1 - MIN_HEALTH_BRIGHTNESS) * f;
  const [r, g, bl] = hexChannels(teamColor(side));
  const R = Math.round(r * b), G = Math.round(g * b), B = Math.round(bl * b);
  const key = (R << 16) | (G << 8) | B;
  let shade = rgbCache.get(key);
  if (shade === undefined) {
    shade = `rgb(${R}, ${G}, ${B})`;
    rgbCache.set(key, shade);
  }
  return shade;
}

/**
 * The translucent fill tinting a capture arena: shows the capturing side's
 * color scaled by capture progress, or the owner's color at full strength when
 * no capture is active. A neutral point with no active capture is transparent.
 */
export function arenaFill(
  owner: SideId | null,
  capturingSide: SideId | null,
  captureProgress: number,
): string {
  const side = capturingSide ?? owner;
  if (side === null) return 'rgba(0, 0, 0, 0)';
  const [r, g, b] = hexChannels(teamColor(side));
  const progress = capturingSide !== null ? captureProgress : 1;
  const alpha = Math.min(progress, 1) * MAX_ARENA_ALPHA;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** A side's colour as `r, g, b`, for building `rgba()` strings. */
export function sideRgb(side: SideId): string {
  const [r, g, b] = hexChannels(teamColor(side));
  return `${r}, ${g}, ${b}`;
}

/** Per `r, g, b`: its `rgba()` strings at every alpha step of 0.001, built on first use. */
const rgbaCache = new Map<string, (string | undefined)[]>();

/**
 * `rgba(${rgb}, ${alpha.toFixed(3)})`, without building a new string each frame: the
 * effects fade every particle every frame, and a fresh colour string per draw was a
 * steady stream of garbage. Alphas whose third decimal sits on a rounding tie fall back
 * to `toFixed` itself, so the string is always exactly the one `toFixed` would make.
 */
export function rgbaStyle(rgb: string, alpha: number): string {
  const scaled = alpha * 1000;
  const step = Math.round(scaled);
  if (!(scaled >= 0 && step <= 1000) || Math.abs(scaled - Math.floor(scaled) - 0.5) < 1e-6) {
    return `rgba(${rgb}, ${alpha.toFixed(3)})`;
  }
  let steps = rgbaCache.get(rgb);
  if (steps === undefined) {
    steps = new Array<string | undefined>(1001);
    rgbaCache.set(rgb, steps);
  }
  return steps[step] ??= `rgba(${rgb}, ${(step / 1000).toFixed(3)})`;
}
