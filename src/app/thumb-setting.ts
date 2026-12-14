/**
 * The selection setting, for touch, mouse and pen alike: `?thumb=nearest` turns on the nearest-first
 * grab (a held press takes the units closest to it, more the longer it holds) and remembers it on this
 * device; `?thumb=ring` turns it off again (back to the expanding ring) and is remembered too. On by default.
 */

export type ThumbSelect = 'ring' | 'nearest';

/** `localStorage` key holding the chosen selection. */
export const THUMB_SELECT_KEY = 'dots.thumb';

/** The selection for a page's query string and the stored choice: the URL wins and is what gets stored. */
export function thumbSelect(search: string, stored: string | null): { mode: ThumbSelect; store: ThumbSelect | null } {
  const asked = new URLSearchParams(search).get('thumb');
  if (asked === 'nearest' || asked === 'ring') return { mode: asked, store: asked };
  return { mode: stored === 'ring' ? 'ring' : 'nearest', store: null };
}
