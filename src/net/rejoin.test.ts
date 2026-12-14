import { describe, expect, it } from 'vitest';
import { LockstepSession } from './lockstep';
import { NetClient } from './client';
import { createLoopbackPair } from './transport';
import { Simulation } from '../core/simulation';
import { createDot } from '../core/dot';
import { vec } from '../core/vec2';
import type { TurnCommand } from './command';
import type { MoveOrder } from '../input/order';
const dt = 1 / 60;
function build() {
  const sim = new Simulation({ attackDamagePerSecond: 0 });
  sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
  sim.addDot(createDot({ id: 2, side: 'B', pos: vec(20, 0) }));
  return sim;
}
const order = (owner: 'A' | 'B', x: number): MoveOrder => ({ owner, selection: { kind: 'all' }, path: [vec(x, 10)] });
describe('confirmed online lockstep', () => {
  it('waits for acceptance of a local command before executing it', () => {
    const sim = build();
    const session = new LockstepSession({ localPlayer: 'A', inputDelay: 2, requireConfirmation: true });
    const accepted = session.commitLocalTurn([order('A', 50)]);
    session.receiveTurn({ tick: 2, player: 'B', orders: [] });
    expect(session.advanceOne(sim, dt)).toBe(true);
    expect(session.advanceOne(sim, dt)).toBe(true);
    expect(session.advanceOne(sim, dt)).toBe(false);
    expect(sim.dots[0]!.target).toBeNull();
    session.receiveTurn(accepted);
    expect(session.advanceOne(sim, dt)).toBe(true);
    expect(sim.dots[0]!.target).not.toBeNull();
  });
  it('reconstructs and continues without replacing outstanding accepted orders', () => {
    const history: TurnCommand[] = [];
    for(let tick=2;tick<18;tick++) for(const player of ['A','B'] as const) {
      if(player==='B' && tick>=14) continue;
      history.push({tick,player,orders: tick===4 || tick===16 ? [order(player,tick*4)] : []});
    }
    const applied: Array<{tick: number; x: number}> = [];
    const outbound: TurnCommand[] = [];
    const restored = new LockstepSession({localPlayer:'A', inputDelay:2, requireConfirmation:true, onTurnApplied: (tick, _player, appliedOrder)=>applied.push({tick,x:appliedOrder.path[0]!.x})});
    const sim=build();
    for(const turn of history) restored.receiveTurn(turn);
    while(restored.currentTick<14) expect(restored.advanceOne(sim,dt)).toBe(true);
    const [wire,server]=createLoopbackPair();
    const client=new NetClient(restored,wire);
    client.queueOrder(order('A',100));
    for(let tick=14;tick<24;tick++) {
      server.send({kind:'turn',command:{tick,player:'B',orders:[]}});
      client.runFrame(sim,dt,1);
      for(const message of server.receive()) if(message.kind==='turn') {outbound.push(message.command);server.send(message);}
    }
    client.runFrame(sim,dt,0);
    const uninterrupted=new LockstepSession({localPlayer:'B',inputDelay:2});const control=build();
    for(const turn of history) uninterrupted.receiveTurn(turn);
    for(let tick=18;tick<40;tick++) uninterrupted.receiveTurn({tick,player:'A',orders:tick===18?[order('A',100)]:[]});
    for(let tick=14;tick<24;tick++) uninterrupted.receiveTurn({tick,player:'B',orders:[]});
    while(uninterrupted.currentTick<restored.currentTick) expect(uninterrupted.advanceOne(control,dt)).toBe(true);
    expect(sim.dots).toEqual(control.dots);
    expect(applied.filter(t=>t.tick===16&&t.x===64)).toHaveLength(1);
    expect(applied.filter(t=>t.tick===18&&t.x===100)).toHaveLength(1);
    expect(outbound[0]?.tick).toBe(18);
    expect(outbound.every(t=>t.tick>=18)).toBe(true);
    expect(restored.currentTick).toBeGreaterThan(18);
  });
});
