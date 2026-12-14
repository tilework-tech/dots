import { expect, it } from 'vitest';
import { Simulation } from '../core/simulation';
import { createDot } from '../core/dot';
import type { Effect } from '../core/ruleset';
import { renderBombardments, type Canvas2D } from './renderer';
it('draws the simulation warning and impact, then removes the expired mark', () => {
  const sim = new Simulation({ reinforcementPool: 0, regions: [{ kind: 'region', id: 'yard', shape: 'circle', pos: { x: 60, y: 40 }, radius: 12 }], ruleset: { timers: [], triggers: [{ id: 'shot', when: 'everyTick', conditions: [], once: true, enabled: true, effects: [{ kind: 'bombard', side: 'A', regionIds: ['yard'], dps: 1, warnTicks: 180, ticks: 60 }] }] } });
  sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 60, y: 40 } }));
  const commands: string[] = [];
  let style = '';
  const ctx = { set fillStyle(s: string) { style = s; }, get fillStyle() { return style; }, strokeStyle: '', lineWidth: 1,
    beginPath() { }, arc(x: number, y: number, r: number) { commands.push(`circle:${x},${y},${r}`); }, fill() { commands.push(`fill:${style}`); }, stroke() { commands.push('stroke'); },
    fillRect(x: number, y: number, w: number, h: number) { commands.push(`rect:${x},${y},${w},${h}:${style}`); }, moveTo() { }, lineTo() { }, setLineDash() { },
  } as Canvas2D;
  const draw = () => { commands.length = 0; renderBombardments(ctx, sim.getBombardments(), sim.regions, { scale: 1, offsetX: 0, offsetY: 0, flip: false, worldWidth: 120, worldHeight: 80 }, sim.getElapsed()); return [...commands]; };
  sim.step(1 / 60);
  const warning = draw();
  expect(warning.some(c => c.startsWith('circle:60,40'))).toBe(true);
  for (let t = 0; t < 180; t++)
    sim.step(1 / 60);
  const impact = draw();
  expect(impact.some(c => c.startsWith('circle:60,40'))).toBe(true);
  expect(impact).not.toEqual(warning);
  for (let t = 0; t < 60; t++)
    sim.step(1 / 60);
  expect(draw()).toEqual([]);
});
