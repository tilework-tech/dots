/**
 * The skirmish AI in King of the Hill with satellites: the main body goes for the hill while
 * small parties take the satellites, relieve a raided one, and raid the enemy's empty ones.
 */
import { describe, expect, it } from 'vitest';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef, proceduralMatchDefinition } from '../app/setup';
import type { CapturePoint, MatchDefinition, Simulation } from '../core/index';
import { applyMoveOrder } from '../input/order';
import { AiController } from './controller';

const DT = 1 / 60;

/** A known map: these cases stage satellites the AI is meant to know about (hidden maps: `scouting.test.ts`). */
function def(seed = 5): MatchDefinition {
  const built = proceduralMatchDefinition('koth-satellites', seed, 'medium');
  if (!built.ok) throw new Error(built.reason);
  return { ...built.def, fog: 'known' };
}

const dist = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y);

function spawnOf(d: MatchDefinition, side: string): { x: number; y: number } {
  return (d.map!.entities.find((e) => e.kind === 'spawnZone' && e.side === side) as { pos: { x: number; y: number } }).pos;
}

function satellites(d: MatchDefinition, side: string): CapturePoint[] {
  const other = side === 'A' ? 'B' : 'A';
  return d.map!.entities.filter((e): e is CapturePoint => e.kind === 'capturePoint' && e.id !== 'hill')
    .filter((p) => dist(p.pos, spawnOf(d, side)) < dist(p.pos, spawnOf(d, other)));
}

/** Where a dot is finally going: the end of its route, or `null` when it has no order. */
function destination(x: { target: { x: number; y: number } | null; waypoints: { x: number; y: number }[] }): { x: number; y: number } | null {
  return x.waypoints.length > 0 ? x.waypoints[x.waypoints.length - 1]! : x.target;
}

/** Run `seconds` with the AI playing `sides` (orders applied directly) and return the sim. */
function play(sim: Simulation, d: MatchDefinition, sides: string[], seconds: number, each?: (t: number) => void): void {
  const ai = sides.map((side) => new AiController(side, { difficulty: 'medium', skirmish: true, objectivesFor: objectivesForDef(d) }));
  for (let t = 0; t < seconds * 60 && sim.getMatchResult() === null; t++) {
    for (const c of ai) for (const order of c.decideSimulation(sim)) applyMoveOrder(sim.dots, order, sim.navGrid);
    sim.step(DT);
    each?.(t);
  }
}

describe('AI in King of the Hill with satellites', () => {
  it('sends its biggest body to the hill and small parties to its own satellites', () => {
    const d = def();
    const { sim } = createMatchSimulation(d);
    play(sim, d, ['B'], 60);
    const hill = sim.capturePoints.find((p) => p.id === 'hill')!;
    const own = satellites(d, 'B').map((s) => s.id);
    expect(hill.owner).toBe('B');
    expect(sim.capturePoints.filter((p) => own.includes(p.id) && p.owner === 'B').length).toBeGreaterThanOrEqual(1);
    // The hill holds the biggest body: more men than on any one post.
    const near = (pos: { x: number; y: number }) => sim.dots.filter((x) => x.side === 'B' && dist(x.pos, pos) < 30).length;
    for (const s of sim.capturePoints.filter((p) => p.id !== 'hill')) expect(near(hill.pos)).toBeGreaterThan(near(s.pos));
  }, 60000);

  it('relieves an owned satellite that the enemy is taking', () => {
    const d = def();
    const { sim } = createMatchSimulation(d);
    const post = satellites(d, 'B')[0]!;
    sim.capturePoints.find((p) => p.id === post.id)!.owner = 'B';
    // Three raiders sit on B's post; B's army is at home.
    const raiders = sim.dots.filter((x) => x.side === 'A').slice(0, 3);
    raiders.forEach((r, i) => { r.pos = { x: post.pos.x + i - 1, y: post.pos.y }; r.target = null; r.waypoints = []; });
    for (const x of sim.dots.filter((x) => x.side === 'A').slice(3)) { x.pos = { ...spawnOf(d, 'A') }; x.target = null; x.waypoints = []; }
    let relief = 0;
    play(sim, d, ['B'], 8, () => {
      relief = Math.max(relief, sim.dots.filter((x) => x.side === 'B' && destination(x) !== null && dist(destination(x)!, post.pos) < post.radius + 4).length);
    });
    expect(relief).toBeGreaterThan(raiders.length);
  }, 60000);

  it('raids an empty enemy satellite', () => {
    const d = def();
    const { sim } = createMatchSimulation(d);
    const theirs = satellites(d, 'A');
    for (const s of theirs) sim.capturePoints.find((p) => p.id === s.id)!.owner = 'A';
    for (const s of satellites(d, 'B')) sim.capturePoints.find((p) => p.id === s.id)!.owner = 'B';
    let raided = false;
    play(sim, d, ['B'], 15, () => {
      raided ||= sim.dots.some((x) => x.side === 'B' && destination(x) !== null && theirs.some((s) => dist(destination(x)!, s.pos) < s.radius + 4));
    });
    expect(raided).toBe(true);
  }, 60000);
});

describe('AI garrisons in King of the Hill with satellites', () => {
  it('leaves four men on a quiet post it holds and sends the rest of the party back to the hill', () => {
    const d = def();
    const { sim } = createMatchSimulation(d);
    const post = satellites(d, 'B')[0]!;
    sim.capturePoints.find((p) => p.id === post.id)!.owner = 'B';
    const party = sim.dots.filter((x) => x.side === 'B').slice(0, 7);
    party.forEach((x, i) => { x.pos = { x: post.pos.x + (i % 3) - 1, y: post.pos.y + Math.floor(i / 3) - 0.5 }; x.target = null; x.waypoints = []; });
    for (const x of sim.dots.filter((x) => x.side === 'A')) { x.pos = { ...spawnOf(d, 'A') }; x.target = null; x.waypoints = []; }
    play(sim, d, ['B'], 3);
    const staying = party.filter((x) => { const to = destination(x); return to === null ? dist(x.pos, post.pos) <= post.radius : dist(to, post.pos) <= post.radius + 4; });
    expect(staying).toHaveLength(4);
  }, 60000);
});
