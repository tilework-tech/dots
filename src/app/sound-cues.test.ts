/**
 * What the player hears for what happened in a frame: the sound director turns the
 * battle effects' per-frame events into a few cues, so a melee reads as a rhythm, not
 * a wall of noise.
 */
import { describe, expect, it } from 'vitest';
import { SoundDirector, type SoundCue } from './sound-cues';

const quiet = { hits: 0, deaths: 0, ownDeaths: 0, captures: [] as { side: string }[] };

function cuesOver(director: SoundDirector, frames: number, each: typeof quiet): SoundCue[] {
  const out: SoundCue[] = [];
  for (let f = 0; f < frames; f++) out.push(...director.frame(each, f / 60));
  return out;
}

describe('SoundDirector', () => {
  it('stays silent when nothing happens', () => {
    expect(cuesOver(new SoundDirector('A'), 120, quiet)).toHaveLength(0);
  });

  it('plays one contact tick for a burst of hits, louder for a bigger burst', () => {
    const one = new SoundDirector('A').frame({ ...quiet, hits: 1 }, 0);
    const fifty = new SoundDirector('A').frame({ ...quiet, hits: 50 }, 0);
    expect(one.filter(c => c.kind === 'hit')).toHaveLength(1);
    expect(fifty.filter(c => c.kind === 'hit')).toHaveLength(1);
    expect(fifty[0]!.gain).toBeGreaterThan(one[0]!.gain);
    expect(fifty[0]!.gain).toBeLessThanOrEqual(1);
  });

  it('keeps a long melee to a readable rhythm of ticks', () => {
    const cues = cuesOver(new SoundDirector('A'), 60, { ...quiet, hits: 6 });
    const ticks = cues.filter(c => c.kind === 'hit').length;
    expect(ticks).toBeGreaterThan(5);
    expect(ticks).toBeLessThanOrEqual(25);
  });

  it('pops for a death, and sounds a loss on our side differently from a kill', () => {
    const kill = new SoundDirector('A').frame({ ...quiet, deaths: 1 }, 0).find(c => c.kind === 'death');
    const loss = new SoundDirector('A').frame({ ...quiet, deaths: 1, ownDeaths: 1 }, 0).find(c => c.kind === 'death');
    expect(kill).toBeDefined();
    expect(loss).toBeDefined();
    expect(loss!.pitch).toBeLessThan(kill!.pitch);
  });

  it('varies the pitch of repeated deaths so a rout does not drone', () => {
    const director = new SoundDirector('A');
    const pitches = cuesOver(director, 60, { ...quiet, deaths: 1 }).filter(c => c.kind === 'death').map(c => c.pitch);
    expect(new Set(pitches.map(p => p.toFixed(3))).size).toBeGreaterThan(3);
  });

  it('chimes a capture, brighter when it is ours than when the enemy takes a point', () => {
    const ours = new SoundDirector('A').frame({ ...quiet, captures: [{ side: 'A' }] }, 0).find(c => c.kind === 'capture');
    const theirs = new SoundDirector('A').frame({ ...quiet, captures: [{ side: 'B' }] }, 0).find(c => c.kind === 'capture');
    expect(ours).toBeDefined();
    expect(theirs).toBeDefined();
    expect(ours!.pitch).toBeGreaterThan(theirs!.pitch);
  });

  it('plays the win sting when we win and the lose sting otherwise, once', () => {
    const won = new SoundDirector('A');
    expect(won.result('A').map(c => c.kind)).toEqual(['win']);
    expect(won.result('A')).toHaveLength(0);
    expect(new SoundDirector('A').result('B').map(c => c.kind)).toEqual(['lose']);
    expect(new SoundDirector('A').result(null).map(c => c.kind)).toEqual(['lose']);
  });

  it('sounds a frame with both a kill and one of ours falling as a loss', () => {
    const kill = new SoundDirector('A').frame({ ...quiet, deaths: 1 }, 0).find(c => c.kind === 'death')!;
    const mixed = new SoundDirector('A').frame({ ...quiet, deaths: 2, ownDeaths: 1 }, 0).find(c => c.kind === 'death')!;
    expect(mixed.pitch).toBeLessThan(kill.pitch);
  });

  it('carries hits that land between ticks into the next, louder tick rather than dropping them', () => {
    const d = new SoundDirector('A');
    const first = d.frame({ ...quiet, hits: 1 }, 0).find(c => c.kind === 'hit')!;
    expect(d.frame({ ...quiet, hits: 7 }, 0.01).filter(c => c.kind === 'hit')).toHaveLength(0);
    const next = d.frame(quiet, 0.05).find(c => c.kind === 'hit');
    expect(next).toBeDefined();
    expect(next!.gain).toBeGreaterThan(first.gain);
  });
});

describe('alarm', () => {
  const quiet = { hits: 0, deaths: 0, ownDeaths: 0, captures: [] as { side: string }[] };
  it('sounds an alarm when something the mission needs is lost, once per burst', () => {
    const d = new SoundDirector('A');
    expect(d.frame({ ...quiet, preciousLosses: 1 }, 0).map(c => c.kind)).toContain('alarm');
    expect(d.frame({ ...quiet, preciousLosses: 1 }, 0.1).map(c => c.kind)).not.toContain('alarm');
    expect(d.frame({ ...quiet, preciousLosses: 1 }, 1).map(c => c.kind)).toContain('alarm');
  });
});
