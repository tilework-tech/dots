/**
 * A battle map drawn the table's way: the real map's data (`MapData`: obstacles by
 * appearance, scenery, capture points, bases, spawns, the escort track) inked in pencil
 * and wash, on a patch of the sheet's own bare paper that fades into the war map round
 * it. Used for the skirmish map the player has selected (`previews.ts`). The caller
 * places the plan: `plan` is the sheet rect the map's bounds are drawn into.
 */
import type { MapData } from '../../core/map';
import { capturePointsOf, obstaclesOf, payloadsOf, regionsOf, spawnZonesOf, unitsOf } from '../../core/map';
import type { Obstacle } from '../../core/obstacle';
import { NARRATION } from './fonts';
import { paintBarePaper } from './paper';
import { seeded } from './rand';

const INK = '#26313b';
const PENCIL = '#5f5a50';
const SIDE: Record<'A' | 'B', string> = { A: '#2f62c8', B: '#b8322a' };
/** The game's own side colours (`render/colors.ts`), for the armies drawn where they start. */
const UNIT: Record<'A' | 'B', string> = { A: '#3b82f6', B: '#ef4444' };
const SIDE_WASH: Record<'A' | 'B', string> = { A: 'rgba(59,130,246,.14)', B: 'rgba(179,52,42,.14)' };
const WATER = 'rgba(88,120,140,.26)';
const WOODS = 'rgba(96,120,80,.16)';
const HALO = 'rgba(243,234,214,.9)';

type Pt = { x: number; y: number };
type Rect = { x: number; y: number; width: number; height: number };

/** The four corners of an obstacle's footprint (rect), or null for a circle. */
function corners(o: Obstacle): Pt[] | null {
  if (o.footprint.kind !== 'rect') return null;
  const { halfWidth: hw, halfHeight: hh, axis } = o.footprint;
  const px = -axis.y;
  const py = axis.x;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => ({ x: o.pos.x + axis.x * hw * u! + px * hh * v!, y: o.pos.y + axis.y * hw * u! + py * hh * v! }));
}

function outline(ctx: CanvasRenderingContext2D, o: Obstacle): void {
  const c = corners(o);
  ctx.beginPath();
  if (c) {
    c.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();
  } else if (o.footprint.kind === 'circle') {
    ctx.arc(o.pos.x, o.pos.y, o.footprint.radius, 0, Math.PI * 2);
  }
}

/** Diagonal pencil hatching clipped to the current path. */
function hatch(ctx: CanvasRenderingContext2D, o: Obstacle, gap: number, colour: string, width: number): void {
  const r = o.footprint.kind === 'circle' ? o.footprint.radius : Math.hypot(o.footprint.halfWidth, o.footprint.halfHeight);
  ctx.save();
  outline(ctx, o);
  ctx.clip();
  ctx.strokeStyle = colour;
  ctx.lineWidth = width;
  ctx.beginPath();
  for (let d = -2 * r; d <= 2 * r; d += gap) {
    ctx.moveTo(o.pos.x + d - r, o.pos.y + r);
    ctx.lineTo(o.pos.x + d + r, o.pos.y - r);
  }
  ctx.stroke();
  ctx.restore();
}

/** The long centre line of a thin rect (a fence or wall). */
function spine(ctx: CanvasRenderingContext2D, o: Obstacle): void {
  if (o.footprint.kind !== 'rect') return;
  const { halfWidth: hw, halfHeight: hh, axis } = o.footprint;
  const long = hw >= hh;
  const len = long ? hw : hh;
  const dx = long ? axis.x : -axis.y;
  const dy = long ? axis.y : axis.x;
  ctx.beginPath();
  ctx.moveTo(o.pos.x - dx * len, o.pos.y - dy * len);
  ctx.lineTo(o.pos.x + dx * len, o.pos.y + dy * len);
  ctx.stroke();
}

function obstacle(ctx: CanvasRenderingContext2D, o: Obstacle, rand: () => number, ink: number): void {
  ctx.strokeStyle = INK;
  ctx.lineWidth = ink;
  switch (o.appearance) {
    case 'water':
      ctx.fillStyle = WATER;
      outline(ctx, o);
      ctx.fill();
      return;
    case 'woods': {
      ctx.fillStyle = WOODS;
      outline(ctx, o);
      ctx.fill();
      // A crown or two of scalloped tree tops.
      const r = o.footprint.kind === 'circle' ? o.footprint.radius : 3;
      ctx.strokeStyle = 'rgba(70,84,60,.7)';
      ctx.lineWidth = ink * 0.8;
      ctx.beginPath();
      ctx.arc(o.pos.x + (rand() - 0.5) * r * 0.3, o.pos.y + (rand() - 0.5) * r * 0.3, r * 0.55, Math.PI * 0.15, Math.PI * 1.85);
      ctx.stroke();
      return;
    }
    case 'rock':
      ctx.fillStyle = 'rgba(120,112,98,.18)';
      outline(ctx, o);
      ctx.fill();
      hatch(ctx, o, 1.6, 'rgba(80,74,64,.55)', ink * 0.6);
      return;
    case 'reeds':
      ctx.strokeStyle = 'rgba(90,110,90,.7)';
      ctx.lineWidth = ink * 0.6;
      ctx.beginPath();
      for (let i = 0; i < 3; i++) {
        const x = o.pos.x + (rand() - 0.5) * 3;
        const y = o.pos.y + (rand() - 0.5) * 3;
        ctx.moveTo(x, y);
        ctx.lineTo(x + (rand() - 0.5), y - 1.6);
      }
      ctx.stroke();
      return;
    case 'fence':
      ctx.lineWidth = ink * 0.9;
      spine(ctx, o);
      return;
    case 'stone-wall':
    case 'seawall':
      ctx.lineWidth = ink * 2.2;
      spine(ctx, o);
      return;
    case 'earthwork':
      ctx.fillStyle = 'rgba(140,120,90,.2)';
      outline(ctx, o);
      ctx.fill();
      hatch(ctx, o, 1.2, 'rgba(90,80,64,.6)', ink * 0.5);
      return;
    case 'warehouse':
      ctx.fillStyle = 'rgba(110,100,86,.16)';
      outline(ctx, o);
      ctx.fill();
      hatch(ctx, o, 2.2, 'rgba(70,64,56,.45)', ink * 0.5);
      outline(ctx, o);
      ctx.stroke();
      return;
    case 'freight-wagon': {
      outline(ctx, o);
      ctx.stroke();
      const c = corners(o);
      if (c) {
        ctx.lineWidth = ink * 0.5;
        ctx.beginPath();
        ctx.moveTo(c[0]!.x, c[0]!.y);
        ctx.lineTo(c[2]!.x, c[2]!.y);
        ctx.moveTo(c[1]!.x, c[1]!.y);
        ctx.lineTo(c[3]!.x, c[3]!.y);
        ctx.stroke();
      }
      return;
    }
    case 'cargo-stack':
      ctx.fillStyle = 'rgba(110,100,86,.22)';
      outline(ctx, o);
      ctx.fill();
      ctx.stroke();
      return;
    case 'loading-platform':
    case 'pier':
      ctx.lineWidth = ink * 0.7;
      outline(ctx, o);
      ctx.stroke();
      hatch(ctx, o, 2.6, 'rgba(95,90,80,.35)', ink * 0.4);
      return;
    case 'tower':
      ctx.fillStyle = 'rgba(60,60,60,.35)';
      outline(ctx, o);
      ctx.fill();
      ctx.stroke();
      return;
    default:
      ctx.fillStyle = 'rgba(110,100,86,.14)';
      outline(ctx, o);
      ctx.fill();
      ctx.stroke();
  }
}

function scenery(ctx: CanvasRenderingContext2D, map: MapData, ink: number): void {
  const items = map.presentation?.scenery ?? [];
  ctx.strokeStyle = PENCIL;
  for (const s of items) {
    if (s.kind === 'paving' || s.kind === 'floor' || s.kind === 'platform') {
      ctx.lineWidth = ink * 0.4;
      ctx.setLineDash(s.kind === 'platform' ? [] : [1.5, 2.5]);
      ctx.strokeRect(s.pos.x - s.width / 2, s.pos.y - s.height / 2, s.width, s.height);
      ctx.setLineDash([]);
    } else if (s.kind === 'road') {
      ctx.lineWidth = s.width;
      ctx.strokeStyle = 'rgba(200,184,150,.35)';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      s.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
      ctx.strokeStyle = PENCIL;
    } else if (s.kind === 'rail') {
      ctx.lineWidth = ink * 0.45;
      for (let i = 1; i < s.points.length; i++) {
        const a = s.points[i - 1]!;
        const b = s.points[i]!;
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (!len) continue;
        const dx = (b.x - a.x) / len;
        const dy = (b.y - a.y) / len;
        ctx.beginPath();
        for (const v of [-1.2, 1.2]) { ctx.moveTo(a.x - dy * v, a.y + dx * v); ctx.lineTo(b.x - dy * v, b.y + dx * v); }
        for (let u = 0; u <= len; u += 4.5) { ctx.moveTo(a.x + dx * u + dy * 1.9, a.y + dy * u - dx * 1.9); ctx.lineTo(a.x + dx * u - dy * 1.9, a.y + dy * u + dx * 1.9); }
        ctx.stroke();
      }
    } else if (s.kind === 'bridge' || s.kind === 'cottage') {
      ctx.lineWidth = ink * 0.7;
      ctx.save();
      ctx.translate(s.pos.x, s.pos.y);
      if (s.kind === 'bridge') ctx.rotate(s.angle ?? 0);
      ctx.strokeRect(-s.width / 2, -s.height / 2, s.width, s.height);
      ctx.restore();
    }
  }
}

/** Points, the hill, bases and spawns, the escort track and its goal, in the sides' colours. */
function objectives(ctx: CanvasRenderingContext2D, map: MapData, ink: number, hill: boolean): void {
  for (const z of spawnZonesOf(map)) {
    ctx.fillStyle = SIDE_WASH[z.side === 'B' ? 'B' : 'A'];
    ctx.beginPath();
    ctx.arc(z.pos.x, z.pos.y, z.radius, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const r of regionsOf(map)) {
    if (r.id !== 'base-A' && r.id !== 'base-B') continue;
    const side = r.id === 'base-A' ? 'A' : 'B';
    if (r.shape !== 'circle') continue;
    ctx.fillStyle = SIDE_WASH[side];
    ctx.strokeStyle = SIDE[side];
    ctx.lineWidth = ink;
    ctx.setLineDash([ink * 3, ink * 2]);
    ctx.beginPath();
    ctx.arc(r.pos.x, r.pos.y, r.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
  }
  for (const p of payloadsOf(map)) {
    ctx.strokeStyle = INK;
    ctx.lineWidth = ink * 0.7;
    for (const off of [-1.8, 1.8]) {
      ctx.beginPath();
      p.path.forEach((q, i) => (i === 0 ? ctx.moveTo(q.x, q.y + off) : ctx.lineTo(q.x, q.y + off)));
      ctx.stroke();
    }
    const end = p.path[p.path.length - 1]!;
    ctx.lineWidth = ink;
    ctx.beginPath();
    ctx.moveTo(end.x, end.y + 2);
    ctx.lineTo(end.x, end.y - 12);
    ctx.stroke();
    ctx.fillStyle = SIDE.A;
    ctx.beginPath();
    ctx.moveTo(end.x, end.y - 12);
    ctx.lineTo(end.x + 9, end.y - 9);
    ctx.lineTo(end.x, end.y - 6);
    ctx.fill();
  }
  for (const c of capturePointsOf(map)) {
    ctx.fillStyle = HALO;
    ctx.beginPath();
    ctx.arc(c.pos.x, c.pos.y, c.radius + 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = ink;
    const rings = hill ? [1, 0.7, 0.42] : [1];
    for (const k of rings) {
      ctx.beginPath();
      ctx.arc(c.pos.x, c.pos.y, c.radius * k, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (hill) {
      ctx.lineWidth = ink * 0.5;
      ctx.beginPath();
      for (let i = 0; i < 28; i++) {
        const a = (i / 28) * Math.PI * 2;
        ctx.moveTo(c.pos.x + Math.cos(a) * c.radius * 0.72, c.pos.y + Math.sin(a) * c.radius * 0.72);
        ctx.lineTo(c.pos.x + Math.cos(a) * c.radius, c.pos.y + Math.sin(a) * c.radius);
      }
      ctx.stroke();
    }
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.arc(c.pos.x, c.pos.y, ink * 1.3, 0, Math.PI * 2);
    ctx.fill();
  }
}

/**
 * Ink `map` into `ctx`, whose transform already maps world units to canvas pixels at
 * `pxPerUnit`: terrain and scenery, objectives, `units` (the map's own starting armies)
 * when asked, a pencil neat line round the bounds and the map's name.
 */
export function inkMap(ctx: CanvasRenderingContext2D, map: MapData, pxPerUnit: number, options: { hill?: boolean; units?: boolean; name?: boolean } = {}): void {
  // About 0.9 screen pixels of ink at the plan's resolution, never thinner than a fine pen.
  const ink = Math.max(0.35, 0.9 / pxPerUnit);
  const rand = seeded(map.bounds.width * 7 + map.bounds.height);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, map.bounds.width, map.bounds.height);
  ctx.clip();
  scenery(ctx, map, ink);
  const obstacles = obstaclesOf(map).filter((o) => !o.inactive);
  for (const o of obstacles) if (o.appearance === 'water' || o.appearance === 'woods') obstacle(ctx, o, rand, ink);
  for (const o of obstacles) if (o.appearance !== 'water' && o.appearance !== 'woods') obstacle(ctx, o, rand, ink);
  objectives(ctx, map, ink, options.hill ?? false);
  if (options.units) {
    for (const u of unitsOf(map)) {
      ctx.fillStyle = u.role === 'civilian' ? '#7c766a' : UNIT[u.side === 'B' ? 'B' : 'A'];
      ctx.beginPath();
      ctx.arc(u.pos.x, u.pos.y, u.role === 'civilian' ? 1.1 : 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
  // The neat line round the ground, and its name.
  ctx.strokeStyle = PENCIL;
  ctx.lineWidth = ink * 1.1;
  ctx.strokeRect(0, 0, map.bounds.width, map.bounds.height);
  const name = options.name === false ? undefined : map.presentation?.name;
  if (name) {
    const size = Math.max(7, map.bounds.height * 0.06);
    ctx.font = `italic ${size}px ${NARRATION}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    ctx.lineWidth = size * 0.3;
    ctx.strokeStyle = HALO;
    ctx.strokeText(name, size * 0.5, size * 0.4);
    ctx.fillStyle = '#4c5a62';
    ctx.fillText(name, size * 0.5, size * 0.4);
  }
}

export interface PlanOptions {
  /** Sheet rect the map's bounds are drawn into (same aspect as the map). */
  plan: Rect;
  /** Pixels per sheet unit on the canvas. */
  px: number;
  /** Bare paper round the plan, sheet units: it fades into the war map over this margin. */
  margin: number;
  /** Draw the capture point as a hill (King of the Hill). */
  hill?: boolean;
  /** Omit the name under moving troops when the map picker already shows it. */
  name?: boolean;
  /** How strongly the bare paper covers the war map under the plan (0..1). */
  cover?: number;
}

/** The canvas's sheet rect for a plan drawn with `options`. */
export function planCanvasRect(options: PlanOptions): Rect {
  const { plan, margin } = options;
  return { x: plan.x - margin, y: plan.y - margin, width: plan.width + margin * 2, height: plan.height + margin * 2 };
}

/** Paint `map` as a plan over bare paper. Returns the canvas; it covers `planCanvasRect(options)`. */
export function paintPlan(map: MapData, options: PlanOptions, into?: HTMLCanvasElement): HTMLCanvasElement {
  const { plan, px, margin } = options;
  const rect = planCanvasRect(options);
  const canvas = into ?? document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(rect.width * px));
  canvas.height = Math.max(1, Math.round(rect.height * px));
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(px, 0, 0, px, -rect.x * px, -rect.y * px);
  // The sheet's own paper, faded in from the edges, so the war map round the plan runs into it.
  paintBarePaper(ctx, rect);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'destination-in';
  const feather = margin * px;
  const cover = options.cover ?? 0.86;
  const h = ctx.createLinearGradient(0, 0, canvas.width, 0);
  const v = ctx.createLinearGradient(0, 0, 0, canvas.height);
  for (const [g, size] of [[h, canvas.width], [v, canvas.height]] as const) {
    const k = Math.min(0.49, feather / size);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(k, `rgba(0,0,0,${Math.sqrt(cover)})`);
    g.addColorStop(1 - k, `rgba(0,0,0,${Math.sqrt(cover)})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
  }
  ctx.fillStyle = h;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalCompositeOperation = 'source-over';

  // World units onto the plan.
  const k = plan.width / map.bounds.width;
  ctx.setTransform(px * k, 0, 0, px * k, (plan.x - rect.x) * px, (plan.y - rect.y) * px);
  inkMap(ctx, map, px * k, { hill: options.hill ?? false, name: options.name ?? true });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return canvas;
}

