import { describe, expect, it } from 'vitest';
import { listScenarios } from './catalogue';
import {
  OVERWORLD,
  currentMission,
  missionState,
  nodeNear,
  parseCampaignProgress,
  recordVictory,
  serializeCampaignProgress,
} from './overworld';
import type { CampaignProgress } from './overworld';

const ids = listScenarios().map((s) => s.id);
const fresh = parseCampaignProgress(null);
const winThrough = (count: number): CampaignProgress =>
  ids.slice(0, count).reduce(recordVictory, fresh);

describe('the overworld map', () => {
  it('tells one story in three acts — falling back, holding at the water, taking it back — of eighteen missions', () => {
    const acts = [1, 2, 3].map((act) => OVERWORLD.filter((node) => node.act === act).map((node) => node.id));
    expect(acts).toEqual([
      ['hunt', 'outpost', 'ridge', 'thornwood', 'bracken', 'wendle', 'rail-junction'],
      ['harbor', 'corran', 'pass', 'saltfen', 'castle'],
      ['millford', 'ridge-assault', 'outpost-retake', 'hillfort', 'ravensburg', 'enemy-railhead'],
    ]);
  });

  it('moves the front line west through the first two acts and back east through the third', () => {
    const fronts = (act: number): number[] => OVERWORLD.filter((node) => node.act === act).map((node) => node.frontX);
    const falling = [...fronts(1), ...fronts(2)];
    expect(falling).toEqual([...falling].sort((a, b) => b - a));
    expect(fronts(3)).toEqual([...fronts(3)].sort((a, b) => a - b));
  });

  it('places every campaign mission once, in campaign order', () => {
    expect(OVERWORLD.map((node) => node.id)).toEqual(ids);
  });
});

describe('unlocking', () => {
  it('opens only the first mission on a fresh campaign', () => {
    expect(ids.map((id) => missionState(fresh, id))).toEqual(['available', ...ids.slice(1).map(() => 'locked')]);
    expect(currentMission(fresh)).toBe(ids[0]);
  });

  it('opens the next mission on a win and keeps the won one replayable', () => {
    const progress = winThrough(3);
    expect(missionState(progress, ids[0]!)).toBe('completed');
    expect(missionState(progress, ids[2]!)).toBe('completed');
    expect(missionState(progress, ids[3]!)).toBe('available');
    expect(missionState(progress, ids[4]!)).toBe('locked');
    expect(currentMission(progress)).toBe(ids[3]);
  });

  it('treats an unknown mission as locked', () => {
    expect(missionState(winThrough(ids.length), 'no-such-mission')).toBe('locked');
  });

  it('saves a win on a mission played out of order, without skipping the missions before it', () => {
    const progress = recordVictory(fresh, ids[5]!);
    expect(missionState(progress, ids[5]!)).toBe('completed');
    expect(missionState(progress, ids[0]!)).toBe('available');
    expect(currentMission(progress)).toBe(ids[0]);
    expect(parseCampaignProgress(serializeCampaignProgress(progress))).toEqual(progress);
  });

  it('keeps every win when the earlier missions are won afterwards', () => {
    const progress = [ids[4]!, ids[2]!, ids[0]!, ids[1]!].reduce(recordVictory, fresh);
    expect(ids.slice(0, 5).map((id) => missionState(progress, id))).toEqual(['completed', 'completed', 'completed', 'available', 'completed']);
    expect(currentMission(progress)).toBe(ids[3]);
  });

  it('ignores a win on an unknown mission', () => {
    expect(recordVictory(fresh, 'no-such-mission')).toEqual(fresh);
  });

  it('changes nothing when a won mission is replayed and won again', () => {
    const progress = winThrough(3);
    const replayed = recordVictory(progress, ids[0]!);
    expect(ids.map((id) => missionState(replayed, id))).toEqual(ids.map((id) => missionState(progress, id)));
    expect(currentMission(replayed)).toBe(ids[3]);
  });

  it('points at the final mission once the campaign is complete', () => {
    const done = winThrough(ids.length);
    expect(ids.every((id) => missionState(done, id) === 'completed')).toBe(true);
    expect(currentMission(done)).toBe(ids[ids.length - 1]);
  });
});

describe('saved progress', () => {
  it('round-trips through storage', () => {
    const progress = winThrough(4);
    expect(parseCampaignProgress(serializeCampaignProgress(progress))).toEqual(progress);
  });

  it('reads missing or corrupt data as a fresh campaign', () => {
    for (const raw of [null, '{', 'null', '42', '[]', '{"completed":"outpost"}', '{"completed":[1,2]}']) {
      expect(parseCampaignProgress(raw)).toEqual(fresh);
    }
  });

  it('drops missions that are no longer in the campaign', () => {
    const progress = parseCampaignProgress(JSON.stringify({ completed: [ids[0], 'cut-mission', ids[1]] }));
    expect(ids.slice(0, 3).map((id) => missionState(progress, id))).toEqual(['completed', 'completed', 'available']);
    expect(currentMission(progress)).toBe(ids[2]);
  });

  it('counts a mission saved twice as one win', () => {
    const progress = parseCampaignProgress(JSON.stringify({ completed: [ids[0], ids[0]] }));
    expect(parseCampaignProgress(serializeCampaignProgress(progress))).toEqual(winThrough(1));
    expect(currentMission(progress)).toBe(ids[1]);
  });

  it('sends the player to a mission added before their furthest win', () => {
    const progress = parseCampaignProgress(JSON.stringify({ completed: [ids[0], ids[2]] }));
    expect(ids.slice(0, 4).map((id) => missionState(progress, id))).toEqual(['completed', 'available', 'completed', 'locked']);
    expect(currentMission(progress)).toBe(ids[1]);
  });
});

describe('finding the mission under a tap', () => {
  const at = (id: string) => OVERWORLD.find((node) => node.id === id)!;

  it('finds a mission anywhere in the square reach round it, corners included', () => {
    const ridge = at('ridge');
    expect(nodeNear({ x: ridge.x + 20, y: ridge.y }, 30)?.id).toBe('ridge');
    expect(nodeNear({ x: ridge.x - 29, y: ridge.y + 29 }, 30)?.id).toBe('ridge');
  });

  it('gives a tap between two close missions to the nearer one', () => {
    const outpost = at('outpost');
    const retaken = at('outpost-retake');
    const mid = (outpost.x + retaken.x) / 2;
    expect(retaken.y, 'the two outposts sit side by side').toBe(outpost.y);
    expect(nodeNear({ x: mid - 4, y: outpost.y }, 40)?.id).toBe('outpost');
    expect(nodeNear({ x: mid + 4, y: outpost.y }, 40)?.id).toBe('outpost-retake');
  });

  it('finds nothing outside every mission\'s reach', () => {
    const ridge = at('ridge');
    expect(nodeNear({ x: ridge.x - 31, y: ridge.y }, 30)).toBeUndefined();
    expect(nodeNear({ x: 0, y: 0 }, 30)).toBeUndefined();
  });
});
