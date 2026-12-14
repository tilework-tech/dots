/**
 * A mission's chart: a loose sheet of paper lying on the table beside the war map, with
 * the mission's own map inked on it (`plan-ink.ts`, armies where they start) under its
 * title. Starting a mission flies the camera off the war map, over the wood, onto this
 * chart, and lands on it at the framing of the game's first frame (`reveal.ts`).
 * Layout is pure, in `menu/landing.ts` (`missionChart`).
 */
import type { MapData } from '../../core/map';
import { missionChart } from '../../menu/landing';
import { NARRATION, TITLE } from './fonts';
import { inkMap } from './plan-ink';
import { seeded } from './rand';

const PAPER = '#f3ead6';
const INK = '#26313b';
/** Room round the paper for its shadow on the wood, sheet units. */
const SHADOW = 22;

export interface Chart {
  canvas: HTMLCanvasElement;
  /** The canvas's sheet rect (paper plus shadow). */
  rect: { x: number; y: number; width: number; height: number };
  /** Where the map is drawn, sheet units. */
  plan: { x: number; y: number; width: number; height: number };
}

/** A sheet of paper with a deckled edge and a soft shadow, `w` × `h` sheet units, at the canvas origin + `pad`. */
function loosePaper(ctx: CanvasRenderingContext2D, w: number, h: number, pad: number, rand: () => number): void {
  const edge = (): void => {
    const j = (): number => (rand() - 0.5) * 1.6;
    ctx.beginPath();
    ctx.moveTo(pad, pad);
    for (let x = 6; x < w; x += 6) ctx.lineTo(pad + x, pad + 0.8 + j());
    for (let y = 6; y < h; y += 6) ctx.lineTo(pad + w - 0.8 + j(), pad + y);
    for (let x = w - 6; x > 0; x -= 6) ctx.lineTo(pad + x, pad + h - 0.8 + j());
    for (let y = h - 6; y > 0; y -= 6) ctx.lineTo(pad + 0.8 + j(), pad + y);
    ctx.closePath();
  };
  ctx.save();
  ctx.shadowColor = 'rgba(20,10,4,.55)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetX = 6;
  ctx.shadowOffsetY = 7;
  edge();
  ctx.fillStyle = PAPER;
  ctx.fill();
  ctx.restore();
  ctx.save();
  edge();
  ctx.clip();
  const age = ctx.createRadialGradient(pad + w / 2, pad + h / 2, Math.min(w, h) * 0.3, pad + w / 2, pad + h / 2, Math.hypot(w, h) * 0.58);
  age.addColorStop(0, 'rgba(220,201,163,0)');
  age.addColorStop(1, 'rgba(196,166,118,.5)');
  ctx.fillStyle = age;
  ctx.fillRect(pad, pad, w, h);
  const fibres = Math.round((w * h) / 280);
  ctx.lineWidth = 0.35;
  for (let i = 0; i < fibres; i++) {
    const x = pad + rand() * w;
    const y = pad + rand() * h;
    const a = rand() * Math.PI;
    const l = 1 + rand() * 4;
    ctx.strokeStyle = rand() < 0.5 ? 'rgba(120,96,60,.07)' : 'rgba(255,255,255,.18)';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
    ctx.stroke();
  }
  ctx.restore();
}

/** Paint `map`'s chart at `px` pixels per sheet unit, titled `title` with `caption` beneath. */
export function paintChart(map: MapData, title: string, caption: string, px: number): Chart {
  const layout = missionChart(map.bounds);
  const rect = { x: layout.paper.x - SHADOW, y: layout.paper.y - SHADOW, width: layout.paper.width + SHADOW * 2, height: layout.paper.height + SHADOW * 2 };
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(rect.width * px);
  canvas.height = Math.round(rect.height * px);
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(px, 0, 0, px, 0, 0);
  loosePaper(ctx, layout.paper.width, layout.paper.height, SHADOW, seeded(title.length * 13 + 7));
  ctx.fillStyle = INK;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const tx = layout.title.x - rect.x;
  const ty = layout.title.y - rect.y;
  ctx.font = `26px ${TITLE}`;
  ctx.letterSpacing = '2px';
  ctx.fillText(title, tx, ty);
  ctx.letterSpacing = '0px';
  ctx.font = `italic 13px ${NARRATION}`;
  ctx.fillStyle = '#4c5a62';
  ctx.textAlign = 'right';
  ctx.fillText(caption, layout.paper.x - rect.x + layout.paper.width - 34, ty);
  const k = layout.plan.width / map.bounds.width;
  ctx.setTransform(px * k, 0, 0, px * k, (layout.plan.x - rect.x) * px, (layout.plan.y - rect.y) * px);
  inkMap(ctx, map, px * k, { units: true, name: false });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return { canvas, rect, plan: layout.plan };
}
