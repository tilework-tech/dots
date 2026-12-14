/**
 * Camera framing for the campaign map on the table: the campaign is played on the same
 * painted sheet the menu shows, so opening it is a camera move, not a new screen. Pure.
 *
 * - `CAMPAIGN_SHOT` frames every mission seal beside the campaign column.
 * - `campaignFlight` is the move from the menu table: down low over the mission to play,
 *   then up to the whole campaign map.
 * - `missionShot` is the close-up on a mission before it starts.
 */
import { OVERWORLD } from '../campaign/overworld';
import { NODE_RADIUS } from '../campaign/overworld-map';
import { mapToSheet } from './shots';
import type { Shot } from './shots';

const xs = OVERWORLD.map((n) => n.x);
const ys = OVERWORLD.map((n) => n.y);
const centre = mapToSheet((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2);

/** Every mission seal, with a little room round the outermost ones. */
export const CAMPAIGN_SHOT: Shot = Object.freeze({
  x: centre.x,
  y: centre.y,
  width: (Math.max(...xs) - Math.min(...xs) + 2 * NODE_RADIUS) * 1.06,
});

/** How long the flight from the menu takes (ms). */
export const CAMPAIGN_FLIGHT_MS = 2400;
/** How long the pull-back from a close shot (the intro's end) to the campaign map takes (ms). */
export const CAMPAIGN_RETURN_MS = 1600;

/** How low the flight dips over the mission to play (sheet width in frame). */
const FLIGHT_LOW = 560;

/** The move from the menu table to the campaign map, flying low over mission `id` on the way. */
export function campaignFlight(id: string): { to: Shot; via: Shot } {
  const node = OVERWORLD.find((n) => n.id === id) ?? OVERWORLD[0]!;
  const c = mapToSheet(node.x, node.y);
  return { to: CAMPAIGN_SHOT, via: { x: c.x, y: c.y, width: FLIGHT_LOW } };
}

/** The close-up on mission `id`'s seal. */
export function missionShot(id: string): Shot {
  const node = OVERWORLD.find((n) => n.id === id) ?? OVERWORLD[0]!;
  const c = mapToSheet(node.x, node.y);
  return { x: c.x, y: c.y, width: 260 };
}
