/**
 * The match field's browser artwork: the pencil sheets and sprites `FieldArt` draws with,
 * loaded once on request, and the cached ground layer slid under the live field. Shared by the
 * game (`main.ts`) and the dev-only trailer renderer (`design/trailer`).
 */
import type { Obstacle } from '../core/index';
import type { Camera, Canvas2D } from '../render/index';
import type { FieldArt, RenderState } from '../render/renderer';
import { renderGround } from '../render/index';
import { CameraMotion, GroundCache, GroundOverview } from '../render/ground-cache';
import { COLORS } from '../render/colors';
import { worldToScreen, worldLengthToScreen } from '../render/camera';
import { assetUrl } from './deploy';
import { createTerrainArt } from './terrain-art';
import { spriteCell } from '../render/index';

// Load once, outside the frame loop. Failed/loading artwork uses vector fallback.
/** A `public/art` file under the build's base path (a Pages build serves from a subpath). */
const artUrl = (file: string): string => assetUrl(import.meta.env.BASE_URL, `art/${file}`);
const atlas = new Image();
const groundPaper = new Image();
const courtyardPaving = new Image();
const pencilAtlas = new Image();
const railwayTrack = new Image();
const harborQuay = new Image();
const graphiteRock = new Image();
const unitCounters = new Image();
const warehouseRoof = new Image();
const cargoStack = new Image();
const freightWagon = new Image();
const treeCrowns = new Image();
const boulders = new Image();
const reedBeds = new Image();
const terrainPencil = new Image();
/**
 * Start fetching the field artwork (once). A match or a deep link starts it at boot; the
 * menu starts it when its table is up, so the art does not compete with the menu's first load.
 */
let fieldArtRequested = false;
export function loadFieldArt(): void {
  if (fieldArtRequested) return;
  fieldArtRequested = true;
  atlas.src = artUrl('field-atlas.webp');
  groundPaper.src = artUrl('ground-paper.webp');
  courtyardPaving.src = artUrl('courtyard-paving.webp');
  pencilAtlas.src = artUrl('pencil-atlas.webp');
  railwayTrack.src = artUrl('railway-track.webp');
  harborQuay.src = artUrl('harbor-quay.webp');
  graphiteRock.src = artUrl('graphite-rock.webp');
  unitCounters.src = artUrl('unit-counters.webp');
  warehouseRoof.src = artUrl('warehouse-roof.webp');
  cargoStack.src = artUrl('cargo-stack.webp');
  freightWagon.src = artUrl('freight-wagon.webp');
  treeCrowns.src = artUrl('tree-crowns.webp');
  boulders.src = artUrl('boulders.webp');
  reedBeds.src = artUrl('reed-beds.webp');
  terrainPencil.src = artUrl('terrain-pencil.webp');
}
export const fieldImages = [terrainPencil,pencilAtlas,freightWagon, cargoStack, atlas, groundPaper, courtyardPaving, railwayTrack, harborQuay, graphiteRock, unitCounters, warehouseRoof, treeCrowns, boulders, reedBeds];
/** A sheet sprite's body spans this share of its cell, so a cell is drawn this much larger than the footprint. */
const SPRITE_BODY = 0.8;

/**
 * Draw a circle obstacle as its cell of a 3 × 3 sprite sheet (transparent round the
 * sprite, so later stands overlap earlier ones), sized so the sprite's body covers the footprint
 * (`overhang` > 1 lets a canopy spread a little past it). False until the sheet has loaded.
 */
function drawSheetSprite(ctx: CanvasRenderingContext2D, sheet: HTMLImageElement, obstacle: Obstacle, cam: Camera, overhang = 1): boolean {
  if (!sheet.complete || sheet.naturalWidth === 0 || obstacle.footprint.kind !== 'circle') return false;
  const cell = sheet.naturalWidth / 3;
  const index = spriteCell(obstacle.pos);
  const p = worldToScreen(cam, obstacle.pos);
  const size = (2 * worldLengthToScreen(cam, obstacle.footprint.radius) * overhang) / SPRITE_BODY;
  ctx.drawImage(sheet, (index % 3) * cell, Math.floor(index / 3) * cell, cell, cell, p.x - size / 2, p.y - size / 2, size, size);
  return true;
}
const crops: Record<string, readonly [number, number, number, number]> = {
  warehouse: [28, 77, 255, 153], 'freight-wagon': [334, 128, 264, 77],
  'loading-platform': [650, 127, 262, 105], 'cargo-stack': [991, 61, 208, 215],
  fence: [22, 448, 275, 31], seawall: [337, 449, 268, 42],
  pier: [650, 448, 261, 60], water: [960, 367, 266, 201],
  rock: [32, 657, 249, 241], blue: [338, 646, 260, 255], red: [650, 645, 250, 251],
  paper: [38, 971, 234, 235],
};
export function createFieldArt(ctx: CanvasRenderingContext2D): FieldArt {
  const terrain = createTerrainArt(ctx, terrainPencil);
  function sprite(key: string, x: number, y: number, width: number, height: number): boolean {
    if (!atlas.complete || atlas.naturalWidth === 0) return false;
    const crop = crops[key];
    if (!crop) return false;
    const scale = atlas.naturalWidth / 1254;
    ctx!.drawImage(atlas, crop[0] * scale, crop[1] * scale, crop[2] * scale, crop[3] * scale,
      x, y, width, height);
    return true;
  }
  return {
    ground(cam, state) {
      const a = worldToScreen(cam, { x: 0, y: 0 });
      const b = worldToScreen(cam, { x: cam.worldWidth, y: cam.worldHeight });
      ctx!.save();
      ctx!.globalAlpha = 0.16;
      if (groundPaper.complete && groundPaper.naturalWidth) {
        ctx.drawImage(groundPaper, Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      } else {
        sprite('paper', Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      }
      ctx!.restore();
      if (!state.scenery?.length && railwayTrack.complete && railwayTrack.naturalWidth) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x-a.x), Math.abs(b.y-a.y));
        ctx.clip();
        ctx.globalAlpha = 0.55;
        ctx.globalCompositeOperation = 'multiply';
        // Short sidings align with actual wagon footprints; they are walkable
        // decorations beneath collision geometry, never implied blocking rails.
        for (const obstacle of state.obstacles) {
          if (obstacle.appearance !== 'freight-wagon' || obstacle.footprint.kind !== 'rect') continue;
          const fp = obstacle.footprint;
          const p = worldToScreen(cam, obstacle.pos);
          const end = worldToScreen(cam, { x: obstacle.pos.x + fp.axis.x, y: obstacle.pos.y + fp.axis.y });
          const w = worldLengthToScreen(cam, fp.halfWidth * 3.5);
          const h = worldLengthToScreen(cam, fp.halfHeight * 7);
          ctx.save(); ctx.translate(p.x, p.y);
          ctx.rotate(Math.atan2(end.y-p.y, end.x-p.x));
          ctx.drawImage(railwayTrack, -w/2, -h/2, w, h);
          ctx.restore();
        }
        ctx.restore();
      }
      const isHarbor = state.obstacles.some((o) => o.appearance === 'seawall' || o.appearance === 'pier');
      const paving = isHarbor && harborQuay.complete && harborQuay.naturalWidth ? harborQuay : courtyardPaving;
      if (!state.scenery?.length && paving.complete && paving.naturalWidth) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x-a.x), Math.abs(b.y-a.y));
        ctx.clip();
        ctx.globalAlpha = 0.48;
        ctx.globalCompositeOperation = 'multiply';
        for (const point of state.capturePoints) {
          const p = worldToScreen(cam, point.pos);
          const size = worldLengthToScreen(cam, point.radius * 3.4);
          ctx.drawImage(paving, p.x-size/2, p.y-size/2, size, size);
        }
        ctx.restore();
      }
      terrain.ground(cam, state);
    },
    scenery: terrain.scenery,
    obstacle(obstacle, cam) {
      if (terrain.obstacle(obstacle, cam)) return true;
      if (obstacle.appearance === 'reeds' && drawSheetSprite(ctx, reedBeds, obstacle, cam)) return true;
      if (obstacle.appearance === 'reeds' && obstacle.footprint.kind === 'circle') {
        // A reed bed: a pale olive wash under a fan of pencilled stems, each topped by a
        // seed head, leaning with the bed's position so neighbouring beds differ.
        const p = worldToScreen(cam, obstacle.pos);
        const r = worldLengthToScreen(cam, obstacle.footprint.radius);
        const lean = ((obstacle.pos.x * 0.29 + obstacle.pos.y * 0.53) % 1) * 0.5 - 0.25;
        const stems = Math.max(5, Math.round(obstacle.footprint.radius * 1.6));
        ctx!.save();
        ctx!.globalCompositeOperation = 'multiply';
        ctx!.fillStyle = 'rgba(128, 132, 84, 0.2)';
        ctx!.beginPath();
        ctx!.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx!.fill();
        ctx!.strokeStyle = 'rgba(70, 78, 50, 0.7)';
        ctx!.lineWidth = 1;
        ctx!.beginPath();
        for (let i = 0; i < stems; i++) {
          const x = p.x + r * (((i + 0.5) / stems) * 1.6 - 0.8);
          const base = p.y + r * (0.55 - 0.25 * ((i * 7) % 3) / 2);
          const h = r * (0.9 + 0.35 * ((i * 5) % 4) / 3);
          const top = { x: x + h * (lean + 0.08 * ((i % 3) - 1)), y: base - h };
          ctx!.moveTo(x, base);
          ctx!.lineTo(top.x, top.y);
          ctx!.moveTo(top.x + r * 0.07, top.y);
          ctx!.ellipse(top.x, top.y, r * 0.07, r * 0.16, lean, 0, Math.PI * 2);
        }
        ctx!.stroke();
        ctx!.restore();
        return true;
      }
      // Graphite line drawings share the paper with the ground; no opaque texture tiles.
      if (obstacle.footprint.kind === 'rect' && pencilAtlas.complete && pencilAtlas.naturalWidth) {
        const slots: Record<string, number> = { warehouse: 0, 'freight-wagon': 1, 'cargo-stack': 2,
          fence: 3, seawall: 3, 'loading-platform': 4, pier: 4, water: 5 };
        const slot = slots[obstacle.appearance ?? 'warehouse'] ?? 0;
        const fp = obstacle.footprint;
        const p = worldToScreen(cam, obstacle.pos);
        const end = worldToScreen(cam, { x: obstacle.pos.x+fp.axis.x, y: obstacle.pos.y+fp.axis.y });
        const w = worldLengthToScreen(cam, fp.halfWidth*2), h = worldLengthToScreen(cam, fp.halfHeight*2);
        // Measured silhouettes in the approved atlas, normalized to a 1000px sheet.
        const crops = [[64,90,254,390],[430,45,140,458],[685,160,257,285],
          [15,715,310,80],[442,548,119,410],[680,583,305,347]] as const;
        const crop = crops[slot]!;
        const sx = pencilAtlas.naturalWidth/1000, sy = pencilAtlas.naturalHeight/1000;
        const sourceTall = slot === 0 || slot === 1 || slot === 4;
        const rotate = sourceTall ? w >= h : slot === 3 && h > w;
        ctx.save(); ctx.translate(p.x,p.y); ctx.rotate(Math.atan2(end.y-p.y,end.x-p.x));
        if (rotate) ctx.rotate(Math.PI/2);
        ctx.globalCompositeOperation = 'multiply';
        if (obstacle.appearance === 'water') {
          // A pale wash with the wave sketch tiled in squares along the long side, so a
          // long thin river reads as a band instead of one stretched sketch.
          ctx.fillStyle = 'rgba(88, 100, 107, 0.14)';
          ctx.fillRect(-w/2, -h/2, w, h);
          const side = Math.min(w, h), long = Math.max(w, h), n = Math.max(1, Math.round(long/side));
          const step = long/n;
          for (let i = 0; i < n; i++) {
            const at = -long/2 + i*step;
            ctx.drawImage(pencilAtlas,crop[0]*sx,crop[1]*sy,crop[2]*sx,crop[3]*sy,
              w >= h ? at : -w/2, w >= h ? -h/2 : at, w >= h ? step : w, w >= h ? h : step);
          }
          ctx.restore();
          return true;
        }
        ctx.drawImage(pencilAtlas,crop[0]*sx,crop[1]*sy,crop[2]*sx,crop[3]*sy,
          rotate ? -h/2 : -w/2,rotate ? -w/2 : -h/2,rotate ? h : w,rotate ? w : h);
        ctx.restore();
        return true;
      }
      // Rock: a boulder from the sheet; the single graphite rock until the sheet loads.
      if (obstacle.footprint.kind === 'circle' && drawSheetSprite(ctx, boulders, obstacle, cam)) return true;
      const rockReady = graphiteRock.complete && graphiteRock.naturalWidth > 0;
      const wagonReady = freightWagon.complete && freightWagon.naturalWidth > 0 && obstacle.appearance === 'freight-wagon';
      const cargoReady = cargoStack.complete && cargoStack.naturalWidth > 0 && obstacle.appearance === 'cargo-stack';
      const roofReady = warehouseRoof.complete && warehouseRoof.naturalWidth > 0 && obstacle.appearance === 'warehouse';
      if ((!atlas.complete || !atlas.naturalWidth) && !(obstacle.footprint.kind === 'circle' ? rockReady : roofReady || cargoReady || wagonReady)) return false;
      const p = worldToScreen(cam, obstacle.pos);
      const fp = obstacle.footprint;
      ctx!.save();
      ctx!.translate(p.x, p.y);
      ctx!.beginPath();
      let drawn: boolean;
      if (fp.kind === 'circle') {
        const r = worldLengthToScreen(cam, fp.radius);
        ctx!.arc(0, 0, r, 0, Math.PI * 2);
        ctx!.clip();
        if (rockReady) {
          ctx.drawImage(graphiteRock, -r, -r, 2 * r, 2 * r);
          drawn = true;
        } else {
          drawn = sprite('rock', -r, -r, 2 * r, 2 * r);
        }
      } else {
        const end = worldToScreen(cam, { x: obstacle.pos.x + fp.axis.x, y: obstacle.pos.y + fp.axis.y });
        ctx!.rotate(Math.atan2(end.y - p.y, end.x - p.x));
        const w = worldLengthToScreen(cam, fp.halfWidth * 2);
        const h = worldLengthToScreen(cam, fp.halfHeight * 2);
        ctx!.rect(-w / 2, -h / 2, w, h);
        ctx!.clip();
        if (wagonReady) {
          // Remove the paper border so the roof fills the blocking footprint.
          ctx.drawImage(freightWagon, freightWagon.naturalWidth * 0.01, freightWagon.naturalHeight * 0.025,
            freightWagon.naturalWidth * 0.98, freightWagon.naturalHeight * 0.95, -w / 2, -h / 2, w, h);
          drawn = true;
        } else if (cargoReady) {
          ctx.drawImage(cargoStack, -w / 2, -h / 2, w, h);
          drawn = true;
        } else if (roofReady) {
          // Trim the generated paper margin so solid roof meets solid collision.
          ctx.drawImage(warehouseRoof, warehouseRoof.naturalWidth * 0.008, warehouseRoof.naturalHeight * 0.016,
            warehouseRoof.naturalWidth * 0.984, warehouseRoof.naturalHeight * 0.968, -w / 2, -h / 2, w, h);
          drawn = true;
        } else {
          drawn = sprite(obstacle.appearance ?? 'warehouse', -w / 2, -h / 2, w, h);
        }
      }
      // Exact footprint boundary stays readable even for a soft pencil silhouette.
      if (drawn) { ctx!.strokeStyle = '#625e54'; ctx!.lineWidth = 1; ctx!.stroke(); }
      ctx!.restore();
      return drawn;
    },
    dot(dot, cam) {
      if (dot.side !== 'A' && dot.side !== 'B') return false;
      const p = worldToScreen(cam, dot.pos);
      const r = worldLengthToScreen(cam, dot.radius);
      ctx!.save();
      ctx!.beginPath(); ctx!.arc(p.x, p.y, r, 0, Math.PI * 2); ctx!.clip();
      let drawn = false;
      if (unitCounters.complete && unitCounters.naturalWidth > 0) {
        // Crop each disk's graphite rim; the clip preserves the simulation radius.
        const cell = unitCounters.naturalWidth / 2;
        ctx.drawImage(unitCounters, (dot.side === 'A' ? 0 : cell) + cell * 0.08,
          unitCounters.naturalHeight * 0.07, cell * 0.84, unitCounters.naturalHeight * 0.86,
          p.x-r, p.y-r, 2*r, 2*r);
        drawn = true;
      } else {
        drawn = sprite(dot.side === 'A' ? 'blue' : 'red', p.x-r, p.y-r, 2*r, 2*r);
      }
      if (drawn) {
        ctx!.fillStyle = `rgba(0,0,0,${0.6 * (1 - Math.max(0, Math.min(1, dot.hp / dot.maxHp)))})`;
        ctx!.fill();
      }
      ctx!.restore();
      return drawn;
    },
  };

}

/**
 * The match field's static ground, kept in an offscreen layer and slid under the live
 * field each frame; `GroundCache` says when it must be painted again. While the
 * camera moves (`CameraMotion`), a layer that no longer fits is not repainted: the
 * whole-map `GroundOverview` is stretched into place until the camera settles.
 */
export function createGroundLayer(target: CanvasRenderingContext2D): (state: RenderState, cam: Camera, steady?: Camera) => void {
  const layer = document.createElement('canvas');
  const layerCtx = layer.getContext('2d');
  if (layerCtx === null) throw new Error('2d canvas context unavailable');
  const art = createFieldArt(layerCtx);
  const cache = new GroundCache();
  const overview = document.createElement('canvas');
  const overviewCtx = overview.getContext('2d');
  if (overviewCtx === null) throw new Error('2d canvas context unavailable');
  const overviewArt = createFieldArt(overviewCtx);
  const overviewCache = new GroundOverview();
  const motion = new CameraMotion();
  return (state, cam, steady) => {
    const viewport = { width: target.canvas.width, height: target.canvas.height };
    const assetsReady = fieldImages.reduce((n, image) => n + (image.complete && image.naturalWidth > 0 ? 1 : 0), 0);
    const view = { viewport, cam, obstacles: state.obstacles, scenery: state.scenery, assetsReady };
    // Only a live camera (the match passes its unshaken one) uses the overview; offline
    // renders such as the trailer pass none and always get the sharp layer.
    const moving = steady !== undefined && motion.update(steady, performance.now());
    if (moving && !cache.reusable(view)) {
      // A pinch, fling or fly-in would repaint the whole ground every frame: stretch the
      // overview instead, and paint the sharp layer once the camera holds still.
      const plan = overviewCache.plan(view);
      if (plan.repaint) {
        if (overview.width !== plan.size.width) overview.width = plan.size.width;
        if (overview.height !== plan.size.height) overview.height = plan.size.height;
        overviewCtx.setTransform(1, 0, 0, 1, 0, 0);
        renderGround(overviewCtx as Canvas2D, state, plan.cam, plan.size, overviewArt);
      }
      target.fillStyle = COLORS.background;
      target.fillRect(0, 0, viewport.width, viewport.height);
      target.drawImage(overview, 0, 0, plan.world.width, plan.world.height, plan.x, plan.y, plan.width, plan.height);
      return;
    }
    const plan = cache.plan(view);
    if (plan.repaint) {
      if (layer.width !== plan.size.width) layer.width = plan.size.width;
      if (layer.height !== plan.size.height) layer.height = plan.size.height;
      layerCtx.setTransform(1, 0, 0, 1, 0, 0);
      renderGround(layerCtx as Canvas2D, state, plan.cam, plan.size, art);
    }
    target.drawImage(layer, plan.x, plan.y);
  };
}
