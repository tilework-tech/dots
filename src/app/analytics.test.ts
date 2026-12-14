import { describe, expect, it } from 'vitest';
import { getScenario } from '../campaign/catalogue';
import { scenarioMatchDefinition } from '../campaign/scenario';
import { proceduralMatchDefinition, soloMatchDefinition } from './setup';
import { trackMatch } from './analytics';

function recorder() {
  const events: unknown[] = [];
  return { events, capture: (event: string, properties: object) => { events.push({ event, properties }); } };
}

describe('match analytics', () => {
  it('reports effective setup without the typed seed or the raw end reason', () => {
    const setup = proceduralMatchDefinition('koth', 47123, 'medium', undefined, 'extra', 'known', 4);
    if (!setup.ok) throw Error(setup.reason);
    const { capture, events } = recorder();
    const finish = trackMatch(capture, setup.def, { side: 'A', difficulty: 'medium' });
    finish({ winner: null, reason: 'sensitive' }, 12.75);
    expect(events).toEqual([
      { event: 'match_started', properties: { mode: 'koth', map_type: 'random', fog: 'known', villages: 4, difficulty: 'medium', online: false } },
      { event: 'match_ended', properties: { mode: 'koth', result: 'draw', duration_s: 13 } },
    ]);
  });

  it('counts one result from the local online side on repeated resolution', () => {
    const setup = soloMatchDefinition('escort', 1, 'easy');
    if (!setup.ok) throw Error(setup.reason);
    const { capture, events } = recorder();
    const finish = trackMatch(capture, setup.def, { side: 'B', resumed: false });
    finish({ winner: 'B', reason: 'delivered' }, 88);
    finish({ winner: 'B', reason: 'delivered' }, 88);
    expect(events).toEqual([
      { event: 'match_started', properties: { mode: 'escort', map_type: 'fixed', fog: 'known', villages: 0, online: true } },
      { event: 'match_ended', properties: { mode: 'escort', result: 'win', duration_s: 88 } },
    ]);
  });

  it('finishes an online match restored on a new page without counting another start', () => {
    const setup = soloMatchDefinition('koth', 1, 'easy');
    if (!setup.ok) throw Error(setup.reason);
    const { capture, events } = recorder();
    const finish = trackMatch(capture, setup.def, { side: 'A', resumed: true });
    finish({ winner: 'B', reason: 'score' }, 98);
    expect(events).toEqual([{ event: 'match_ended', properties: { mode: 'koth', result: 'loss', duration_s: 98 } }]);
  });

  it('counts retries and completes a mission only on victory', () => {
    const { capture, events } = recorder();
    const def = scenarioMatchDefinition(getScenario('hunt')!, 123, 'easy');
    for (const winner of ['B', 'A']) {
      trackMatch(capture, def, { side: 'A', difficulty: 'easy', mission: 'hunt' })({ winner, reason: 'trigger' }, 60);
    }
    const start = { event: 'campaign_mission_started', properties: { mission: 'hunt' } };
    expect(events).toEqual([
      expect.objectContaining({ event: 'match_started' }), start,
      { event: 'match_ended', properties: { mode: 'mission', result: 'loss', duration_s: 60 } },
      expect.objectContaining({ event: 'match_started' }), start,
      { event: 'match_ended', properties: { mode: 'mission', result: 'win', duration_s: 60 } },
      { event: 'campaign_mission_completed', properties: { mission: 'hunt' } },
    ]);
  });
});
