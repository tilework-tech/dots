/**
 * The paper sheet on the table: the campaign overworld (`overworld-svg.ts`) inked onto
 * aged drawing paper, hand-lettered with the overworld's place names, with a lettered
 * margin, a faint pencil grid, fold creases, a ring stain and a deckled edge. Painted
 * once onto a canvas that the 3D scene uses as a texture and the flat (no-WebGL) view
 * shows directly. Sheet units are `SHEET` (`menu/shots.ts`).
 */
import { OVERWORLD_HEIGHT, OVERWORLD_WIDTH } from '../../campaign/overworld';
import { LABEL_TYPE, OVERWORLD_LABELS } from '../../campaign/overworld-map';
import { SHEET } from '../../menu/shots';
import { overworldSvg } from '../overworld-svg';
import { HAND, NARRATION, TITLE } from './fonts';
import { seeded } from './rand';

const PAPER = '#f3ead6';
const PAPER_EDGE = '#dcc9a3';
const INK = '#26313b';
const PENCIL = 'rgba(108,103,92,';
/** A coffee ring on the sheet: x, y, radius (sheet units). */
const RING_STAIN: [number, number, number] = [SHEET.mapX + 330, SHEET.mapY + 470, 34];
/** The overworld's land fill (`overworld-svg.ts`, `.land`). */
const LAND = '#faf6ec';

/** The overworld drawn as an image (labels left off: the sheet letters them by hand). */
async function overworldImage(frontX: number): Promise<HTMLImageElement> {
  const svg = overworldSvg(frontX, { labels: false, standalone: true });
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } finally {
    URL.revokeObjectURL(url);
  }
  return image;
}

/** The sheet's outline with a slightly torn, deckled edge, in sheet units. */
function deckle(ctx: CanvasRenderingContext2D, rand: () => number): void {
  const { width: w, height: h } = SHEET;
  const step = 6;
  const j = (): number => (rand() - 0.5) * 2.2;
  ctx.beginPath();
  ctx.moveTo(1, 1);
  for (let x = step; x < w; x += step) ctx.lineTo(x, 1.4 + j());
  for (let y = step; y < h; y += step) ctx.lineTo(w - 1.4 + j(), y);
  for (let x = w - step; x > 0; x -= step) ctx.lineTo(x, h - 1.4 + j());
  for (let y = h - step; y > 0; y -= step) ctx.lineTo(1.4 + j(), y);
  ctx.closePath();
}

function paperGround(ctx: CanvasRenderingContext2D, rand: () => number, within?: { x: number; y: number; width: number; height: number }): void {
  const { width: w, height: h } = SHEET;
  deckle(ctx, rand);
  ctx.save();
  ctx.clip();
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, w, h);
  // Age: darker, warmer towards the edges and corners.
  const age = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.hypot(w, h) * 0.56);
  age.addColorStop(0, 'rgba(220,201,163,0)');
  age.addColorStop(1, 'rgba(196,166,118,.55)');
  ctx.fillStyle = age;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = PAPER_EDGE;
  ctx.lineWidth = 3;
  deckle(ctx, seeded(5));
  ctx.stroke();
  // Fibre: short faint strokes all over.
  for (let i = 0; i < 2600; i++) {
    const x = rand() * w;
    const y = rand() * h;
    const a = rand() * Math.PI;
    const l = 1 + rand() * 4;
    const light = rand() < 0.5;
    // A patch draws only its own fibres, but takes every number so they fall where the sheet's do.
    if (within && (x < within.x - 5 || y < within.y - 5 || x > within.x + within.width + 5 || y > within.y + within.height + 5)) continue;
    ctx.strokeStyle = light ? 'rgba(120,96,60,.07)' : 'rgba(255,255,255,.18)';
    ctx.lineWidth = 0.35;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
    ctx.stroke();
  }
  ctx.restore();
}

/** Fold creases: the sheet was folded in four; each crease is a light and a dark line. */
function creases(ctx: CanvasRenderingContext2D): void {
  const { width: w, height: h } = SHEET;
  const crease = (x0: number, y0: number, x1: number, y1: number): void => {
    for (const [offset, colour] of [[0, 'rgba(120,96,60,.16)'], [1.2, 'rgba(255,255,255,.35)']] as const) {
      ctx.strokeStyle = colour;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0 + (x0 === x1 ? offset : 0), y0 + (y0 === y1 ? offset : 0));
      ctx.lineTo(x1 + (x0 === x1 ? offset : 0), y1 + (y0 === y1 ? offset : 0));
      ctx.stroke();
    }
  };
  crease(w / 2, 4, w / 2, h - 4);
  crease(4, h / 2, w - 4, h / 2);
}

function pencilGrid(ctx: CanvasRenderingContext2D): void {
  ctx.strokeStyle = `${PENCIL}.10)`;
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  for (let x = 100; x < OVERWORLD_WIDTH; x += 100) { ctx.moveTo(SHEET.mapX + x, SHEET.mapY + 10); ctx.lineTo(SHEET.mapX + x, SHEET.mapY + OVERWORLD_HEIGHT - 10); }
  for (let y = 80; y < OVERWORLD_HEIGHT; y += 80) { ctx.moveTo(SHEET.mapX + 10, SHEET.mapY + y); ctx.lineTo(SHEET.mapX + OVERWORLD_WIDTH - 10, SHEET.mapY + y); }
  ctx.stroke();
}

function ringStain(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.save();
  for (let i = 0; i < 3; i++) {
    ctx.strokeStyle = `rgba(140,96,48,${0.10 - i * 0.025})`;
    ctx.lineWidth = 2.5 - i * 0.6;
    ctx.beginPath();
    ctx.ellipse(x + i * 0.8, y - i * 0.5, r - i * 1.5, r * 0.97 - i * 1.5, 0.2, 0.3 + i * 0.4, Math.PI * 2 - 0.2);
    ctx.stroke();
  }
  const fill = ctx.createRadialGradient(x, y, r * 0.2, x, y, r);
  fill.addColorStop(0, 'rgba(160,110,60,.02)');
  fill.addColorStop(1, 'rgba(160,110,60,.07)');
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function letter(ctx: CanvasRenderingContext2D, rand: () => number): void {
  for (const label of OVERWORLD_LABELS) {
    const type = LABEL_TYPE[label.kind];
    const x = SHEET.mapX + label.x;
    const y = SHEET.mapY + label.y;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate((rand() - 0.5) * 0.04);
    ctx.textAlign = label.anchor === 'middle' ? 'center' : label.anchor === 'end' ? 'right' : 'left';
    ctx.textBaseline = 'alphabetic';
    if (label.kind === 'place') {
      ctx.font = `700 ${type.size * 1.08}px ${HAND}`;
      ctx.fillStyle = INK;
    } else if (label.kind === 'water') {
      ctx.font = `italic ${type.size * 1.15}px ${NARRATION}`;
      ctx.fillStyle = '#4c5a62';
    } else {
      ctx.font = `${type.size * 1.25}px ${TITLE}`;
      ctx.fillStyle = '#5c574c';
      ctx.letterSpacing = `${type.spacing}px`;
    }
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(243,234,214,.85)';
    ctx.strokeText(label.text, 0, 0);
    ctx.fillText(label.text, 0, 0);
    ctx.restore();
  }
}

function margin(ctx: CanvasRenderingContext2D): void {
  const { width: w, height: h, mapY } = SHEET;
  ctx.save();
  ctx.fillStyle = INK;
  ctx.textAlign = 'center';
  ctx.font = `30px ${TITLE}`;
  ctx.letterSpacing = '6px';
  ctx.fillText('Campaign map', w / 2, mapY - 14);
  ctx.letterSpacing = '0px';
  // Scale bar, pencilled in the bottom margin.
  const x0 = SHEET.mapX + 18;
  const y0 = h - 24;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1;
  ctx.strokeRect(x0, y0, 160, 5);
  for (let i = 0; i < 4; i += 2) { ctx.fillStyle = INK; ctx.fillRect(x0 + i * 40, y0, 40, 5); }
  ctx.font = `400 11px ${HAND}`;
  ctx.textAlign = 'left';
  ctx.fillText('0', x0 - 2, y0 - 4);
  ctx.fillText('10 leagues', x0 + 140, y0 - 4);
  ctx.restore();
}

/**
 * The sheet's bare paper (grain, age, grid and creases, no map ink) over `rect` (sheet
 * units), painted into `ctx` already scaled to sheet units: the same pixels as under the
 * map, so a plan drawn on it reads as part of the sheet.
 */
export function paintBarePaper(ctx: CanvasRenderingContext2D, rect: { x: number; y: number; width: number; height: number }): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.width, rect.height);
  ctx.clip();
  paperGround(ctx, seeded(19), rect);
  // The overworld's land is multiplied into the sheet; the same tint keeps a patch the colour of the land round it.
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = 0.92;
  ctx.fillStyle = LAND;
  ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  pencilGrid(ctx);
  creases(ctx);
  ringStain(ctx, ...RING_STAIN);
  ctx.restore();
}

export interface SheetPaint {
  canvas: HTMLCanvasElement;
  /** Pixels per sheet unit. */
  scale: number;
}

/** Paint the sheet at `scale` pixels per sheet unit, with the campaign front at `frontX`. */
export async function paintSheet(frontX: number, scale: number): Promise<SheetPaint> {
  const map = await overworldImage(frontX);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(SHEET.width * scale);
  canvas.height = Math.round(SHEET.height * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  const rand = seeded(19);
  paperGround(ctx, rand);
  // The ink sits in the paper: multiply keeps the paper's grain and age under it.
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = 0.92;
  ctx.drawImage(map, SHEET.mapX, SHEET.mapY, OVERWORLD_WIDTH, OVERWORLD_HEIGHT);
  ctx.restore();
  pencilGrid(ctx);
  creases(ctx);
  ringStain(ctx, ...RING_STAIN);
  letter(ctx, rand);
  margin(ctx);
  return { canvas, scale };
}
