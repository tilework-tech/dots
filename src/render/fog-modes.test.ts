/**
 * Every skirmish mode (solo vs AI and online rooms build the same definitions) opens on
 * known ground: the fixed map shows from the first frame under at most a light veil,
 * while enemy units out of the player's sight stay hidden.
 */

import { describe, expect, it } from 'vitest';
import { createMatchSimulation } from '../app/match';
import { soloMatchDefinition } from '../app/setup';
import { SOLO_MODES } from '../menu/menu';
import { fitCamera } from './camera';
import { FOG_VISION_RADIUS, FogField } from './fog';
import { FOG_SHROUD_ALPHA, renderFog, unseenMaskPixels } from './renderer';

describe.each(SOLO_MODES)('first frame of a %s match', (modeId) => {
  const built = soloMatchDefinition(modeId, 7, 'medium');
  if (!built.ok) throw new Error(built.reason);
  const { sim } = createMatchSimulation(built.def);
  const world = built.def.map!.bounds;

  for (const localTeam of ['A', 'B'] as const) {
    it(`shows the whole map to side ${localTeam} under no more than the veil`, () => {
      const fog = new FogField({ world, localTeam });
      fog.update(sim.dots, sim.capturePoints, sim.regions);
      let maxAlpha = 0;
      renderFog({ drawFog: (pixels) => { for (let i = 3; i < pixels.length; i += 4) maxAlpha = Math.max(maxAlpha, pixels[i]!); } }, fog, sim.capturePoints, fitCamera(world, { width: 1280, height: 720 }));
      expect(maxAlpha / 255).toBeCloseTo(FOG_SHROUD_ALPHA, 2);
    });

    it(`hides side ${localTeam}'s enemies that none of its units can see`, () => {
      const fog = new FogField({ world, localTeam });
      fog.update(sim.dots, sim.capturePoints, sim.regions);
      const own = sim.dots.filter((d) => d.side === localTeam);
      const unseen = sim.dots.filter((d) => d.side !== localTeam && d.wild !== true
        && own.every((o) => Math.hypot(o.pos.x - d.pos.x, o.pos.y - d.pos.y) > FOG_VISION_RADIUS)
        && !sim.capturePoints.some((p) => p.owner === localTeam && Math.hypot(p.pos.x - d.pos.x, p.pos.y - d.pos.y) <= p.radius + FOG_VISION_RADIUS)
        && !sim.regions.some((r) => r.owner === localTeam));
      expect(unseen.length).toBeGreaterThan(0);
      for (const enemy of unseen) expect(fog.shouldRender(enemy)).toBe(false);
    });
  }
});

describe('first frame of a hidden procedural map', () => {
  async function opening(modeId: string) {
    const { proceduralMatchDefinition } = await import('../app/setup');
    const built = proceduralMatchDefinition(modeId, 3, 'medium');
    if (!built.ok) throw new Error(built.reason);
    const { sim } = createMatchSimulation(built.def);
    const world = built.def.map!.bounds;
    const fog = new FogField({ world, localTeam: 'A', knowledge: sim.knowledgeOf('A') });
    fog.update(sim.dots, sim.capturePoints, sim.regions);
    return { sim, world, fog };
  }

  it('covers ground nobody has seen outright, the objectives with it', async () => {
    const { sim, world, fog } = await opening('koth');
    const hill = sim.capturePoints[0]!;
    let pixels = new Uint8ClampedArray(0);
    renderFog({ drawFog: (p) => { pixels = p.slice(); } }, fog, sim.capturePoints, fitCamera(world, { width: 1280, height: 720 }), [{ pos: hill.pos, radius: hill.radius }]);
    let opaque = 0;
    let clear = 0;
    for (let i = 3; i < pixels.length; i += 4) { if (pixels[i] === 255) opaque++; if (pixels[i] === 0) clear++; }
    expect(opaque).toBeGreaterThan(fog.cols * fog.rows * 0.7);
    expect(clear).toBeGreaterThan(0);
    expect(fog.stateAtPoint(hill.pos)).toBe('hidden');
    const cell = Math.floor(hill.pos.y / fog.cellSize) * fog.cols + Math.floor(hill.pos.x / fog.cellSize);
    expect(pixels[cell * 4 + 3]).toBe(255);
  });

  it('masks every cell its side has not scouted and the scouted ring beside them', async () => {
    const { sim, fog } = await opening('escort');
    const known = sim.knowledgeOf('A')!.scouted;
    const mask = unseenMaskPixels(fog, false);
    const { cols, rows } = fog;
    const besideUnscouted = (i: number): boolean => {
      const c = i % cols;
      const r = (i - c) / cols;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        const rr = r + dr;
        const cc = c + dc;
        if (rr >= 0 && rr < rows && cc >= 0 && cc < cols && known[rr * cols + cc] === 0) return true;
      }
      return false;
    };
    for (let i = 0; i < known.length; i++) expect(mask[i * 4 + 3]).toBe(besideUnscouted(i) ? 255 : 0);
    const flipped = unseenMaskPixels(fog, true);
    expect(flipped[(known.length - 1) * 4 + 3]).toBe(mask[3]);
  });

  it('lifts off a site once it has been scouted', async () => {
    const { sim, world, fog } = await opening('koth');
    const hill = sim.capturePoints[0]!;
    sim.dots.find((d) => d.side === 'A')!.pos = { ...hill.pos };
    sim.step(1 / 60);
    fog.update(sim.dots, sim.capturePoints, sim.regions);
    expect(fog.stateAtPoint(hill.pos)).toBe('clear');
    const mask = unseenMaskPixels(fog, false);
    const cell = Math.floor(hill.pos.y / fog.cellSize) * fog.cols + Math.floor(hill.pos.x / fog.cellSize);
    expect(mask[cell * 4 + 3]).toBe(0);
    let pixels = new Uint8ClampedArray(0);
    renderFog({ drawFog: (p) => { pixels = p.slice(); } }, fog, sim.capturePoints, fitCamera(world, { width: 1280, height: 720 }));
    expect(pixels[cell * 4 + 3]).toBe(0);
  });
});
