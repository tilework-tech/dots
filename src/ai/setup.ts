import type { Vec2 } from '../core/vec2';
import { distanceSq } from '../core/vec2';
import type { Squad } from './goals';
import type { BoardView } from './view';

/** Plan only over the side's known ground. A captured enemy village is public,
 * but never a setup target. Send a full capture crew to each local site. */
export function setupSquads(view: BoardView, me: string, fence: number): Squad[] {
  const west = view.courseAttacker === me;
  const home = view.spawn[me]!;
  const { width, height } = view.bounds!;
  const grid = view.navGrid;
  const component = grid?.componentAt(home);
  const local = (p: Vec2) => (west ? p.x < fence : p.x > fence) && grid?.componentAt(p) === component;
  const sites = (view.villages ?? []).filter(v => v.owner !== me && local(v.pos));
  const free = view.dots.filter(d => d.team === me && d.hp > 0);
  const squads: Squad[] = [];
  const send = (target: Vec2, role: string, count: number) => {
    if (!free.length) return;
    if (grid && component !== undefined && !local(target)) target = grid.nearestCellOn(target, component);
    free.sort((a, b) => distanceSq(a.pos, target) - distanceSq(b.pos, target) || a.id - b.id);
    const dotIds = free.splice(0, count).map(d => d.id).sort((a, b) => a - b);
    squads.push({ goal: { kind: 'rally', role, pointIndex: -1, target, score: 1 }, dotIds });
  };
  sites.sort((a, b) => distanceSq(home, a.pos) - distanceSq(home, b.pos));
  for (const site of sites) send(site.pos, site.id, 6);
  // Scout both flanks on Hidden without reading undiscovered sites.
  if (view.known) {
    const far = west ? 0 : width;
    for (const y of [height * .12, height * .88]) {
      for (const fraction of [.55, .28, .82]) {
        const p = { x: far + (fence - far) * fraction, y };
        if (!view.known.knows(p) && local(p)) {
          send(p, 'flank-' + y, 5);
          break;
        }
      }
    }
  }
  const cart = view.payloads?.find(p => p.side === me);
  const post = view.capturePoints.find(p => p.owner === me && local(p.pos));
  const stage = { x: fence + (west ? -1 : 1) * Math.min(27, Math.abs(home.x - fence) / 2), y: home.y };
  send(cart?.pos ?? post?.pos ?? stage, 'deploy', free.length);
  return squads;
}
