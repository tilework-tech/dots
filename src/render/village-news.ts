/**
 * Villages changing hands, as news for the viewer: a short line for the HUD ("Red captured
 * Ashby.", "You lost Ashby.") and a pencil ring that flashes on the village. Render-
 * only: it reads the simulation's live village owners frame to frame and never touches it.
 */

import type { SideId } from '../core/matchdef';
import type { VillageState } from '../core/villages';
import type { Camera } from './camera';
import { worldLengthToScreen, worldToScreen } from './camera';
import { SIDE_NAMES, teamColor } from './colors';
import { markSeed, sketchRing } from './pencil';
import type { Canvas2D } from './renderer';

/** How a notice reads for the viewer: their gain, their loss, or someone else's news. */
export type VillageNoticeTone = 'gain' | 'loss' | 'news';

export interface VillageNotice {
  text: string;
  tone: VillageNoticeTone;
}

export interface VillageChange extends VillageNotice {
  village: VillageState;
  /** The new holder. */
  side: SideId;
}

/** Seconds a capture's ring flashes on the village. */
export const VILLAGE_FLASH_SECONDS = 1.6;

/** The line for a village `name` going from `before` to `after`, read by side `me`. */
export function villageNotice(name: string, before: SideId | null, after: SideId, me: SideId): VillageNotice {
  if (after === me) return { text: `You captured ${name}.`, tone: 'gain' };
  if (before === me) return { text: `You lost ${name}.`, tone: 'loss' };
  return { text: `${SIDE_NAMES[after] ?? after} captured ${name}.`, tone: 'news' };
}

export class VillageNews {
  private readonly owners = new Map<string, SideId | null>();
  private readonly flashing: { village: VillageState; at: number }[] = [];

  constructor(private readonly me: SideId) {}

  /**
   * Compare this frame's owners with the last frame's: one change for each village taken
   * since (a village emptied by a board reset is not news). The first look only learns the owners.
   */
  observe(villages: readonly VillageState[], time: number): VillageChange[] {
    const changes: VillageChange[] = [];
    for (const v of villages) {
      const id = v.site.id;
      const known = this.owners.has(id);
      const before = this.owners.get(id) ?? null;
      this.owners.set(id, v.owner);
      if (!known || v.owner === null || v.owner === before) continue;
      changes.push({ ...villageNotice(v.site.name, before, v.owner, this.me), village: v, side: v.owner });
      this.flashing.push({ village: v, at: time });
    }
    return changes;
  }

  /** The captures still flashing at `time`, oldest first. */
  flashes(time: number): { village: VillageState; at: number }[] {
    while (this.flashing.length > 0 && time - this.flashing[0]!.at >= VILLAGE_FLASH_SECONDS) this.flashing.shift();
    return this.flashing.slice();
  }
}

/**
 * The capture flash: a pencil ring in the new holder's colour that swells off the village's
 * edge and fades, twice, so a capture catches the eye on a crowded map. With reduced
 * motion the ring stays put and only fades.
 */
export function renderVillageFlashes(ctx: Canvas2D, news: VillageNews, cam: Camera, time: number, pixelRatio: number, reducedMotion: boolean): void {
  for (const { village, at } of news.flashes(time)) {
    if (village.owner === null) continue;
    const t = (time - at) / VILLAGE_FLASH_SECONDS;
    const p = worldToScreen(cam, village.site.pos);
    const r = worldLengthToScreen(cam, village.site.radius);
    const ink = teamColor(village.owner);
    for (let k = 0; k < 2; k++) {
      const local = reducedMotion ? t : Math.min(1, Math.max(0, (t - k * 0.25) / 0.75));
      if (local <= 0 || local >= 1) continue;
      const grow = reducedMotion ? 6 * pixelRatio : (6 + 22 * (1 - (1 - local) ** 2)) * pixelRatio;
      sketchRing(ctx, p.x, p.y, r + grow, { ink, alpha: 0.9 * (1 - local), width: (2.6 - k) * pixelRatio, seed: markSeed(7101, at, k), scale: pixelRatio });
    }
  }
}
