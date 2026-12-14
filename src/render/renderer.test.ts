import { describe, expect, it } from 'vitest';
import { createCapturePoint } from '../core/capture';
import { createDot } from '../core/dot';
import type { Region } from '../core/entities';
import { createFlag } from '../core/flag';
import { createObstacle } from '../core/obstacle';
import { rectFootprint, footprintBlocksPoint } from '../core/footprint';
import { cloneMapData, obstaclesOf } from '../core/map';
import { parseMapData } from '../core/map-load';
import { normalize } from '../core/vec2';
import { createPayload } from '../core/payload';
import { fitCamera, worldLengthToScreen, worldToScreen } from './camera';
import { arenaFill, COLORS, healthShade, ownerColor, teamColor } from './colors';
import { FogField } from './fog';
import {
  renderCaptureOwners,
  renderFlags,
  renderFog,
  renderFrame,
  renderGround,
  renderPath,
  renderPayloads,
  renderRegions,
  renderRoutes,
  renderSelection,
  renderSightRings,
  renderShieldRings,
} from './renderer';
import { FOG_SHROUD_ALPHA, renderAiIntents, renderFlankArcs, renderLockBadges, renderMapScenery, renderRefusal } from './renderer';
import type { Canvas2D, FogImageSurface, FogRect, PathView, RenderState, SelectionView } from './renderer';

interface RecordedCall {
  method: string;
  args: readonly number[];
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
}

/**
 * A recording drawing surface: it satisfies the renderer's minimal `Canvas2D`
 * and captures every method call in order together with the style state active
 * at that call, so a test can assert which shapes were drawn, where, and in what
 * color — without a real canvas or a browser.
 */
function createRecorder(): { ctx: Canvas2D; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  let fillStyle = '';
  let strokeStyle = '';
  let lineWidth = 1;
  const record = (method: string, args: number[]): void => {
    calls.push({ method, args, fillStyle, strokeStyle, lineWidth });
  };
  const ctx: Canvas2D = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    fillRect: (x, y, w, h) => record('fillRect', [x, y, w, h]),
    beginPath: () => record('beginPath', []),
    arc: (x, y, r, a0, a1) => record('arc', [x, y, r, a0, a1]),
    moveTo: (x, y) => record('moveTo', [x, y]),
    lineTo: (x, y) => record('lineTo', [x, y]),
    fill: () => record('fill', []),
    stroke: () => record('stroke', []),
    setLineDash: (segments) => record('setLineDash', segments),
  };
  return { ctx, calls };
}

interface DrawnCircle {
  x: number;
  y: number;
  r: number;
  type: 'fill' | 'stroke';
  color: string;
  lineWidth: number;
}

/** Reconstruct the circles drawn as `arc` immediately followed by `fill`/`stroke`. */
function drawnCircles(calls: readonly RecordedCall[]): DrawnCircle[] {
  const circles: DrawnCircle[] = [];
  for (let i = 0; i < calls.length; i++) {
    const c = calls[i]!;
    const next = calls[i + 1];
    if (c.method !== 'arc' || next === undefined) continue;
    const base = { x: c.args[0]!, y: c.args[1]!, r: c.args[2]!, lineWidth: next.lineWidth };
    if (next.method === 'fill') {
      circles.push({ ...base, type: 'fill', color: next.fillStyle });
    } else if (next.method === 'stroke') {
      circles.push({ ...base, type: 'stroke', color: next.strokeStyle });
    }
  }
  return circles;
}

/** Collect the vertices of the filled polygon drawn in `color` (moveTo + lineTos before its fill). */
function filledPolygon(
  calls: readonly RecordedCall[],
  color: string,
): { x: number; y: number }[] | null {
  let current: { x: number; y: number }[] = [];
  for (const c of calls) {
    if (c.method === 'beginPath') current = [];
    else if (c.method === 'moveTo' || c.method === 'lineTo') current.push({ x: c.args[0]!, y: c.args[1]! });
    else if (c.method === 'fill' && c.fillStyle === color) return current;
  }
  return null;
}

const VIEWPORT = { width: 800, height: 400 };
const WORLD = { width: 200, height: 100 };

function camera() {
  return fitCamera(WORLD, VIEWPORT);
}

function nearPoint(circles: readonly DrawnCircle[], sx: number, sy: number): DrawnCircle | undefined {
  return circles.find((c) => Math.abs(c.x - sx) < 0.5 && Math.abs(c.y - sy) < 0.5);
}

describe('renderFrame: a column coming onto the field', () => {
  const fogFor = (side: 'A' | 'B') => {
    const fog = new FogField({ world: WORLD, localTeam: 'A', visionRadius: 20, cellSize: 4, edgeSoftness: 8 });
    if (side === 'A') fog.update([createDot({ id: 9, side: 'A', pos: { x: 100, y: 50 } })]);
    else fog.update([createDot({ id: 9, side: 'A', pos: { x: 8, y: 50 } })]);
    return fog;
  };

  it('draws no dot beyond the edge, only dust on the edge beside it', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const state: RenderState = { dots: [createDot({ id: 1, side: 'A', pos: { x: -4, y: 50 } })], capturePoints: [], obstacles: [] };

    renderFrame(ctx, state, cam, VIEWPORT, fogFor('A'));

    const beyond = worldToScreen(cam, { x: -4, y: 50 });
    const edge = worldToScreen(cam, { x: 0, y: 50 });
    expect(nearPoint(drawnCircles(calls), beyond.x, beyond.y)).toBeUndefined();
    expect(nearPoint(drawnCircles(calls), edge.x, edge.y)).toBeDefined();
  });

  it('raises no dust for an enemy column where the player cannot see the edge', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const state: RenderState = { dots: [createDot({ id: 1, side: 'B', pos: { x: 204, y: 50 } })], capturePoints: [], obstacles: [] };

    renderFrame(ctx, state, cam, VIEWPORT, fogFor('B'));

    const edge = worldToScreen(cam, { x: 200, y: 50 });
    expect(nearPoint(drawnCircles(calls), edge.x, edge.y)).toBeUndefined();
  });
});

describe('renderFrame', () => {
  it('draws only the background when there is nothing in the scene', () => {
    const { ctx, calls } = createRecorder();
    const state: RenderState = { dots: [], capturePoints: [], obstacles: [] };

    renderFrame(ctx, state, camera(), VIEWPORT);

    expect(drawnCircles(calls)).toHaveLength(0);
  });

  it('draws each obstacle as a filled circle at its projected position and radius', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const obstacles = [createObstacle({ pos: { x: 40, y: 30 }, radius: 6 })];
    const state: RenderState = { dots: [], capturePoints: [], obstacles };

    renderFrame(ctx, state, cam, VIEWPORT);

    const cover = drawnCircles(calls).filter((c) => c.color === COLORS.obstacle && c.type === 'fill');
    expect(cover).toHaveLength(1);
    const expected = worldToScreen(cam, { x: 40, y: 30 });
    expect(cover[0]!.x).toBeCloseTo(expected.x, 6);
    expect(cover[0]!.y).toBeCloseTo(expected.y, 6);
    expect(cover[0]!.r).toBeCloseTo(worldLengthToScreen(cam, 6), 6);
  });

  it('draws a rectangular-footprint obstacle as a filled oriented polygon, not a circle', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const obstacles = [createObstacle({ pos: { x: 40, y: 30 }, footprint: rectFootprint(10, 3) })];
    const state: RenderState = { dots: [], capturePoints: [], obstacles };

    renderFrame(ctx, state, cam, VIEWPORT);

    // No obstacle-colored circle was drawn.
    expect(drawnCircles(calls).filter((c) => c.color === COLORS.obstacle)).toHaveLength(0);

    // A polygon in the obstacle color at the rect's projected corners (a closing
    // vertex back to the first corner is allowed, hence >= 4).
    const poly = filledPolygon(calls, COLORS.obstacle);
    expect(poly).not.toBeNull();
    expect(poly!.length).toBeGreaterThanOrEqual(4);
    const corners = [
      worldToScreen(cam, { x: 30, y: 27 }),
      worldToScreen(cam, { x: 50, y: 27 }),
      worldToScreen(cam, { x: 50, y: 33 }),
      worldToScreen(cam, { x: 30, y: 33 }),
    ];
    for (const corner of corners) {
      expect(poly!.some((p) => Math.abs(p.x - corner.x) < 0.5 && Math.abs(p.y - corner.y) < 0.5)).toBe(true);
    }
  });

  it('draws a rotated rectangular footprint at its oriented corners', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const axis = normalize({ x: 1, y: 1 });
    const obstacles = [createObstacle({ pos: { x: 40, y: 30 }, footprint: rectFootprint(10, 2, axis) })];
    const state: RenderState = { dots: [], capturePoints: [], obstacles };

    renderFrame(ctx, state, cam, VIEWPORT);

    const poly = filledPolygon(calls, COLORS.obstacle);
    expect(poly).not.toBeNull();
    expect(poly!.length).toBeGreaterThanOrEqual(4);
    // A corner along the +axis, +perp diagonal: center + 10*axis + 2*perp.
    const perp = { x: -axis.y, y: axis.x };
    const worldCorner = { x: 40 + 10 * axis.x + 2 * perp.x, y: 30 + 10 * axis.y + 2 * perp.y };
    const screenCorner = worldToScreen(cam, worldCorner);
    expect(poly!.some((p) => Math.abs(p.x - screenCorner.x) < 0.5 && Math.abs(p.y - screenCorner.y) < 0.5)).toBe(true);
  });

  it('rings each capture point in its owner color and fills it by capture progress', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const capturePoints = [
      createCapturePoint({ pos: { x: 30, y: 50 }, owner: 'A' }),
      createCapturePoint({ pos: { x: 100, y: 50 }, owner: null }),
    ];
    const state: RenderState = { dots: [], capturePoints, obstacles: [] };

    renderFrame(ctx, state, cam, VIEWPORT);

    const circles = drawnCircles(calls);
    const rings = circles.filter((c) => c.type === 'stroke');
    expect(rings).toHaveLength(2);

    const aScreen = worldToScreen(cam, { x: 30, y: 50 });
    const aRing = nearPoint(rings, aScreen.x, aScreen.y);
    expect(aRing?.color).toBe(ownerColor('A'));
    // A visible ring must have positive stroke width, or it would not render.
    expect(aRing?.lineWidth).toBeGreaterThan(0);

    // The owned point's fill is tinted at full strength toward its team.
    const aFill = circles.find(
      (c) => c.type === 'fill' && Math.abs(c.x - aScreen.x) < 0.5 && Math.abs(c.y - aScreen.y) < 0.5,
    );
    expect(aFill?.color).toBe(arenaFill('A', null, 0));

    const midScreen = worldToScreen(cam, { x: 100, y: 50 });
    const midRing = nearPoint(rings, midScreen.x, midScreen.y);
    expect(midRing?.color).toBe(ownerColor(null));

    const midFill = circles.find(
      (c) => c.type === 'fill' && Math.abs(c.x - midScreen.x) < 0.5 && Math.abs(c.y - midScreen.y) < 0.5,
    );
    expect(midFill?.color).toBe(arenaFill(null, null, 0));
  });

  it('draws each dot as a filled circle in its team color at its projected position', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const dots = [
      createDot({ id: 1, side: 'A', pos: { x: 20, y: 40 } }),
      createDot({ id: 2, side: 'B', pos: { x: 160, y: 60 } }),
    ];
    const state: RenderState = { dots, capturePoints: [], obstacles: [] };

    renderFrame(ctx, state, cam, VIEWPORT);

    const circles = drawnCircles(calls);
    const aScreen = worldToScreen(cam, { x: 20, y: 40 });
    const bScreen = worldToScreen(cam, { x: 160, y: 60 });

    const aDot = nearPoint(circles, aScreen.x, aScreen.y);
    const bDot = nearPoint(circles, bScreen.x, bScreen.y);
    expect(aDot?.color).toBe(teamColor('A'));
    expect(bDot?.color).toBe(teamColor('B'));
  });

  it('shades a wounded dot differently from a full-health dot so health is visible', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const dots = [
      createDot({ id: 1, side: 'A', pos: { x: 20, y: 40 }, maxHp: 8, hp: 8 }),
      createDot({ id: 2, side: 'A', pos: { x: 160, y: 60 }, maxHp: 8, hp: 2 }),
    ];
    const state: RenderState = { dots, capturePoints: [], obstacles: [] };

    renderFrame(ctx, state, cam, VIEWPORT);

    const circles = drawnCircles(calls);
    const full = nearPoint(circles, worldToScreen(cam, { x: 20, y: 40 }).x, worldToScreen(cam, { x: 20, y: 40 }).y);
    const hurt = nearPoint(circles, worldToScreen(cam, { x: 160, y: 60 }).x, worldToScreen(cam, { x: 160, y: 60 }).y);

    // Same team, different health => visibly different fill (the wounded one is not
    // simply the flat team color).
    expect(full?.color).toBe(teamColor('A'));
    expect(hurt?.color).not.toBe(full?.color);
  });

  it('honors a flipped camera, drawing a dot at the point-reflected screen position', () => {
    const plain = fitCamera(WORLD, VIEWPORT);
    const flipped = fitCamera(WORLD, VIEWPORT, 0, true);
    const { ctx, calls } = createRecorder();
    const pos = { x: 20, y: 40 };
    const dots = [createDot({ id: 1, side: 'A', pos })];
    const state: RenderState = { dots, capturePoints: [], obstacles: [] };

    renderFrame(ctx, state, flipped, VIEWPORT);

    // Under a flipped camera the dot draws where the unflipped camera would draw a
    // dot at the diagonally-opposite world point — proving the flip flows through
    // the whole render path (renderFrame), not just the camera helper.
    const opposite = worldToScreen(plain, { x: WORLD.width - pos.x, y: WORLD.height - pos.y });
    const dot = nearPoint(drawnCircles(calls), opposite.x, opposite.y);
    expect(dot?.color).toBe(teamColor('A'));
    // The radius stays positive and equal to the unflipped scale (the flip never
    // negates the scale, so canvas arc radii are always drawable).
    expect(dot?.r).toBeGreaterThan(0);
    expect(dot?.r).toBeCloseTo(worldLengthToScreen(flipped, dots[0]!.radius), 6);
  });
});

describe('cached ground', () => {
  const block = createObstacle({ id: 'block', pos: { x: 60, y: 50 }, footprint: rectFootprint(6, 4, { x: 1, y: 0 }) });
  const state: RenderState = {
    dots: [createDot({ id: 1, side: 'A', pos: { x: 20, y: 40 } })],
    capturePoints: [],
    obstacles: [block],
  };

  it('draws the obstacles of the ground but none of the units', () => {
    const { ctx, calls } = createRecorder();

    renderGround(ctx, state, camera(), VIEWPORT);

    expect(filledPolygon(calls, COLORS.obstacle)).not.toBeNull();
    expect(drawnCircles(calls)).toHaveLength(0);
  });

  it('lets a frame take its ground from elsewhere and draw only the live field over it', () => {
    const { ctx, calls } = createRecorder();
    const grounds: { cam: unknown; before: number }[] = [];

    renderFrame(ctx, state, camera(), VIEWPORT, undefined, undefined, (cam) => grounds.push({ cam, before: calls.length }));

    // The ground goes down once, through the frame's camera, under everything drawn live.
    expect(grounds).toEqual([{ cam: camera(), before: 0 }]);
    expect(filledPolygon(calls, COLORS.obstacle)).toBeNull();
    const dot = worldToScreen(camera(), { x: 20, y: 40 });
    expect(nearPoint(drawnCircles(calls), dot.x, dot.y)).toBeDefined();
  });

  it('draws battlefield marks between the ground and the units', () => {
    const { ctx, calls } = createRecorder();
    let marksAt = -1;

    renderFrame(ctx, state, camera(), VIEWPORT, undefined, undefined, undefined, () => { marksAt = calls.length; });

    const dot = worldToScreen(camera(), { x: 20, y: 40 });
    const dotAt = calls.findIndex(c => c.method === 'arc' && Math.abs(c.args[0]! - dot.x) < 0.5 && Math.abs(c.args[1]! - dot.y) < 0.5);
    const obstacleAt = calls.findIndex(c => c.method === 'fill' && c.fillStyle === COLORS.obstacle);
    expect(obstacleAt).toBeGreaterThanOrEqual(0);
    expect(dotAt).toBeGreaterThanOrEqual(0);
    expect(marksAt).toBeGreaterThan(obstacleAt);
    expect(marksAt).toBeLessThanOrEqual(dotAt);
  });
});

/** One painted path: its subpaths' points, whether it was filled or stroked, and its paint. */
interface PaintedPath {
  op: 'fill' | 'stroke';
  style: string;
  lineWidth: number;
  subpaths: { x: number; y: number }[][];
  points: { x: number; y: number }[];
}

/** Every path drawn with moveTo/lineTo, as it was painted. */
function painted(calls: readonly RecordedCall[]): PaintedPath[] {
  const out: PaintedPath[] = [];
  let subpaths: { x: number; y: number }[][] = [];
  for (const c of calls) {
    if (c.method === 'beginPath') subpaths = [];
    else if (c.method === 'moveTo') subpaths.push([{ x: c.args[0]!, y: c.args[1]! }]);
    else if (c.method === 'lineTo') subpaths[subpaths.length - 1]?.push({ x: c.args[0]!, y: c.args[1]! });
    else if ((c.method === 'fill' || c.method === 'stroke') && subpaths.length > 0) {
      out.push({ op: c.method, style: c.method === 'fill' ? c.fillStyle : c.strokeStyle, lineWidth: c.lineWidth, subpaths, points: subpaths.flat() });
    }
  }
  return out;
}

/** The `rgba(...)` prefix of a `#rrggbb` ink, to match a pencil colour at any opacity. */
function inkOf(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255},`;
}
const alphaOf = (style: string) => Number(style.slice(style.lastIndexOf(',') + 1, -1));
const inInk = (paths: readonly PaintedPath[], hex: string) => paths.filter((p) => p.style.startsWith(inkOf(hex)));
const distance = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
/** Distance from `p` to the segment `a → b`. */
function toSegment(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
}

describe('renderSelection', () => {
  const ring: SelectionView = { active: true, kind: 'radius', center: { x: 100, y: 50 }, radius: 10, seed: 7 };
  /** The pencil ring's body: the boldest fill in the selection ink. */
  const ringBody = (calls: readonly RecordedCall[]) => inInk(painted(calls), COLORS.selection).filter((p) => p.op === 'fill')[0];

  it('pencils a loop all the way round the grab, at the scaled radius', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();

    renderSelection(ctx, ring, cam);

    const body = ringBody(calls)!;
    const c = worldToScreen(cam, ring.center!);
    const r = worldLengthToScreen(cam, ring.radius);
    for (const p of body.points) expect(Math.abs(distance(p, c) - r)).toBeLessThan(r * 0.15);
    const angles = new Set(body.points.map((p) => Math.floor(((Math.atan2(p.y - c.y, p.x - c.x) + Math.PI) / (2 * Math.PI)) * 12)));
    expect(angles.size).toBe(12);
  });

  it('keeps one hand-drawn shape for the whole press, and a new one for the next press', () => {
    const draw = (view: SelectionView) => { const { ctx, calls } = createRecorder(); renderSelection(ctx, view, camera()); return calls; };

    expect(draw(ring)).toEqual(draw(ring));
    expect(draw({ ...ring, seed: 8 })).not.toEqual(draw(ring));
  });

  it('draws the loop on as the pencil moves: part of it early on', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();

    renderSelection(ctx, { ...ring, drawn: 0.3 }, cam);

    const c = worldToScreen(cam, ring.center!);
    const angles = new Set(ringBody(calls)!.points.map((p) => Math.floor(((Math.atan2(p.y - c.y, p.x - c.x) + Math.PI) / (2 * Math.PI)) * 12)));
    expect(angles.size).toBeLessThan(8);
  });

  it('hatches the grabbed area lightly, inside the ring, so the men under it still show', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();

    renderSelection(ctx, ring, cam);

    const hatch = inInk(painted(calls), COLORS.selection).find((p) => p.op === 'stroke' && p.subpaths.length > 3)!;
    expect(alphaOf(hatch.style)).toBeLessThan(0.25);
    const c = worldToScreen(cam, ring.center!);
    for (const p of hatch.points) expect(distance(p, c)).toBeLessThanOrEqual(worldLengthToScreen(cam, ring.radius));
  });

  it('marks each dot the ring takes, and the rest of its company more faintly, so the split inside a block shows', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const taken = [{ x: 98, y: 50 }, { x: 102, y: 50 }];
    const rest = [{ x: 120, y: 50 }];

    renderSelection(ctx, { ...ring, members: { taken, rest } }, cam);

    const loopsRound = (at: { x: number; y: number }) => inInk(painted(calls), COLORS.selection)
      .filter((p) => p.op === 'stroke' && p.subpaths.some((s) => s.every((q) => distance(q, worldToScreen(cam, at)) < 8)))
      .map((p) => alphaOf(p.style));
    const takenAlpha = loopsRound(taken[0]!);
    expect(loopsRound(taken[1]!)).toEqual(takenAlpha);
    expect(takenAlpha).toHaveLength(1);
    expect(loopsRound(rest[0]!)).toHaveLength(1);
    expect(loopsRound(rest[0]!)[0]!).toBeLessThan(takenAlpha[0]!);
  });

  it('draws nothing when the gesture is inactive', () => {
    const { ctx, calls } = createRecorder();

    renderSelection(ctx, { ...ring, active: false }, camera());

    expect(calls).toHaveLength(0);
  });

  it('draws no ring for a grab-all selection (the whole army is selected)', () => {
    const { ctx, calls } = createRecorder();
    const view: SelectionView = { active: true, kind: 'all', center: null, radius: 0 };

    renderSelection(ctx, view, camera());

    expect(calls).toHaveLength(0);
  });
});

describe('renderPath', () => {
  /** The pencil line's body: the first fill in `hex` ink. */
  const line = (calls: readonly RecordedCall[], hex: string = COLORS.selection) => inInk(painted(calls), hex).find((p) => p.op === 'fill')!;
  const draw = (view: PathView, pixelRatio = 1) => { const { ctx, calls } = createRecorder(); renderPath(ctx, view, camera(), pixelRatio); return calls; };

  it('starts the line at the grabbed squad when the route is aimed off the finger', () => {
    const cam = camera();
    const view: PathView = { active: true, kind: 'radius', from: { x: 10, y: 20 }, path: [{ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 120, y: 10 }] };

    const body = line(draw(view));

    const from = worldToScreen(cam, view.from!);
    const start = worldToScreen(cam, view.path[0]!);
    expect(Math.min(...body.points.map((p) => distance(p, from)))).toBeLessThan(4);
    expect(Math.min(...body.points.map((p) => distance(p, start)))).toBeGreaterThan(10);
  });

  it('pencils a ring-grab preview round the stroke’s real bends to a hatched mark at the end', () => {
    const cam = camera();
    const view: PathView = { active: true, kind: 'radius', path: [{ x: 10, y: 10 }, { x: 50, y: 20 }, { x: 120, y: 80 }] };

    const calls = draw(view);

    const [a, bend, end] = view.path.map((p) => worldToScreen(cam, p));
    const body = line(calls);
    // The order walks round the bend at (50, 20), so the line does too, give or take the hand's wobble.
    expect(Math.min(...body.points.map((p) => distance(p, bend!)))).toBeLessThan(4);
    for (const p of body.points) expect(Math.min(toSegment(p, a!, bend!), toSegment(p, bend!, end!))).toBeLessThan(5);
    const hatchAtEnd = inInk(painted(calls), COLORS.selection).find((p) => p.op === 'stroke' && p.subpaths.length > 1 && p.points.every((q) => distance(q, end!) < 7));
    expect(hatchAtEnd).toBeDefined();
  });

  it('draws a roughly straight drag as one straight pencil line, ignoring hand jitter', () => {
    const cam = camera();
    const view: PathView = { active: true, kind: 'radius', path: [{ x: 10, y: 10 }, { x: 40, y: 11 }, { x: 70, y: 7 }, { x: 100, y: 10 }] };

    const body = line(draw(view));

    const a = worldToScreen(cam, view.path[0]!), b = worldToScreen(cam, view.path[3]!);
    // The jitter at (70, 7) is 12 px off the line on this camera; the drawn line stays near the straight one.
    for (const p of body.points) expect(toSegment(p, a, b)).toBeLessThan(4);
  });

  it('keeps a bend just wider than hand jitter', () => {
    const cam = camera();
    const view: PathView = { active: true, kind: 'radius', path: [{ x: 10, y: 10 }, { x: 55, y: 15 }, { x: 100, y: 10 }] };

    const body = line(draw(view));

    expect(Math.min(...body.points.map((p) => distance(p, worldToScreen(cam, view.path[1]!))))).toBeLessThan(4);
  });

  it('keeps the line it has drawn as the stroke grows, so the pencil never jitters', () => {
    const short: PathView = { active: true, kind: 'radius', seed: 3, path: [{ x: 10, y: 10 }, { x: 60, y: 10 }] };
    const long: PathView = { ...short, path: [{ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 110, y: 10 }] };

    const before = line(draw(short)).points.slice(5, 40);
    const after = line(draw(long)).points.slice(5, 40);

    expect(after).toEqual(before);
  });

  it('lays a wider pale halo under the pencil so it reads over any ground', () => {
    const calls = draw({ active: true, kind: 'radius', path: [{ x: 10, y: 10 }, { x: 100, y: 10 }] });

    const paths = painted(calls);
    const halo = paths.findIndex((p) => p.op === 'stroke' && p.style.startsWith(inkOf('#f4f0e6')));
    const body = paths.findIndex((p) => p.op === 'fill' && p.style.startsWith(inkOf(COLORS.selection)));
    expect(halo).toBeGreaterThanOrEqual(0);
    expect(halo).toBeLessThan(body);
    const width = Math.max(...line(calls).subpaths[0]!.map((p) => Math.abs(p.y - worldToScreen(camera(), { x: 0, y: 10 }).y))) * 2;
    expect(paths[halo]!.lineWidth).toBeGreaterThan(width);
  });

  it('draws the preview as wide in CSS pixels on a high-density phone screen', () => {
    const view: PathView = { active: true, kind: 'radius', path: [{ x: 10, y: 10 }, { x: 100, y: 10 }] };
    const halo = (pixelRatio: number) => painted(draw(view, pixelRatio)).find((p) => p.op === 'stroke')!.lineWidth;

    expect(halo(3)).toBeCloseTo(halo(1) * 3, 6);
  });

  it('smudges a committed route out: fainter and broader as it fades, gone at nothing', () => {
    const view: PathView = { active: true, kind: 'radius', seed: 1, path: [{ x: 10, y: 10 }, { x: 100, y: 10 }] };

    const live = line(draw(view));
    const fading = line(draw({ ...view, fade: 0.3 }));

    expect(alphaOf(fading.style)).toBeLessThan(alphaOf(live.style));
    const spread = (p: PaintedPath) => Math.max(...p.points.map((q) => q.y)) - Math.min(...p.points.map((q) => q.y));
    expect(spread(fading)).toBeGreaterThan(spread(live));
    expect(draw({ ...view, fade: 0 })).toHaveLength(0);
  });

  it('draws nothing when the gesture is inactive', () => {
    expect(draw({ active: false, kind: 'radius', path: [{ x: 0, y: 0 }, { x: 10, y: 0 }] })).toHaveLength(0);
  });

  it('draws nothing for a route with fewer than two points', () => {
    expect(draw({ active: true, kind: 'radius', path: [{ x: 5, y: 5 }] })).toHaveLength(0);
  });

  it('pencils a grab-all preview in graphite dashes of the grab-all colour, with an end mark', () => {
    const cam = camera();
    const view: PathView = { active: true, kind: 'all', path: [{ x: 10, y: 10 }, { x: 50, y: 20 }, { x: 120, y: 80 }] };

    const calls = draw(view);

    const body = line(calls, COLORS.grabAllPath);
    expect(body.subpaths.length).toBeGreaterThan(3);
    const end = worldToScreen(cam, view.path[2]!);
    expect(inInk(painted(calls), COLORS.grabAllPath).some((p) => p.op === 'stroke' && p.points.every((q) => distance(q, end) < 7))).toBe(true);
  });
});

describe('renderRoutes', () => {
  const moving = () => createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, target: { x: 40, y: 0 }, waypoints: [{ x: 40, y: 40 }] });
  const lines = (calls: readonly RecordedCall[]) => painted(calls).filter((p) => p.op === 'stroke');

  it('draws each moving dot’s committed route through its target and waypoints, ending in an arrowhead', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const holding = createDot({ id: 2, side: 'A', pos: { x: 80, y: 80 }, target: { x: 80, y: 80 }, arrived: true });
    const idle = createDot({ id: 3, side: 'A', pos: { x: 150, y: 20 } });

    renderRoutes(ctx, [moving(), holding, idle], cam);

    const [route, arrow] = lines(calls);
    for (const at of [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }]) {
      expect(route!.points.some((p) => distance(p, worldToScreen(cam, at)) < 1e-6)).toBe(true);
    }
    // Only the moving dot draws a route; the holding dot and the idle (no-target) dot draw none.
    for (const still of [holding, idle]) {
      expect(calls.some((c) => c.method !== 'setLineDash' && c.args.length >= 2 && distance({ x: c.args[0]!, y: c.args[1]! }, worldToScreen(cam, still.pos)) < 1)).toBe(false);
    }
    const end = worldToScreen(cam, { x: 40, y: 40 });
    expect(arrow!.points.some((p) => distance(p, end) < 3)).toBe(true);
  });

  it('keeps its pencil line still as the dot walks it', () => {
    const cam = camera();
    const ahead = (dot: ReturnType<typeof moving>) => {
      const { ctx, calls } = createRecorder();
      renderRoutes(ctx, [dot], cam);
      return lines(calls)[0]!.points.slice(-8);
    };
    const later = moving();
    later.pos = { x: 6, y: 0 };

    expect(ahead(later)).toEqual(ahead(moving()));
  });

  it('draws nothing when no dot is moving', () => {
    const { ctx, calls } = createRecorder();

    renderRoutes(ctx, [createDot({ id: 1, side: 'A', pos: { x: 10, y: 10 } })], camera());

    expect(calls.filter((c) => c.method === 'moveTo' || c.method === 'lineTo')).toHaveLength(0);
  });
});

describe('renderCaptureOwners', () => {
  it('draws each point’s badge above its own point', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const points = [
      createCapturePoint({ pos: { x: 30, y: 50 }, owner: 'A' }),
      createCapturePoint({ pos: { x: 100, y: 50 }, owner: null }),
      createCapturePoint({ pos: { x: 170, y: 50 }, owner: 'B' }),
    ];

    renderCaptureOwners(ctx, points, cam);

    // The A triangle sits over the first point, the neutral ring over the second,
    // the B square over the third — each above its own point, not stacked.
    const triVerts = calls.filter((c) => c.method === 'moveTo' || c.method === 'lineTo');
    const triAvgX = triVerts.reduce((s, v) => s + v.args[0]!, 0) / triVerts.length;
    expect(triAvgX).toBeCloseTo(worldToScreen(cam, { x: 30, y: 50 }).x, 6);

    const ring = drawnCircles(calls).find((c) => c.type === 'stroke');
    expect(ring?.x).toBeCloseTo(worldToScreen(cam, { x: 100, y: 50 }).x, 6);

    const rect = calls.find((c) => c.method === 'fillRect');
    expect(rect!.args[0]! + rect!.args[2]! / 2).toBeCloseTo(worldToScreen(cam, { x: 170, y: 50 }).x, 6);
  });

  it('draws nothing when there are no capture points', () => {
    const { ctx, calls } = createRecorder();

    renderCaptureOwners(ctx, [], camera());

    expect(calls).toHaveLength(0);
  });
});

describe('renderRegions', () => {
  it('draws a selected circular delivery goal as a disc with an outline ring', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const region: Region = { kind: 'region', shape: 'circle', id: 'base-A', pos: { x: 100, y: 50 }, radius: 12 };

    renderRegions(ctx, [region], cam, new Set(), new Set([region.id]));

    const circles = drawnCircles(calls);
    const fill = circles.find((c) => c.type === 'fill');
    const ring = circles.find((c) => c.type === 'stroke');
    expect(fill).toBeDefined();
    expect(ring).toBeDefined();
    // A fill sized and centered on the zone.
    const p = worldToScreen(cam, { x: 100, y: 50 });
    expect(fill!.x).toBeCloseTo(p.x, 6);
    expect(fill!.r).toBeCloseTo(worldLengthToScreen(cam, 12), 6);
  });

  it('draws a selected rectangular delivery goal as a filled rectangle', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const region: Region = { kind: 'region', shape: 'rect', id: 'zone', pos: { x: 100, y: 50 }, width: 20, height: 10 };

    renderRegions(ctx, [region], cam, new Set(), new Set([region.id]));

    const rect = calls.find((c) => c.method === 'fillRect');
    expect(rect).toBeDefined();
  });

  it('marks a vantage as a lookout, and marks it differently while it is in use', () => {
    const cam = camera();
    const plain: Region = { kind: 'region', shape: 'circle', id: 'hill', pos: { x: 100, y: 50 }, radius: 6 };
    const vantage: Region = { ...plain, vantage: 'map' };
    const draw = (region: Region, active: ReadonlySet<string>) => {
      const { ctx, calls } = createRecorder();
      renderRegions(ctx, [region], cam, active);
      return calls;
    };

    const idle = draw(vantage, new Set());
    const inUse = draw(vantage, new Set(['hill']));
    expect(idle.length).toBeGreaterThan(draw(plain, new Set()).length);
    // In use, the mark is inked in a colour it does not have while idle.
    const colours = (calls: ReturnType<typeof draw>) => new Set(calls.flatMap((c) => [c.fillStyle, c.strokeStyle]));
    expect([...colours(inUse)].some((c) => !colours(idle).has(c))).toBe(true);
    // An ordinary region does not change with the set of vantages in use.
    expect(draw(plain, new Set(['hill']))).toEqual(draw(plain, new Set()));
  });

  it('shows delivery goals and lookout eyes among internal script zones', () => {
    const { ctx, calls } = createRecorder();
    const goal: Region = { kind: 'region', shape: 'rect', id: 'exit', pos: { x: 150, y: 50 }, width: 20, height: 10 };
    const spawn: Region = { ...goal, id: 'spawn', pos: { x: 20, y: 20 } };
    const route: Region = { kind: 'region', shape: 'circle', id: 'route', pos: { x: 50, y: 50 }, radius: 12 };
    const lookout: Region = { ...route, id: 'lookout', pos: { x: 100, y: 50 }, vantage: 'map' };
    const cam = camera();

    renderRegions(ctx, [spawn, route, goal, lookout], cam, new Set(['lookout']), new Set(['exit']));

    const rects = calls.filter(c => c.method === 'fillRect');
    expect(rects).toHaveLength(1);
    expect(rects[0]!.args[0]).toBeCloseTo(worldToScreen(cam, goal.pos).x - worldLengthToScreen(cam, goal.width) / 2);
    const fills = drawnCircles(calls).filter(c => c.type === 'fill');
    expect(fills).toHaveLength(1);
    expect(fills[0]!.x).toBe(worldToScreen(cam, lookout.pos).x);
  });

  it('shows the area of a region marked for the player, though it is no delivery goal, ringed in the colour of the side it belongs to', () => {
    const { ctx, calls } = createRecorder();
    const landing: Region = { kind: 'region', shape: 'circle', id: 'landing', pos: { x: 50, y: 50 }, radius: 12, marked: true, owner: 'A' };
    const cam = camera();

    renderRegions(ctx, [landing], cam);

    const circles = drawnCircles(calls);
    const fills = circles.filter(c => c.type === 'fill');
    expect(fills).toHaveLength(1);
    expect(fills[0]!.r).toBeCloseTo(worldLengthToScreen(cam, landing.radius));
    expect(circles.find(c => c.type === 'stroke')?.color).toBe(COLORS.teamA);
  });

  it('outlines a marked rectangle in the colour of the side it belongs to', () => {
    const { ctx, calls } = createRecorder();
    const exit: Region = { kind: 'region', shape: 'rect', id: 'exit', pos: { x: 10, y: 50 }, width: 20, height: 100, marked: true, owner: 'A' };

    renderRegions(ctx, [exit], camera());

    expect(calls.filter((c) => c.method === 'fillRect')).toHaveLength(1);
    expect(calls.some((c) => c.method === 'stroke' && c.strokeStyle === COLORS.teamA)).toBe(true);
  });

  it('draws nothing when there are no regions', () => {
    const { ctx, calls } = createRecorder();
    renderRegions(ctx, [], camera());
    expect(calls).toHaveLength(0);
  });
});

describe('renderPayloads', () => {
  const PATH = [
    { x: 20, y: 50 },
    { x: 180, y: 50 },
  ];

  it('draws a cart marker at the payload position in its escorting side’s color', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const payload = createPayload({ path: PATH, progressTicks: 100, side: 'A', radius: 5 });

    renderPayloads(ctx, [payload], cam);

    const marker = drawnCircles(calls).find((c) => c.type === 'fill' && c.color === teamColor('A'));
    expect(marker).toBeDefined();
    const p = worldToScreen(cam, payload.pos);
    expect(marker!.x).toBeCloseTo(p.x, 6);
    expect(marker!.y).toBeCloseTo(p.y, 6);
  });

  it('sweeps a longer progress ring as the payload advances', () => {
    const cam = camera();
    const sweepAt = (progress: number): number => {
      const payload = createPayload({ path: PATH, progressTicks: 100, side: 'A' });
      payload.progress = progress;
      const { ctx, calls } = createRecorder();
      renderPayloads(ctx, [payload], cam);
      // The final stroked arc is progress; earlier rings mark checkpoints and contact range.
      for (let i = calls.length - 1; i >= 0; i--) {
        if (calls[i]!.method === 'arc' && calls[i + 1]?.method === 'stroke') {
          return calls[i]!.args[4]! - calls[i]!.args[3]!;
        }
      }
      return 0;
    };

    expect(sweepAt(80)).toBeGreaterThan(sweepAt(20));
    expect(sweepAt(20)).toBeGreaterThan(0);
  });

  it('draws nothing when there are no payloads', () => {
    const { ctx, calls } = createRecorder();
    renderPayloads(ctx, [], camera());
    expect(calls).toHaveLength(0);
  });
});

describe('renderFlags', () => {
  it('draws a flag marker at its home in the flag side color when not carried', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const flag = createFlag({ home: { x: 40, y: 50 }, side: 'A' });

    renderFlags(ctx, [flag], cam);

    const marker = drawnCircles(calls).find((c) => c.type === 'fill' && c.color === teamColor('A'));
    expect(marker).toBeDefined();
    const p = worldToScreen(cam, { x: 40, y: 50 });
    expect(marker!.x).toBeCloseTo(p.x, 6);
    expect(marker!.y).toBeCloseTo(p.y, 6);
  });

  it('draws the marker at the flag’s current position while it is carried', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const flag = createFlag({ home: { x: 40, y: 50 }, side: 'A' });
    flag.carrier = 7;
    flag.pos = { x: 120, y: 60 };

    renderFlags(ctx, [flag], cam);

    const marker = drawnCircles(calls).find((c) => c.type === 'fill' && c.color === teamColor('A'));
    expect(marker).toBeDefined();
    const p = worldToScreen(cam, { x: 120, y: 60 });
    expect(marker!.x).toBeCloseTo(p.x, 6);
    expect(marker!.y).toBeCloseTo(p.y, 6);
  });

  it('draws nothing when there are no flags', () => {
    const { ctx, calls } = createRecorder();
    renderFlags(ctx, [], camera());
    expect(calls).toHaveLength(0);
  });
});

/** Explicit fog dials so the tests control the geometry, not the shipped defaults. */
const FOG_OPTS = { world: WORLD, visionRadius: 20, cellSize: 4, edgeSoftness: 8 } as const;

interface DrawnFog {
  pixels: Uint8ClampedArray;
  cols: number;
  rows: number;
  src: FogRect;
  dest: FogRect;
}

/** A surface that keeps a copy of every fog image drawn on it, with where it went. */
function recordFog(): { surface: FogImageSurface; draws: DrawnFog[] } {
  const draws: DrawnFog[] = [];
  return {
    draws,
    surface: {
      drawFog: (pixels, cols, rows, src, dest) => {
        draws.push({ pixels: pixels.slice(), cols, rows, src: { ...src }, dest: { ...dest } });
      },
    },
  };
}

/**
 * The fog colour drawn over the screen point `(sx, sy)` as `[r, g, b, alpha 0..1]`:
 * the image pixel the destination rect stretches over that point (nearest), or clear
 * outside every drawn image.
 */
function fogColorAt(draws: readonly DrawnFog[], sx: number, sy: number): [number, number, number, number] {
  let color: [number, number, number, number] = [0, 0, 0, 0];
  for (const d of draws) {
    // The image arrives already oriented for the camera: a mirrored rect is not a flip.
    if (d.pixels.length !== d.cols * d.rows * 4) throw new Error('fog image size does not match its grid');
    if (!(d.src.width > 0 && d.src.height > 0 && d.dest.width > 0 && d.dest.height > 0)) throw new Error('fog rects must be positive');
    const fx = (sx - d.dest.x) / d.dest.width;
    const fy = (sy - d.dest.y) / d.dest.height;
    if (!(fx >= 0 && fx < 1 && fy >= 0 && fy < 1)) continue;
    const col = Math.floor(d.src.x + fx * d.src.width);
    const row = Math.floor(d.src.y + fy * d.src.height);
    if (col < 0 || col >= d.cols || row < 0 || row >= d.rows) throw new Error('fog source rect runs off the image');
    const i = (row * d.cols + col) * 4;
    const alpha = d.pixels[i + 3]! / 255;
    if (alpha > color[3]) color = [d.pixels[i]!, d.pixels[i + 1]!, d.pixels[i + 2]!, alpha];
  }
  return color;
}

/** The fog opacity drawn over the screen point `(sx, sy)` (0 where clear). */
function fogAlphaAt(draws: readonly DrawnFog[], sx: number, sy: number): number {
  return fogColorAt(draws, sx, sy)[3];
}

describe('renderFrame with fog', () => {
  it('hides an enemy dot that no friendly unit can see', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const local = createDot({ id: 1, side: 'A', pos: { x: 20, y: 40 } });
    const enemy = createDot({ id: 2, side: 'B', pos: { x: 160, y: 60 } });
    const fog = new FogField({ ...FOG_OPTS, localTeam: 'A' });
    fog.update([local, enemy]);
    const state: RenderState = { dots: [local, enemy], capturePoints: [], obstacles: [] };

    renderFrame(ctx, state, cam, VIEWPORT, fog);

    const circles = drawnCircles(calls);
    const localScreen = worldToScreen(cam, { x: 20, y: 40 });
    const enemyScreen = worldToScreen(cam, { x: 160, y: 60 });
    // Your own dot is drawn; the unseen enemy is culled entirely.
    expect(nearPoint(circles, localScreen.x, localScreen.y)).toBeDefined();
    expect(nearPoint(circles, enemyScreen.x, enemyScreen.y)).toBeUndefined();
  });

  it('shows an enemy dot inside a friendly unit’s vision', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const local = createDot({ id: 1, side: 'A', pos: { x: 20, y: 40 } });
    const enemy = createDot({ id: 2, side: 'B', pos: { x: 30, y: 45 } }); // ~11 < 20
    const fog = new FogField({ ...FOG_OPTS, localTeam: 'A' });
    fog.update([local, enemy]);
    const state: RenderState = { dots: [local, enemy], capturePoints: [], obstacles: [] };

    renderFrame(ctx, state, cam, VIEWPORT, fog);

    const enemyScreen = worldToScreen(cam, { x: 30, y: 45 });
    expect(nearPoint(drawnCircles(calls), enemyScreen.x, enemyScreen.y)).toBeDefined();
  });

  it('draws a capture point’s arena ring out of sight from the first frame', () => {
    const cam = camera();
    const { ctx, calls } = createRecorder();
    const point = createCapturePoint({ pos: { x: 100, y: 50 }, owner: 'A' });
    const local = createDot({ id: 1, side: 'A', pos: { x: 20, y: 40 } }); // never sees (100,50)
    const fog = new FogField({ ...FOG_OPTS, localTeam: 'A' });
    fog.update([local]);
    const state: RenderState = { dots: [local], capturePoints: [point], obstacles: [] };

    renderFrame(ctx, state, cam, VIEWPORT, fog);

    // The map is known: objectives show even where no friendly unit can see.
    const pScreen = worldToScreen(cam, { x: 100, y: 50 });
    const rings = drawnCircles(calls).filter(
      (c) => c.type === 'stroke' && Math.abs(c.x - pScreen.x) < 0.5 && Math.abs(c.y - pScreen.y) < 0.5,
    );
    expect(rings.length).toBeGreaterThan(0);
  });
});

describe('renderFog', () => {
  it('dims ground out of current sight to a partial veil', () => {
    const cam = camera();
    const { surface, draws } = recordFog();
    const fog = new FogField({ ...FOG_OPTS, localTeam: 'A' });
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 100, y: 50 } })]); // reveal around here
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 20, y: 40 } })]); // walk away → shrouded

    // Precondition: the ground is not currently seen.
    expect(fog.stateAtPoint({ x: 100, y: 50 })).toBe('seen');

    renderFog(surface, fog, [], cam);

    const seen = worldToScreen(cam, { x: 100, y: 50 });
    const [, , , shroudAlpha] = fogColorAt(draws, seen.x, seen.y);
    // A clearly-visible veil, but less than fully opaque.
    expect(shroudAlpha).toBeGreaterThan(0);
    expect(shroudAlpha).toBeLessThan(1);
  });

  it('leaves the center of current vision clear (no overlay over it)', () => {
    const cam = camera();
    const { surface, draws } = recordFog();
    const fog = new FogField({ ...FOG_OPTS, localTeam: 'A' });
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 100, y: 50 } })]);

    renderFog(surface, fog, [], cam);

    const seen = worldToScreen(cam, { x: 100, y: 50 });
    expect(fogAlphaAt(draws, seen.x, seen.y)).toBe(0);
  });

  it('fades the vision edge as a gradient — fog deepens toward the rim', () => {
    const cam = camera();
    const { surface, draws } = recordFog();
    // Fine cells so the ramp resolves across several cells near the edge.
    const fog = new FogField({ world: WORLD, localTeam: 'A', visionRadius: 20, cellSize: 2, edgeSoftness: 8 });
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 100, y: 50 } })]);

    renderFog(surface, fog, [], cam);

    // Two points both inside vision but at different distances from the source: the
    // one nearer the rim is fogged more heavily than the one nearer the center, and
    // both are partial (a smooth ramp, not a hard clear/opaque step).
    const inner = worldToScreen(cam, { x: 115, y: 50 }); // 15 from center
    const outer = worldToScreen(cam, { x: 118, y: 50 }); // 18 from center
    const innerAlpha = fogAlphaAt(draws, inner.x, inner.y);
    const outerAlpha = fogAlphaAt(draws, outer.x, outer.y);
    expect(outerAlpha).toBeGreaterThan(innerAlpha);
    expect(innerAlpha).toBeGreaterThan(0);
    expect(outerAlpha).toBeLessThan(1);
  });

  it('never covers a capture point, even out of sight', () => {
    const cam = camera();
    const { surface, draws } = recordFog();
    // Neutral so it grants no vision of its own — it can genuinely fall into shroud.
    const point = createCapturePoint({ pos: { x: 100, y: 50 }, owner: null });
    const fog = new FogField({ ...FOG_OPTS, localTeam: 'A' });
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 20, y: 40 } })], [point]); // never sees (100,50)

    // Precondition: the point is not currently seen.
    expect(fog.stateAtPoint({ x: 100, y: 50 })).toBe('seen');

    renderFog(surface, fog, [point], cam);

    const pScreen = worldToScreen(cam, { x: 100, y: 50 });
    expect(fogAlphaAt(draws, pScreen.x, pScreen.y)).toBe(0);
    // ...while shrouded ground beyond the arena is still veiled.
    const beyond = worldToScreen(cam, { x: 100 + point.radius + 10, y: 50 });
    expect(fogAlphaAt(draws, beyond.x, beyond.y)).toBeGreaterThan(0);
  });

  it('projects the overlay through a flipped (team-B) camera', () => {
    const plain = camera();
    const flipped = fitCamera(WORLD, VIEWPORT, 0, true);
    const fog = new FogField({ ...FOG_OPTS, localTeam: 'B' });
    fog.update([createDot({ id: 1, side: 'B', pos: { x: 30, y: 20 } })]); // off-centre on both axes
    const plainDraw = recordFog();
    const flippedDraw = recordFog();

    renderFog(plainDraw.surface, fog, [], plain);
    renderFog(flippedDraw.surface, fog, [], flipped);

    // Every world point shows the same fog under either camera, wherever each puts it.
    let clear = 0;
    for (let x = 1; x < WORLD.width; x += 6) {
      for (let y = 1; y < WORLD.height; y += 6) {
        const a = worldToScreen(plain, { x, y });
        const b = worldToScreen(flipped, { x, y });
        const alpha = fogAlphaAt(plainDraw.draws, a.x, a.y);
        expect(fogAlphaAt(flippedDraw.draws, b.x, b.y)).toBe(alpha);
        if (alpha === 0) clear++;
      }
    }
    expect(clear).toBeGreaterThan(0);
  });

  it('follows a zoomed and panned camera', () => {
    const fit = camera();
    const cam = { ...fit, scale: fit.scale * 3, offsetX: -500, offsetY: -200 };
    const { surface, draws } = recordFog();
    const fog = new FogField({ ...FOG_OPTS, localTeam: 'A' });
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 100, y: 50 } })]);

    renderFog(surface, fog, [], cam);

    const seen = worldToScreen(cam, { x: 100, y: 50 });
    const unseen = worldToScreen(cam, { x: 140, y: 50 });
    expect(fogAlphaAt(draws, seen.x, seen.y)).toBe(0);
    expect(fogAlphaAt(draws, unseen.x, unseen.y)).toBeCloseTo(FOG_SHROUD_ALPHA, 2);
  });

  it('fogs ground again once the capture point that kept it clear is gone', () => {
    const cam = camera();
    const point = createCapturePoint({ pos: { x: 100, y: 50 }, owner: null });
    const fog = new FogField({ ...FOG_OPTS, localTeam: 'A' });
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 100, y: 50 } })], [point]);
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 20, y: 40 } })], [point]); // walk away → shrouded
    renderFog(recordFog().surface, fog, [point], cam);
    const { surface, draws } = recordFog();

    renderFog(surface, fog, [], cam);

    const where = worldToScreen(cam, { x: 100, y: 50 });
    expect(fogAlphaAt(draws, where.x, where.y)).toBeGreaterThan(0);
  });

  it('keeps the overlay on the map: none spills into the letterbox bars', () => {
    // 101 high does not divide into 4-unit cells, so the last row is a partial cell beside a bar.
    const world = { width: 200, height: 101 };
    for (const flip of [false, true]) {
      const cam = fitCamera(world, { width: 800, height: 600 }, 0, flip);
      const { surface, draws } = recordFog();
      const fog = new FogField({ ...FOG_OPTS, world, localTeam: 'A' }); // nothing in sight yet

      renderFog(surface, fog, [], cam);

      const topLeft = worldToScreen(cam, { x: 0, y: 0 });
      const bottomRight = worldToScreen(cam, { x: 200, y: 101 });
      const top = Math.min(topLeft.y, bottomRight.y);
      const bottom = Math.max(topLeft.y, bottomRight.y);
      const midX = 400;
      expect(fogAlphaAt(draws, midX, top + 1)).toBeCloseTo(FOG_SHROUD_ALPHA, 2);
      expect(fogAlphaAt(draws, midX, bottom - 1)).toBeCloseTo(FOG_SHROUD_ALPHA, 2);
      expect(fogAlphaAt(draws, midX, top - 1)).toBe(0);
      expect(fogAlphaAt(draws, midX, bottom + 1)).toBe(0);
    }
  });

  it('lines a partial last column up with the ground under it', () => {
    // 201 wide in 4-unit cells: the image must stretch only the world's 50.25 columns
    // over the map, or the cells drift out of line toward the far edge.
    const world = { width: 201, height: 100 };
    for (const flip of [false, true]) {
      const cam = fitCamera(world, VIEWPORT, 0, flip);
      const { surface, draws } = recordFog();
      const fog = new FogField({ world, localTeam: 'A', visionRadius: 6, cellSize: 4, edgeSoftness: 1 });
      fog.update([createDot({ id: 1, side: 'A', pos: { x: 190, y: 50 } })]);

      renderFog(surface, fog, [], cam);

      const lastClear = worldToScreen(cam, { x: 195.5, y: 50 });
      const firstUnseen = worldToScreen(cam, { x: 197.5, y: 50 });
      expect(fogAlphaAt(draws, lastClear.x, lastClear.y)).toBe(0);
      expect(fogAlphaAt(draws, firstUnseen.x, firstUnseen.y)).toBeCloseTo(FOG_SHROUD_ALPHA, 2);
    }
  });

  it('draws the overlay in one image draw, however many fog cells there are', () => {
    // The frame-rate contract: a 280 × 190-cell map costs one draw, not one per cell.
    const world = { width: 560, height: 380 };
    const { surface, draws } = recordFog();
    const fog = new FogField({ world, localTeam: 'A', cellSize: 2 });

    renderFog(surface, fog, [], fitCamera(world, { width: 2560, height: 1440 }));

    expect(draws).toHaveLength(1);
  });
});

describe('flank pressure visibility', () => {
  it('outlines the affected formation once, including raster art', () => {
    const { ctx, calls } = createRecorder();
    ctx.fillText = () => {};
    ctx.font = '12px serif';
    ctx.textAlign = 'left';
    const dots = [20, 22].map((x, id) => ({
      ...createDot({ id, side: 'A', pos: { x, y: 40 } }), cohesionLoss: 0.5, cohesionGroupId: 1,
    }));
    const cam = fitCamera(WORLD, VIEWPORT, 56);
    renderFrame(ctx, { dots, obstacles: [], capturePoints: [] }, cam, VIEWPORT, undefined,
      { ground() {}, obstacle: () => false, dot: () => true });
    expect(calls.filter(c => c.method === 'stroke')).toHaveLength(1);
    expect(ctx.font).toBe('12px serif');
    expect(ctx.textAlign).toBe('left');
  });

  it('does not outline or pulse hidden enemy formations', () => {
    const { ctx, calls } = createRecorder();
    const labels: string[] = [];
    ctx.fillText = text => labels.push(text);
    const enemies = [100, 102].map((x, id) => ({
      ...createDot({ id, side: 'B', pos: { x, y: 50 } }),
      cohesionLoss: 1, cohesionGroupId: 1,
    }));
    const fog = new FogField({ world: WORLD, localTeam: 'A' });
    renderFrame(ctx, { dots: enemies, obstacles: [], capturePoints: [], getElapsed: () => 0.9 }, camera(), VIEWPORT, fog);
    expect(labels).toEqual([]);
    expect(drawnCircles(calls)).toEqual([]);
    expect(calls.some(c => c.method === 'stroke')).toBe(false);
  });
});

it('borders a group, but not two separate stragglers', () => {
  const { ctx, calls } = createRecorder();
  const dots = [20, 22].map((x, id) => ({ ...createDot({ id, side: 'A', pos: { x, y: 40 } }),
    cohesionGroupId: 1, cohesionLoss: 0 }));
  const state = { dots, capturePoints: [], obstacles: [] };
  renderFrame(ctx, state, camera(), VIEWPORT);
  expect(calls.some(c => c.method === 'stroke')).toBe(true);
  calls.length = 0;
  dots[1]!.cohesionGroupId = 2;
  renderFrame(ctx, state, camera(), VIEWPORT);
  expect(calls.some(c => c.method === 'stroke')).toBe(false);
});

it('pulses disrupted units together over raster art while unaffected units stay steady', () => {
  const { ctx, calls } = createRecorder();
  let now = 0;
  const dots = [20, 22, 24].map((x, id) => ({ ...createDot({ id, side: 'A', pos: { x, y: 40 } }),
    cohesionGroupId: 1, cohesionLoss: id < 2 ? 1 : 0 }));
  const state = { dots, capturePoints: [], obstacles: [], getElapsed: () => now };
  const art = { ground() {}, obstacle: () => false, dot: () => true };
  const disrupted = dots.slice(0, 2).map((d) => worldToScreen(camera(), d.pos).x);
  let pulsed = false;
  for (let t = 0; t <= 3; t += 0.1) {
    now = t;
    calls.length = 0;
    renderFrame(ctx, state, camera(), VIEWPORT, undefined, art);
    const pulses = drawnCircles(calls);
    if (pulses.length === 0) continue;
    pulsed = true;
    expect(pulses.map((c) => c.x).sort((a, b) => a - b)).toEqual(
      disrupted.map((x) => expect.closeTo(x, 6)),
    );
  }
  expect(pulsed).toBe(true);
});

describe('renderSightRings', () => {
  const cam = fitCamera({ width: 200, height: 100 }, { width: 800, height: 400 }, 0);
  const watchman = () => ({ ...createDot({ id: 2, side: 'B', pos: { x: 100, y: 50 } }), entityId: 'gate-guard' });

  it('rings each named watchman at the distance he sees, dashed while no foe is inside and solid once one is', () => {
    const ring = { entityId: 'gate-guard', radius: 14, watches: 'A' };
    const drawn = (dots: ReturnType<typeof createDot>[]) => {
      const { ctx, calls } = createRecorder();
      renderSightRings(ctx, dots, [ring], cam);
      return { strokes: drawnCircles(calls).filter((c) => c.type === 'stroke'), dashes: calls.filter((c) => c.method === 'setLineDash').map((c) => c.args) };
    };

    const quiet = drawn([watchman(), createDot({ id: 1, side: 'A', pos: { x: 100, y: 80 } })]);
    expect(quiet.strokes).toHaveLength(1);
    expect(quiet.strokes[0]!.r).toBeCloseTo(worldLengthToScreen(cam, 14));
    expect(quiet.strokes[0]!.x).toBeCloseTo(worldToScreen(cam, { x: 100, y: 50 }).x);
    expect(quiet.dashes.some((d) => d.length > 0)).toBe(true);

    const seen = drawn([watchman(), createDot({ id: 1, side: 'A', pos: { x: 100, y: 60 } })]);
    expect(seen.strokes).toHaveLength(1);
    expect(seen.strokes[0]!.lineWidth).toBeGreaterThan(quiet.strokes[0]!.lineWidth!);
    expect(seen.dashes.every((d) => d.length === 0)).toBe(true);

    // Only the watched side counts: a wild animal or one of his own inside leaves it quiet.
    const own = drawn([watchman(), createDot({ id: 4, side: 'B', pos: { x: 100, y: 60 } }), { ...createDot({ id: 5, side: 'A', pos: { x: 102, y: 52 } }), wild: true }]);
    expect(own.strokes[0]!.lineWidth).toBe(quiet.strokes[0]!.lineWidth);
  });

  it('draws no ring for a watchman who is dead, unnamed, or out of the viewer’s sight', () => {
    const { ctx, calls } = createRecorder();
    const fog = new FogField({ world: { width: 200, height: 100 }, localTeam: 'A' });
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 10, y: 10 } })]);

    renderSightRings(ctx, [{ ...watchman(), hp: 0 }, { ...watchman(), id: 3, entityId: 'other' }], [{ entityId: 'gate-guard', radius: 14, watches: 'A' }], cam);
    renderSightRings(ctx, [watchman()], [{ entityId: 'gate-guard', radius: 14, watches: 'A' }], cam, fog);

    expect(drawnCircles(calls)).toEqual([]);
  });
});

describe('renderShieldRings', () => {
  const cam = fitCamera({ width: 200, height: 100 }, { width: 800, height: 400 }, 0);
  const vip = () => createDot({ id: 1, side: 'A', role: 'civilian', pos: { x: 100, y: 50 }, shield: { radius: 10, guards: 2 } });
  const guard = (id: number, x: number) => createDot({ id, side: 'A', pos: { x, y: 50 } });
  const drawn = (dots: ReturnType<typeof createDot>[]) => {
    const { ctx, calls } = createRecorder();
    renderShieldRings(ctx, dots, cam);
    return { strokes: drawnCircles(calls).filter((c) => c.type === 'stroke'), dashes: calls.filter((c) => c.method === 'setLineDash').map((c) => c.args) };
  };

  it('rings a shielded unit at its shield radius, dashed while too few of ours stand inside and solid once enough do', () => {
    const open = drawn([vip(), guard(2, 105), guard(3, 130)]);
    const shut = drawn([vip(), guard(2, 105), guard(3, 95)]);

    expect(open.strokes).toHaveLength(1);
    expect(open.strokes[0]!.r).toBeCloseTo(worldLengthToScreen(cam, 10));
    expect(open.strokes[0]!.x).toBeCloseTo(worldToScreen(cam, { x: 100, y: 50 }).x);
    expect(open.dashes.some((d) => d.length > 0)).toBe(true);
    expect(shut.strokes).toHaveLength(1);
    expect(shut.strokes[0]!.lineWidth).toBeGreaterThan(open.strokes[0]!.lineWidth!);
    expect(shut.dashes.every((d) => d.length === 0)).toBe(true);
  });

  it('counts only living fighters of his own side as his guard, and rings no dead or unshielded unit', () => {
    const foes = drawn([vip(), createDot({ id: 2, side: 'B', pos: { x: 104, y: 50 } }), createDot({ id: 3, side: 'B', pos: { x: 96, y: 50 } })]);
    const dead = drawn([vip(), { ...guard(2, 104), hp: 0 }, guard(3, 96)]);
    const none = drawn([{ ...vip(), hp: 0 }, guard(2, 104), guard(3, 96)]);

    expect(foes.dashes.some((d) => d.length > 0)).toBe(true);
    expect(dead.dashes.some((d) => d.length > 0)).toBe(true);
    expect(none.strokes).toEqual([]);
  });
});

describe('trains', () => {
  const TRAIN = {
    kind: 'train' as const,
    points: [{ x: 0, y: 50 }, { x: 200, y: 50 }],
    timerId: 'line',
    firstSeconds: 2,
    everySeconds: 20,
    count: 1,
    travelSeconds: 10,
  };
  const cam = fitCamera({ width: 200, height: 100 }, { width: 800, height: 400 }, 0);
  /** Every path point the frame drew within a few pixels of a world point. */
  const drawnNear = (calls: RecordedCall[], p: { x: number; y: number }) => {
    const s = worldToScreen(cam, p);
    return calls.filter((c) => (c.method === 'moveTo' || c.method === 'lineTo') && Math.hypot(c.args[0]! - s.x, c.args[1]! - s.y) < 24);
  };
  const frameAt = (runTicks: number | undefined) => {
    const { ctx, calls } = createRecorder();
    renderFrame(ctx, { dots: [], capturePoints: [], obstacles: [], scenery: [TRAIN], ...(runTicks === undefined ? {} : { getTimerRun: () => runTicks }) }, cam, { width: 800, height: 400 });
    return calls;
  };

  it('draws a train where its timer’s run has brought it along the track, and nothing there before it comes', () => {
    expect(drawnNear(frameAt(4 * 60), { x: 36, y: 50 }).length).toBeGreaterThan(0);
    expect(drawnNear(frameAt(60), { x: 36, y: 50 })).toEqual([]);
    expect(drawnNear(frameAt(undefined), { x: 36, y: 50 })).toEqual([]);
  });

  it('draws a boat where its timer’s run has brought it along its course, as one hull with no wagons behind', () => {
    const frame = (scenery: (typeof TRAIN & { vehicle?: 'boat' })[]) => {
      const { ctx, calls } = createRecorder();
      renderFrame(ctx, { dots: [], capturePoints: [], obstacles: [], scenery, getTimerRun: () => 4 * 60 }, cam, { width: 800, height: 400 });
      return calls;
    };
    const boat = frame([{ ...TRAIN, vehicle: 'boat' }]);

    expect(drawnNear(boat, { x: 36, y: 50 }).length).toBeGreaterThan(0);
    // Where a train's last wagon runs, the boat has nothing.
    expect(drawnNear(frame([TRAIN]), { x: 6, y: 50 }).length).toBeGreaterThan(0);
    expect(drawnNear(boat, { x: 6, y: 50 })).toEqual([]);
  });
});

describe('bridge and lookout illustrations', () => {
  const viewport = { width: 400, height: 400 };
  const cam = fitCamera({ width: 100, height: 100 }, viewport, 0);
  const bridge = { kind: 'bridge' as const, pos: { x: 50, y: 50 }, width: 24, height: 8 };

  it('draws bridge parapets over the terrain and under soldiers', () => {
    const { ctx, calls } = createRecorder();
    renderFrame(ctx, { dots: [createDot({ id: 1, side: 'A', pos: { x: 50, y: 50 } })], capturePoints: [],
      obstacles: [createObstacle({ pos: { x: 40, y: 50 }, radius: 6, appearance: 'water' })], scenery: [bridge] }, cam, viewport);
    const terrain = calls.findIndex(c => c.method === 'fill' && c.fillStyle === COLORS.obstacle);
    const parapets = calls.findIndex(c => c.method === 'stroke');
    const soldier = calls.findIndex(c => c.method === 'fill' && c.fillStyle === healthShade('A', 1));
    expect(parapets).toBeGreaterThan(terrain);
    expect(parapets).toBeLessThan(soldier);
    const edges = calls.filter(c => c.method === 'moveTo' || c.method === 'lineTo');
    const xs = edges.map(c => c.args[0]!);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(worldLengthToScreen(cam, bridge.width), 0);
  });

  it('shows intact spans only while their closing obstacle is switched off', () => {
    const scenery = [{ ...bridge, closedBy: 'rubble' }];
    const paint = (inactive: boolean) => {
      const { ctx, calls } = createRecorder();
      renderFrame(ctx, { dots: [], capturePoints: [], scenery,
        obstacles: [createObstacle({ id: 'rubble', pos: bridge.pos, radius: 5, inactive })] }, cam, viewport);
      return calls.filter(c => c.method === 'stroke').length;
    };
    expect(paint(true)).toBeGreaterThan(0);
    expect(paint(false)).toBe(0);
  });

  it('turns a north-south bridge with the flipped camera', () => {
    const paint = (flip: boolean) => {
      const { ctx, calls } = createRecorder();
      renderFrame(ctx, { dots: [], obstacles: [], capturePoints: [],
        scenery: [{ ...bridge, pos: { x: 30, y: 40 }, angle: Math.PI / 2 }] }, { ...cam, flip }, viewport);
      return calls.filter(c => c.method === 'moveTo' || c.method === 'lineTo').map(c => c.args);
    };
    const forward = paint(false), flipped = paint(true);
    expect(forward.length).toBeGreaterThan(0);
    const xs = forward.map(p => p[0]!), ys = forward.map(p => p[1]!);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(Math.max(...xs) - Math.min(...xs));
    expect(flipped.length).toBe(forward.length);
    for (let i = 0; i < forward.length; i++) {
      expect(flipped[i]![0]).toBeCloseTo(viewport.width - forward[i]![0]!);
      expect(flipped[i]![1]).toBeCloseTo(viewport.height - forward[i]![1]!);
    }
  });
});

it('loads and clones visible bridge and cottage scenery without blocking their ground', () => {
  const raw = JSON.stringify({ version: 1, bounds: { width: 100, height: 100 }, symmetry: 'none', entities: [],
    presentation: { id: 'crossing', name: 'Crossing', description: '', scenery: [
      { kind: 'bridge', pos: { x: 50, y: 50 }, width: 22, height: 8, angle: Math.PI / 2 },
      { kind: 'cottage', pos: { x: 70, y: 30 }, width: 12, height: 10 },
    ] } });
  const result = parseMapData(raw);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  for (const map of [result.map, cloneMapData(result.map)]) {
    const { ctx, calls } = createRecorder();
    const viewport = { width: 400, height: 400 };
    const cam = fitCamera({ width: 100, height: 100 }, viewport, 0);
    renderFrame(ctx, { dots: [], capturePoints: [], obstacles: obstaclesOf(map), scenery: map.presentation?.scenery }, cam, viewport);
    const bridge = worldToScreen(cam, { x: 50, y: 50 });
    const cottage = worldToScreen(cam, { x: 70, y: 30 });
    const vertices = calls.filter(c => c.method === 'moveTo' || c.method === 'lineTo').map(c => c.args);
    const span = vertices.filter(p => Math.abs(p[0]! - bridge.x) < 40 && Math.abs(p[1]! - bridge.y) < 50);
    expect(span.length).toBeGreaterThan(0);
    const xs = span.map(p => p[0]!), ys = span.map(p => p[1]!);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(Math.max(...xs) - Math.min(...xs));
    expect(vertices.some(p => Math.hypot(p[0]! - cottage.x, p[1]! - cottage.y) < 30)).toBe(true);
    for (const p of [{ x: 50, y: 50 }, { x: 70, y: 30 }]) {
      expect(obstaclesOf(map).some(o => footprintBlocksPoint(o.footprint, o.pos, p.x, p.y, 0))).toBe(false);
    }
  }
});

describe('abbey architecture', () => {
  const cam = camera();
  const frame = (obstacles: ReturnType<typeof createObstacle>[]) => {
    const { ctx, calls } = createRecorder();
    renderFrame(ctx, { dots: [], capturePoints: [], obstacles }, cam, VIEWPORT);
    return calls;
  };
  /** Whether a stroked line passes within two pixels of a world point. */
  const strokedAt = (calls: readonly RecordedCall[], p: { x: number; y: number }) => {
    const q = worldToScreen(cam, p);
    const near = (a: RecordedCall, b: RecordedCall) => {
      const [ax, ay, bx, by] = [a.args[0]!, a.args[1]!, b.args[0]!, b.args[1]!];
      const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((q.x - ax) * (bx - ax) + (q.y - ay) * (by - ay)) / len2));
      return Math.hypot(ax + (bx - ax) * t - q.x, ay + (by - ay) * t - q.y) < 2;
    };
    let path: RecordedCall[] = [];
    for (const c of calls) {
      if (c.method === 'beginPath') path = [];
      else if (c.method === 'moveTo' || c.method === 'lineTo') path.push(c);
      else if (c.method === 'stroke' && path.some((v, i) => i > 0 && near(path[i - 1]!, v))) return true;
    }
    return false;
  };

  it('joins a crossing range seamlessly: one range’s walls are not drawn across the other’s roof', () => {
    const nave = createObstacle({ pos: { x: 100, y: 50 }, appearance: 'church', footprint: { kind: 'rect', halfWidth: 4.5, halfHeight: 12, axis: { x: 1, y: 0 } } });
    const transept = createObstacle({ pos: { x: 100, y: 50 }, appearance: 'church', footprint: { kind: 'rect', halfWidth: 9, halfHeight: 3.5, axis: { x: 1, y: 0 } } });
    const calls = frame([nave, transept]);

    expect(strokedAt(calls, { x: 104.5, y: 40 })).toBe(true);
    expect(strokedAt(calls, { x: 104.5, y: 48 })).toBe(false);
  });
});

describe('overhead stone walls', () => {
  it.each([
    { name: 'horizontal', width: 12, height: 2, axis: { x: 1, y: 0 }, flip: false },
    { name: 'tall', width: 2, height: 12, axis: { x: 1, y: 0 }, flip: false },
    { name: 'diagonal', width: 12, height: 2, axis: normalize({ x: 1, y: 1 }), flip: false },
    { name: 'flipped diagonal', width: 12, height: 2, axis: normalize({ x: 1, y: 1 }), flip: true },
  ])('draws a $name cap on its footprint', ({ width, height, axis, flip }) => {
    const { ctx, calls } = createRecorder();
    const cam = { ...camera(), flip };
    const wall = createObstacle({ pos: { x: 100, y: 50 }, appearance: 'stone-wall',
      footprint: { kind: 'rect', halfWidth: width, halfHeight: height, axis } });
    renderFrame(ctx, { dots: [], capturePoints: [], obstacles: [wall] }, cam, VIEWPORT);

    const fill = calls.find(c => c.method === 'fill');
    expect(fill).toBeDefined();
    const cap = filledPolygon(calls, fill!.fillStyle)!;
    for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const expected = worldToScreen(cam, { x: 100 + axis.x * u! * width - axis.y * v! * height,
        y: 50 + axis.y * u! * width + axis.x * v! * height });
      expect(cap.some(p => Math.hypot(p.x - expected.x, p.y - expected.y) < 1e-6)).toBe(true);
    }
  });

  it('gives circular wall pieces a filled architectural cap and pencil perimeter', () => {
    const { ctx, calls } = createRecorder();
    const cam = camera();
    const wall = createObstacle({ pos: { x: 100, y: 50 }, radius: 6, appearance: 'stone-wall' });
    renderFrame(ctx, { dots: [], capturePoints: [], obstacles: [wall] }, cam, VIEWPORT);
    const arc = calls.find(c => c.method === 'arc');
    expect(arc!.args.slice(0, 3)).toEqual([400, 200, 24]);
    expect(calls.some(c => c.method === 'stroke')).toBe(true);
    expect(calls.some(c => c.method === 'fill')).toBe(true);
  });

  it('leaves a switched-off masonry gate as open ground', () => {
    const { ctx, calls } = createRecorder();
    const gate = createObstacle({ pos: { x: 100, y: 50 }, radius: 6, appearance: 'stone-wall', inactive: true });
    renderFrame(ctx, { dots: [], capturePoints: [], obstacles: [gate] }, camera(), VIEWPORT);
    const empty = createRecorder();
    renderFrame(empty.ctx, { dots: [], capturePoints: [], obstacles: [] }, camera(), VIEWPORT);
    expect(calls).toEqual(empty.calls);
  });
});

describe('earthworks', () => {
  const cam = camera();
  const frame = (obstacles: ReturnType<typeof createObstacle>[]) => {
    const { ctx, calls } = createRecorder();
    renderFrame(ctx, { dots: [], capturePoints: [], obstacles }, cam, VIEWPORT);
    return calls;
  };
  /** A bank 24 long and 3 wide along `axis`, centred on (100, 50). */
  const bank = (axis = { x: 1, y: 0 }, inactive = false) =>
    createObstacle({ pos: { x: 100, y: 50 }, appearance: 'earthwork', inactive, footprint: { kind: 'rect', halfWidth: 12, halfHeight: 1.5, axis } });

  it('fills the bank on its footprint', () => {
    const calls = frame([bank()]);
    const fills = calls.filter((c) => c.method === 'fill').map((c) => c.fillStyle);
    const corners = [[-12, -1.5], [12, -1.5], [12, 1.5], [-12, 1.5]].map(([u, v]) => worldToScreen(cam, { x: 100 + u!, y: 50 + v! }));

    expect(fills.some((f) => {
      const polygon = filledPolygon(calls, f) ?? [];
      return corners.every((c) => polygon.some((p) => Math.hypot(p.x - c.x, p.y - c.y) < 0.5));
    })).toBe(true);
  });

  it('leaves a switched-off earthwork as open ground', () => {
    expect(frame([bank({ x: 1, y: 0 }, true)])).toEqual(frame([]));
  });
});

describe('refused orders', () => {
  it('pencils a ring and a cross over an empty grab in the refusal red, with no route drawn', () => {
    const { ctx, calls } = createRecorder();
    renderRefusal(ctx, { kind: 'empty', center: { x: 20, y: 40 }, radius: 5, age: 0.1 }, camera());
    const at = worldToScreen(camera(), { x: 20, y: 40 });
    const red = painted(calls).filter((p) => p.style.startsWith('rgba(196, 48, 43'));
    const r = Math.max(10, worldLengthToScreen(camera(), 5));
    expect(red.some((p) => p.op === 'fill' && p.points.every((q) => Math.abs(distance(q, at) - r) < r * 0.3))).toBe(true);
    expect(red.some((p) => p.op === 'fill' && p.points.some((q) => distance(q, at) < 3))).toBe(true);
  });

  it('fades the cue out after a moment', () => {
    const { ctx, calls } = createRecorder();
    renderRefusal(ctx, { kind: 'locked', center: { x: 20, y: 40 }, radius: 5, age: 5 }, camera());
    expect(calls.filter(c => c.method === 'stroke' || c.method === 'fill')).toHaveLength(0);
  });
});

describe('lock badges', () => {
  const big = fitCamera({ width: 100, height: 100 }, { width: 1000, height: 1000 });
  it('puts a badge beside each unit it is given', () => {
    const marcher = createDot({ id: 1, side: 'A', pos: { x: 20, y: 20 }, scripted: true });
    const guard = createDot({ id: 2, side: 'A', pos: { x: 60, y: 60 } });
    const { ctx, calls } = createRecorder();
    renderLockBadges(ctx, [marcher, guard], big);
    const near = (x: number, y: number) => calls.some(c => (c.method === 'arc' || c.method === 'fillRect')
      && Math.hypot(c.args[0]! - x, c.args[1]! - y) < 25);
    expect(near(200, 200)).toBe(true);
    expect(near(600, 600)).toBe(true);
    expect(near(800, 200)).toBe(false);
  });

  it('leaves badges off when units are too small on screen to carry one', () => {
    const tiny = fitCamera({ width: 100, height: 100 }, { width: 100, height: 100 });
    const { ctx, calls } = createRecorder();
    renderLockBadges(ctx, [createDot({ id: 1, side: 'A', pos: { x: 20, y: 20 }, scripted: true })], tiny);
    expect(calls).toHaveLength(0);
  });
});

describe('fights readable at whole-map zoom', () => {
  /** World 400×400 into a 200×200 viewport: a radius-1 dot is half a pixel. */
  const fit = fitCamera({ width: 400, height: 400 }, { width: 200, height: 200 });
  /** Close up: a radius-1 dot is 10 px. */
  const close = fitCamera({ width: 20, height: 20 }, { width: 200, height: 200 });

  /** Fills made after an arc centred at (x, y) since the last beginPath, with their style. */
  function fillsCovering(calls: readonly RecordedCall[], x: number, y: number): { style: string; r: number }[] {
    const out: { style: string; r: number }[] = [];
    let arcs: number[][] = [];
    for (const c of calls) {
      if (c.method === 'beginPath') arcs = [];
      else if (c.method === 'arc') arcs.push([...c.args]);
      else if (c.method === 'fill') {
        for (const a of arcs) if (Math.hypot(a[0]! - x, a[1]! - y) < 0.5) out.push({ style: c.fillStyle, r: a[2]! });
      }
    }
    return out;
  }

  it('never draws a soldier smaller than a readable minimum, whatever the zoom', () => {
    const dot = createDot({ id: 1, side: 'A', pos: { x: 200, y: 200 } });
    const { ctx, calls } = createRecorder();
    renderFrame(ctx, { dots: [dot], capturePoints: [], obstacles: [] }, fit, { width: 200, height: 200 });
    const p = worldToScreen(fit, dot.pos);
    const body = fillsCovering(calls, p.x, p.y).filter(f => f.style === teamColor('A'));
    expect(body.length).toBeGreaterThan(0);
    expect(Math.min(...body.map(f => f.r))).toBeGreaterThanOrEqual(2);
  });

  it('keeps a soldier its true size when zoomed in', () => {
    const dot = createDot({ id: 1, side: 'A', pos: { x: 10, y: 10 } });
    const { ctx, calls } = createRecorder();
    renderFrame(ctx, { dots: [dot], capturePoints: [], obstacles: [] }, close, { width: 200, height: 200 });
    const p = worldToScreen(close, dot.pos);
    const body = fillsCovering(calls, p.x, p.y).filter(f => f.style === teamColor('A'));
    expect(body.map(f => f.r)).toContain(worldLengthToScreen(close, dot.radius));
  });

  it('wraps small soldiers in a soft halo of their side colour, drawn before them', () => {
    const blue = createDot({ id: 1, side: 'A', pos: { x: 200, y: 200 } });
    const red = createDot({ id: 2, side: 'B', pos: { x: 204, y: 200 } });
    const { ctx, calls } = createRecorder();
    renderFrame(ctx, { dots: [blue, red], capturePoints: [], obstacles: [] }, fit, { width: 200, height: 200 });
    for (const [dot, side] of [[blue, 'A'], [red, 'B']] as const) {
      const p = worldToScreen(fit, dot.pos);
      const fills = fillsCovering(calls, p.x, p.y);
      const [r, g, b] = [1, 3, 5].map(o => parseInt(teamColor(side).slice(o, o + 2), 16));
      const halo = fills.findIndex(f => f.style.replace(/\s/g, '').startsWith(`rgba(${r},${g},${b},`));
      const body = fills.findIndex(f => f.style === teamColor(side));
      expect(halo).toBeGreaterThanOrEqual(0);
      expect(halo).toBeLessThan(body);
      expect(fills[halo]!.r).toBeGreaterThan(fills[body]!.r);
    }
  });

  it('draws no halo when soldiers are big enough to read', () => {
    const dot = createDot({ id: 1, side: 'A', pos: { x: 10, y: 10 } });
    const { ctx, calls } = createRecorder();
    renderFrame(ctx, { dots: [dot], capturePoints: [], obstacles: [] }, close, { width: 200, height: 200 });
    const p = worldToScreen(close, dot.pos);
    expect(fillsCovering(calls, p.x, p.y).filter(f => f.style.startsWith('rgba('))).toHaveLength(0);
  });
});

describe('flank arcs', () => {
  const cam = fitCamera({ width: 100, height: 100 }, { width: 400, height: 400 });
  /** A 3×3 block of side-A dots round (50, 50), spacing 2, with the given cohesion loss. */
  const block = (loss: number) => Array.from({ length: 9 }, (_, i) => ({
    ...createDot({ id: i + 1, side: 'A', pos: { x: 48 + (i % 3) * 2, y: 48 + Math.floor(i / 3) * 2 } }),
    cohesionGroupId: 1, cohesionLoss: loss,
  }));
  const foe = (id: number, x: number, y: number) => createDot({ id, side: 'B', pos: { x, y } });
  /** Arcs stroked in red round the block's centre, as their mid-angle in screen space. */
  function redArcAngles(calls: readonly RecordedCall[]): number[] {
    const c = worldToScreen(cam, { x: 50, y: 50 });
    const out: number[] = [];
    for (let i = 0; i < calls.length; i++) {
      const a = calls[i]!;
      if (a.method !== 'arc' || Math.hypot(a.args[0]! - c.x, a.args[1]! - c.y) > 1) continue;
      const stroke = calls.slice(i + 1).find(s => s.method === 'stroke');
      if (stroke && /^rgba\(196, 48, 43/.test(stroke.strokeStyle)) out.push((a.args[3]! + a.args[4]!) / 2);
    }
    return out;
  }
  const near = (angles: number[], target: number) => angles.some(a => Math.abs(Math.atan2(Math.sin(a - target), Math.cos(a - target))) < 0.5);

  it('marks each side a disrupted group is being hit from', () => {
    const { ctx, calls } = createRecorder();
    renderFlankArcs(ctx, [...block(0.5), foe(20, 45, 50), foe(21, 55, 50)], cam);
    const angles = redArcAngles(calls);
    expect(near(angles, Math.PI)).toBe(true); // west
    expect(near(angles, 0)).toBe(true); // east
    expect(near(angles, Math.PI / 2)).toBe(false); // south: nobody there
  });

  it('under classic combat, does not mark a pincer until the group’s cohesion breaks', () => {
    const { ctx, calls } = createRecorder();
    renderFlankArcs(ctx, [...block(0), foe(20, 45, 50), foe(21, 55, 50)], cam);
    expect(redArcAngles(calls)).toHaveLength(0);
  });

  it('marks nothing on a steady group fought from one front', () => {
    const { ctx, calls } = createRecorder();
    renderFlankArcs(ctx, [...block(0), foe(20, 45, 48), foe(21, 45, 50), foe(22, 45, 52)], cam);
    expect(redArcAngles(calls)).toHaveLength(0);
  });

  it('marks nothing on a wide line fought along its one front, even at both ends', () => {
    const line = Array.from({ length: 10 }, (_, i) => ({
      ...createDot({ id: i + 1, side: 'A', pos: { x: 40 + i * 2, y: 50 } }), cohesionGroupId: 1, cohesionLoss: 0,
    }));
    const { ctx, calls } = createRecorder();
    renderFlankArcs(ctx, [...line, foe(20, 40, 48), foe(21, 58, 48)], cam);
    const c = worldToScreen(cam, { x: 49, y: 50 });
    expect(calls.filter(k => k.method === 'arc' && Math.hypot(k.args[0]! - c.x, k.args[1]! - c.y) < 2)).toHaveLength(0);
  });

  it('marks a group whose cohesion the simulation has broken, whatever the bearings', () => {
    const { ctx, calls } = createRecorder();
    renderFlankArcs(ctx, [...block(0.6), foe(20, 45, 48), foe(21, 45, 50)], cam);
    expect(near(redArcAngles(calls), Math.PI)).toBe(true);
  });

  /** The block under manoeuvre combat: facing `front`, flanked by `flanked`. */
  const facing = (front: { x: number; y: number }, flanked: number) =>
    block(0).map(d => ({ ...d, front, flanked }));
  /** The alpha of the red arcs drawn round the block. */
  function redArcAlpha(calls: readonly RecordedCall[]): number {
    const stroke = calls.find(s => s.method === 'stroke' && /^rgba\(196, 48, 43/.test(s.strokeStyle));
    return stroke === undefined ? 0 : Number(/([\d.]+)\)$/.exec(stroke.strokeStyle)![1]);
  }

  it('under manoeuvre combat, marks the side a flank blow lands on and not the front', () => {
    const { ctx, calls } = createRecorder();
    renderFlankArcs(ctx, [...facing({ x: 1, y: 0 }, 0.8), foe(20, 45, 50), foe(21, 55, 50)], cam);
    const angles = redArcAngles(calls);
    expect(near(angles, Math.PI)).toBe(true); // west: the rear, where the extra damage lands
    expect(near(angles, 0)).toBe(false); // east: the front it faces
  });

  it('under manoeuvre combat, marks nothing while no blow lands off the front', () => {
    const { ctx, calls } = createRecorder();
    renderFlankArcs(ctx, [...facing({ x: 1, y: 0 }, 0), foe(20, 45, 50), foe(21, 55, 50)], cam);
    expect(redArcAngles(calls)).toHaveLength(0);
  });

  it('under manoeuvre combat, ignores broken cohesion when no blow is a flank blow', () => {
    const { ctx, calls } = createRecorder();
    const broken = facing({ x: 1, y: 0 }, 0).map(d => ({ ...d, cohesionLoss: 0.8 }));
    renderFlankArcs(ctx, [...broken, foe(20, 55, 50), foe(21, 55, 48)], cam);
    expect(redArcAngles(calls)).toHaveLength(0);
  });

  it('under manoeuvre combat, marks behind a flanked group even when no foe touches its rear', () => {
    const { ctx, calls } = createRecorder();
    renderFlankArcs(ctx, [...facing({ x: 0, y: -1 }, 0.6), foe(20, 55, 50)], cam);
    const angles = redArcAngles(calls);
    // Facing north (screen up): the foe square on its east side is not yet a flank blow,
    // so the arc goes behind it (screen down).
    expect(near(angles, Math.PI / 2)).toBe(true);
    expect(near(angles, 0)).toBe(false);
  });

  it('under manoeuvre combat, marks nothing once no foe is in contact, while flanked still eases out', () => {
    const { ctx, calls } = createRecorder();
    renderFlankArcs(ctx, [...facing({ x: 1, y: 0 }, 0.6), foe(20, 80, 50)], cam);
    expect(redArcAngles(calls)).toHaveLength(0);
  });

  it('draws the arcs brighter the more flanked the group is', () => {
    const glance = createRecorder();
    renderFlankArcs(glance.ctx, [...facing({ x: 1, y: 0 }, 0.3), foe(20, 45, 50)], cam);
    const rear = createRecorder();
    renderFlankArcs(rear.ctx, [...facing({ x: 1, y: 0 }, 1), foe(20, 45, 50)], cam);
    expect(redArcAlpha(rear.calls)).toBeGreaterThan(redArcAlpha(glance.calls));
    expect(redArcAlpha(glance.calls)).toBeGreaterThan(0);
  });

  it('marks nothing for enemies the viewer cannot see', () => {
    const fog = { shouldRender: (d: { side: string }) => d.side === 'A' } as unknown as FogField;
    const { ctx, calls } = createRecorder();
    renderFlankArcs(ctx, [...block(0.5), foe(20, 45, 50), foe(21, 55, 50)], cam, fog);
    expect(redArcAngles(calls)).toHaveLength(0);
  });
});

describe('AI intent arrows', () => {
  const cam = fitCamera({ width: 100, height: 100 }, { width: 400, height: 400 });
  /** A wave of two red dots round (x, 50), heading for (80, 50). */
  const waveAt = (x: number) => [createDot({ id: 7, side: 'B', pos: { x, y: 49 } }), createDot({ id: 8, side: 'B', pos: { x, y: 51 } })];
  const intent = { from: { x: 5, y: 50 }, to: { x: 80, y: 50 }, ids: [7, 8] };
  /** Fog where only the left half of the field is in sight. */
  const leftInSight = { shouldRender: (d: { pos: { x: number } }) => d.pos.x < 50 } as unknown as FogField;
  const lines = (calls: readonly RecordedCall[]) => calls.filter(c => c.method === 'moveTo' || c.method === 'lineTo');
  const touches = (calls: readonly RecordedCall[], p: { x: number; y: number }) =>
    lines(calls).filter(c => Math.hypot(c.args[0]! - p.x, c.args[1]! - p.y) < 1).length;

  it('draws an arrow from where a seen wave stands now to the point it is heading for, even into fog', () => {
    const { ctx, calls } = createRecorder();
    renderAiIntents(ctx, [intent], waveAt(20), cam, leftInSight);
    expect(touches(calls, worldToScreen(cam, { x: 20, y: 50 }))).toBeGreaterThanOrEqual(1);
    // The shaft ends at the target and an arrowhead meets it there.
    expect(touches(calls, worldToScreen(cam, intent.to))).toBeGreaterThanOrEqual(2);
  });

  it('draws nothing for a wave the viewer cannot see', () => {
    const { ctx, calls } = createRecorder();
    renderAiIntents(ctx, [{ ...intent, to: { x: 20, y: 50 } }], waveAt(70), cam, leftInSight);
    expect(lines(calls)).toHaveLength(0);
  });

  it('draws nothing for a wave that has been wiped out', () => {
    const { ctx, calls } = createRecorder();
    renderAiIntents(ctx, [intent], [], cam, leftInSight);
    expect(lines(calls)).toHaveLength(0);
  });
});

describe('renderMapScenery roads', () => {
  it('pencils both edges of a road along its whole course', () => {
    const { ctx, calls } = createRecorder();
    const cam = camera();
    renderMapScenery(ctx, [{ kind: 'road', points: [{ x: 20, y: 50 }, { x: 180, y: 50 }], width: 8 }], cam);

    const ends = (worldY: number) => calls
      .filter((c) => (c.method === 'moveTo' || c.method === 'lineTo') && Math.abs(c.args[1]! - worldToScreen(cam, { x: 0, y: worldY }).y) < 2)
      .map((c) => c.args[0]!);
    expect(calls.some((c) => c.method === 'stroke')).toBe(true);
    for (const edge of [46, 54]) {
      const xs = ends(edge);
      expect(xs.length, `strokes along the edge at y ${edge}`).toBeGreaterThan(0);
      expect(Math.min(...xs)).toBeLessThan(worldToScreen(cam, { x: 30, y: 0 }).x);
      expect(Math.max(...xs)).toBeGreaterThan(worldToScreen(cam, { x: 170, y: 0 }).x);
    }
  });
});


describe('fit-zoom vehicle readability', () => {
  it.each([1, 2.625])('gives slowed civilian vehicles a filled 12px silhouette at DPR %s', (dpr) => {
    const { ctx, calls } = createRecorder();
    const viewport = { width: 200 * dpr, height: 100 * dpr };
    const cam = fitCamera({ width: 1000, height: 500 }, viewport);
    const vehicle = createDot({ id: 1, side: 'A', role: 'civilian', speed: 0.6, pos: { x: 500, y: 250 } });
    renderFrame(ctx, { dots: [vehicle], obstacles: [], capturePoints: [] }, cam, viewport, undefined, undefined, undefined, undefined, dpr, 'hillfort');
    const body = filledPolygon(calls, teamColor('A'));
    expect(body?.length).toBeGreaterThanOrEqual(4);
    const xs = body!.map(p => p.x), ys = body!.map(p => p.y);
    expect((Math.max(...xs) - Math.min(...xs)) / dpr).toBeGreaterThanOrEqual(12);
    expect((Math.max(...ys) - Math.min(...ys)) / dpr).toBeGreaterThanOrEqual(6);
  });

  it.each([
    ['castle', 'B', undefined], ['hillfort', 'A', 0.55], ['bracken', 'B', 0.6],
  ] as const)('draws the civilian vehicles of %s side %s from presentation identity', (mapId, side, speed) => {
    const { ctx, calls } = createRecorder();
    const vehicle = createDot({ id: 1, side, role: 'civilian', speed, pos: { x: 50, y: 50 } });
    renderFrame(ctx, { dots: [vehicle], obstacles: [], capturePoints: [] }, camera(), VIEWPORT, undefined, undefined, undefined, undefined, 1, mapId);
    expect(filledPolygon(calls, teamColor(side))?.length).toBeGreaterThanOrEqual(4);
  });

  it.each([1, 3])('draws an escorted VIP as a solid mark at least 12px across at DPR %s', (dpr) => {
    const { ctx, calls } = createRecorder();
    const viewport = { width: 200 * dpr, height: 100 * dpr };
    const cam = fitCamera({ width: 1000, height: 500 }, viewport);
    const vip = createDot({ id: 1, side: 'A', role: 'civilian', speed: 0.6, shield: { radius: 10, guards: 2 }, pos: { x: 500, y: 250 } });
    renderFrame(ctx, { dots: [vip], obstacles: [], capturePoints: [] }, cam, viewport, undefined, undefined, undefined, undefined, dpr, 'corran');
    const solid = drawnCircles(calls).filter(c => c.type === 'fill' && c.color === teamColor('A'));
    expect(Math.max(0, ...solid.map(c => c.r)) * 2 / dpr).toBeGreaterThanOrEqual(12);
  });

  it('draws Kingsgate slow townsfolk as people instead of rams', () => {
    const { ctx, calls } = createRecorder();
    const person = createDot({ id: 1, side: 'A', role: 'civilian', speed: 0.5, pos: { x: 50, y: 50 } });
    renderFrame(ctx, { dots: [person], obstacles: [], capturePoints: [] }, camera(), VIEWPORT, undefined, undefined, undefined, undefined, 1, 'castle');
    expect(filledPolygon(calls, teamColor('A'))).toBeNull();
    expect(drawnCircles(calls).some(c => c.type === 'stroke' && c.color === teamColor('A'))).toBe(true);
  });

  it('keeps wounded people distinct from wheeled vehicles', () => {
    const { ctx, calls } = createRecorder();
    const person = createDot({ id: 1, side: 'A', role: 'civilian', speed: 0.6, wounded: true, pos: { x: 50, y: 50 } });
    renderFrame(ctx, { dots: [person], obstacles: [], capturePoints: [] }, camera(), VIEWPORT, undefined, undefined, undefined, undefined, 1, 'hillfort');
    expect(drawnCircles(calls).some(c => c.type === 'stroke' && c.color === teamColor('A'))).toBe(true);
    expect(filledPolygon(calls, teamColor('A'))).toBeNull();
  });

  it.each([1, 3])('keeps a payload cart readable without enlarging its escort area at DPR %s', (dpr) => {
    const { ctx, calls } = createRecorder();
    const cam = fitCamera({ width: 1000, height: 500 }, { width: 200 * dpr, height: 100 * dpr });
    const payload = createPayload({ path: [{ x: 500, y: 250 }, { x: 900, y: 250 }], radius: 14, progressTicks: 100, side: 'A' });
    renderPayloads(ctx, [payload], cam, dpr);
    const body = filledPolygon(calls, teamColor('A'));
    expect(body?.length).toBeGreaterThanOrEqual(4);
    const xs = body!.map(p => p.x);
    expect((Math.max(...xs) - Math.min(...xs)) / dpr).toBeGreaterThanOrEqual(12);
    expect(drawnCircles(calls).some(c => c.type === 'stroke' && Math.abs(c.r - worldLengthToScreen(cam, 14)) < 0.001)).toBe(true);
  });

  it('draws road edges with enough graphite opacity to remain visible on paper', () => {
    const { ctx, calls } = createRecorder();
    renderMapScenery(ctx, [{ kind: 'road', points: [{ x: 20, y: 50 }, { x: 180, y: 50 }], width: 8 }], camera());
    const strokes = calls.filter(c => c.method === 'stroke');
    const opacities = strokes.map(c => Number(c.strokeStyle.match(/,([\d.]+)\)$/)?.[1] ?? 0));
    expect(Math.max(...opacities)).toBeGreaterThanOrEqual(0.45);
  });
});

it('draws procedural units and terrain straddling the viewport edge but skips distant shapes', () => {
  const { ctx, calls } = createRecorder();
  const state: RenderState = {
    dots: [-0.5, -100].map((x, id) => createDot({ id, side: 'A', pos: { x, y: 50 } })),
    obstacles: [201, 300].map(x => createObstacle({ pos: { x, y: 40 }, radius: 4 })),
    capturePoints: [],
  };
  renderFrame(ctx, state, camera(), VIEWPORT, undefined, undefined, undefined, undefined, 1, 'procedural-koth-42-huge');
  const xs = calls.filter(c => c.method === 'arc').map(c => c.args[0]);
  expect(xs).toContain(-2);
  expect(xs).toContain(804);
  expect(xs).not.toContain(-400);
  expect(xs).not.toContain(1200);
});
