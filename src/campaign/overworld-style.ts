/**
 * How the campaign map dresses the overworld on the table: the campaign route as an ink
 * line from mission to mission (inked where the player has been, pencilled ahead) and a
 * watercolour wash over each act's ground, strongest for the act being played. Pure data;
 * `src/app/overworld-svg.ts` draws it.
 */
import { OVERWORLD, currentMission, missionState } from './overworld';
import type { CampaignProgress, OverworldNode } from './overworld';
import { NODE_RADIUS } from './overworld-map';
import type { Point } from './overworld-map';

export type LegState = 'walked' | 'next' | 'ahead';

export interface RouteLeg {
  from: string;
  to: string;
  /** walked: to a won mission; next: to the mission to play; ahead: pencil beyond it. */
  state: LegState;
  /** The line, clear of both seals. */
  points: readonly Point[];
}

/** Gap kept between a leg's ends and the seals it joins. */
const END_GAP = NODE_RADIUS + 5;
/** How far a leg bows off the straight line, as a share of its length. */
const BOW = 0.12;
const SAMPLES = 24;

function bowed(a: OverworldNode, b: OverworldNode, side: 1 | -1): Point[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  const bow = Math.max(14, length * BOW) * side;
  const control: Point = [(a.x + b.x) / 2 - (dy / length) * bow, (a.y + b.y) / 2 + (dx / length) * bow];
  const curve: Point[] = [];
  for (let i = 0; i <= SAMPLES; i++) {
    const t = i / SAMPLES;
    const u = 1 - t;
    curve.push([u * u * a.x + 2 * u * t * control[0] + t * t * b.x, u * u * a.y + 2 * u * t * control[1] + t * t * b.y]);
  }
  return curve.filter(([x, y]) => Math.hypot(x - a.x, y - a.y) >= END_GAP && Math.hypot(x - b.x, y - b.y) >= END_GAP);
}

/** The nearest any other seal comes to a line. */
function clearance(points: readonly Point[], a: OverworldNode, b: OverworldNode): number {
  let nearest = Infinity;
  for (const node of OVERWORLD) {
    if (node === a || node === b) continue;
    for (const [x, y] of points) nearest = Math.min(nearest, Math.hypot(x - node.x, y - node.y));
  }
  return nearest;
}

function legState(progress: CampaignProgress, to: string): LegState {
  const state = missionState(progress, to);
  if (state === 'completed') return 'walked';
  return state === 'available' ? 'next' : 'ahead';
}

export function campaignRoute(progress: CampaignProgress): RouteLeg[] {
  const legs: RouteLeg[] = [];
  for (let i = 1; i < OVERWORLD.length; i++) {
    const a = OVERWORLD[i - 1]!;
    const b = OVERWORLD[i]!;
    const left = bowed(a, b, 1);
    const right = bowed(a, b, -1);
    const points = clearance(left, a, b) >= clearance(right, a, b) ? left : right;
    legs.push({ from: a.id, to: b.id, state: legState(progress, b.id), points });
  }
  return legs;
}

/** Each act's wash colour (watercolour, laid at low opacity). */
export const ACT_WASH: Record<OverworldNode['act'], string> = {
  1: '#3b6ec8',
  2: '#4f7f5c',
  3: '#b0702a',
};

export interface ActWash {
  act: OverworldNode['act'];
  colour: string;
  opacity: number;
  /** Soft round blots of pigment; drawn blurred, they read as one wash. */
  blots: readonly { x: number; y: number; r: number }[];
}

const BLOT = 74;

export function actWashes(progress: CampaignProgress): ActWash[] {
  const playing = OVERWORLD.find((node) => node.id === currentMission(progress))!.act;
  return ([1, 2, 3] as const).map((act) => {
    const nodes = OVERWORLD.filter((node) => node.act === act);
    const blots = nodes.map((node, i) => ({ x: node.x, y: node.y, r: BLOT + ((i * 37) % 23) }));
    // Pigment pooled between neighbouring missions, so the act reads as one region.
    for (let i = 1; i < nodes.length; i++) {
      const a = nodes[i - 1]!;
      const b = nodes[i]!;
      if (Math.hypot(a.x - b.x, a.y - b.y) < BLOT * 2.6) blots.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, r: BLOT * 0.8 });
    }
    return { act, colour: ACT_WASH[act], opacity: act === playing ? 0.2 : 0.07, blots };
  });
}
