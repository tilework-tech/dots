import portraits from '../../public/art/portraits/manifest.json';
import { assetUrl } from './deploy';

/** People mentioned, including those remembered or off-screen; ranks may change. */
export function briefingCast(briefing: string) {
  return Object.entries(portraits)
    .map(([id, portrait]) => ({ id, ...portrait, position: briefing.search(new RegExp(`\\b${id}\\b`, 'i')) }))
    .filter((person) => person.position >= 0)
    .sort((a, b) => a.position - b.position);
}

/** Names remain ordinary visible text when portrait requests fail. */
export function briefingCastHtml(briefing: string, base: string): string {
  const cast = briefingCast(briefing);
  if (cast.length === 0) return '';
  return `<div class="briefing-cast" role="group" aria-label="People in this briefing">
    <p class="briefing-cast-title">In this briefing</p>
    <ul>${cast.map((person) => `<li${person.enemy ? ' class="briefing-cast-enemy"' : ''}>
      <img src="${assetUrl(base, person.src)}"
        srcset="${assetUrl(base, person.src)} 1x, ${assetUrl(base, person.src2x)} 2x"
        width="256" height="256" alt="" decoding="async">
      <span class="briefing-cast-name">${person.name}</span>${person.enemy ? '<span class="briefing-cast-side">Enemy</span>' : ''}
    </li>`).join('')}</ul>
  </div>`;
}
