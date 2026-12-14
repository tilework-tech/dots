/**
 * The map and fog choices of match setup (Play vs AI and online rooms): a fixed map from the
 * mode's rotation, or a random map generated from a seed the player can see, type and re-roll.
 * Pure and DOM-free; the menu and the online lobby share it.
 */

import type { MapSize } from '../core/procedural/size';
import type { MapData } from '../core/map';
import type { MatchFog } from '../core/matchdef';
import type { RoomSetup } from '../net/lobby';
import { DEFAULT_VILLAGE_COUNT } from '../core/villages';
import type { VillageCount } from '../core/villages';

/** The fog a match starts with unless the player picks another (as `matchFog` resolves an unset one). */
export const DEFAULT_FOG: Readonly<{ random: MatchFog; fixed: MatchFog }> = { random: 'hidden', fixed: 'known' };

/** The map-picker value that stands for a random map. */
export const RANDOM_MAP_ID = 'random';

/** Shown in the map picker above the mode's fixed maps. */
export const RANDOM_MAP_CHOICE = {
  id: RANDOM_MAP_ID,
  name: 'Random map',
} as const;

export const MAP_SIZE_LABELS: Record<MapSize, string> = { normal: 'Normal', large: 'Large', huge: 'Huge' };

/** The fog choices, in picker order. */
export const FOG_CHOICES: readonly { value: MatchFog; label: string }[] = [
  { value: 'hidden', label: 'Hidden map' },
  { value: 'known', label: 'Known map' },
];

export const fogLabel = (fog: MatchFog): string => FOG_CHOICES.find((c) => c.value === fog)!.label;

/** A short seed a player can read out and type: 1 to 99999. */
export function rollSeed(random: () => number = Math.random): number {
  return 1 + Math.floor(random() * 99999);
}

/** A typed seed, or `null` when it is not a whole number in the 32-bit range. */
export function parseSeedInput(raw: string): number | null {
  const text = raw.trim();
  if (!/^-?\d+$/.test(text)) return null;
  const seed = Number(text);
  return Number.isSafeInteger(seed) && Math.abs(seed) <= 0x7fffffff ? seed : null;
}

/** The fog a map starts with: hidden on a random map, known on a fixed one. */
export function defaultFogFor(mapId: string): MatchFog {
  return mapId === RANDOM_MAP_ID ? DEFAULT_FOG.random : DEFAULT_FOG.fixed;
}

/**
 * A map as the setup table shows it before a Hidden-map match: the blank sheet and the two
 * bases only, so no ground, objective or village is seen before it is scouted.
 */
export function unscoutedSheet(map: MapData): MapData {
  const presentation = map.presentation === undefined ? undefined : { ...map.presentation, scenery: [] };
  return { ...map, entities: map.entities.filter((e) => e.kind === 'spawnZone'), ...(presentation === undefined ? {} : { presentation }) };
}

/** A village count as setup text: `No villages`, `4 villages`. */
export const villagesLabel = (count: VillageCount): string => count === 0 ? 'No villages' : `${count} villages`;

/** The room's map, fog and villages on both players' lobby cards. */
export function roomSetupText(setup: RoomSetup): string {
  const map = setup.map === undefined ? 'Fixed maps' : `Random map #${setup.map.seed}`;
  const size = setup.map?.size;
  const sizeText = size && size !== 'normal' ? ` · ${MAP_SIZE_LABELS[size]}` : '';
  const fog = setup.fog ?? (setup.map === undefined ? DEFAULT_FOG.fixed : DEFAULT_FOG.random);
  return `${map}${sizeText} · ${fogLabel(fog)} · ${villagesLabel(setup.villages ?? DEFAULT_VILLAGE_COUNT)}`;
}
