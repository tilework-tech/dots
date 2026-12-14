/**
 * The overworld's drawn geography: the coast and the island, rivers, hills, woods,
 * marsh and the railway, and where every name is lettered. Pure authored data plus
 * the measures that keep the sheet legible (`labelBox`) and tell land from sea
 * (`landAt`); `src/app/overworld-svg.ts` draws it. Coordinates share the overworld's
 * 1000 × 560 frame (see `overworld.ts`).
 */

export type Point = readonly [number, number];

/** A mission button's radius in map units; buttons are drawn from it. */
export const NODE_RADIUS = 23;

/** The frame's inner rule stands this far in from the map's edge; nothing is lettered past it. */
export const FRAME_INSET = 10;

/**
 * The mainland, clockwise from where the west coast leaves the top edge. The sea
 * lies west of it and in the bay on the south coast. Its corners stand off the map,
 * squared off, so the smoothed coast meets each edge straight on.
 */
export const MAINLAND: readonly Point[] = [
  [190, -10], [190, -40], [1040, -40], [1040, 600], [644, 600], [640, 570], [586, 552], [538, 548], [512, 540],
  [488, 532], [474, 512], [454, 496], [430, 492], [408, 500], [392, 520], [384, 544], [380, 575],
  [380, 600], [90, 600], [88, 575], [78, 532], [70, 502], [76, 476], [74, 446], [88, 420], [84, 392], [98, 366],
  [92, 344], [96, 318], [104, 296], [98, 270], [112, 246], [118, 222], [112, 196], [124, 170],
  [128, 142], [144, 118], [150, 92], [170, 70], [166, 44], [186, 22],
];

/** A tidal island off the west coast. */
export const ISLANDS: readonly (readonly Point[])[] = [
  [[20, 214], [44, 202], [70, 212], [78, 236], [62, 256], [32, 256], [16, 238]],
];

/** Rivers, each from its source to where it leaves the map or meets the sea. */
export const RIVERS: readonly (readonly Point[])[] = [
  // The Ard, past Ardloch to the west coast.
  [[312, 0], [284, 50], [262, 112], [226, 136], [184, 132], [146, 118]],
  // Down from the high ground through Wendle and Marrow to the south bay.
  [[516, 118], [474, 186], [440, 266], [456, 320], [512, 388], [556, 420], [562, 470], [520, 500], [478, 510]],
  // The Wend, past the outposts.
  [[712, 0], [724, 110], [742, 200], [776, 270], [736, 360], [716, 430], [690, 500], [672, 560]],
  // The Ash, past Glenarra's ford and Ashford bridge to the west coast.
  [[334, 396], [300, 404], [254, 462], [230, 520], [170, 520], [116, 534], [86, 528]],
  // The Alder and the Kron in the enemy's east.
  [[1000, 286], [930, 292], [880, 360], [812, 396], [770, 470], [744, 560]],
];

/** The lake in the western hills. */
export const LAKES: readonly (readonly Point[])[] = [
  [[282, 318], [306, 304], [328, 310], [330, 330], [312, 344], [288, 340]],
];

/** Mountain chains: each spine carries peaks of about the given height. */
export const RANGES: readonly { spine: readonly Point[]; height: number }[] = [
  { spine: [[372, 52], [420, 30], [500, 36], [600, 44], [640, 68]], height: 26 },
  { spine: [[396, 118], [420, 112]], height: 18 },
  { spine: [[516, 112], [590, 120], [628, 110]], height: 20 },
  { spine: [[780, 70], [820, 50], [890, 52], [930, 60]], height: 22 },
  { spine: [[856, 148], [872, 200]], height: 16 },
  { spine: [[932, 160], [946, 196]], height: 14 },
];

/** Long ridges drawn as a crest with hachures falling off it. */
export const RIDGES: readonly (readonly Point[])[] = [
  [[574, 164], [612, 156], [664, 160], [700, 172]],
];

/** Woods, each a stand of trees round a centre. */
export const WOODS: readonly { x: number; y: number; r: number }[] = [
  { x: 922, y: 506, r: 28 }, { x: 800, y: 500, r: 20 },
  { x: 592, y: 322, r: 22 }, { x: 500, y: 296, r: 12 },
  { x: 690, y: 312, r: 24 }, { x: 640, y: 336, r: 16 },
  { x: 426, y: 326, r: 18 },
  { x: 330, y: 478, r: 18 },
];

/** Marsh and moss, as reed tufts round a centre. */
export const MARSHES: readonly { x: number; y: number; r: number }[] = [
  { x: 146, y: 500, r: 30 }, { x: 184, y: 236, r: 26 }, { x: 280, y: 172, r: 20 },
];

/** The railway, from the last port east to the end of the line at the enemy's railhead. */
export const RAILWAY: readonly Point[] = [
  [96, 318], [190, 290], [268, 250], [350, 238], [420, 216], [540, 190], [740, 184], [840, 196], [900, 182], [928, 100],
];

/** Roads, drawn as dashed tracks. */
export const ROADS: readonly (readonly Point[])[] = [
  [[122, 330], [196, 392], [286, 440], [406, 392], [480, 356], [590, 436], [786, 426], [868, 446], [1000, 470]],
  [[196, 392], [214, 490], [104, 476]],
  [[160, 196], [238, 96], [318, 150], [386, 196], [452, 244], [528, 300], [652, 292], [760, 338], [888, 262], [1000, 262]],
  [[352, 312], [406, 392], [364, 470], [500, 514]],
  [[386, 196], [446, 74], [548, 80], [484, 150]],
  [[840, 104], [900, 178], [952, 236], [944, 336], [946, 452]],
];

export interface MapLabel {
  text: string;
  /** The text's anchor point on its baseline, in map units. */
  x: number;
  y: number;
  anchor: 'start' | 'middle' | 'end';
  /** A place by a mission, a body of water (italic) or a region (spaced capitals). */
  kind: 'place' | 'water' | 'region';
}

/** Lettering per kind: font size and extra spacing between letters, in map units. */
export const LABEL_TYPE: Record<MapLabel['kind'], { size: number; spacing: number }> = {
  place: { size: 15, spacing: 0 },
  water: { size: 14, spacing: 1 },
  region: { size: 11, spacing: 4 },
};

export const OVERWORLD_LABELS: readonly MapLabel[] = [
  { text: 'Western Sea', x: 16, y: 156, anchor: 'start', kind: 'water' },
  { text: 'GREYFANG MOUNTAINS', x: 506, y: 22, anchor: 'middle', kind: 'region' },
  { text: 'Saltfen', x: 104, y: 515, anchor: 'middle', kind: 'place' },
  { text: 'Gullhaven', x: 122, y: 369, anchor: 'middle', kind: 'place' },
  { text: 'Corran Moss', x: 188, y: 201, anchor: 'start', kind: 'place' },
  { text: 'Kingsgate', x: 196, y: 431, anchor: 'middle', kind: 'place' },
  { text: 'Coldbeck Junction', x: 296, y: 255, anchor: 'start', kind: 'place' },
  { text: 'Wendle', x: 452, y: 283, anchor: 'middle', kind: 'place' },
  { text: 'Thornwood', x: 540, y: 329, anchor: 'middle', kind: 'place' },
  { text: 'Greyfang Pass', x: 548, y: 119, anchor: 'middle', kind: 'place' },
  { text: 'Millford', x: 590, y: 475, anchor: 'middle', kind: 'place' },
  { text: 'Ridge', x: 635, y: 253, anchor: 'middle', kind: 'place' },
  { text: 'Bracken', x: 652, y: 331, anchor: 'middle', kind: 'place' },
  { text: 'Outpost', x: 789, y: 377, anchor: 'middle', kind: 'place' },
  { text: 'Varnholt', x: 840, y: 143, anchor: 'middle', kind: 'place' },
  { text: 'Kingswood', x: 868, y: 485, anchor: 'middle', kind: 'place' },
  { text: 'Enemy Railhead', x: 928, y: 69, anchor: 'middle', kind: 'place' },
  { text: 'Ravensburg', x: 936, y: 421, anchor: 'middle', kind: 'place' },
];

/** Rough advance widths for semibold Georgia, as a share of the font size. */
const glyphWidth = (ch: string): number => {
  if (ch === ' ') return 0.26;
  if ('ijlt.,\'’'.includes(ch)) return 0.32;
  if ('mwMW'.includes(ch)) return 0.88;
  if (ch === '—') return 1;
  return ch === ch.toUpperCase() && ch !== ch.toLowerCase() ? 0.72 : 0.54;
};

/** The box a label's lettering covers, with a little room round it. */
export function labelBox(label: MapLabel): { left: number; top: number; right: number; bottom: number } {
  const { size, spacing } = LABEL_TYPE[label.kind];
  const width = [...label.text].reduce((w, ch) => w + glyphWidth(ch) * size + spacing, 0) - spacing;
  const left = label.anchor === 'start' ? label.x : label.anchor === 'end' ? label.x - width : label.x - width / 2;
  const pad = 2;
  return { left: left - pad, top: label.y - size * 0.78 - pad, right: left + width + pad, bottom: label.y + size * 0.24 + pad };
}

const inside = (x: number, y: number, ring: readonly Point[]): boolean => {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) within = !within;
  }
  return within;
};

/** What lies at a point on the map. */
export function landAt(x: number, y: number): 'mainland' | 'island' | 'sea' {
  if (ISLANDS.some((island) => inside(x, y, island))) return 'island';
  return inside(x, y, MAINLAND) ? 'mainland' : 'sea';
}
