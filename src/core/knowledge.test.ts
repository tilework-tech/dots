import { describe, expect, it } from 'vitest';
import { createMatchSimulation, matchFog } from '../app/match';
import { proceduralMatchDefinition, soloMatchDefinition } from '../app/setup';
import { KNOWLEDGE_CELL, SCOUT_RADIUS, SideKnowledge } from './knowledge';

describe('a side\'s knowledge of the ground', () => {
  it('starts empty and learns a disc round a unit, wider than its sight', () => {
    const k = new SideKnowledge({ width: 200, height: 100 });
    expect(k.knows({ x: 50, y: 50 })).toBe(false);
    k.see({ x: 50, y: 50 });
    expect(k.knows({ x: 50 + SCOUT_RADIUS, y: 50 })).toBe(true);
    expect(k.knows({ x: 50, y: 50 - SCOUT_RADIUS })).toBe(true);
    expect(k.knows({ x: 50 + SCOUT_RADIUS + 3 * KNOWLEDGE_CELL, y: 50 })).toBe(false);
  });

  it('never forgets, and hands over each newly scouted cell once', () => {
    const k = new SideKnowledge({ width: 200, height: 100 });
    k.see({ x: 20, y: 20 });
    const first = k.drainFresh();
    expect(first.length).toBe(k.count);
    k.see({ x: 20.5, y: 20.5 });
    expect(k.drainFresh()).toEqual([]);
    k.see({ x: 30, y: 20 });
    const more = k.drainFresh();
    expect(more.length).toBeGreaterThan(0);
    expect(more.some((i) => first.includes(i))).toBe(false);
  });

  it('answers whether some or every cell under a circle is scouted', () => {
    const k = new SideKnowledge({ width: 200, height: 100 });
    k.see({ x: 40, y: 50 });
    expect(k.knowsCircle({ x: 40 + SCOUT_RADIUS, y: 50 }, 6, 'some')).toBe(true);
    expect(k.knowsCircle({ x: 40 + SCOUT_RADIUS, y: 50 }, 6, 'every')).toBe(false);
    expect(k.knowsCircle({ x: 40, y: 50 }, 6, 'every')).toBe(true);
  });
});

describe('the match fog setting', () => {
  it('is hidden on a procedural map and known on a fixed one unless the definition says otherwise', () => {
    const proc = proceduralMatchDefinition('koth', 3, 'medium');
    const fixed = soloMatchDefinition('koth', 3, 'medium');
    if (!proc.ok || !fixed.ok) throw new Error('setup failed');
    expect(matchFog(proc.def)).toBe('hidden');
    expect(matchFog(fixed.def)).toBe('known');
    expect(matchFog({ ...proc.def, fog: 'known' })).toBe('known');
    expect(matchFog({ ...fixed.def, fog: 'hidden' })).toBe('hidden');
  });

  it('gives each side its own knowledge only on a hidden map', () => {
    const proc = proceduralMatchDefinition('koth', 3, 'medium');
    const fixed = soloMatchDefinition('koth', 3, 'medium');
    if (!proc.ok || !fixed.ok) throw new Error('setup failed');
    expect(createMatchSimulation(fixed.def).sim.knowledgeOf('A')).toBeNull();
    expect(createMatchSimulation({ ...proc.def, fog: 'known' }).sim.knowledgeOf('A')).toBeNull();
    expect(createMatchSimulation({ ...fixed.def, fog: 'hidden' }).sim.knowledgeOf('A')).not.toBeNull();
  });
});

describe('a hidden procedural match', () => {
  const built = proceduralMatchDefinition('koth', 3, 'medium');
  if (!built.ok) throw new Error(built.reason);

  it('opens with each side knowing its own base but not the hill or the other base', () => {
    const { sim } = createMatchSimulation(built.def);
    const hill = sim.capturePoints[0]!;
    for (const side of ['A', 'B']) {
      const foe = side === 'A' ? 'B' : 'A';
      expect(sim.knows(side, sim.getSpawn(side))).toBe(true);
      expect(sim.knows(side, hill.pos)).toBe(false);
      expect(sim.knows(side, sim.getSpawn(foe))).toBe(false);
    }
  });

  it('learns the ground a unit walks past, for its own side only', () => {
    const { sim } = createMatchSimulation(built.def);
    const hill = sim.capturePoints[0]!;
    const scout = sim.dots.find((d) => d.side === 'A')!;
    scout.pos = { x: hill.pos.x, y: hill.pos.y };
    sim.step(1 / 60);
    expect(sim.knows('A', hill.pos)).toBe(true);
    expect(sim.knows('B', hill.pos)).toBe(false);
  });

  it('is rebuilt identically by a second simulation of the same steps', () => {
    const a = createMatchSimulation(built.def).sim;
    const b = createMatchSimulation(built.def).sim;
    for (const sim of [a, b]) {
      const hill = sim.capturePoints[0]!;
      for (const d of sim.dots) if (d.side === 'A') d.target = { ...hill.pos };
      for (let t = 0; t < 600; t++) sim.step(1 / 60);
    }
    expect(Array.from(a.knowledgeOf('A')!.scouted)).toEqual(Array.from(b.knowledgeOf('A')!.scouted));
    expect(a.knowledgeOf('A')!.count).toBeGreaterThan(0);
  });
});
