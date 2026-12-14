import { describe, expect, it } from 'vitest';
import { briefingCast, briefingCastHtml } from './briefing-cast';

describe('briefing cast', () => {
  it('shows mentioned people once, in the order the briefing introduces them', () => {
    expect(briefingCast("Captain Brand is wounded. Maren's hunters carry Brand home; Tam follows.")
      .map((person) => person.id)).toEqual(['brand', 'maren', 'tam']);
  });

  it('recognizes promotions, possessives and the enemy without requiring a rank', () => {
    expect(briefingCast('Sergeant Penn joins Quartermaster Hesk. Ruhn’s Guard faces Marshal Hale. Captain Maren seeks Jory.')
      .map((person) => person.id)).toEqual(['penn', 'hesk', 'ruhn', 'hale', 'maren', 'jory']);
  });

  it('matches whole names, rather than names embedded in other words', () => {
    expect(briefingCast('A pennant at the tamarind grove marks the branded wagons.')).toEqual([]);
    expect(briefingCast('')).toEqual([]);
    expect(briefingCast('Hold the bridge.')).toEqual([]);
  });

  it('leaves the briefing alone when it mentions nobody from the cast', () => {
    expect(briefingCastHtml('Hold the bridge.', '/')).toBe('');
  });

  it.each(['/', '/projects-dots/'])('serves both portrait resolutions beneath %s', (base) => {
    const html = briefingCastHtml('Maren faces General Ruhn.', base);
    expect(html).toContain(`src="${base}art/portraits/maren.webp"`);
    expect(html).toContain(`${base}art/portraits/maren.webp 1x, ${base}art/portraits/maren@2x.webp 2x`);
    expect(html).toContain(`src="${base}art/portraits/ruhn.webp"`);
    expect(html).toContain('Enemy');
  });
});
