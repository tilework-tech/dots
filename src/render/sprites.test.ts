import { describe, expect, it } from 'vitest';
import { SPRITE_CELLS, spriteCell } from './sprites';

describe('spriteCell', () => {
  it('picks the same cell for the same place every time', () => {
    expect(spriteCell({ x: 123.5, y: 47 })).toEqual(spriteCell({ x: 123.5, y: 47 }));
  });

  it('uses every cell of the sheet across a field of places', () => {
    const cells = new Set<number>();
    for (let x = 0; x < 200; x += 7) for (let y = 0; y < 120; y += 9) cells.add(spriteCell({ x, y }));

    expect([...cells].sort((a, b) => a - b)).toEqual(Array.from({ length: SPRITE_CELLS }, (_, i) => i));
  });

  it('gives neighbouring stands different cells more often than not', () => {
    let differ = 0;
    let pairs = 0;
    for (let x = 0; x < 200; x += 6) {
      pairs++;
      if (spriteCell({ x, y: 50 }) !== spriteCell({ x: x + 6, y: 50 })) differ++;
    }
    expect(differ / pairs).toBeGreaterThan(0.7);
  });
});
