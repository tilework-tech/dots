import { describe, expect, it } from 'vitest';
import { createMatchSimulation } from '../app/match';
import type { Effect, MapData, Simulation, Vec2 } from '../core';
import { getScenario } from './catalogue';
import { scenarioMatchDefinition } from './scenario';
import { LockstepSession } from '../net/lockstep';

function game(entities: MapData['entities'], tier: 'easy'|'medium'|'hard' = 'medium', seeded = 0, effects:Effect[]=[], paced = true): Simulation {
  const scenario = { ...getScenario('outpost')!, pace: paced ? true as const : undefined, map: { version:1, bounds:{width:180,height:100}, symmetry:'none', entities } as MapData,
    forces:{A:{armySize:seeded,reinforcementPool:0},B:{armySize:0,reinforcementPool:0}},
    ruleset:{timers:[],triggers:effects.length===0?[]:[{id:'arrival',when:'everyTick' as const,conditions:[],effects,once:true,enabled:true}]} };
  return createMatchSimulation(scenarioMatchDefinition(scenario,3,tier)).sim;
}
const march = (sim:Simulation,seconds:number) => {for(let t=0;t<seconds*60;t++)sim.step(1/60);};
const unit = (id:string,side:string,pos:Vec2) => ({kind:'unit' as const,id,side,pos,role:'combatant' as const});

describe('campaign movement and combat pace',()=>{
  it('keeps an unremade mission moving at its original march pace',()=>{
    const sim=game([{...unit('runner','A',{x:10,y:50}),path:[{x:140,y:50}]}],'medium',0,[],false);
    march(sim,2);
    expect(sim.dots[0]!.pos.x).toBeGreaterThan(27);
    expect(sim.dots[0]!.pos.x).toBeLessThan(31);
  });

  it('covers a short approach in two seconds at the campaign march pace',()=>{
    const sim=game([{...unit('runner','A',{x:10,y:50}),path:[{x:140,y:50}]}]);
    march(sim,2);
    expect(sim.dots[0]!.pos.x).toBeGreaterThan(37);
    expect(sim.dots[0]!.pos.x).toBeLessThan(41);
  });

  it('keeps slow authored vehicles moving at roughly nine units per second',()=>{
    const sim=game([{...unit('wagon','A',{x:10,y:50}),role:'civilian',speed:0.5,path:[{x:140,y:50}]}]);
    march(sim,2);
    expect(sim.dots[0]!.pos.x).toBeGreaterThan(26);
    expect(sim.dots[0]!.pos.x).toBeLessThan(30);
  });

  it('uses the same faster slow pace for scripted civilian arrivals',()=>{
    const sim=game([
      {kind:'region',id:'start',shape:'circle',pos:{x:20,y:50},radius:2},
      {kind:'region',id:'goal',shape:'circle',pos:{x:150,y:50},radius:2},
    ],'medium',0,[{kind:'spawnUnits',side:'A',role:'civilian',regionId:'start',count:1,speed:0.5,route:['goal']}]);
    march(sim,2);
    expect(sim.dots[0]!.pos.x).toBeGreaterThan(36);
    expect(sim.dots[0]!.pos.x).toBeLessThan(40);
  });

  it('moves the wounded at the faster campaign civilian pace',()=>{
    const sim=game([{...unit('wounded','A',{x:10,y:50}),role:'civilian',wounded:true,path:[{x:140,y:50}]}]);
    march(sim,2);
    expect(sim.dots[0]!.pos.x).toBeGreaterThan(26);
    expect(sim.dots[0]!.pos.x).toBeLessThan(30);
  });

  it('lets fighters move at their own pace on a whole-army order away from an escort',()=>{
    const sim=game([unit('fighter','A',{x:20,y:50}),{...unit('wounded','A',{x:20,y:40}),role:'civilian',wounded:true}]);
    const session=new LockstepSession({localPlayer:'A'});
    for(let tick=0;tick<180;tick++){
      session.receiveTurn({tick,player:'A',orders:tick===2?[{owner:'A',selection:{kind:'all'},path:[{x:150,y:50}]}]:[]});
      session.receiveTurn({tick,player:'B',orders:[]});
      session.advanceOne(sim,1/60);
    }
    expect(sim.dots.find(d=>d.entityId==='fighter')!.pos.x-sim.dots.find(d=>d.entityId==='wounded')!.pos.x).toBeGreaterThan(10);
  });

  it('resolves an even contact fight in under three seconds',()=>{
    const sim=game([unit('ours','A',{x:80,y:50}),unit('theirs','B',{x:82,y:50})]);
    march(sim,3);
    expect(sim.getLostCount('A')+sim.getLostCount('B')).toBe(2);
  });

  it('carries wounds across a short lull instead of resetting the defence',()=>{
    const sim=game([unit('hurt','A',{x:80,y:50})]);
    sim.dots[0]!.hp=1;
    march(sim,8);
    expect(sim.dots[0]!.hp).toBe(1);
    march(sim,4);
    expect(sim.dots[0]!.hp).toBeGreaterThan(1.25);
    expect(sim.dots[0]!.hp).toBeLessThan(1.4);
  });

  it.each(['medium','hard'] as const)('requires an order to leave a waiting muster for a distant foe on %s',tier=>{
    const sim=game([{kind:'spawnZone',id:'muster',side:'A',pos:{x:20,y:50},radius:3},unit('foe','B',{x:40,y:50})],tier,1);
    march(sim,2);
    expect(sim.dots.find(d=>d.side==='A')!.pos.x).toBeLessThan(22);
  });

  it('retains the broader first-order watch for Easy',()=>{
    const sim=game([{kind:'spawnZone',id:'muster',side:'A',pos:{x:20,y:50},radius:3},unit('foe','B',{x:40,y:50})],'easy',1);
    march(sim,1);
    expect(sim.dots.find(d=>d.side==='A')!.pos.x).toBeGreaterThan(25);
  });
});
