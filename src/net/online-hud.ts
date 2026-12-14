import type { MatchDefinition } from '../core/matchdef';
import { hudRules } from '../render/hud';
import { getMode } from '../modes/registry';
import type { HudView } from '../render/hud';

export function onlineHudRules(def: MatchDefinition): ReturnType<typeof hudRules> & Pick<HudView, 'armed'> {
  if (def.ruleset !== undefined || def.map === undefined) return hudRules(def);
  // Legacy online definitions use the simulation's built-in capture win rule.
  // Mirror that rule for presentation without changing the recorded definition.
  const ruleset = getMode(def.modeId).buildRuleset(def.sides, def.map, def.tuning);
  return { ...hudRules({ ...def, ruleset }), armed: id => ruleset.triggers.some(t => t.id === id && t.enabled) };
}
