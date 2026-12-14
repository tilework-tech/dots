/**
 * The campaign overworld drawn as a pencilled atlas sheet: a framed map with a
 * water-lined coast and Lindholm's island, hills lit from the north-west, woods,
 * marsh, rivers, roads and the railway, the front line with enemy ground hatched
 * beyond it, and every name lettered where `overworld-map.ts` sets it. Returns SVG
 * markup; the mission buttons are laid over it by `campaign-dom.ts`.
 */

import { OVERWORLD_HEIGHT as H, OVERWORLD_WIDTH as W } from '../campaign/overworld';
import {
  ISLANDS,
  LABEL_TYPE,
  LAKES,
  MAINLAND,
  MARSHES,
  OVERWORLD_LABELS,
  RAILWAY,
  RANGES,
  RIDGES,
  RIVERS,
  ROADS,
  WOODS,
} from '../campaign/overworld-map';
import type { Point } from '../campaign/overworld-map';

const r1 = (n: number): number => Math.round(n * 10) / 10;

/** A seeded generator so the sheet draws the same way every time. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A smooth curve through the points (Catmull-Rom as cubic Béziers). */
function smooth(points: readonly Point[], closed = false): string {
  const n = points.length;
  const at = (i: number): Point => (closed ? points[(i + n) % n]! : points[Math.max(0, Math.min(n - 1, i))]!);
  let d = `M${r1(points[0]![0])},${r1(points[0]![1])}`;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const c1: Point = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: Point = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${r1(c1[0])},${r1(c1[1])} ${r1(c2[0])},${r1(c2[1])} ${r1(p2[0])},${r1(p2[1])}`;
  }
  return closed ? `${d} Z` : d;
}

/** Points every `step` units along a polyline. */
function along(line: readonly Point[], step: number): Point[] {
  const out: Point[] = [];
  let carry = 0;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1]!;
    const [bx, by] = line[i]!;
    const len = Math.hypot(bx - ax, by - ay);
    if (len === 0) continue;
    for (let d = carry; d <= len; d += step) out.push([ax + ((bx - ax) * d) / len, ay + ((by - ay) * d) / len]);
    carry = carry > len ? carry - len : step - ((len - carry) % step);
  }
  return out;
}

const land = (): string => [smooth(MAINLAND, true), ...ISLANDS.map((island) => smooth(island, true))].join(' ');

/** Water-lining: rings off the coast, thinning out to sea, then the land laid over them. */
function coast(): string {
  const d = land();
  const rings = [30, 19, 10].map((w, i) =>
    `<path d="${d}" class="waterline" stroke-width="${w + 1.1}" style="opacity:${0.22 + i * 0.16}"/>` +
    `<path d="${d}" class="sea-cover" stroke-width="${w - 1.1}"/>`).join('');
  return `<rect class="sea" width="${W}" height="${H}"/>${rings}<path d="${d}" class="land"/>`;
}

const centre = (ring: readonly Point[]): Point =>
  [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];

function lakes(): string {
  return LAKES.map((lake) => {
    const [cx, cy] = centre(lake);
    const inner = lake.map(([x, y]): Point => [cx + (x - cx) * 0.8, cy + (y - cy) * 0.8]);
    return `<path d="${smooth(lake, true)}" class="lake"/><path d="${smooth(inner, true)}" class="lake-ring"/>`;
  }).join('');
}

/** A peak lit from the north-west: an outline with its south-east flank hatched. */
function peak(x: number, y: number, h: number, w: number, rand: () => number): string {
  const apex: Point = [x + (rand() - 0.5) * w * 0.3, y - h];
  const shoulder: Point = [x - w * 0.45, y - h * (0.35 + rand() * 0.2)];
  const outline = `M${r1(x - w)},${r1(y)} L${r1(shoulder[0])},${r1(shoulder[1])} L${r1(apex[0])},${r1(apex[1])} L${r1(x + w)},${r1(y)}`;
  let hatch = '';
  const strokes = Math.max(3, Math.round(h / 4));
  for (let i = 1; i <= strokes; i++) {
    const t = i / (strokes + 1);
    const sx = apex[0] + (x + w - apex[0]) * t;
    const sy = apex[1] + (y - apex[1]) * t;
    const len = h * (0.75 - t * 0.55);
    hatch += `M${r1(sx)},${r1(sy)} l${r1(-len * 0.32)},${r1(len)}`;
  }
  return `<path d="${outline}" class="peak"/><path d="${hatch}" class="peak-shade"/>`;
}

function ranges(): string {
  const rand = seeded(11);
  const peaks: { x: number; y: number; h: number; w: number }[] = [];
  for (const range of RANGES) {
    for (const [x, y] of along(range.spine, range.height * 0.85)) {
      const h = range.height * (0.7 + rand() * 0.5);
      peaks.push({ x: x + (rand() - 0.5) * 6, y: y + h * 0.5 + (rand() - 0.5) * 8, h, w: h * (0.75 + rand() * 0.3) });
    }
  }
  peaks.sort((a, b) => a.y - b.y);
  return peaks.map((p) => peak(p.x, p.y, p.h, p.w, rand)).join('');
}

/** A crest line with hachures falling away on both sides, longer to the south. */
function ridges(): string {
  return RIDGES.map((crest) => {
    let ticks = '';
    for (const [x, y] of along(crest, 6)) ticks += `M${r1(x)},${r1(y + 2)} l-1,9 M${r1(x + 3)},${r1(y - 2)} l1,-5`;
    return `<path d="${smooth(crest)}" class="crest"/><path d="${ticks}" class="hachure"/>`;
  }).join('');
}

function woods(): string {
  const rand = seeded(23);
  const trees: Point[] = [];
  for (const wood of WOODS) {
    const count = Math.round((wood.r * wood.r) / 26);
    for (let i = 0; i < count; i++) {
      const a = rand() * Math.PI * 2;
      const d = Math.sqrt(rand()) * wood.r;
      trees.push([wood.x + Math.cos(a) * d, wood.y + Math.sin(a) * d * 0.7]);
    }
  }
  trees.sort((a, b) => a[1] - b[1]);
  return trees.map(([x, y]) => {
    const r = 3.6 + rand() * 1.6;
    return `<path d="M${r1(x - r)},${r1(y)} a${r1(r)},${r1(r)} 0 1 1 ${r1(2 * r)},0 a${r1(r)},${r1(r * 0.8)} 0 0 1 ${r1(-2 * r)},0 Z" class="tree"/>` +
      `<path d="M${r1(x)},${r1(y + r * 0.4)} v${r1(r * 0.7)}" class="trunk"/>`;
  }).join('');
}

function marshes(): string {
  const rand = seeded(37);
  let d = '';
  for (const marsh of MARSHES) {
    const count = Math.round(marsh.r / 3);
    for (let i = 0; i < count; i++) {
      const a = rand() * Math.PI * 2;
      const dist = Math.sqrt(rand()) * marsh.r;
      const x = marsh.x + Math.cos(a) * dist;
      const y = marsh.y + Math.sin(a) * dist * 0.6;
      d += `M${r1(x - 4)},${r1(y)} h8 M${r1(x)},${r1(y)} v-5 M${r1(x - 2)},${r1(y)} l-2,-4 M${r1(x + 2)},${r1(y)} l2,-4 `;
    }
  }
  return `<path d="${d}" class="marsh"/>`;
}

function waterways(): string {
  return RIVERS.map((river) => `<path d="${smooth(river)}" class="river"/>`).join('');
}

function tracks(): string {
  const roads = ROADS.map((road) => `<path d="${smooth(road)}" class="road"/>`).join('');
  const rail = smooth(RAILWAY);
  return `${roads}<path d="${rail}" class="rail-ties"/><path d="${rail}" class="rail"/>`;
}

/** The front as a hand-drawn line at `x` with teeth facing the enemy. */
function front(x: number): string {
  const wobble = [0, -9, 6, -4, 11, -7, 3, 9, -6, 5, -10, 4, 0, 7, -3];
  const points: Point[] = wobble.map((dx, i) => [x + dx, (i * H) / (wobble.length - 1)]);
  const line = points.map(([px, py]) => `${r1(px)},${r1(py)}`).join(' ');
  let teeth = '';
  for (const [tx, ty] of along(points, 22)) teeth += `M${r1(tx)},${r1(ty - 4)} l6,4 l-6,4 `;
  return `<polygon class="enemy-ground" points="${line} ${W},${H} ${W},0"/>` +
    `<polyline class="front" points="${line}"/><path d="${teeth}" class="front-teeth"/>`;
}

/** The neat-line frame with graticule ticks between its two rules. */
function frame(): string {
  let ticks = '';
  for (let x = 50; x < W; x += 50) {
    const len = x % 100 === 0 ? 6 : 3;
    ticks += `M${x},4 v${len} M${x},${H - 4} v${-len} `;
  }
  for (let y = 40; y < H; y += 40) {
    const len = y % 80 === 0 ? 6 : 3;
    ticks += `M4,${y} h${len} M${W - 4},${y} h${-len} `;
  }
  return `<rect class="neatline-outer" x="2" y="2" width="${W - 4}" height="${H - 4}"/>` +
    `<rect class="neatline-inner" x="10" y="10" width="${W - 20}" height="${H - 20}"/><path d="${ticks}" class="graticule"/>`;
}

function compass(x: number, y: number): string {
  return `<g class="compass" transform="translate(${x},${y})">` +
    '<circle r="17" class="compass-ring"/><circle r="13" class="compass-ring"/>' +
    '<path d="M0,-24 L4,0 L0,24 L-4,0 Z M-24,0 L0,3 L24,0 L0,-3 Z" class="compass-star"/>' +
    '<path d="M0,-24 L4,0 L-4,0 Z" class="compass-north"/>' +
    '<text y="-29" text-anchor="middle">N</text></g>';
}

const escapeText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');

function labels(): string {
  return OVERWORLD_LABELS.map((label) => {
    const type = LABEL_TYPE[label.kind];
    const spacing = type.spacing ? ` letter-spacing="${type.spacing}"` : '';
    return `<text x="${label.x}" y="${label.y}" text-anchor="${label.anchor}" font-size="${type.size}"${spacing} class="label ${label.kind}">${escapeText(label.text)}</text>`;
  }).join('');
}

/** The sheet's ink, wash and lettering, scoped to the sheet so it can be inlined in the page or rendered on its own. */
const SHEET_RULES: readonly (readonly [string, string])[] = [
  ['.sea, .sea-cover', 'fill: #e8e7dd; stroke: #e8e7dd'],
  ['.sea-cover', 'fill: none'],
  ['.waterline', 'fill: none; stroke: #8e9a9f'],
  ['.land', 'fill: #faf6ec; stroke: #46525a; stroke-width: 1.3; stroke-linejoin: round'],
  ['.lake', 'fill: #e8e7dd; stroke: #46525a; stroke-width: 1'],
  ['.lake-ring', 'fill: none; stroke: #7d8a90; stroke-width: .7; opacity: .6'],
  ['.river', 'fill: none; stroke: #6f7d84; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round'],
  ['.road', 'fill: none; stroke: #8b8578; stroke-width: .9; stroke-dasharray: 5 4'],
  ['.rail', 'fill: none; stroke: #3a454d; stroke-width: 1.3'],
  ['.rail-ties', 'fill: none; stroke: #3a454d; stroke-width: 5; stroke-dasharray: .9 5'],
  ['.peak', 'fill: #faf6ec; stroke: #46525a; stroke-width: 1.1; stroke-linejoin: round'],
  ['.peak-shade, .hachure', 'fill: none; stroke: #6c675c; stroke-width: .7; stroke-linecap: round'],
  ['.crest', 'fill: none; stroke: #46525a; stroke-width: 1.2; stroke-linecap: round'],
  ['.tree', 'fill: #faf6ec; stroke: #5d6650; stroke-width: .8'],
  ['.trunk', 'fill: none; stroke: #5d6650; stroke-width: .7'],
  ['.marsh', 'fill: none; stroke: #6f7d84; stroke-width: .7; stroke-linecap: round'],
  ['.enemy-ground', 'fill: url(#enemy-hatch)'],
  ['.enemy-hatch', 'stroke: #b3342a; stroke-width: .8; opacity: .22'],
  ['.front', 'fill: none; stroke: #b3342a; stroke-width: 2.2; stroke-linejoin: round; stroke-linecap: round'],
  ['.front-teeth', 'fill: #b3342a; stroke: none'],
  ['.neatline-outer', 'fill: none; stroke: #26313b; stroke-width: 1.8'],
  ['.neatline-inner, .graticule', 'fill: none; stroke: #26313b; stroke-width: .7'],
  ['.compass-ring', 'fill: none; stroke: #46525a; stroke-width: .7'],
  ['.compass-star', 'fill: #faf6ec; stroke: #26313b; stroke-width: .8; stroke-linejoin: round'],
  ['.compass-north', 'fill: #26313b'],
  ['.compass text', "font: 600 11px Georgia, 'Times New Roman', serif; fill: #26313b"],
  ['.label', "font-family: Georgia, 'Times New Roman', serif; paint-order: stroke; stroke: #faf6ec; stroke-width: 3.5; stroke-linejoin: round"],
  ['.label.place', 'font-weight: 600; fill: #26313b'],
  ['.label.water', 'font-style: italic; fill: #58646b; stroke: #e8e7dd'],
  ['.label.region', 'fill: #6c675c'],
];

const sheetStyle = (): string =>
  SHEET_RULES.map(([selectors, rule]) =>
    `${selectors.split(',').map((one) => `.overworld-sheet ${one.trim()}`).join(', ')} { ${rule} }`).join('\n');

export interface SheetOptions {
  /** Letter the place names (default true); the table map letters them itself. */
  labels?: boolean;
  /** A self-contained document (namespace and pixel size) for drawing as an image. */
  standalone?: boolean;
}

/** The whole sheet, with the front line standing at `frontX`. */
export function overworldSvg(frontX: number, options: SheetOptions = {}): string {
  const { labels: lettered = true, standalone = false } = options;
  const root = standalone
    ? `xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"`
    : 'aria-hidden="true" focusable="false"';
  return `
    <svg ${root} class="overworld-sheet" viewBox="0 0 ${W} ${H}">
      <defs>
        <style>${sheetStyle()}</style>
        <pattern id="enemy-hatch" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(40)">
          <line x1="0" y1="0" x2="0" y2="9" class="enemy-hatch"/>
        </pattern>
      </defs>
      ${coast()}
      <g class="terrain">${lakes()}${waterways()}${marshes()}${tracks()}${ridges()}${woods()}${ranges()}</g>
      ${front(frontX)}
      ${compass(64, 74)}
      ${lettered ? `<g class="labels">${labels()}</g>` : ''}
      ${frame()}
    </svg>`;
}

