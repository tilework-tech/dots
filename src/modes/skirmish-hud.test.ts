import { describe, expect, it } from 'vitest';
import { buildMatchDefinition } from '../app/setup';
import { createMatchSimulation } from '../app/match';
import { AUTHORED_MODES, listAuthoredMaps } from '../core/authored-maps';
import { hudViewModel } from '../render/hud';

describe('skirmish reserve guidance', () => {
  it.each(AUTHORED_MODES.filter(id => id !== 'attack-defend' && id !== 'escort'))('explains exhaustion before active play in %s while keeping the mode goal visible', modeId => {
    const built = buildMatchDefinition({ modeId, mapId: listAuthoredMaps(modeId)[0]!.id,
      seed: 7, layout: { sides: 2, perSide: 1 }, humanCount: 1, aiTier: 'medium' });
    if (!built.ok) throw new Error(built.reason);
    const { sim } = createMatchSimulation(built.def);
    const setupTicks = built.def.ruleset?.assault?.setupTicks ?? 0;
    for (let tick = 0; tick <= setupTicks; tick++) sim.step(1 / 60);
    const mission = sim.getMatchStatus().objective;
    // The loss needs both an empty pool and no remaining fighters, not just spending the final reserve.
    expect(mission?.text).toMatch(/lose.*troops.*reinforcements/i);
    expect(mission?.text).toMatch(/point|hill|flag|cart/i);
    for (const localTeam of ['A', 'B']) {
      const hud = hudViewModel({ timeRemaining: 600, sides: [], localTeam,
        mission, result: null, disconnected: false, overtime: false });
      expect(hud.mission?.text).toBe(mission?.text);
    }
  });
});
