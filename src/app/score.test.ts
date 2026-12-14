import { describe, expect, it } from 'vitest';
import { TaikoScore, BAR_SECONDS, ending } from './score';
import type { SoundEvents } from './sound-cues';

const quiet: SoundEvents = { hits: 0, deaths: 0, ownDeaths: 0, captures: [] };
const battle = { ...quiet, hits: 80, deaths: 18, ownDeaths: 7 };

function passage(events: SoundEvents, bars = 16) {
  const score = new TaikoScore();
  return Array.from({ length: bars }, () => {
    score.observe(events);
    return score.bar('match');
  });
}

describe('taiko arrangement', () => {
  it('leaves room between menu calls and builds in layers when fighting starts', () => {
    const score = new TaikoScore();
    const menu = Array.from({ length: 16 }, () => score.bar('menu')).flat();
    const still = passage(quiet).flat();
    const loud = passage(battle).flat();
    expect(menu.length).toBeGreaterThan(0);
    expect(menu.length).toBeLessThan(still.length);
    expect(loud.length).toBeGreaterThan(still.length * 2);
    expect(new Set(loud.map(note => note.drum)).size).toBe(3);
  });

  it('responds to contact, captures and casualties with extra weight for our losses', () => {
    const count = (events: Partial<SoundEvents>) => passage({ ...quiet, ...events }).flat().length;
    expect(count({ hits: 14 })).toBeGreaterThan(count({}));
    expect(count({ captures: [{ side: 'B' }] })).toBeGreaterThan(count({}));
    expect(count({ deaths: 4 })).toBeGreaterThan(count({}));
    expect(count({ deaths: 4, ownDeaths: 4 })).toBeGreaterThan(count({ deaths: 4 }));
  });

  it('counts a burst the same across frame rates and eases back over several bars', () => {
    const a = new TaikoScore(), b = new TaikoScore();
    a.observe({ ...quiet, hits: 40 });
    for (let i = 0; i < 2; i++) b.observe({ ...quiet, hits: 20 });
    expect(a.bar('match')).toEqual(b.bar('match'));
    const cool = Array.from({ length: 16 }, () => a.bar('match'));
    expect(cool.slice(0, 2).flat().length).toBeGreaterThan(cool.slice(-2).flat().length);
    expect(cool.slice(-4).flat().length).toBeLessThan(14);
  });

  it('varies the rhythm and leaves rests even in a sustained twenty-minute fight', () => {
    const bars = passage(battle, Math.ceil(1200 / BAR_SECONDS));
    const rhythms = bars.map(notes => notes.map(n => Math.round(n.time / BAR_SECONDS * 16)).sort((a, b) => a - b).join(','));
    expect(new Set(rhythms).size).toBeGreaterThan(16);
    for (const notes of bars) {
      expect(notes.every(n => n.time >= 0 && n.time < BAR_SECONDS)).toBe(true);
      const strokes = notes.map(n => n.drum + Math.round(n.time / BAR_SECONDS * 16));
      expect(new Set(strokes).size).toBe(notes.length);
    }
    for (let i = 0; i + 16 <= bars.length; i += 16) {
      expect(bars.slice(i, i + 16).some(notes => notes.length <= 3)).toBe(true);
    }
  });

  it('lands one ensemble accent on a win and a softer single stroke on a loss', () => {
    const win = ending('win'), loss = ending('lose');
    expect(new Set(win.map(n => n.drum)).size).toBe(3);
    expect(win.every(n => n.time < 0.04)).toBe(true);
    expect(loss).toHaveLength(1);
    expect(loss[0]!.gain).toBeLessThan(Math.max(...win.map(n => n.gain)));
  });
});
