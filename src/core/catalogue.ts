/**
 * The asset catalogue — the reusable vocabulary of themed objects a procedural
 * map is built from (spec §"Themes and obstacle catalogue"). It is the
 * foundational, asset-free layer that later theme-aware generation and the
 * generation playground draw on: each {@link AssetSlot} ties a **theme** and
 * **object category** to a **named size preset**, its explicit world dimensions, a
 * blocking-or-nonblocking designation, the orientations it may be placed in, an
 * art-alignment anchor, and its approved visual variants.
 *
 * A *slot* is the (theme, category, size) triple; resolving one yields the
 * geometry and scale constraints generation needs — {@link slotFootprint} builds
 * the oriented blocking rectangle a placed obstacle collides with (or `null` for
 * nonblocking decoration), and {@link selectVariant} picks one approved artwork.
 *
 * Two contracts keep this deterministic and lockstep-safe:
 * - **Dimensions are authored in dot diameters** (a dot's diameter is
 *   {@link DOT_DIAMETER}), so an object's size relates directly to gameplay rather
 *   than to raster resolution; {@link slotWorldSize} converts to world units.
 * - **Orientations are unit basis vectors, never angles** ({@link ORIENT_ALONG_X},
 *   {@link ORIENT_ALONG_Y}). The core is free of `sin`/`cos`, whose bit results are
 *   not guaranteed across JS engines; {@link slotFootprint} builds a footprint with
 *   `+ − × ÷ √` only (via `rectFootprint`).
 *
 * Actual artwork selection is deliberately deferred: every catalogue slot ships
 * with an empty {@link AssetSlot.variants} list. {@link selectVariant} is the
 * deterministic mechanism that will pick from those variants once approved pencil
 * assets are admitted — no generation code changes when they are. The catalogue now
 * reaches a live match transitively — {@link slotFootprint} feeds the theme-aware
 * {@link generate5cp}, which the app match-setup builder threads into a launched 5CP
 * map — but it is still not consumed by `./terrain`.
 */

import { DEFAULT_DOT_RADIUS } from './dot';
import { rectFootprint } from './footprint';
import type { Footprint } from './footprint';
import type { Rng } from './rng';
import type { Vec2 } from './vec2';

/** The two starting themes: a rail freight yard and a working harbor. */
export type Theme = 'freight-yard' | 'harbor';

/**
 * A reusable type of object a theme may place. Blocking obstacles: `warehouse`,
 * `freight-wagon`, `loading-platform`, `cargo-stack`, `fence`, `seawall`, `pier`,
 * `water`. Nonblocking decoration: `track`, `paving`, `quay`. A category is a type
 * of object, not a gameplay rule — themes decide which categories they offer.
 */
export type ObjectCategory =
  | 'warehouse'
  | 'freight-wagon'
  | 'loading-platform'
  | 'cargo-stack'
  | 'fence'
  | 'seawall'
  | 'pier'
  | 'water'
  | 'track'
  | 'paving'
  | 'quay';

/** One approved pencil artwork for a slot, addressed by a stable `id`. */
export interface VisualVariant {
  /** Stable id of the approved artwork; empty across the catalogue until asset selection lands. */
  id: string;
}

/**
 * A resolved catalogue entry: a theme + category at one named size preset, with
 * everything generation needs to place and draw the object. `width`/`height` are
 * measured in **dot diameters** ({@link slotWorldSize} converts to world units);
 * `orientations` are the unit basis vectors it may be placed along; `anchor` is the
 * offset from the footprint center (the placed obstacle's `pos`) to the artwork's
 * origin (`{0,0}` = art centered on the footprint).
 */
export interface AssetSlot {
  theme: Theme;
  category: ObjectCategory;
  /** Category-specific size-preset name, e.g. `'small'`, `'medium'`, `'standard'`. */
  size: string;
  /** Footprint/art width in dot diameters. */
  width: number;
  /** Footprint/art height in dot diameters. */
  height: number;
  /** `true` → a blocking obstacle with a footprint; `false` → nonblocking decoration. */
  blocking: boolean;
  /** Supported orientations as unit basis vectors (the rect's local +x in world space). */
  orientations: Vec2[];
  /** Offset from the footprint center to the artwork's origin; art alignment. */
  anchor: Vec2;
  /** Approved artworks for this slot; empty until asset selection admits variants. */
  variants: VisualVariant[];
}

/** A dot's diameter in world units — the unit catalogue dimensions are authored in. */
export const DOT_DIAMETER = 2 * DEFAULT_DOT_RADIUS;

/** Orientation with the object's local +x along world +x (the default placement). */
export const ORIENT_ALONG_X: Vec2 = { x: 1, y: 0 };
/** Orientation with the object's local +x along world +y (a 90° placement). */
export const ORIENT_ALONG_Y: Vec2 = { x: 0, y: 1 };

/** The orientations every current slot supports; a placeholder tuning value. */
const DEFAULT_ORIENTATIONS: readonly Vec2[] = [ORIENT_ALONG_X, ORIENT_ALONG_Y];

/**
 * Build a catalogue slot. `width`/`height` are in dot diameters. Vectors are
 * copied so the shared catalogue never hands out a reference to an exported
 * orientation constant. Sizes are placeholder tuning values to evaluate in the
 * playground; every slot ships with no approved variants (asset selection deferred).
 */
function slot(
  theme: Theme,
  category: ObjectCategory,
  size: string,
  width: number,
  height: number,
  blocking: boolean,
): AssetSlot {
  return {
    theme,
    category,
    size,
    width,
    height,
    blocking,
    orientations: DEFAULT_ORIENTATIONS.map((o) => ({ x: o.x, y: o.y })),
    anchor: { x: 0, y: 0 },
    variants: [],
  };
}

/**
 * The catalogue: every slot the two starting themes offer. Freight yard and
 * harbor share `warehouse` and `cargo-stack` but otherwise carry distinct
 * vocabularies (rail wagons / loading platforms / fences vs. seawalls / piers /
 * water) so the themes read as different recognizable places. Dimensions are
 * placeholder tuning values in dot diameters.
 */
const SLOTS: readonly AssetSlot[] = [
  // Freight yard — blocking obstacles.
  slot('freight-yard', 'warehouse', 'small', 4, 3, true),
  slot('freight-yard', 'warehouse', 'medium', 6, 4, true),
  slot('freight-yard', 'warehouse', 'large', 8, 5, true),
  slot('freight-yard', 'freight-wagon', 'standard', 5, 1.5, true),
  slot('freight-yard', 'loading-platform', 'medium', 5, 2, true),
  slot('freight-yard', 'cargo-stack', 'small', 2, 2, true),
  slot('freight-yard', 'cargo-stack', 'medium', 3, 3, true),
  slot('freight-yard', 'fence', 'short', 4, 0.5, true),
  slot('freight-yard', 'fence', 'long', 8, 0.5, true),
  // Freight yard — nonblocking decoration.
  slot('freight-yard', 'track', 'standard', 6, 1, false),
  slot('freight-yard', 'paving', 'standard', 5, 5, false),
  // Harbor — blocking obstacles.
  slot('harbor', 'warehouse', 'small', 4, 3, true),
  slot('harbor', 'warehouse', 'medium', 6, 4, true),
  slot('harbor', 'warehouse', 'large', 8, 5, true),
  slot('harbor', 'cargo-stack', 'small', 2, 2, true),
  slot('harbor', 'cargo-stack', 'medium', 3, 3, true),
  slot('harbor', 'seawall', 'medium', 8, 1, true),
  slot('harbor', 'seawall', 'long', 12, 1, true),
  slot('harbor', 'pier', 'medium', 6, 2, true),
  slot('harbor', 'water', 'small', 6, 4, true),
  slot('harbor', 'water', 'large', 10, 7, true),
  // Harbor — nonblocking decoration.
  slot('harbor', 'quay', 'standard', 6, 4, false),
];

/** Deep-copy a slot so a caller cannot mutate the shared catalogue through it. */
function cloneSlot(s: AssetSlot): AssetSlot {
  return {
    theme: s.theme,
    category: s.category,
    size: s.size,
    width: s.width,
    height: s.height,
    blocking: s.blocking,
    orientations: s.orientations.map((o) => ({ x: o.x, y: o.y })),
    anchor: { x: s.anchor.x, y: s.anchor.y },
    variants: s.variants.map((v) => ({ id: v.id })),
  };
}

/** The themes the catalogue offers, in catalogue order. */
export function listThemes(): Theme[] {
  const themes: Theme[] = [];
  for (const s of SLOTS) if (!themes.includes(s.theme)) themes.push(s.theme);
  return themes;
}

/** The object categories a theme offers, in catalogue order (no duplicates). */
export function listCategories(theme: Theme): ObjectCategory[] {
  const categories: ObjectCategory[] = [];
  for (const s of SLOTS) {
    if (s.theme === theme && !categories.includes(s.category)) categories.push(s.category);
  }
  return categories;
}

/** The size-preset names a theme's category offers, in catalogue order. */
export function listSizes(theme: Theme, category: ObjectCategory): string[] {
  const sizes: string[] = [];
  for (const s of SLOTS) {
    if (s.theme === theme && s.category === category) sizes.push(s.size);
  }
  return sizes;
}

/** Every slot in the catalogue, each an isolated copy. */
export function catalogueSlots(): AssetSlot[] {
  return SLOTS.map(cloneSlot);
}

/**
 * Resolve the slot for a (theme, category, size) triple, or `undefined` when the
 * theme does not offer that category/size. The result is an isolated copy.
 */
export function resolveSlot(
  theme: Theme,
  category: ObjectCategory,
  size: string,
): AssetSlot | undefined {
  const found = SLOTS.find(
    (s) => s.theme === theme && s.category === category && s.size === size,
  );
  return found ? cloneSlot(found) : undefined;
}

/** A slot's world-space dimensions (its dot-diameter size scaled by {@link DOT_DIAMETER}). */
export function slotWorldSize(s: AssetSlot): { width: number; height: number } {
  return { width: s.width * DOT_DIAMETER, height: s.height * DOT_DIAMETER };
}

/**
 * The blocking footprint of a slot placed along `axis`, in world units — an
 * oriented rectangle sized from the slot's world dimensions and centered on the
 * placed obstacle's anchor. Returns `null` for nonblocking decoration, which
 * introduces no movement barrier. `axis` defaults to the slot's first supported
 * orientation.
 */
export function slotFootprint(
  s: AssetSlot,
  axis: Vec2 = s.orientations[0] ?? ORIENT_ALONG_X,
): Footprint | null {
  if (!s.blocking) return null;
  const { width, height } = slotWorldSize(s);
  return rectFootprint(width / 2, height / 2, axis);
}

/**
 * Deterministically pick one approved variant from a slot using the seeded `rng`,
 * or `null` when the slot has no approved variants. Consumes exactly one draw when
 * a variant exists (fixed-draw-order lockstep discipline), so a caller's PRNG
 * stream stays reproducible. The returned variant is a copy.
 */
export function selectVariant(s: AssetSlot, rng: Rng): VisualVariant | null {
  const n = s.variants.length;
  if (n === 0) return null;
  const index = Math.floor(rng.next() * n);
  return { id: s.variants[index]!.id };
}
