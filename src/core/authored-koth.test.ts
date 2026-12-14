import { describe, expect, it } from 'vitest';
import { authoredMap, listAuthoredMaps } from './authored-maps';
import { capturePointsOf, cloneMapData, obstaclesOf, spawnZonesOf } from './map';
import { parseMapData } from './map-load';
import { validateMap } from './validate';
import { footprintBlocksPoint } from './footprint';
import { buildMatchDefinition, objectivesForDef } from '../app/setup';
import { createMatchSimulation } from '../app/match';
import { AiController, SinglePlayerDriver } from '../ai/index';
import { LockstepSession } from '../net/lockstep';

const entries = listAuthoredMaps('koth');
const setup = { modeId: 'koth', seed: 0, layout: { sides: 2, perSide: 1 }, humanCount: 1, aiTier: 'hard' as const };

describe('authored KOTH maps', () => {
  it('rotates its fixed layouts by seed, isolated from the 5CP rotation', () => {
    for (let seed=0;seed<12;seed++) expect(authoredMap('koth',seed)).toEqual(authoredMap('koth',seed%entries.length));
    expect(authoredMap('koth',0,'union-station')).toBeUndefined();
    expect(authoredMap('linear-cp',0,'clock-hall')).toBeUndefined();
    expect(listAuthoredMaps('unknown')).toEqual([]);
    expect(buildMatchDefinition({ ...setup, mapId: 'union-station' })).toMatchObject({ok:false});
  });

  it.each(entries)('$name has a neutral independent hill and fair geometry', ({id}) => {
    const map=authoredMap('koth',0,id)!;
    expect(validateMap(map,{requiredEntityKinds:['capturePoint'],sides:['A','B'],requireSymmetry:true,dotRadius:3,cellSize:1})).toEqual({ok:true});
    const points=capturePointsOf(map);
    for (const p of points) expect(p).toMatchObject({owner:null,requires:{A:[p.id],B:[p.id]}});
    for (const p of [...points,...spawnZonesOf(map)]) {
      expect(obstaclesOf(map).filter(o=>footprintBlocksPoint(o.footprint,o.pos,p.pos.x,p.pos.y,p.radius))).toEqual([]);
    }
    const result=buildMatchDefinition({...setup,mapId:id,theme:'harbor',maxAttempts:0});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const {sim}=createMatchSimulation(result.def);
    for (const d of sim.dots) expect(sim.obstacles.some(o=>footprintBlocksPoint(o.footprint,o.pos,d.pos.x,d.pos.y,d.radius))).toBe(false);
    expect(sim.scenery).toEqual(map.presentation!.scenery);
    expect(parseMapData(JSON.stringify(map))).toEqual({ok:true,map});
    const copy=cloneMapData(map);copy.entities.length=0;copy.presentation!.scenery.length=0;
    expect(authoredMap('koth',99,id)).toEqual(map);
  });

  it.each(entries)('the AI reaches and captures the hill on $name', ({id}) => {
    const result=buildMatchDefinition({...setup,mapId:id});
    if (!result.ok) throw new Error(result.reason);
    const {sim}=createMatchSimulation(result.def);
    const spawn=spawnZonesOf(result.def.map!).find(s=>s.side==='A')!;
    const driver=new SinglePlayerDriver(new LockstepSession({localPlayer:'A'}),
      new AiController('B',{difficulty:'hard',objectivesFor:objectivesForDef(result.def)}));
    driver.queueOrder({owner:'A',selection:{kind:'all'},path:[spawn.pos]});
    for (let t=0;t<3600 && sim.capturePoints[0]!.owner!=='B';t++) driver.runFrame(sim,1/60,1);
    expect(sim.capturePoints[0]!.owner).toBe('B');
  });

  it('keeps explicitly supplied maps ahead of the rotation', () => {
    const map=authoredMap('koth',0,'dock-gate')!;
    const result=buildMatchDefinition({...setup,map,theme:'freight-yard',mapId:'clock-hall'});
    expect(result.ok && result.def.map).toEqual(map);
  });
});
