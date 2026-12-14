/**
 * Where campaign entry points lead. A mission is always reached through its briefing on
 * the campaign map — from a `?scenario=` link and from the result screen's Retry and
 * Next — unless a link explicitly skips it with `briefing=skip` (benchmarks and tests
 * that need the match at once).
 */

import { OVERWORLD } from '../campaign/overworld';

/** A `?scenario=<id>` link: the mission, and whether it opens on its briefing. */
export interface ScenarioEntry {
  id: string;
  briefing: boolean;
}

/** Read a `?scenario=` link, or `undefined` when the URL has none. */
export function scenarioEntry(params: URLSearchParams): ScenarioEntry | undefined {
  if (!params.has('scenario')) return undefined;
  return { id: params.get('scenario') ?? '', briefing: params.get('briefing') !== 'skip' };
}

/** A campaign mission's exits from play: quit, Retry and (when there is one) Next mission. */
export interface CampaignMissionRoutes {
  onExit: () => void;
  onRetry: () => void;
  onNext?: () => void;
}

/**
 * The routes out of campaign mission `id`, each opening the campaign map through
 * `openMap`: quitting and Retry open it on this mission's briefing, and Next on the
 * following mission's briefing (none after the last). With every mission open, the next
 * unwon mission would be the first one, far from where the player just was.
 */
export function campaignMissionRoutes(id: string, openMap: (selected?: string) => void): CampaignMissionRoutes {
  const next = OVERWORLD[OVERWORLD.findIndex((node) => node.id === id) + 1]?.id;
  return {
    onExit: () => openMap(id),
    onRetry: () => openMap(id),
    ...(next === undefined ? {} : { onNext: () => openMap(next) }),
  };
}
