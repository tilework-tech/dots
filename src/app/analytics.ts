import type { AiTier, MatchDefinition, SideId } from '../core/matchdef';
import { isProceduralMap } from '../core/procedural/generate';
import type { MatchResult } from '../core/simulation';
import { SKIRMISH_MODES } from '../core/skirmish-modes';
import { matchFog } from './match';

export const eventFields = {
  $pageview: [],
  $autocapture: ['$event_type'],
  menu_opened: [],
  cta_clicked: ['cta'],
  how_to_play_opened: [],
  online_room_created: [],
  online_room_joined: [],
  match_started: ['mode', 'map_type', 'fog', 'villages', 'difficulty', 'online', 'quick_start'],
  match_ended: ['mode', 'result', 'duration_s'],
  campaign_mission_started: ['mission'],
  campaign_mission_completed: ['mission'],
} as const;

export type Capture = (event: keyof typeof eventFields, properties: Record<string, string | number | boolean>) => void;

type Player = { side: SideId; difficulty: AiTier; mission?: string; quickStart?: boolean } | { side: SideId; resumed: boolean };

/** Keep the same finish callback across a room's recovery launches. */
export function trackMatch(capture: Capture, def: MatchDefinition, player: Player) {
  const mode = def.modeId === 'mission' ? 'mission' : SKIRMISH_MODES.find(id => id === def.modeId);
  if (!mode) return () => {};
  const online = 'resumed' in player;
  const mission = online ? undefined : player.mission;
  if (!online || !player.resumed) {
    capture('match_started', {
      mode, online,
      map_type: isProceduralMap(def.map) ? 'random' : 'fixed',
      fog: matchFog(def),
      villages: def.tuning.villages?.sites.length ?? 0,
      ...(online ? {} : { difficulty: player.difficulty }),
      ...(!online && player.quickStart ? { quick_start: true } : {}),
    });
    if (mission) capture('campaign_mission_started', { mission });
  }

  let finished = false;
  return (outcome: MatchResult, elapsed: number) => {
    if (finished) return;
    finished = true;
    const result = outcome.winner === null ? 'draw' : outcome.winner === player.side ? 'win' : 'loss';
    capture('match_ended', { mode, result, duration_s: Math.round(elapsed) });
    if (mission && result === 'win') capture('campaign_mission_completed', { mission });
  };
}
