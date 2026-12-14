/**
 * The campaign overworld: where each mission sits on the drawn front map, which
 * missions are open, and where the front line stands. Pure data and progress rules —
 * the screen that draws it lives in `src/app/campaign-dom.ts`.
 *
 * Map coordinates are in a 1000 × 560 frame, west (the sea) to east (enemy ground).
 * Missions unlock in campaign order: the first mission not yet won is the one open to
 * play, won missions stay replayable, and everything else is locked. A win on any
 * mission is saved, so one won out of order counts once its turn comes.
 */

export interface OverworldNode {
  /** The scenario id (campaign catalogue order). */
  id: string;
  act: 1 | 2 | 3;
  /** The place on the map; a revisited place carries two nodes side by side. */
  place: string;
  x: number;
  y: number;
  /** Where the front line stands while this is the mission to play. */
  frontX: number;
}

export const OVERWORLD_WIDTH = 1000;
export const OVERWORLD_HEIGHT = 560;

export const OVERWORLD: readonly OverworldNode[] = [
  { id: 'hunt', act: 1, place: 'Kingswood', x: 868, y: 446, frontX: 930 },
  { id: 'outpost', act: 1, place: 'Outpost', x: 760, y: 338, frontX: 830 },
  { id: 'ridge', act: 1, place: 'Ridge', x: 606, y: 214, frontX: 670 },
  { id: 'thornwood', act: 1, place: 'Thornwood', x: 540, y: 290, frontX: 590 },
  { id: 'bracken', act: 1, place: 'Bracken', x: 652, y: 292, frontX: 560 },
  { id: 'wendle', act: 1, place: 'Wendle', x: 452, y: 244, frontX: 500 },
  { id: 'rail-junction', act: 1, place: 'Coldbeck Junction', x: 268, y: 250, frontX: 340 },
  { id: 'harbor', act: 2, place: 'Gullhaven', x: 122, y: 330, frontX: 180 },
  { id: 'corran', act: 2, place: 'Corran Moss', x: 160, y: 196, frontX: 176 },
  { id: 'pass', act: 2, place: 'Greyfang Pass', x: 548, y: 80, frontX: 172 },
  { id: 'saltfen', act: 2, place: 'Saltfen', x: 104, y: 476, frontX: 168 },
  { id: 'castle', act: 2, place: 'Kingsgate', x: 196, y: 392, frontX: 164 },
  { id: 'millford', act: 3, place: 'Millford', x: 590, y: 436, frontX: 410 },
  { id: 'ridge-assault', act: 3, place: 'Ridge', x: 664, y: 214, frontX: 570 },
  { id: 'outpost-retake', act: 3, place: 'Outpost', x: 818, y: 338, frontX: 730 },
  { id: 'hillfort', act: 3, place: 'Varnholt', x: 840, y: 104, frontX: 800 },
  { id: 'ravensburg', act: 3, place: 'Ravensburg', x: 936, y: 452, frontX: 850 },
  { id: 'enemy-railhead', act: 3, place: 'Enemy Railhead', x: 928, y: 100, frontX: 880 },
];

/** Where the front line stands once the whole campaign is won. */
const FINAL_FRONT_X = 970;

/**
 * The mission a tap at `point` (map units) is for: the nearest node whose centre lies
 * within `reach` of it on both axes — a square target, so a 44 px touch box round a
 * small node counts to its corners — or none. Where two nodes' targets overlap, the
 * nearer centre wins, so a tap between them never picks the farther mission.
 */
export function nodeNear(point: { x: number; y: number }, reach: number): OverworldNode | undefined {
  let best: OverworldNode | undefined;
  let bestDistance = Infinity;
  for (const node of OVERWORLD) {
    if (Math.abs(node.x - point.x) > reach || Math.abs(node.y - point.y) > reach) continue;
    const distance = Math.hypot(node.x - point.x, node.y - point.y);
    if (distance < bestDistance) { best = node; bestDistance = distance; }
  }
  return best;
}

export const CAMPAIGN_STORAGE_KEY = 'dots-campaign-v1';

/** Saved campaign progress: the missions won, in campaign order. */
export interface CampaignProgress { completed: readonly string[] }

export type MissionState = 'completed' | 'available' | 'locked';

const inCampaignOrder = (ids: readonly string[]): string[] =>
  OVERWORLD.filter((node) => ids.includes(node.id)).map((node) => node.id);

/** Saved progress from storage; missing or corrupt data is a fresh campaign. */
export function parseCampaignProgress(raw: string | null): CampaignProgress {
  const fresh: CampaignProgress = { completed: [] };
  try {
    const value: unknown = JSON.parse(raw ?? 'null');
    if (!value || typeof value !== 'object') return fresh;
    const completed = (value as Record<string, unknown>).completed;
    if (!Array.isArray(completed) || !completed.every((id) => typeof id === 'string')) return fresh;
    return { completed: inCampaignOrder(completed) };
  } catch { return fresh; }
}

export function serializeCampaignProgress(progress: CampaignProgress): string {
  return JSON.stringify({ completed: progress.completed });
}

const nextNode = (progress: CampaignProgress): OverworldNode | undefined =>
  OVERWORLD.find((node) => !progress.completed.includes(node.id));

export function missionState(progress: CampaignProgress, id: string): MissionState {
  if (progress.completed.includes(id)) return 'completed';
  return nextNode(progress)?.id === id ? 'available' : 'locked';
}

/**
 * Progress after winning `id`. Every campaign win is kept, even one played out of order:
 * the first mission not yet won stays the next to play. A win on an unknown id changes
 * nothing.
 */
export function recordVictory(progress: CampaignProgress, id: string): CampaignProgress {
  if (!OVERWORLD.some((node) => node.id === id) || progress.completed.includes(id)) return progress;
  return { completed: inCampaignOrder([...progress.completed, id]) };
}

/** The mission to play next — the final mission once the campaign is won. */
export function currentMission(progress: CampaignProgress): string {
  return (nextNode(progress) ?? OVERWORLD[OVERWORLD.length - 1]!).id;
}

/** The front line's x on the overworld for this progress. */
export function frontLineX(progress: CampaignProgress): number {
  return nextNode(progress)?.frontX ?? FINAL_FRONT_X;
}
