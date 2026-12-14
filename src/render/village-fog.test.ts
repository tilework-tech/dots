import { describe, expect, it } from 'vitest';
import { SideKnowledge } from '../core/knowledge';
import type { VillageState } from '../core/villages';
import { FogField } from './fog';
import { villageAboveFog } from './renderer';

const world = { width: 200, height: 100 };

function village(revealed: boolean): VillageState {
  return {
    site: { id: 'v', name: 'Ashby', pos: { x: 150, y: 50 }, radius: 11, company: { A: 2, B: 6 } },
    owner: revealed ? 'B' : null, capturingSide: null, progress: 0, untilCompany: 0, contested: false, mustering: null, revealed,
  };
}

describe('a village above the fog', () => {
  it('is one that changed hands on ground the viewer has not scouted', () => {
    const knowledge = new SideKnowledge(world);
    knowledge.see({ x: 10, y: 50 });
    const fog = new FogField({ world, localTeam: 'A', knowledge });
    expect(villageAboveFog(fog, village(true))).toBe(true);
    expect(villageAboveFog(fog, village(false))).toBe(false);
  });

  it('is drawn on the ground once the viewer has scouted it, and never on a known map', () => {
    const knowledge = new SideKnowledge(world);
    knowledge.seeAll();
    expect(villageAboveFog(new FogField({ world, localTeam: 'A', knowledge }), village(true))).toBe(false);
    expect(villageAboveFog(new FogField({ world, localTeam: 'A' }), village(true))).toBe(false);
  });
});
