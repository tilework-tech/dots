import { describe, expect, it } from 'vitest';
import { RoomManager } from './room';
import type { Connection } from './room';
import { SOLO_MODES } from '../menu/menu';
import type { RoomSetup } from '../net/index';
import type { StartMessage } from '../net/transport';
class Peer implements Connection {
  frames: any[] = [];
  closed = false;
  message: (data: string) => void = () => {};
  disconnected: () => void = () => {};
  send(data: string) { this.frames.push(JSON.parse(data)); }
  close() { this.closed = true; this.disconnected(); }
  onMessage(fn: (data: string) => void) { this.message = fn; }
  onClose(fn: () => void) { this.disconnected = fn; }
  emit(value: unknown) { this.message(JSON.stringify(value)); }
  last(kind: string) { return this.frames.filter(f=>f.kind===kind).at(-1); }
  starts() { return this.frames.filter(f=>f.kind==='start'); }
}
function game(setup: RoomSetup = {}) {
  let seed = 83;
  const rooms = new RoomManager({ nextCode: ()=>'ABCD', nextSeed:()=>seed++ });
  const connect = () => { const p=new Peer(); rooms.connect(p); return p; };
  const a=connect(), b=connect();
  a.emit({kind:'create',protocol:3,token:'aaaaaaaa-aaaaaaaa', ...setup});
  b.emit({kind:'join',code:'ABCD',mapSizes:true,protocol:3,token:'bbbbbbbb-bbbbbbbb'});
  a.emit({kind:'begin'});
  const id = a.last('start').matchId;
  const finish=(p:Peer, matchId=id)=>p.emit({kind:'match-finished',matchId});
  const vote=(p:Peer, matchId=id)=>p.emit({kind:'rematch',matchId});
  return {a,b,connect,finish,vote,id};
}
describe('same room rematch',()=>{
  it.each(SOLO_MODES)('keeps %s and the seeded room settings on both cards and through a rematch', modeId => {
    const setup = { modeId, map: { seed: 17, size: 'huge' }, fog: 'known', villages: 2 } as const;
    const g = game(setup);
    expect(g.a.last('created')).toMatchObject(setup);
    expect(g.b.last('joined')).toMatchObject(setup);
    g.finish(g.a); g.finish(g.b); g.vote(g.a); g.vote(g.b);
    for (const peer of [g.a, g.b]) {
      expect(peer.starts()).toHaveLength(2);
      for (const start of peer.starts()) {
        expect(start.def).toMatchObject({ modeId, seed: 17, fog: 'known' });
        expect(start.def.map.bounds).toEqual({ width: 640, height: 400 });
        expect(start.def.tuning.villages.sites).toHaveLength(2);
        expect(start.def).toEqual(g.a.starts()[0].def);
      }
    }
  });
  it.each(['host','guest'])('requires both finished seats and fresh consent, %s first', first=>{
    const g=game(); const one=first==='host'?g.a:g.b, two=one===g.a?g.b:g.a;
    g.vote(one); g.vote(two);
    expect(g.a.starts()).toHaveLength(1);
    g.finish(one);g.vote(one);g.vote(two);
    expect(g.a.starts()).toHaveLength(1);
    g.finish(two);
    g.vote(one);g.vote(one);
    expect(g.a.starts()).toHaveLength(1);
    expect(two.last('rematch-state')?.ready).toEqual([one.last('start').participantId]);
    g.vote(two);
    expect(g.a.starts()).toHaveLength(2);
    expect(g.b.starts()).toHaveLength(2);
    expect(g.a.last('start').participantId).toBe('A');
    expect(g.b.last('start').participantId).toBe('B');
    expect(g.a.last('start').def).toEqual(g.b.last('start').def);
    expect(g.a.last('start').matchId).toBeGreaterThan(g.id);
    g.vote(g.a);g.vote(g.b);
    expect(g.a.starts()).toHaveLength(2);
    const id=g.a.last('start').matchId;
    g.finish(g.a,id);g.finish(g.b,id);g.vote(g.b,id);g.vote(g.a,id);
    expect(g.a.starts()).toHaveLength(3);
  });
  it('keeps a finished player’s consent while the other finishes catching up',()=>{
    const g=game();g.finish(g.a);g.vote(g.a);
    expect(g.a.last('rematch-state')?.ready).toEqual(['A']);
    expect(g.a.starts()).toHaveLength(1);
    g.finish(g.b);g.vote(g.b);
    expect(g.a.starts()).toHaveLength(2);
  });
  it('accepts tick zero history for the new game and recovers only its new turns',()=>{
    const g=game(), delay=g.a.last('start').inputDelay;
    g.a.emit({kind:'turn',command:{player:'A',tick:delay,orders:[{owner:'A',selection:{kind:'all'},path:[{x:10,y:20}]}]}});
    g.finish(g.a);g.finish(g.b);g.vote(g.a);g.vote(g.b);
    expect(g.a.starts()).toHaveLength(2);
    g.a.emit({kind:'turn',command:{player:'A',tick:delay,orders:[]}});
    g.a.emit({kind:'turn',command:{player:'A',tick:delay+1,orders:[]}});
    g.b.emit({kind:'turn',command:{player:'B',tick:delay,orders:[]}});
    g.a.close();
    const returning=g.connect();returning.emit({kind:'resume',code:'ABCD',token:'aaaaaaaa-aaaaaaaa'});
    const start=returning.last('start') as StartMessage;
    expect(start.resume?.turns).toEqual([
      {player:'A',tick:delay,orders:[]},
      {player:'A',tick:delay+1,orders:[]},
      {player:'B',tick:delay,orders:[]},
    ]);
    expect(start.resume?.tick).toBe(delay+1);
    expect(start.def).toEqual(g.b.last('start').def);
  });
  it('withdraws consent on disconnect and requires the returning player to agree again',()=>{
    const g=game();const delay=g.a.last('start').inputDelay;g.finish(g.a);g.finish(g.b);g.vote(g.a);g.a.close();
    expect(g.b.last('rematch-state')?.ready).toEqual([]);
    g.vote(g.b);expect(g.b.starts()).toHaveLength(1);
    const a=g.connect();a.emit({kind:'resume',code:'ABCD',token:'aaaaaaaa-aaaaaaaa'});
    const generation=a.last('start').resume.generation;
    a.emit({kind:'resume-ready',generation});g.b.emit({kind:'resume-ready',generation});
    g.vote(a);expect(g.b.starts()).toHaveLength(2);
    g.vote(g.b);expect(g.b.starts()).toHaveLength(3);
    expect(g.b.last('start').inputDelay).toBe(delay);
  });
});

it('requires support for expanded maps before a guest can play or recover a Huge match', () => {
  const rooms = new RoomManager({ nextCode: () => 'ABCD' });
  const host = new Peer(), guest = new Peer();
  rooms.connect(host);
  rooms.connect(guest);
  host.emit({ kind: 'create', protocol: 3, token: 'aaaaaaaa-aaaaaaaa', map: { seed: 17, size: 'huge' } });
  const seat = { code: 'ABCD', protocol: 3, token: 'bbbbbbbb-bbbbbbbb' };
  guest.emit({ kind: 'join', ...seat });
  expect(guest.last('joined')).toBeUndefined();
  expect(guest.last('error')).toBeDefined();
  guest.emit({ kind: 'join', ...seat, mapSizes: true });
  host.emit({ kind: 'begin' });
  guest.close();
  const returning = new Peer();
  rooms.connect(returning);
  returning.emit({ kind: 'resume', ...seat });
  expect(returning.last('start')).toBeUndefined();
  returning.emit({ kind: 'resume', ...seat, mapSizes: true });
  expect(returning.last('start').def).toEqual(host.last('start').def);
});
