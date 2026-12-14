/**
 * Skirmish respawns walk in too.
 * `SKIRMISH_TUNING.arrivals` sends every reserve-pool replacement in over the map edge nearest
 * its muster, in every skirmish mode, including the ruleset-less online linear-cp match.
 */
import { describe, expect, it } from 'vitest';
import { linearCpMatchDefinition, SKIRMISH_TUNING } from '../core/index';
import type { MatchDefinition } from '../core/index';
import { createMatchSimulation } from './match';
import { buildMatchDefinition } from './setup';

function firstStands(def: MatchDefinition): { x: number; y: number }[] {
  const { sim, world } = createMatchSimulation(def);
  sim.step(1 / 60);
  const known = new Set(sim.dots.map((d) => d.id));
  const victims = sim.dots.filter((d) => d.side === 'A').slice(0, 4);
  for (const d of victims) d.hp = 0;
  const firsts: { x: number; y: number }[] = [];
  for (let t = 0; t < 60 * 40 && firsts.length < victims.length; t++) {
    sim.step(1 / 60);
    for (const d of sim.dots) if (!known.has(d.id)) { known.add(d.id); firsts.push({ ...d.pos }); }
  }
  expect(firsts.length).toBe(victims.length);
  return firsts.map((p) => ({ x: Math.min(p.x, world.width - p.x), y: Math.min(p.y, world.height - p.y) }));
}

describe('skirmish respawns arrive', () => {
  it('turns arrivals on for every skirmish', () => {
    expect(SKIRMISH_TUNING.arrivals).toBe(true);
  });

  it('online linear-cp (no ruleset): a replacement first stands beyond the map edge', () => {
    for (const gap of firstStands(linearCpMatchDefinition({ seed: 7 }))) expect(Math.min(gap.x, gap.y)).toBeLessThan(0);
  });

  it.each(['koth', 'domination', 'attack-defend', 'escort', 'ctf'])('%s: a replacement first stands beyond the map edge', (modeId) => {
    const built = buildMatchDefinition({ modeId, seed: 7, layout: { sides: 2, perSide: 1 }, humanCount: 1, aiTier: 'medium' } as never);
    if (!built.ok) throw new Error(built.reason);
    for (const gap of firstStands(built.def)) expect(Math.min(gap.x, gap.y)).toBeLessThan(0);
  });
});
