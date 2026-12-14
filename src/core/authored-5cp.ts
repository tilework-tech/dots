/** The shipped 5CP rotation. JSON files own every coordinate; no geometry RNG. */
import station from '../../maps/5cp/union-station.json';
import yard from '../../maps/5cp/switchyard.json';
import quay from '../../maps/5cp/customs-quay.json';
import { parseMapData } from './map-load';
import { cloneMapData } from './map';
import type { MapData } from './map';

const maps = [station, yard, quay].map(raw => {
  const result = parseMapData(JSON.stringify(raw));
  if (!result.ok) throw new Error(`Invalid shipped 5CP map: ${result.reason}`);
  return result.map;
});

export function listFiveCpMaps(): { id: string; name: string; description: string }[] {
  return maps.map(m => {
    const { id, name, description } = m.presentation!;
    return { id, name, description };
  });
}

/** A seed selects a fixed map; an explicit id takes precedence. Fresh state per match. */
export function authoredFiveCp(seed: number, id?: string): MapData | undefined {
  const map = id === undefined ? maps[(seed >>> 0) % maps.length] : maps.find(m => m.presentation!.id === id);
  return map && cloneMapData(map);
}
