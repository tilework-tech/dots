import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OVERWORLD } from '../campaign/overworld';
import { INTRO_BEATS, INTRO_DURATION, campaignEntry, introAt, parseIntroSeen } from './campaign-intro';
import { FULL_SHOT, mapToSheet } from './shots';

const manifest = JSON.parse(readFileSync(resolve(__dirname, '../../public/art/portraits/manifest.json'), 'utf8')) as Record<string, unknown>;

describe('campaign intro', () => {
  it('runs between thirty seconds and a minute', () => {
    expect(INTRO_DURATION).toBeGreaterThanOrEqual(30);
    expect(INTRO_DURATION).toBeLessThanOrEqual(60);
  });

  it('opens on the whole map and ends close on the Hunt, at the Kingswood', () => {
    expect(introAt(0).shot).toEqual(FULL_SHOT);
    const hunt = OVERWORLD.find((node) => node.id === 'hunt')!;
    const end = introAt(INTRO_DURATION).shot;
    const at = mapToSheet(hunt.x, hunt.y);
    expect(Math.hypot(end.x - at.x, end.y - at.y)).toBeLessThan(20);
    expect(end.width).toBeLessThan(FULL_SHOT.width / 3);
  });

  it('tells the setting in order: the colony, its port and host, the railway, the Empire, Ruhn, the outpost, the scouts', () => {
    const captions: string[] = [];
    for (let t = 0; t < INTRO_DURATION; t += 0.25) {
      const caption = introAt(t).caption;
      if (caption && captions.at(-1) !== caption) captions.push(caption);
    }
    const order = ['colony', 'Gullhaven', 'railway', 'Empire', 'Ruhn', 'Brand', 'scouts'];
    let from = 0;
    for (const word of order) {
      const i = captions.findIndex((c, k) => k >= from && c.includes(word));
      expect(i, word).toBeGreaterThanOrEqual(from);
      from = i;
    }
  });

  it('keeps the campaign voice: no exclamations, no grandeur, never where the enemy comes from', () => {
    for (const beat of INTRO_BEATS) {
      expect(beat.caption).not.toMatch(/!/);
      expect(beat.caption.toLowerCase()).not.toMatch(/kingdom|tide has turned|beacon/);
      expect(beat.caption.toLowerCase()).not.toMatch(/from the (east|north|south|west)|through the|by the road/);
    }
  });

  it('washes the colony first and the Empire later, and the washes stay once spread', () => {
    expect(introAt(0.2).washes.colony).toBeLessThan(0.2);
    expect(introAt(INTRO_BEATS[1]!.at).washes.colony).toBe(1);
    expect(introAt(INTRO_BEATS[2]!.at + 1).washes.empire).toBe(0);
    const empireBeat = INTRO_BEATS.findIndex((b) => b.caption.includes('Empire'));
    expect(introAt(INTRO_BEATS[empireBeat + 1]!.at).washes.empire).toBe(1);
    expect(introAt(INTRO_DURATION).washes).toEqual({ colony: 1, rail: 1, empire: 1 });
  });

  it('pins portraits of people who have one: Ruhn with the Empire, then Brand and Maren', () => {
    const shown = new Set<string>();
    for (let t = 0; t < INTRO_DURATION; t += 0.5) for (const id of introAt(t).portraits) shown.add(id);
    expect([...shown].sort()).toEqual(['brand', 'maren', 'ruhn']);
    for (const id of shown) expect(manifest[id], id).toBeDefined();
    const ruhnBeat = INTRO_BEATS.findIndex((b) => b.caption.includes('Ruhn'));
    expect(introAt(INTRO_BEATS[ruhnBeat]!.at + 1).portraits).toContain('ruhn');
  });

  it('is done after its last beat', () => {
    expect(introAt(INTRO_DURATION - 0.5).done).toBe(false);
    expect(introAt(INTRO_DURATION + 0.01).done).toBe(true);
  });
});

describe('where Campaign goes', () => {
  it('plays the intro for a new player', () => {
    expect(campaignEntry({ completed: [] }, false)).toBe('intro');
  });

  it('goes to the campaign map once the intro was seen, or any mission won', () => {
    expect(campaignEntry({ completed: [] }, true)).toBe('map');
    expect(campaignEntry({ completed: ['hunt'] }, false)).toBe('map');
  });

  it('remembers the intro only from a saved mark', () => {
    expect(parseIntroSeen('1')).toBe(true);
    expect(parseIntroSeen(null)).toBe(false);
    expect(parseIntroSeen('nonsense')).toBe(false);
  });
});
