/**
 * The skirmish modes acted out on the war map itself. Each mode has its own ground on
 * the map (`spot`), where the selected map is drawn, its name is lettered
 * beside it, and a short
 * scripted loop of dots plays it out: men march, fight and fall, points change hands
 * (an ownership ring in the holder's colour, ticks while one is being taken), flags are
 * grabbed, carried, dropped and touched home, and scores are kept as tally marks. The
 * loops are cheap keyframed scripts, not the simulation. Pure; `app/table/previews.ts`
 * draws them.
 *
 * The arena shows the real map the player has selected (`previewLayout`): its terrain is
 * drawn from the map's own data (`app/table/previews.ts`), and the scripts, written
 * against a reference `sketch` of each mode, are warped onto that map so rings sit on its
 * capture points, flags on its bases and the wagon on its track.
 *
 * Coordinates: `spot` is in overworld map units; the sketch and the scripts are in arena
 * units (origin at the arena's top-left); maps are in world units; everything this module
 * returns is in sheet units (`shots.ts`).
 */
import { capturePointsOf, payloadsOf, regionsOf, spawnZonesOf } from '../core/map';
import type { MapData } from '../core/map';
import type { SoloModeId } from './menu';
import { mapToSheet } from './shots';
import type { Shot } from './shots';

/** The field each mode is played out on. */
export const ARENA = Object.freeze({ width: 224, height: 90 });
/**
 * A mode's ground on the map, in field units: its name, then the arena,
 * centred on its spot. It is laid on the sheet at `FIELD_SCALE`, small enough that six
 * fit on open ground between the map's place names.
 */
export const PREVIEW_FIELD = Object.freeze({ width: 240, height: 120, arenaX: 8, arenaY: 22 });
/** Sheet units per field (and arena) unit. */
export const FIELD_SCALE = 0.85;
/** Every preview loops in this many seconds. */
export const PREVIEW_PERIOD = 10;

type Side = 'a' | 'b';

export type SketchMark =
  | { kind: 'point'; x: number; y: number; r: number }
  | { kind: 'hill'; x: number; y: number; r: number }
  | { kind: 'base'; x: number; y: number; w: number; h: number; side: Side }
  | { kind: 'track'; points: readonly (readonly [number, number])[] };

/**
 * One thing drawn on the paper (sheet units): a man (`dot`), the ring round a point in
 * its holder's colour (`ring`, `r` is the ring's radius), a tick of capture progress, a
 * flag standing on `x, y` (`flag`), or a score tally mark.
 */
export interface PreviewDot {
  x: number;
  y: number;
  side: Side | 'ink';
  r?: number;
  shape?: 'dot' | 'ring' | 'tick' | 'flag' | 'tally';
}

/** A body of men: its centre between `[time, x, y, alive?]` keys; `alive` drops as men fall. */
interface Group { side: Side; n: number; keys: readonly (readonly [number, number, number, number?])[] }
/**
 * A capture point's state over time: `[time, side, fill]`. Full (1) is held, shown as a
 * ring in that side's colour; less is being taken (or drained), shown as ticks.
 */
interface Ring { x: number; y: number; r: number; keys: readonly (readonly [number, Side | null, number])[] }
/** A thing on its own path: the wagon, a flag. Two keys at one time make it jump (a flag touched home). */
interface Mover { side: Side | 'ink'; r: number; shape?: 'flag'; keys: readonly (readonly [number, number, number])[] }
/** A score mark that appears at `at` and stays to the end of the loop. */
interface Tally { side: Side; x: number; y: number; at: number }

interface Script { groups: readonly Group[]; rings: readonly Ring[]; movers: readonly Mover[]; tallies?: readonly Tally[] }

export interface ModePreview {
  /** Where on the war map the mode is played out (map units). */
  spot: { x: number; y: number };
  /** The reference ground the script was written against (not drawn): its marks pin the script to a real map. */
  sketch: readonly SketchMark[];
  script: Script;
}

const MID = ARENA.height / 2;
const CP_X = [22, 66, 112, 158, 202];
const held = (side: Side): Ring['keys'] => [[0, side, 1], [PREVIEW_PERIOD, side, 1]];
/** Tally marks in a row from `x, y`, one per time in `at`. */
const tallies = (side: Side, x: number, y: number, at: readonly number[], dx = 6): Tally[] => at.map((t, i) => ({ side, x: x + i * dx, y, at: t }));

export const MODE_PREVIEWS: Record<SoloModeId, ModePreview> = {
  'linear-cp': {
    spot: { x: 196, y: 286 },
    sketch: CP_X.map((x) => ({ kind: 'point', x, y: MID, r: 9 })),
    script: {
      groups: [
        { side: 'a', n: 3, keys: [[0, 22, MID + 14], [10, 22, MID + 14]] },
        { side: 'a', n: 12, keys: [[0, 52, MID], [0.6, 56, MID], [2.4, 100, MID], [3.2, 106, MID, 10], [4.2, 110, MID, 8], [5.4, 108, MID, 7], [6.4, 88, MID + 4, 5], [7.4, 94, MID, 5], [8.2, 108, MID, 4], [9.2, 126, MID - 2, 4], [10, 134, MID - 2, 4]] },
        { side: 'a', n: 6, keys: [[0, 18, MID - 16], [6.2, 18, MID - 16], [7.4, 102, MID - 4], [8.4, 112, MID, 5], [10, 120, MID, 5]] },
        { side: 'b', n: 10, keys: [[0, 176, MID], [0.6, 172, MID], [2.4, 124, MID], [3.2, 118, MID, 8], [4.2, 130, MID + 2, 6], [5.4, 140, MID - 8, 5], [6.4, 118, MID - 4, 4], [7.6, 114, MID, 2], [8.2, 148, MID - 6, 2], [10, 158, MID - 6, 2]] },
        { side: 'b', n: 6, keys: [[0, 204, MID + 16], [4.4, 204, MID + 16], [5.6, 124, MID + 2], [6.6, 114, MID, 5], [7.6, 112, MID + 2, 3], [8.4, 142, MID + 8, 2], [10, 164, MID + 8, 2]] },
        { side: 'b', n: 3, keys: [[0, 202, MID - 14], [10, 202, MID - 14]] },
      ],
      rings: [
        { x: CP_X[0]!, y: MID, r: 11, keys: held('a') },
        { x: CP_X[1]!, y: MID, r: 11, keys: held('a') },
        { x: CP_X[2]!, y: MID, r: 11, keys: [[0, null, 0], [3.4, null, 0], [4.6, 'a', 1], [5.6, 'a', 1], [6.2, 'a', 0], [6.2, 'b', 0], [7.0, 'b', 1], [7.6, 'b', 1], [8.1, 'b', 0], [8.1, 'a', 0], [8.9, 'a', 1], [10, 'a', 1]] },
        { x: CP_X[3]!, y: MID, r: 11, keys: [[0, 'b', 1], [9.3, 'b', 1], [10, 'b', 0.35]] },
        { x: CP_X[4]!, y: MID, r: 11, keys: held('b') },
      ],
      movers: [],
    },
  },
  koth: {
    spot: { x: 527, y: 191 },
    sketch: [{ kind: 'hill', x: 112, y: MID, r: 22 }],
    script: {
      groups: [
        { side: 'a', n: 12, keys: [[0, 24, MID - 12], [1, 26, MID - 12], [3, 100, MID - 6], [4.4, 106, MID - 4], [5.6, 104, MID - 2, 9], [6.6, 76, MID - 14, 7], [8, 96, MID - 6, 7], [9, 108, MID - 2, 6], [10, 110, MID, 6]] },
        { side: 'b', n: 11, keys: [[0, 200, MID + 12], [1.6, 198, MID + 12], [3.6, 150, MID + 14], [5, 124, MID + 6], [5.8, 118, MID + 2, 8], [6.8, 114, MID, 8], [8, 120, MID + 4, 6], [9, 150, MID + 14, 4], [10, 172, MID + 18, 4]] },
      ],
      rings: [{ x: 112, y: MID, r: 26, keys: [[0, null, 0], [3, null, 0], [4, 'a', 1], [5.4, 'a', 1], [6.2, 'a', 0], [6.2, 'b', 0], [7.0, 'b', 1], [8.2, 'b', 1], [8.8, 'b', 0], [8.8, 'a', 0], [9.6, 'a', 1], [10, 'a', 1]] }],
      movers: [],
      tallies: [...tallies('a', 10, 8, [4.6, 5.2, 9.8]), ...tallies('b', 214, 8, [7.4, 8.0], -6)],
    },
  },
  domination: {
    spot: { x: 332, y: 456 },
    sketch: [{ kind: 'point', x: 40, y: 24, r: 9 }, { kind: 'point', x: 112, y: 66, r: 9 }, { kind: 'point', x: 184, y: 24, r: 9 }],
    script: {
      groups: [
        { side: 'a', n: 7, keys: [[0, 14, 70], [1, 14, 70], [2.6, 40, 26], [10, 40, 26]] },
        { side: 'a', n: 8, keys: [[0, 20, 82], [1.4, 22, 82], [3.8, 104, 68], [5.4, 108, 66, 6], [7, 100, 70, 4], [8, 74, 78, 4], [10, 70, 80, 4]] },
        { side: 'b', n: 8, keys: [[0, 210, 70], [1, 210, 70], [2.4, 184, 26], [10, 184, 26]] },
        { side: 'b', n: 8, keys: [[0, 204, 82], [2, 204, 82], [4.4, 126, 70], [5.4, 116, 66, 6], [7, 112, 66, 5], [10, 114, 64, 5]] },
      ],
      rings: [
        { x: 40, y: 24, r: 11, keys: [[0, null, 0], [2.6, null, 0], [3.6, 'a', 1], [10, 'a', 1]] },
        { x: 112, y: 66, r: 11, keys: [[0, null, 0], [4, null, 0], [5, 'a', 1], [5.6, 'a', 1], [6.4, 'a', 0], [6.4, 'b', 0], [7.4, 'b', 1], [10, 'b', 1]] },
        { x: 184, y: 24, r: 11, keys: [[0, null, 0], [2.4, null, 0], [3.4, 'b', 1], [10, 'b', 1]] },
      ],
      movers: [],
      tallies: [...tallies('a', 10, 8, [4.2, 5.4, 6.0, 7.2, 8.4, 9.6]), ...tallies('b', 216, 82, [4.0, 5.2, 6.4, 7.6, 8.2, 8.8, 9.4], -6)],
    },
  },
  'attack-defend': {
    spot: { x: 262, y: 91 },
    sketch: [{ kind: 'base', x: 4, y: 26, w: 22, h: 38, side: 'a' }, { kind: 'point', x: 120, y: 30, r: 9 }, { kind: 'point', x: 186, y: 62, r: 9 }],
    script: {
      groups: [
        { side: 'a', n: 14, keys: [[0, 15, MID], [1, 15, MID], [3.2, 112, 34], [4.2, 116, 32, 11], [5, 118, 32, 10], [7.4, 178, 60, 8], [8.4, 182, 62, 7], [10, 184, 62, 7]] },
        { side: 'b', n: 7, keys: [[0, 128, 32], [3.2, 126, 30], [4.2, 132, 34, 4], [4.8, 162, 46, 4], [7.6, 194, 66, 3], [10, 206, 74, 2]] },
        { side: 'b', n: 5, keys: [[0, 190, 64], [7.2, 190, 64], [8.2, 200, 74, 3], [10, 210, 80, 3]] },
      ],
      rings: [
        { x: 120, y: 30, r: 11, keys: [[0, 'b', 1], [3.4, 'b', 1], [4.2, 'b', 0], [4.2, 'a', 0], [5.2, 'a', 1], [10, 'a', 1]] },
        { x: 186, y: 62, r: 11, keys: [[0, 'b', 1], [7.6, 'b', 1], [8.4, 'b', 0], [8.4, 'a', 0], [9.4, 'a', 1], [10, 'a', 1]] },
      ],
      movers: [],
    },
  },
  escort: {
    spot: { x: 757, y: 211 },
    sketch: [
      { kind: 'track', points: [[14, 68], [70, 66], [112, 40], [160, 30], [212, 26]] },
    ],
    script: {
      groups: [
        { side: 'a', n: 10, keys: [[0, 16, 72], [1, 18, 70], [3.4, 66, 70], [5, 96, 54, 8], [5.8, 100, 50, 8], [8.4, 150, 36, 7], [10, 168, 34, 7]] },
        { side: 'b', n: 7, keys: [[0, 120, 70], [2.6, 92, 74], [4.4, 104, 62, 5], [6, 128, 72, 5], [8, 180, 56, 4], [10, 196, 52, 4]] },
      ],
      rings: [],
      movers: [{ side: 'ink', r: 4.5, keys: [[0, 14, 68], [1.2, 14, 68], [3.4, 62, 66], [5, 92, 52], [5.8, 96, 50], [8.4, 150, 32], [10, 168, 29]] }],
    },
  },
  ctf: {
    spot: { x: 722, y: 431 },
    sketch: [
      { kind: 'base', x: 6, y: 26, w: 30, h: 38, side: 'a' },
      { kind: 'base', x: 188, y: 26, w: 30, h: 38, side: 'b' },
    ],
    script: {
      groups: [
        // Blue raiders: to the red base, take the flag, run it home along the top.
        { side: 'a', n: 4, keys: [[0, 40, 20], [0.8, 44, 20], [3.4, 196, 38], [3.7, 200, 44], [5, 160, 18], [6.2, 112, 14, 3], [7.2, 80, 18, 3], [8.6, 24, 44, 3], [10, 30, 40, 3]] },
        // Blue defenders: hold the middle, then cut down the red carrier and touch the flag home.
        { side: 'a', n: 6, keys: [[0, 44, 68], [1, 46, 68], [4.4, 70, 66], [6.2, 100, 62], [6.9, 108, 62, 5], [7.4, 108, 62, 5], [8.6, 50, 64, 5], [10, 48, 66, 5]] },
        // Red runners: low along the bottom to the blue base, grab the flag, and fall in the middle.
        { side: 'b', n: 3, keys: [[0, 196, 72], [1, 190, 74], [4.2, 30, 58], [4.6, 24, 50], [6.4, 100, 62], [6.9, 110, 62, 1], [7.2, 112, 62, 0]] },
        // Red defenders: chase the blue carrier, too late.
        { side: 'b', n: 6, keys: [[0, 184, 62], [1.2, 182, 64], [4, 176, 40], [5.4, 140, 26], [6.6, 104, 24, 5], [7.6, 76, 30, 4], [8.8, 60, 42, 4], [10, 70, 48, 4]] },
      ],
      rings: [],
      movers: [
        // Red flag: taken at 3.7, carried, captured at 8.6, then back on its stand.
        { side: 'b', r: 1, shape: 'flag', keys: [[0, 203, 45], [3.7, 203, 45], [3.8, 200, 44], [5, 160, 18], [6.2, 112, 14], [7.2, 80, 18], [8.6, 24, 44], [8.8, 24, 44], [8.8, 203, 45], [10, 203, 45]] },
        // Blue flag: grabbed at 4.6, carried, dropped where its carrier falls, touched home at 7.4.
        { side: 'a', r: 1, shape: 'flag', keys: [[0, 21, 45], [4.5, 21, 45], [4.6, 24, 50], [6.4, 100, 62], [6.9, 110, 62], [7.4, 110, 62], [7.4, 21, 45], [10, 21, 45]] },
      ],
      tallies: tallies('a', 14, 80, [8.7]),
    },
  },
};

const smooth = (k: number): number => k * k * (3 - 2 * k);
type Key = readonly [number, number, number, number?];

function along(keys: readonly Key[], t: number): { x: number; y: number } {
  let i = 1;
  while (i < keys.length - 1 && keys[i]![0] < t) i++;
  const [t0, x0, y0] = keys[i - 1]!;
  const [t1, x1, y1] = keys[i]!;
  const k = t1 <= t0 ? 1 : smooth(Math.min(1, Math.max(0, (t - t0) / (t1 - t0))));
  return { x: x0 + (x1 - x0) * k, y: y0 + (y1 - y0) * k };
}

/** How many of a group stand at `t`, and how far the next to fall has gone (1 standing, 0 down). */
const FALL_S = 0.35;
function standing(group: Group, t: number): { alive: number; falling: number; fall: number } {
  let alive = group.n;
  let next = { at: Infinity, n: group.n };
  for (const [kt, , , n] of group.keys) {
    if (n === undefined) continue;
    if (kt <= t) alive = n;
    else if (n < alive && kt < next.at) { next = { at: kt, n }; break; }
  }
  const fall = next.at - t < FALL_S ? Math.max(0, (next.at - t) / FALL_S) : 1;
  return { alive, falling: next.at === Infinity ? alive : next.n, fall };
}

function ringAt(ring: Ring, t: number): { side: Side | null; fill: number; since: number } {
  let i = 1;
  while (i < ring.keys.length - 1 && ring.keys[i]![0] < t) i++;
  const [t0, s0, f0] = ring.keys[i - 1]!;
  const [t1, s1, f1] = ring.keys[i]!;
  const k = t1 <= t0 ? 1 : Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
  const fill = f0 + (f1 - f0) * k;
  // When it last became full: the end of the segment that filled it.
  let since = -Infinity;
  for (let j = 1; j < ring.keys.length; j++) {
    const [kt, , kf] = ring.keys[j]!;
    if (kt > t) break;
    if (kf >= 1 && ring.keys[j - 1]![2] < 1) since = kt;
  }
  return { side: s0 ?? s1, fill, since };
}

/** A loose formation of `n` dots: a staggered block with a fixed per-dot jitter. */
function formation(n: number, seed: number): { dx: number; dy: number; phase: number }[] {
  const out: { dx: number; dy: number; phase: number }[] = [];
  const cols = Math.ceil(Math.sqrt(n * 1.4));
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / cols);
    const col = i % cols;
    const h = Math.sin((i + 1) * 12.9898 + seed * 78.233) * 43758.5453;
    const j = h - Math.floor(h);
    out.push({ dx: (col - (cols - 1) / 2) * 5.2 + (row % 2) * 2.4 + (j - 0.5) * 1.6, dy: (row - (n / cols - 1) / 2) * 4.8 + (j - 0.5) * 1.4, phase: j * Math.PI * 2 });
  }
  return out;
}

const RING_TICKS = 16;
/** A point that has just been taken swells for this long, so the change of hands is seen. */
const PULSE_S = 0.6;

type Pt = { x: number; y: number };

/** The selected map laid on `mode`'s arena, and the script warped onto it. */
export interface PreviewLayout {
  /** Where the map is drawn on the sheet: the whole map at its own proportions, centred in the arena. */
  readonly plan: { x: number; y: number; width: number; height: number };
  /** Sheet units per world unit. */
  readonly scale: number;
  /** A world position on the map, on the sheet. */
  toSheet(x: number, y: number): Pt;
  /** A script (arena) position, moved onto the map: on the sheet. */
  place(x: number, y: number): Pt;
  /** The real capture point each script ring stands on, plus points the script never contests (held by their owner). */
  readonly rings: readonly { at: Pt; r: number; ring: Ring | null; owner: Side | null }[];
  /** Where the escort wagon is on the real track, for a position along the sketch's track. */
  wagon(x: number, y: number): Pt | null;
}

/** Resample a polyline to `n` points evenly spaced along it. */
function resample(points: readonly Pt[], n: number): Pt[] {
  const seg = points.slice(1).map((p, i) => Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y));
  const total = seg.reduce((a, b) => a + b, 0);
  return Array.from({ length: n }, (_, k) => along2(points, seg, (total * k) / (n - 1)));
}
function along2(points: readonly Pt[], seg: readonly number[], d: number): Pt {
  let left = d;
  for (let i = 0; i < seg.length; i++) {
    if (left <= seg[i]! || i === seg.length - 1) {
      const k = seg[i]! === 0 ? 0 : Math.min(1, left / seg[i]!);
      return { x: points[i]!.x + (points[i + 1]!.x - points[i]!.x) * k, y: points[i]!.y + (points[i + 1]!.y - points[i]!.y) * k };
    }
    left -= seg[i]!;
  }
  return points[points.length - 1]!;
}
/** How far along `points` (0..1) the nearest spot to `p` is. */
function fractionAlong(points: readonly Pt[], p: Pt): number {
  const seg = points.slice(1).map((q, i) => Math.hypot(q.x - points[i]!.x, q.y - points[i]!.y));
  const total = seg.reduce((a, b) => a + b, 0);
  let best = Infinity;
  let at = 0;
  let before = 0;
  seg.forEach((len, i) => {
    const a = points[i]!;
    const b = points[i + 1]!;
    const k = len === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (len * len)));
    const d = Math.hypot(p.x - (a.x + (b.x - a.x) * k), p.y - (a.y + (b.y - a.y) * k));
    if (d < best) { best = d; at = before + len * k; }
    before += len;
  });
  return total === 0 ? 0 : at / total;
}

/**
 * Pairs of (script position in arena units, the real map's position in world units) that
 * pin the script to the map: the sketch's points onto the map's capture points in order
 * from side A to side B, bases and flags onto the map's bases, the track onto its track,
 * and each side's starting ground onto its spawn.
 */
function anchors(mode: SoloModeId, map: MapData): [Pt, Pt][] {
  const sketch = MODE_PREVIEWS[mode].sketch;
  const pairs: [Pt, Pt][] = [];
  const spawn = (side: 'A' | 'B'): Pt | undefined => spawnZonesOf(map).find((z) => z.side === side)?.pos;
  const real = capturePointsOf(map).slice().sort((p, q) => p.pos.x - q.pos.x);
  const drawn = sketch.filter((m): m is Extract<SketchMark, { kind: 'point' | 'hill' }> => m.kind === 'point' || m.kind === 'hill').slice().sort((p, q) => p.x - q.x);
  if (mode === 'attack-defend') {
    // The attackers take the first points in the order they unlock; the rest stay the defenders'.
    capturePointsOf(map).slice(0, drawn.length).forEach((p, i) => pairs.push([drawn[i]!, p.pos]));
  } else {
    drawn.forEach((m, i) => { if (real[i]) pairs.push([m, real[i]!.pos]); });
  }
  for (const m of sketch) {
    if (m.kind !== 'base') continue;
    const id = m.side === 'a' ? 'base-A' : 'base-B';
    const at = regionsOf(map).find((r) => r.id === id)?.pos ?? spawn(m.side === 'a' ? 'A' : 'B');
    if (at) pairs.push([{ x: m.x + m.w / 2, y: m.y + m.h / 2 }, at]);
  }
  const track = sketch.find((m): m is Extract<SketchMark, { kind: 'track' }> => m.kind === 'track');
  const path = payloadsOf(map)[0]?.path;
  if (track && path) {
    const a = resample(track.points.map(([x, y]) => ({ x, y })), 9);
    const b = resample(path, 9);
    a.forEach((p, i) => pairs.push([p, b[i]!]));
  }
  for (const [side, at] of Object.entries(SPAWN_AT[mode] ?? {}) as ['A' | 'B', Pt][]) {
    const s = spawn(side);
    if (s) pairs.push([at, s]);
  }
  return pairs;
}
/** Where each side's men start in the sketch, for modes whose script starts them at home. */
const SPAWN_AT: Partial<Record<SoloModeId, Partial<Record<'A' | 'B', Pt>>>> = {
  koth: { A: { x: 24, y: MID - 12 }, B: { x: 200, y: MID + 12 } },
  domination: { A: { x: 17, y: 76 }, B: { x: 207, y: 76 } },
  escort: { B: { x: 214, y: 60 } },
};

/** The ring round a point, a little wider than the point itself and never too small to read, in sheet units. */
const RING_MIN = 4.4;

/** Lay `map` on `mode`'s arena and pin the mode's script to it. */
export function previewLayout(mode: SoloModeId, map: MapData): PreviewLayout {
  const field = previewField(mode);
  const box = { x: field.x + PREVIEW_FIELD.arenaX * FIELD_SCALE, y: field.y + PREVIEW_FIELD.arenaY * FIELD_SCALE, width: ARENA.width * FIELD_SCALE, height: ARENA.height * FIELD_SCALE };
  const { width: W, height: H } = map.bounds;
  const scale = Math.min(box.width / W, box.height / H);
  const plan = { x: box.x + (box.width - W * scale) / 2, y: box.y + (box.height - H * scale) / 2, width: W * scale, height: H * scale };
  const toSheet = (x: number, y: number): Pt => ({ x: plan.x + x * scale, y: plan.y + y * scale });
  // The script's arena stretched over the map, then nudged so every anchor lands exactly.
  const base = (p: Pt): Pt => ({ x: (p.x / ARENA.width) * W, y: (p.y / ARENA.height) * H });
  const pins = anchors(mode, map).map(([from, to]) => ({ from, d: { x: to.x - base(from).x, y: to.y - base(from).y } }));
  const warp = (x: number, y: number): Pt => {
    const b = base({ x, y });
    if (pins.length === 0) return b;
    let wx = 0;
    let wy = 0;
    let sum = 0;
    for (const pin of pins) {
      const d2 = (x - pin.from.x) ** 2 + (y - pin.from.y) ** 2;
      if (d2 < 1e-9) return { x: b.x + pin.d.x, y: b.y + pin.d.y };
      const w = 1 / (d2 * d2);
      wx += pin.d.x * w;
      wy += pin.d.y * w;
      sum += w;
    }
    return { x: Math.min(W - 2, Math.max(2, b.x + wx / sum)), y: Math.min(H - 2, Math.max(2, b.y + wy / sum)) };
  };
  const place = (x: number, y: number): Pt => { const w = warp(x, y); return toSheet(w.x, w.y); };
  const ringR = (r: number): number => Math.max(RING_MIN, r * scale + 1.4);
  const script = MODE_PREVIEWS[mode].script;
  const used = new Set<number>();
  const points = capturePointsOf(map);
  // Each script ring stands on the nearest real point not yet taken (the anchors put it exactly there).
  const rings: PreviewLayout['rings'][number][] = [];
  for (const ring of script.rings) {
    const at = place(ring.x, ring.y);
    const free = points.map((p, i) => ({ i, q: toSheet(p.pos.x, p.pos.y) })).filter(({ i }) => !used.has(i));
    if (free.length === 0) continue;
    const nearest = free.reduce((a, b) => (Math.hypot(b.q.x - at.x, b.q.y - at.y) < Math.hypot(a.q.x - at.x, a.q.y - at.y) ? b : a));
    used.add(nearest.i);
    rings.push({ at: nearest.q, r: ringR(points[nearest.i]!.radius), ring, owner: null });
  }
  points.forEach((p, i) => {
    if (used.has(i)) return;
    rings.push({ at: toSheet(p.pos.x, p.pos.y), r: ringR(p.radius), ring: null, owner: p.owner === 'A' ? 'a' : p.owner === 'B' ? 'b' : null });
  });
  const track = MODE_PREVIEWS[mode].sketch.find((m): m is Extract<SketchMark, { kind: 'track' }> => m.kind === 'track');
  const path = payloadsOf(map)[0]?.path;
  const sketchTrack = track?.points.map(([x, y]) => ({ x, y }));
  const seg = path?.slice(1).map((p, i) => Math.hypot(p.x - path[i]!.x, p.y - path[i]!.y)) ?? [];
  const total = seg.reduce((a, b) => a + b, 0);
  const wagon = (x: number, y: number): Pt | null => {
    if (!sketchTrack || !path) return null;
    const w = along2(path, seg, total * fractionAlong(sketchTrack, { x, y }));
    return toSheet(w.x, w.y);
  };
  return { plan, scale, toSheet, place, rings, wagon };
}

/** Every mark of `mode`'s loop at `seconds` on the map in `layout`, on the sheet. Men draw in at the start of each loop and out at its end. */
export function previewDots(mode: SoloModeId, seconds: number, layout: PreviewLayout): PreviewDot[] {
  const { script } = MODE_PREVIEWS[mode];
  const t = ((seconds % PREVIEW_PERIOD) + PREVIEW_PERIOD) % PREVIEW_PERIOD;
  const grow = Math.min(1, t / 0.45, (PREVIEW_PERIOD - t) / 0.45);
  const { plan } = layout;
  const clamp = (p: Pt): Pt => ({ x: Math.min(plan.x + plan.width - 1.5, Math.max(plan.x + 1.5, p.x)), y: Math.min(plan.y + plan.height - 1.5, Math.max(plan.y + 1.5, p.y)) });
  const dots: PreviewDot[] = [];
  const put = (p: Pt, side: PreviewDot['side'], r: number, shape: NonNullable<PreviewDot['shape']>): void => {
    dots.push({ x: p.x, y: p.y, side, r, shape });
  };
  for (const { at, r, ring, owner } of layout.rings) {
    const state = ring ? ringAt(ring, t) : { side: owner, fill: owner ? 1 : 0, since: -Infinity };
    const { side, fill, since } = state;
    if (side === null || fill <= 0.001) continue;
    if (fill >= 0.999) {
      const pulse = t - since < PULSE_S ? 1 + 0.35 * (1 - (t - since) / PULSE_S) : 1;
      put(at, side, r * pulse * Math.max(0.6, grow), 'ring');
      continue;
    }
    const ticks = Math.round(fill * RING_TICKS);
    for (let i = 0; i < ticks; i++) {
      const a = -Math.PI / 2 + (i / RING_TICKS) * Math.PI * 2;
      put({ x: at.x + Math.cos(a) * r, y: at.y + Math.sin(a) * r }, side, 1.3 * grow, 'tick');
    }
  }
  for (const tally of script.tallies ?? []) if (t >= tally.at) put(clamp(layout.place(tally.x, tally.y)), tally.side, 2.2 * grow, 'tally');
  script.groups.forEach((group, g) => {
    const c = along(group.keys, t);
    const centre = layout.place(c.x, c.y);
    const { alive, falling, fall } = standing(group, t);
    formation(group.n, g + 1).slice(0, alive).forEach((f, i) => {
      const wobble = Math.sin(t * 2.3 + f.phase) * 0.7;
      const r = DOT_R * grow * (i >= falling ? fall : 1);
      if (r <= 0.05) return;
      put(clamp({ x: centre.x + (f.dx + wobble) * MEN_SPACING, y: centre.y + (f.dy + Math.cos(t * 1.9 + f.phase) * 0.6) * MEN_SPACING }), group.side, r, 'dot');
    });
  });
  for (const mover of script.movers) {
    const p = along(mover.keys, t);
    if (mover.shape === 'flag') { put(clamp(layout.place(p.x, p.y)), mover.side, 1, 'flag'); continue; }
    // The wagon (the one ink mover) rides the map's own track.
    const on = (mover.side === 'ink' ? layout.wagon(p.x, p.y) : null) ?? layout.place(p.x, p.y);
    put(on, mover.side, mover.r * FIELD_SCALE * 0.8 * grow, 'dot');
  }
  return dots;
}
/** A man's radius, and how far apart men stand, in sheet units. */
const DOT_R = 1.6;
const MEN_SPACING = 0.62;

/** `mode`'s ground on the sheet: name and arena. */
export function previewField(mode: SoloModeId): { x: number; y: number; width: number; height: number } {
  const c = mapToSheet(MODE_PREVIEWS[mode].spot.x, MODE_PREVIEWS[mode].spot.y);
  const width = PREVIEW_FIELD.width * FIELD_SCALE;
  const height = PREVIEW_FIELD.height * FIELD_SCALE;
  return { x: c.x - width / 2, y: c.y - height / 2, width, height };
}

type Rect = { x: number; y: number; width: number; height: number };
/** The title and arena in sheet units. */
export function previewAreas(mode: SoloModeId): { title: Rect; arena: Rect } {
  const f = previewField(mode);
  const k = FIELD_SCALE;
  const at = (x: number, y: number, width: number, height: number): Rect => ({ x: f.x + x * k, y: f.y + y * k, width: width * k, height: height * k });
  const { arenaX, arenaY } = PREVIEW_FIELD;
  return {
    title: at(arenaX, 2, 152, 18),
    arena: at(arenaX, arenaY, ARENA.width, ARENA.height),
  };
}

/** The close-up on a mode's field, a little wider than it. */
export function previewShot(mode: SoloModeId): Shot {
  const c = mapToSheet(MODE_PREVIEWS[mode].spot.x, MODE_PREVIEWS[mode].spot.y);
  return { x: c.x, y: c.y, width: PREVIEW_FIELD.width * FIELD_SCALE * 1.16 };
}

/**
 * The camera move from `from` to `mode`'s field. From far off it flies over the map: out
 * to a shot that holds both ends, then in, so the new field comes into view early and
 * stays there.
 */
export function previewMove(from: Shot, mode: SoloModeId): { to: Shot; via?: Shot } {
  const to = previewShot(mode);
  const dx = Math.abs(to.x - from.x);
  const dy = Math.abs(to.y - from.y);
  if (from.width >= to.width * 2.5 || (dx < to.width * 0.35 && dy < to.width * 0.25)) return { to };
  const width = Math.max(from.width, dx + PREVIEW_FIELD.width * FIELD_SCALE * 1.4, (dy + PREVIEW_FIELD.height * FIELD_SCALE * 1.5) / 0.6);
  return { to, via: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2, width } };
}
