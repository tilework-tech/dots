import { expect, it } from 'vitest';
import { getScenario, listScenarios } from './catalogue';
import { hudViewModel } from '../render/hud';

it.each(listScenarios())('$name explains each result in a short sentence', ({ id }) => {
  const { ruleset } = getScenario(id)!;
  for (const effect of ruleset.triggers.flatMap(t => t.effects)) {
    if (effect.kind !== 'declareVictory' || !effect.reason) continue;
    const { side: winner, reason } = effect;
    const { banner } = hudViewModel({
      localTeam: 'A', timeRemaining: 0, sides: [], result: { winner, reason },
      disconnected: false, overtime: false, outcomes: ruleset.hud?.outcomes,
    });
    expect(banner?.subtitle, reason).toBe(ruleset.hud?.outcomes?.[reason]);
    expect(banner?.subtitle, reason).toMatch(/^[A-Z].{1,88}[.!?]$/);
  }
});
