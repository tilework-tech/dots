import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FLANK } from '../core/cohesion';

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const guide = /<template id="controls-guide">([\s\S]*?)<\/template>/.exec(html)![1]!;
const lines = [...guide.matchAll(/<li>([\s\S]*?)<\/li>/g)].map(m => m[1]!.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());

describe('How to play', () => {
  it('fits four questions and their answers on a short reference card', () => {
    expect(lines.join(' ').split(/\s+/).length).toBeLessThanOrEqual(115);
    expect(lines).toHaveLength(4);
    for (const line of lines) expect(line).toMatch(/^How do I [^?]+\?\s+\S/);
  });

  it('illustrates how to win with the Control Points objective', () => {
    expect(lines[0]).toBe('How do I win? For example, in Control Points, capture all five points in order or lead when time runs out.');
  });

  it('pairs the gestures in order with what troops do after release', () => {
    expect(lines[1]).toContain('Double click to move the whole army.');
    expect(lines[1]).toMatch(/move\?.*hold.*nearest.*longer.*drag.*release.*follow.*fight/i);
  });

  it('explains why to flank the enemy', () => {
    expect(lines[2]).toMatch(/fight\?.*flank.*behind.*triple damage/i);
    expect(1 + FLANK.bonus).toBe(3);
  });

  it('distinguishes replacements from extra troops without assuming a capture speed', () => {
    expect(lines[3]).toMatch(/reinforcements\?.*pool.*replace.*villages?.*extra/i);
    expect(lines[3]).not.toMatch(/\d|seconds?|timers?/i);
  });
});
