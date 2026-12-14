/** Browser terrain illustration; simulation footprints remain the geographic boundary. */
import type { Obstacle } from '../core/obstacle';
import type { MapScenery } from '../core/map';
import type { Camera } from '../render/camera';
import { worldLengthToScreen, worldToScreen } from '../render/camera';
import type { RenderState } from '../render/renderer';
import { bridgeWater } from '../render/bridge-water';
import { mountainLines } from '../render/contours';
import { spriteCell } from '../render/sprites';

const TWO_PI = Math.PI * 2;
type Structure = Extract<MapScenery, { kind: 'bridge' | 'cottage' }>;

/** A consistently wound union of the actual active terrain footprints. */
function footprintPath(obstacles: readonly Obstacle[]): Path2D {
  const path = new Path2D();
  for (const o of obstacles) {
    if (o.inactive) continue;
    const fp = o.footprint;
    if (fp.kind === 'circle') {
      path.moveTo(o.pos.x + fp.radius, o.pos.y);
      path.arc(o.pos.x, o.pos.y, fp.radius, 0, TWO_PI);
      path.closePath();
    } else {
      const ax = fp.axis, points = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;
      points.forEach(([u, v], i) => {
        const x = o.pos.x + ax.x * u * fp.halfWidth - ax.y * v * fp.halfHeight;
        const y = o.pos.y + ax.y * u * fp.halfWidth + ax.x * v * fp.halfHeight;
        if (i === 0) path.moveTo(x, y); else path.lineTo(x, y);
      });
      path.closePath();
    }
  }
  return path;
}

function polylinePath(lines: readonly { x: number; y: number }[][]): Path2D {
  const path = new Path2D();
  for (const line of lines) line.forEach((p, i) => { if (i === 0) path.moveTo(p.x, p.y); else path.lineTo(p.x, p.y); });
  return path;
}

/**
 * Static world paths can be replayed through each new camera without rebuilding the pencil marks.
 * The mountains are kept from `previous` while the same rock stands, since a gate or a bridge
 * changing doesn't move them and they are the costly part.
 */
function terrainGeometry(obstacles: readonly Obstacle[], scenery: readonly MapScenery[], width: number, height: number,
  previous?: { shelves: readonly Obstacle[]; ridge: Path2D; contours: Path2D; width: number; height: number }) {
  const rocks = obstacles.filter(o => !o.inactive && (o.appearance === 'rock' || o.appearance === undefined));
  const shelves = rocks.filter(o => o.footprint.kind !== 'circle' || o.footprint.radius >= 4);
  const ripples = new Path2D(), plateauHatch = new Path2D(), faceHatch = new Path2D();
  for (let y = 0.7; y < height; y += 1.6) for (let x = -3; x < width; x += 12) {
    const offset = Math.sin(x * 0.7 + y * 1.3) * 0.35;
    const length = 6 + Math.sin(x + y) * 2;
    ripples.moveTo(x, y + offset);
    ripples.quadraticCurveTo(x + length / 2, y + offset + 0.25, x + length, y + offset);
  }
  for (let y = 1; y < height; y += 2.4) for (let x = 0; x < width; x += 4.1) {
    const offset = Math.sin(x * 1.7 + y * 0.6);
    plateauHatch.moveTo(x, y + offset); plateauHatch.lineTo(x + 1.1, y + offset - 0.4);
  }
  for (let x = 0; x < width; x += 0.55 + (Math.sin(x * 7) + 1) * 0.15) {
    faceHatch.moveTo(x, 0); faceHatch.lineTo(x - 1.4 - Math.sin(x * 3), height);
  }
  // Ridges and massifs are drawn as mountains: a softened edge and contour rings inside it.
  let ridge: Path2D, contours: Path2D;
  if (previous && previous.width === width && previous.height === height
    && previous.shelves.length === shelves.length && shelves.every((o, i) => previous.shelves[i] === o)) {
    ({ ridge, contours } = previous);
  } else {
    const { outline, rings } = mountainLines(shelves, { width, height });
    ridge = polylinePath(outline); contours = polylinePath(rings);
  }
  const water = footprintPath(obstacles.filter(o => o.appearance === 'water'));
  // The river runs on under each bridge, so a blown span leaves it flowing through.
  for (const s of scenery) {
    const under = s.kind === 'bridge' ? bridgeWater(s, obstacles) : undefined;
    if (!under) continue;
    under.forEach((p, i) => { if (i === 0) water.moveTo(p.x, p.y); else water.lineTo(p.x, p.y); });
    water.closePath();
  }
  return { rocks, shelves, ripples, plateauHatch, faceHatch, contours, water, ridge, width, height };
}

/**
 * Paints terrain straight into `ctx` through each call's camera. It keeps only the
 * world geometry between calls (rebuilt when the obstacles switched on or the
 * scenery change); keeping painted pixels is the ground layer's job (`GroundCache`).
 */
export function createTerrainArt(ctx: CanvasRenderingContext2D, atlas: HTMLImageElement) {
  let face: HTMLCanvasElement | undefined;
  let geometry: ReturnType<typeof terrainGeometry> | undefined;
  let previousObstacles: readonly Obstacle[] | undefined;
  let previousScenery: readonly MapScenery[] | undefined;
  let worldWidth = 0, worldHeight = 0;

  /** Put `brush` in world units for `cam`, clipped to the world. */
  function toWorld(brush: CanvasRenderingContext2D, cam: Camera): void {
    const origin = worldToScreen(cam, { x: 0, y: 0 });
    const scale = cam.flip ? -cam.scale : cam.scale;
    brush.setTransform(scale, 0, 0, scale, origin.x, origin.y);
    brush.beginPath(); brush.rect(0, 0, cam.worldWidth, cam.worldHeight); brush.clip();
  }

  function drawCell(cell: number, width: number, height: number): boolean {
    if (!atlas.complete || !atlas.naturalWidth) return false;
    const sw = atlas.naturalWidth / 2, sh = atlas.naturalHeight / 2;
    ctx.drawImage(atlas, (cell % 2) * sw, Math.floor(cell / 2) * sh, sw, sh,
      -width / 2, -height / 2, width, height);
    return true;
  }

  return {
    ground(cam: Camera, state: RenderState): void {
      const terrainChanged = !geometry || previousObstacles?.length !== state.obstacles.length
        || state.obstacles.some((o, i) => previousObstacles?.[i] !== o) || previousScenery !== state.scenery
        || worldWidth !== cam.worldWidth || worldHeight !== cam.worldHeight;
      if (terrainChanged) {
        previousObstacles = state.obstacles.slice();
        previousScenery = state.scenery;
        worldWidth = cam.worldWidth; worldHeight = cam.worldHeight;
        geometry = terrainGeometry(state.obstacles, state.scenery ?? [], worldWidth, worldHeight, geometry);
      }
      const atlasReady = atlas.complete && atlas.naturalWidth > 0;
      const { water: path, ridge, rocks, shelves, ripples, plateauHatch, faceHatch, contours } = geometry!;
      ctx.save();
      toWorld(ctx, cam);
      // Cover all interior outline segments with one opaque union fill.
      ctx.strokeStyle = '#b6b1a6'; ctx.lineWidth = 0.65; ctx.stroke(path);
      ctx.fillStyle = '#e5e5db'; ctx.fill(path);
      ctx.save(); ctx.clip(path);
      ctx.strokeStyle = 'rgba(103, 116, 119, 0.26)'; ctx.lineWidth = 0.16;
      ctx.stroke(ripples); ctx.restore();

      // A ridge shares one plateau and exposed south face, rather than a stack of rocks.
      ctx.strokeStyle = '#aaa396'; ctx.lineWidth = 0.55; ctx.stroke(ridge);
      ctx.fillStyle = '#e7e2d7'; ctx.fill(ridge, 'evenodd');
      ctx.save(); ctx.clip(ridge, 'evenodd');
      ctx.strokeStyle = 'rgba(126, 117, 101, 0.2)'; ctx.lineWidth = 0.12;
      ctx.stroke(plateauHatch);
      // Every mass reads as a mountain: pencilled contour rings inside its edge.
      ctx.strokeStyle = 'rgba(112, 103, 88, 0.42)'; ctx.lineWidth = 0.2;
      ctx.stroke(contours);
      if (atlasReady) {
        // Isolated crags carry the detailed illustration; continuous ridges share hatching.
        const sw = atlas.naturalWidth / 2, sh = atlas.naturalHeight / 2;
        for (const o of shelves) {
          if (o.footprint.kind !== 'circle') continue;
          const r = o.footprint.radius;
          const connected = shelves.some(other => other !== o && other.footprint.kind === 'circle'
            && Math.hypot(other.pos.x - o.pos.x, other.pos.y - o.pos.y) < other.footprint.radius + r);
          if (!connected) ctx.drawImage(atlas, sw, 0, sw, sh, o.pos.x - r * 1.25, o.pos.y - r * 1.25, r * 2.5, r * 2.5);
        }
      }
      ctx.restore();
      for (const o of rocks) {
        if (o.footprint.kind !== 'circle' || o.footprint.radius >= 4) continue;
        const r = o.footprint.radius, x = o.pos.x, y = o.pos.y;
        if (atlasReady) {
          const sw = atlas.naturalWidth / 2, sh = atlas.naturalHeight / 2;
          ctx.drawImage(atlas, sw, 0, sw, sh, x - r * 1.25, y - r * 1.25, r * 2.5, r * 2.5);
        } else {
          ctx.beginPath(); ctx.moveTo(x - r, y + r * 0.5);
          ctx.lineTo(x - r * 0.2, y - r); ctx.lineTo(x + r, y + r * 0.5); ctx.closePath();
          ctx.fillStyle = '#d5cfc2'; ctx.fill(); ctx.stroke();
        }
      }
      // The exposed south face is cut out of the ridge on its own canvas, then laid on.
      face ??= document.createElement('canvas');
      if (face.width !== ctx.canvas.width) face.width = ctx.canvas.width;
      if (face.height !== ctx.canvas.height) face.height = ctx.canvas.height;
      const hatch = face.getContext('2d')!;
      hatch.setTransform(1, 0, 0, 1, 0, 0);
      hatch.clearRect(0, 0, face.width, face.height);
      hatch.save();
      toWorld(hatch, cam);
      hatch.fillStyle = '#b8b0a1'; hatch.fill(ridge, 'evenodd');
      hatch.globalCompositeOperation = 'destination-out';
      hatch.translate(0, -2.2); hatch.fill(ridge, 'evenodd'); hatch.translate(0, 2.2);
      hatch.globalCompositeOperation = 'source-atop';
      hatch.strokeStyle = 'rgba(84, 78, 68, 0.55)'; hatch.lineWidth = 0.18;
      hatch.stroke(faceHatch); hatch.restore();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(face, 0, 0);
      ctx.restore();
    },

    obstacle(o: Obstacle, cam: Camera): boolean {
      if (o.appearance === 'water') return true;
      const rock = o.appearance === 'rock' || o.appearance === undefined;
      if (rock) return true;
      if (o.appearance !== 'woods') return false;
      const fp = o.footprint, p = worldToScreen(cam, o.pos);
      const width = worldLengthToScreen(cam, fp.kind === 'circle' ? fp.radius * 2 : fp.halfWidth * 2);
      const height = worldLengthToScreen(cam, fp.kind === 'circle' ? fp.radius * 2 : fp.halfHeight * 2);
      ctx.save(); ctx.translate(p.x, p.y);
      if (fp.kind === 'rect') {
        const end = worldToScreen(cam, { x: o.pos.x + fp.axis.x, y: o.pos.y + fp.axis.y });
        ctx.rotate(Math.atan2(end.y - p.y, end.x - p.x));
      } else if (cam.flip) ctx.rotate(Math.PI);
      ctx.beginPath();
      if (fp.kind === 'circle') ctx.arc(0, 0, width / 2, 0, TWO_PI);
      else ctx.rect(-width / 2, -height / 2, width, height);
      ctx.clip();
      // Quiet, irregular graphite marks cover the blocking area while the atlas loads.
      ctx.fillStyle = '#e1e1d4'; ctx.fill();
      ctx.strokeStyle = 'rgba(93, 102, 80, 0.5)';
      ctx.lineWidth = Math.max(0.6, cam.scale * 0.17);
      const variant = spriteCell(o.pos);
      ctx.beginPath();
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * TWO_PI + variant;
        const x = Math.cos(a) * width * 0.22, y = Math.sin(a) * height * 0.2;
        ctx.moveTo(x + width * 0.22, y);
        ctx.ellipse(x, y, width * 0.22, height * 0.24, 0, 0, TWO_PI);
      }
      ctx.stroke();
      // Transparent margins are outside the silhouette; clipping keeps gaps honest.
      const stretch = 1.25 + (variant % 3) * 0.04;
      if (atlas.complete && atlas.naturalWidth) {
        ctx.globalAlpha = 0.95;
        drawCell(0, width * stretch, height * stretch);
      }
      ctx.restore();
      return true;
    },

    scenery(s: Structure, cam: Camera): boolean {
      // Bridges use the renderer's overhead pencil plan at every resolution.
      if (s.kind === 'bridge') return false;
      if (!atlas.complete || !atlas.naturalWidth) return false;
      const p = worldToScreen(cam, s.pos);
      ctx.save(); ctx.translate(p.x, p.y);
      ctx.rotate(cam.flip ? Math.PI : 0);
      const width = worldLengthToScreen(cam, s.width), height = worldLengthToScreen(cam, s.height);
      drawCell(3, width / 0.84, height / 0.62);
      ctx.restore();
      return true;
    },
  };
}
