import { describe, expect, it } from 'vitest';
import { linearCpMatchDefinition } from '../core/index';
import { authoredFiveCp } from '../core/authored-5cp';
import { createMatchSimulation } from '../app/match';
import { hudPoints, hudSidesFromStatus, hudViewModel } from '../render/hud';
import { onlineHudRules } from './online-hud';

describe('online base warnings', () => {
  it.each(['A', 'B'])('warns %s using the room definition without changing gameplay', localTeam => {
    const def = linearCpMatchDefinition({ seed: 83 });
    def.map = authoredFiveCp(def.seed)!;
    const original = JSON.stringify(def);
    const { sim } = createMatchSimulation(def);
    const enemy = localTeam === 'A' ? 'B' : 'A';
    for (const [i,p] of sim.capturePoints.entries()) p.owner = i === 0 ? localTeam : enemy;
    const rules = onlineHudRules(def);
    const model = () => hudViewModel({
      timeRemaining: 100, localTeam,
      sides: hudSidesFromStatus(sim.getMatchStatus(), sim.getSides().map(side => ({side,pool:sim.getPool(side)}))),
      ...rules,
      armed: rules.armed ?? (id => sim.isTriggerArmed(id)),
      points: hudPoints(sim.capturePoints, sim.dots, sim.getSides()),
      result: sim.getMatchResult(), disconnected: false, overtime: false,
    });
    expect(model().alerts).toContainEqual({ level: 'warn', text: 'Defend your base. It’s your last point.' });
    sim.capturePoints[1]!.owner = localTeam;
    expect(model().alerts).toEqual([]);
    expect(JSON.stringify(def)).toBe(original);
    expect(def.ruleset).toBeUndefined();
  });
});
