/**
 * The campaign's dressing on the table's paper, painted straight onto a canvas: each act's
 * watercolour wash (from `campaign/overworld-style.ts` `actWashes`) and the campaign route as
 * dashed ink, with heads into won missions and the mission to play (`campaignRoute`). The
 * washes are soft blots blurred on a quarter-size canvas and scaled up, which is cheap; an SVG
 * Gaussian blur at full size cost about 300 ms on the main thread at 4x CPU when the campaign
 * map arrived.
 */
import { OVERWORLD_HEIGHT as H, OVERWORLD_WIDTH as W } from '../../campaign/overworld';
import type { CampaignProgress } from '../../campaign/overworld';
import { actWashes, campaignRoute } from '../../campaign/overworld-style';
import type { LegState } from '../../campaign/overworld-style';

/** Pigment blur in map units (the old SVG wash's standard deviation was 18). */
const WASH_BLUR = 18;
/** Wash canvas pixels per map unit: washes are soft, so a quarter of the route's resolution is plenty. */
const WASH_SCALE = 0.5;

const ROUTE: Record<LegState, { colour: string; width: number; dash: [number, number]; alpha: number }> = {
  walked: { colour: '#26313b', width: 2, dash: [7, 5], alpha: 0.8 },
  next: { colour: '#8e2a22', width: 2.2, dash: [7, 5], alpha: 0.9 },
  ahead: { colour: '#6c675c', width: 1.1, dash: [2, 5], alpha: 0.45 },
};

/** The dressing for `progress`, `scale` pixels per map unit, covering the map (W x H map units). */
export function paintCampaignDressing(progress: CampaignProgress, scale: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * scale);
  canvas.height = Math.round(H * scale);
  const ctx = canvas.getContext('2d')!;

  const wash = document.createElement('canvas');
  wash.width = Math.round(W * WASH_SCALE);
  wash.height = Math.round(H * WASH_SCALE);
  const wctx = wash.getContext('2d')!;
  for (const act of actWashes(progress)) {
    // Each act's blots are one shape (as one SVG group), blurred, then laid at the act's opacity.
    wctx.clearRect(0, 0, wash.width, wash.height);
    wctx.filter = `blur(${WASH_BLUR * WASH_SCALE}px)`;
    wctx.fillStyle = act.colour;
    wctx.beginPath();
    for (const b of act.blots) {
      wctx.moveTo((b.x + b.r) * WASH_SCALE, b.y * WASH_SCALE);
      wctx.arc(b.x * WASH_SCALE, b.y * WASH_SCALE, b.r * WASH_SCALE, 0, Math.PI * 2);
    }
    wctx.fill();
    wctx.filter = 'none';
    ctx.globalAlpha = act.opacity;
    ctx.drawImage(wash, 0, 0, canvas.width, canvas.height);
  }

  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const leg of campaignRoute(progress)) {
    const style = ROUTE[leg.state];
    ctx.globalAlpha = style.alpha;
    ctx.strokeStyle = style.colour;
    ctx.lineWidth = style.width;
    ctx.setLineDash(style.dash);
    ctx.beginPath();
    leg.points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.stroke();
    const n = leg.points.length;
    if (leg.state === 'ahead' || n < 2) continue;
    const [x1, y1] = leg.points[n - 2]!;
    const [x2, y2] = leg.points[n - 1]!;
    const a = Math.atan2(y2 - y1, x2 - x1);
    ctx.globalAlpha = leg.state === 'walked' ? 0.8 : 1;
    ctx.lineWidth = 2;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(x2 - Math.cos(a + 0.45) * 8, y2 - Math.sin(a + 0.45) * 8);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x2 - Math.cos(a - 0.45) * 8, y2 - Math.sin(a - 0.45) * 8);
    ctx.stroke();
  }
  return canvas;
}
