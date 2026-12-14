import { describe, expect, it } from 'vitest';
import { createDot } from '../core/dot';
import { Simulation } from '../core/simulation';
import { Gesture } from './gesture';
import { idleUnitIds } from './idle';

const world = { width: 100, height: 80 };
const at = (x: number, y = 10) => ({ x, y });

describe('idle troops', () => {
  it('takes troops standing or fighting in place, including those holding a completed order', () => {
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: at(5) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: at(10), target: at(11), arrived: true, timeSinceCombat: 0 }));
    sim.addDot(createDot({ id: 3, side: 'B', pos: at(12) }));
    sim.step(1 / 60);
    expect(idleUnitIds(sim, 'A', world)).toEqual([1, 2]);
  });

  it('skips marches, pursuit, off-field arrivals and troops the player cannot command', () => {
    const sim = new Simulation();
    const unit = { side: 'B', pos: at(20) };
    sim.addDot(createDot({ ...unit, id: 1, target: at(40) }));
    sim.addDot(createDot({ ...unit, id: 2, pos: at(-1) }));
    sim.addDot(createDot({ ...unit, id: 3, pos: at(20, 81) }));
    sim.addDot(createDot({ ...unit, id: 4, hp: 0 }));
    sim.addDot(createDot({ ...unit, id: 5, role: 'civilian' }));
    sim.addDot(createDot({ ...unit, id: 6, follow: 'escort' }));
    sim.addDot(createDot({ ...unit, id: 7, scripted: true }));
    sim.addDot(createDot({ ...unit, id: 8, guard: { post: unit.pos, radius: 4 } }));
    sim.addDot(createDot({ ...unit, id: 9, watching: { post: unit.pos, reach: 10, following: true } }));
    sim.addDot(createDot({ ...unit, id: 10, owner: 'A' }));
    sim.addDot(createDot({ ...unit, id: 11, pos: at(100, 80) }));
    expect(idleUnitIds(sim, 'B', world)).toEqual([11]);
  });

  it('leaves village and point garrisons in place up to and including the boundary', () => {
    const sim = new Simulation({
      villages: {
        sites: [{ id: 'v', name: 'Vale', pos: at(10), radius: 5, company: { A: 3, B: 3 } }],
        captureSeconds: 10, crowd: 3, periodSeconds: 20,
      },
      capturePoints: [{ pos: at(30), radius: 6, owner: 'B' }],
    });
    for (const x of [10, 15, 16, 24, 30, 37]) sim.addDot(createDot({ id: x, side: 'A', pos: at(x) }));
    expect(idleUnitIds(sim, 'A', world)).toEqual([16, 37]);
  });

  it('protects carts, dropped flags, goal zones, lookouts and marked objectives but not ordinary terrain', () => {
    const sim = new Simulation({
      payloads: [{ path: [at(10), at(80)], side: 'B', progressTicks: 100, radius: 4 }],
      flags: [{ home: at(95), dropped: at(20), radius: 2, side: 'A', goalRegionId: 'goal' }],
      regions: [
        { kind: 'region', id: 'goal', shape: 'rect', pos: at(30), width: 8, height: 6 },
        { kind: 'region', id: 'post', shape: 'circle', pos: at(40), radius: 4, vantage: 30 },
        { kind: 'region', id: 'gate', shape: 'circle', pos: at(50), radius: 3, marked: true },
        { kind: 'region', id: 'marsh', shape: 'circle', pos: at(60), radius: 3, ground: 'slow' },
      ],
    });
    for (const x of [13, 21, 34, 40, 52, 60, 74]) sim.addDot(createDot({ id: x, side: 'A', pos: at(x) }));
    sim.addDot(createDot({ id: 70, side: 'A', role: 'civilian', pos: at(70), shield: { radius: 5, guards: 1 } }));
    expect(idleUnitIds(sim, 'A', world)).toEqual([60]);
  });
});

describe('prepared selection', () => {
  it('replaces earlier taps and selections, then sends only the displayed troops to the tapped point once', () => {
    const g = new Gesture('B', { panBeforeHold: true });
    g.handle({ phase: 'down', pos: at(20), time: 0 });
    g.handle({ phase: 'up', pos: at(20), time: 0.1 });
    g.selectIds([1]);
    g.selectIds([2, 5]);
    expect(g.previewForFrame(0.15)).toMatchObject({ active: true, ids: [2, 5] });
    g.handle({ phase: 'down', pos: at(20), time: 0.2, touch: true });
    expect(g.handle({ phase: 'up', pos: at(20), aim: at(25), time: 0.3 })).toEqual({
      owner: 'B', selection: { kind: 'ids', ids: [2, 5] }, path: [at(20)],
    });
    expect(g.preview(0.4).active).toBe(false);
    g.handle({ phase: 'down', pos: at(20), time: 0.5 });
    expect(g.handle({ phase: 'up', pos: at(20), time: 0.6 })).toBeNull();
  });

  it('routes an immediate drag with touch aim without growing or replacing the selection', () => {
    const g = new Gesture('A', { panBeforeHold: true });
    g.setNearest(() => ({ ids: [8, 9], starts: [0] }));
    g.selectIds([1, 3]);
    g.handle({ phase: 'down', pos: at(10), time: 1, touch: true });
    g.handle({ phase: 'move', pos: at(20), aim: at(20, 5), time: 1.05 });
    expect(g.previewForFrame(2).ids).toEqual([1, 3]);
    expect(g.handle({ phase: 'up', pos: at(30), aim: at(30, 5), time: 2 })).toMatchObject({
      selection: { kind: 'ids', ids: [1, 3] }, path: [at(10, 5), at(20, 5), at(30, 5)],
    });
  });

  it('returns to ordinary panning after cancellation or an empty selection', () => {
    const g = new Gesture('A', { panBeforeHold: true });
    g.selectIds([1]);
    g.cancel();
    expect(g.preview(0).active).toBe(false);
    g.selectIds([2]);
    g.selectIds([]);
    g.handle({ phase: 'down', pos: at(10), time: 1 });
    g.handle({ phase: 'move', pos: at(20), time: 1.05 });
    expect(g.panning).toBe(true);
    expect(g.handle({ phase: 'up', pos: at(30), time: 1.1 })).toBeNull();
  });
});
