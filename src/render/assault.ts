import type { Simulation } from '../core/simulation';
import type { Camera, Viewport } from './camera';
import { worldToScreen } from './camera';
import { teamColor } from './colors';
import { hash01, sketchRing, sketchStroke } from './pencil';
import { drawVehicle, type Canvas2D } from './renderer';

const ink = '#49392b';
const paper = '#fff6de';
const dropTicks = 48;

/** Overlay coordinates are CSS pixels. The timer stays in view when the fence is offscreen. */
export function renderBarrier(ctx: Canvas2D, barrier: NonNullable<Simulation['setupBarrier']>,
  cam: Camera, viewport: Viewport, reducedMotion: boolean): void {
  if (barrier.sinceDrop >= dropTicks) return;
  const x = worldToScreen(cam, { x: barrier.x, y: 0 }).x;
  const drop = barrier.sinceDrop / dropTicks;
  const scale = Math.min(1.6, Math.max(.78, cam.scale / 5));
  const spacing = 14 * scale;
  const stroke = { ink, width: 1.4, seed: 133, overshoot: .8, wobble: .45, alpha: 1 - drop };
  if (x >= -20 && x <= viewport.width + 20) {
    const start = Math.max(0, Math.floor(-cam.offsetY / spacing));
    const end = Math.min(cam.worldHeight * cam.scale / spacing, (viewport.height - cam.offsetY) / spacing + 1);
    for (let i = start; i < end; i++) {
      const seed = i * 79;
      const fall = Math.min(1, Math.max(0, drop * 1.5 - hash01(seed, 5) * .5));
      const alpha = 1 - fall * fall;
      if (!alpha) continue;
      const y = cam.offsetY + i * spacing;
      const shift = reducedMotion ? 0 : fall * fall * 13 * scale;
      const plank = { ...stroke, seed, alpha };
      for (const dx of [-3, 3]) {
        const rail = x + dx * scale;
        sketchStroke(ctx, [{ x: rail + shift, y }, { x: rail + shift, y: y + spacing }],
          { ...plank, width: 2 * scale, seed: seed + dx });
      }
      const foot = { x: x + 7 * scale, y };
      const tip = { x: x - (8 + hash01(seed, 8) * 4) * scale + shift, y: y + shift + (hash01(seed, 4) - .5) * 4 };
      sketchStroke(ctx, [foot, tip], { ...plank, width: 6 * scale });
      sketchStroke(ctx, [foot, tip], { ...plank, ink: '#d2ad75', width: 3.5 * scale, searching: false });
      sketchStroke(ctx, [foot, tip], { ...plank, width: .7, seed: seed + 1 });
    }
  }

  const cx = Math.max(27, Math.min(viewport.width - 27, x));
  const cy = viewport.height * .64;
  const r = 18;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, 2 * Math.PI);
  ctx.fillStyle = 'rgba(255,246,222,' + stroke.alpha + ')';
  ctx.fill();
  sketchRing(ctx, cx, cy, r, stroke);
  sketchRing(ctx, cx, cy, r - 3, { ...stroke, ink: '#ac5724', width: 3.6, progress: barrier.remaining / barrier.total });
  // A miniature fence inside the dial repeats the falling stakes at a distant deployment.
  const tilt = reducedMotion ? 0 : drop * 12;
  for (const dx of [-6, 0, 6]) {
    sketchStroke(ctx, [{ x: cx + dx, y: cy + 7 }, { x: cx + dx + tilt, y: cy - 7 + tilt }], { ...stroke, width: 2.5, seed: dx });
  }
  for (const dy of [-3, 3]) sketchStroke(ctx, [{ x: cx - 9, y: cy + dy }, { x: cx + 9, y: cy + dy }], stroke);
}

/** The old board may already be gone. Draw a short, public delivery flourish on paper. */
export function renderDelivery(ctx: Canvas2D, side: string, viewport: Viewport, age: number, reducedMotion: boolean): void {
  const x = viewport.width / 2;
  const y = viewport.height * .4;
  const progress = reducedMotion ? 1 : 1 - (1 - Math.min(1, age / 850)) ** 2;
  const stroke = { ink, alpha: .85, width: 1.6, seed: 201 };
  const start = { x: x - 60, y }, finish = { x: x + 60, y };
  sketchStroke(ctx, [start, finish], { ...stroke, ink: paper, width: 32 });
  sketchStroke(ctx, [start, finish], { ...stroke, dash: [4, 4] });
  sketchRing(ctx, finish.x, y, 12, { ...stroke, ink: teamColor(side), width: 2.5 });
  drawVehicle(ctx, start.x + progress * 120, y, 9, 5, teamColor(side), 1);
}
