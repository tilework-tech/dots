/** Named battlefields by mode. Every coordinate is owned by a shipped JSON file. */
import clock_hall from '../../maps/koth/clock-hall.json';
import transfer_yard from '../../maps/koth/transfer-yard.json';
import dock_gate from '../../maps/koth/dock-gate.json';
import station_district from '../../maps/domination/station-district.json';
import marshalling_district from '../../maps/domination/marshalling-district.json';
import port_authority from '../../maps/domination/port-authority.json';
import terminal_assault from '../../maps/attack-defend/terminal-assault.json';
import depot_siege from '../../maps/attack-defend/depot-siege.json';
import customs_breach from '../../maps/attack-defend/customs-breach.json';
import mail_run from '../../maps/escort/mail-run.json';
import quay_convoy from '../../maps/escort/quay-convoy.json';
import foundry_delivery from '../../maps/escort/foundry-delivery.json';
import parcel_vaults from '../../maps/ctf/parcel-vaults.json';
import freight_exchange from '../../maps/ctf/freight-exchange.json';
import bonded_vaults from '../../maps/ctf/bonded-vaults.json';
import { authoredFiveCp, listFiveCpMaps } from './authored-5cp';
import { cloneMapData } from './map';
import { parseMapData } from './map-load';
import type { MapData } from './map';

/** All modes with a shipped rotation, in setup order. */
export { SKIRMISH_MODES as AUTHORED_MODES } from './skirmish-modes';
const sources = {
  'koth': [clock_hall, transfer_yard, dock_gate],
  'domination': [station_district, marshalling_district, port_authority],
  'attack-defend': [terminal_assault, depot_siege, customs_breach],
  'escort': [mail_run, quay_convoy, foundry_delivery],
  'ctf': [parcel_vaults, freight_exchange, bonded_vaults],
};
const rotations = new Map<string, MapData[]>(Object.entries(sources).map(([mode, maps]) => [mode, maps.map(raw => {
  const result = parseMapData(JSON.stringify(raw));
  if (!result.ok) throw new Error(`Invalid shipped ${mode} map: ${result.reason}`);
  return result.map;
})]));

export function listAuthoredMaps(modeId: string): { id: string; name: string; description: string }[] {
  if (modeId === 'linear-cp') return listFiveCpMaps();
  return (rotations.get(modeId) ?? []).map(map => {
    const { id, name, description } = map.presentation!;
    return { id, name, description };
  });
}

export function authoredMap(modeId: string, seed: number, id?: string): MapData | undefined {
  if (modeId === 'linear-cp') return authoredFiveCp(seed,id);
  const maps = rotations.get(modeId);
  if (!maps) return undefined;
  const map = id === undefined ? maps[(seed >>> 0) % maps.length] : maps.find(m => m.presentation!.id === id);
  return map && cloneMapData(map);
}
