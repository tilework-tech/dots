import { describe, expect, it } from 'vitest';
import type { VillageState } from '../core/villages';
import { VillageNews, villageNotice } from './village-news';

function village(id: string, name: string, owner: string | null): VillageState {
  return {
    site: { id, name, pos: { x: 10, y: 20 }, radius: 11, company: { A: 2, B: 6 } },
    owner, capturingSide: null, progress: 0, untilCompany: 0, contested: false, mustering: null, revealed: owner !== null,
  };
}

describe('village notices', () => {
  it('read from the viewer\'s side', () => {
    expect(villageNotice('Ashby', null, 'A', 'A')).toEqual({ text: 'You captured Ashby.', tone: 'gain' });
    expect(villageNotice('Ashby', 'B', 'A', 'A')).toEqual({ text: 'You captured Ashby.', tone: 'gain' });
    expect(villageNotice('Ashby', 'A', 'B', 'A')).toEqual({ text: 'You lost Ashby.', tone: 'loss' });
    expect(villageNotice('Ashby', null, 'B', 'A')).toEqual({ text: 'Red captured Ashby.', tone: 'news' });
    expect(villageNotice('Ashby', null, 'A', 'B')).toEqual({ text: 'Blue captured Ashby.', tone: 'news' });
  });
});

describe('watching villages change hands', () => {
  it('says nothing on the first look, then one notice and one flash per change of owner', () => {
    const news = new VillageNews('A');
    const vs = [village('v1', 'Ashby', null), village('v2', 'Dunmere', 'B')];
    expect(news.observe(vs, 1)).toEqual([]);
    expect(news.observe(vs, 2)).toEqual([]);
    vs[0]!.owner = 'B';
    const changes = news.observe(vs, 3);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ text: 'Red captured Ashby.', tone: 'news', side: 'B' });
    expect(news.flashes(3.5).map((f) => f.village.site.id)).toEqual(['v1']);
    expect(news.observe(vs, 4)).toEqual([]);
    expect(news.flashes(10)).toEqual([]);
  });

  it('does not report a board reset emptying the villages', () => {
    const news = new VillageNews('A');
    const vs = [village('v1', 'Ashby', 'A')];
    news.observe(vs, 1);
    vs[0]!.owner = null;
    expect(news.observe(vs, 2)).toEqual([]);
  });
});
