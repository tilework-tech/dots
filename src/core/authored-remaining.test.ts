import { describe, expect, it } from 'vitest';
import { AUTHORED_MODES, authoredMap, listAuthoredMaps } from './authored-maps';
import { capturePointsOf, flagsOf, obstaclesOf, payloadsOf, spawnZonesOf } from './map';
import { parseMapData } from './map-load';
import { footprintBlocksPoint } from './footprint';
import { validateMap } from './validate';
import { payloadPosition } from './payload';
import { getMode, mapRequirementsFor } from '../modes/index';
import { DEFAULT_TUNING } from './matchdef';
import { AiController, SinglePlayerDriver } from '../ai/index';
import { LockstepSession } from '../net/lockstep';
import { buildMatchDefinition, objectivesForDef } from '../app/setup';
import { createMatchSimulation } from '../app/match';

const modes=['domination','attack-defend','escort','ctf'];
const entries=modes.flatMap(mode=>listAuthoredMaps(mode).map(entry=>({...entry,mode})));
describe('complete authored rotation',()=>{
  it('ships distinct map ids across modes with stable selection',()=>{
    const ids=new Set<string>();
    for(const mode of AUTHORED_MODES){
      const maps=listAuthoredMaps(mode);
      for(const m of maps){expect(ids.has(m.id)).toBe(false);ids.add(m.id);}
      for(let seed=0;seed<6;seed++)expect(authoredMap(mode,seed)).toEqual(authoredMap(mode,seed%maps.length));
      expect(authoredMap(mode,0,'missing')).toBeUndefined();
    }
  });
  it.each(entries)('$mode / $name has reachable objectives and a valid launch',({mode,id})=>{
    const map=authoredMap(mode,0,id)!;
    expect(validateMap(map,{...mapRequirementsFor(getMode(mode),['A','B'],mode==='domination'||mode==='ctf'),dotRadius:3,cellSize:1})).toEqual({ok:true});
    expect(new Set(map.entities.map(e=>e.id)).size).toBe(map.entities.length);
    for(const p of [...capturePointsOf(map),...spawnZonesOf(map)]){
      expect(obstaclesOf(map).filter(o=>footprintBlocksPoint(o.footprint,o.pos,p.pos.x,p.pos.y,p.radius)).map(o=>o.id)).toEqual([]);
    }
    const result=buildMatchDefinition({modeId:mode,mapId:id,seed:42,layout:{sides:2,perSide:1},humanCount:1,aiTier:'hard'});
    if(!result.ok)throw Error(result.reason);
    const {sim}=createMatchSimulation(result.def);
    for(const d of sim.dots)expect(sim.obstacles.filter(o=>footprintBlocksPoint(o.footprint,o.pos,d.pos.x,d.pos.y,d.radius)).map(o=>o.id)).toEqual([]);
    expect(sim.scenery).toEqual(map.presentation!.scenery);
    expect(parseMapData(JSON.stringify(map))).toEqual({ok:true,map});
    for(let tick=0;tick<120;tick++)sim.step(1/60);
    expect(sim.dots.every(d=>Number.isFinite(d.pos.x)&&Number.isFinite(d.pos.y))).toBe(true);
    if(mode==='domination'){
      for(const p of capturePointsOf(map))expect(p).toMatchObject({owner:null,requires:{A:[p.id],B:[p.id]}});
    }
    if(mode==='attack-defend'){
      capturePointsOf(map).forEach((p,i)=>expect(p).toMatchObject({owner:'B',capturableBy:['A'],lockOnCapture:true,requires:{A:[i===0?p.id:`cp-${i-1}`]}}));
    }
    if(mode==='ctf'){
      for(const flag of flagsOf(map)){
        const goal=map.entities.find(e=>e.id===flag.goalRegionId);
        expect(goal).toMatchObject({kind:'region',id:flag.side==='A'?'base-B':'base-A'});
        expect(obstaclesOf(map).some(o=>footprintBlocksPoint(o.footprint,o.pos,flag.home.x,flag.home.y,12))).toBe(false);
      }
    }
    if(mode==='escort'){
      // Protect the whole escort contact lane, including every bend, not just waypoint centers.
      for(const cart of payloadsOf(map)){
        for(let i=0;i<=1000;i++){
          const p=payloadPosition(cart.path,i/1000);
          expect(obstaclesOf(map).filter(o=>footprintBlocksPoint(o.footprint,o.pos,p.x,p.y,cart.radius)).map(o=>o.id)).toEqual([]);
        }
      }
    }
  });
  it.each(entries)('$name supports actual objective play through its terrain',({mode,id})=>{
    const result=buildMatchDefinition({modeId:mode,mapId:id,seed:0,layout:{sides:2,perSide:1},humanCount:0,aiTier:'hard',tuning:{...DEFAULT_TUNING,reinforcementPool:mode==='escort' ? 1 : 0}});
    if(!result.ok)throw Error(result.reason);
    const {sim}=createMatchSimulation(result.def);
    // Isolate objective routing from combat strength: an uncontested AI must make progress.
    for(let i=sim.dots.length-1;i>=0;i--)if(sim.dots[i]!.side==='B')sim.dots.splice(i,1);
    const driver=new SinglePlayerDriver(new LockstepSession({localPlayer:'B'}),new AiController('A',{difficulty:'hard',objectivesFor:objectivesForDef(result.def)}));
    const reached=()=>mode==='ctf' ? sim.getMatchStatus().flagCaptures.some(s=>s.side==='A'&&s.captures>0)
      : mode==='escort' ? sim.payloads[0]!.progress>=1800
      : mode==='attack-defend' ? sim.getMatchStatus().assault?.round===2 || sim.capturePoints.every(p=>p.owner==='A')
      : sim.capturePoints.filter(p=>p.owner==='A').length>=2;
    for(let t=0;t<9000&&!reached()&&!sim.getMatchResult();t++)driver.runFrame(sim,1/60,1);
    expect(reached()).toBe(true);
  },15000);
});
