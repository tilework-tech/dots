import { describe, expect, it } from 'vitest';
import { arenaFill, COLORS, healthShade, ownerColor, rgbaStyle, teamColor } from './colors';

/** Parse a `#rrggbb` or `rgb(r, g, b)` color into its decimal channels. */
function channels(color: string): [number, number, number] {
  if (color.startsWith('#')) {
    const n = color.replace('#', '');
    return [parseInt(n.slice(0, 2), 16), parseInt(n.slice(2, 4), 16), parseInt(n.slice(4, 6), 16)];
  }
  const m = color.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
  if (m === null) throw new Error(`unparseable color: ${color}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

const brightness = (color: string): number => channels(color).reduce((a, b) => a + b, 0);

/** Pull the trailing alpha out of an `rgba(r, g, b, a)` string. */
function alphaOf(rgba: string): number {
  return Number(rgba.slice(rgba.lastIndexOf(',') + 1, rgba.lastIndexOf(')')));
}

/** Pull the `rgba(r, g, b` prefix (everything before the alpha) out of an rgba string. */
function rgbOf(rgba: string): string {
  return rgba.slice(0, rgba.lastIndexOf(','));
}

/** Convert a `#rrggbb` hex color to its `r, g, b` decimal channel string. */
function hexTriple(hex: string): string {
  const n = hex.replace('#', '');
  return `${parseInt(n.slice(0, 2), 16)}, ${parseInt(n.slice(2, 4), 16)}, ${parseInt(n.slice(4, 6), 16)}`;
}

describe('team and owner colors', () => {
  it('colors an owned point by its team and a neutral point in the neutral color', () => {
    expect(ownerColor('A')).toBe(teamColor('A'));
    expect(ownerColor('B')).toBe(teamColor('B'));
    expect(ownerColor(null)).toBe(COLORS.neutral);
  });
});

describe('arenaFill capture tint', () => {
  it('shows the capturing team color during an active capture', () => {
    expect(rgbOf(arenaFill(null, 'A', 0.5))).toBe(`rgba(${hexTriple(teamColor('A'))}`);
    expect(rgbOf(arenaFill(null, 'B', 0.5))).toBe(`rgba(${hexTriple(teamColor('B'))}`);
  });

  it('deepens the tint as capture progress increases', () => {
    expect(alphaOf(arenaFill(null, 'A', 1))).toBeGreaterThan(alphaOf(arenaFill(null, 'A', 0.5)));
    expect(alphaOf(arenaFill(null, 'A', 0.5))).toBeGreaterThan(0);
  });

  it('is fully transparent for a neutral idle point', () => {
    expect(alphaOf(arenaFill(null, null, 0))).toBe(0);
  });

  it('shows owner color at full alpha when owned with no active capture', () => {
    const aFill = arenaFill('A', null, 0);
    expect(rgbOf(aFill)).toBe(`rgba(${hexTriple(teamColor('A'))}`);
    expect(alphaOf(aFill)).toBeGreaterThan(0);
  });

  it('clamps progress so an out-of-range value is no stronger than full', () => {
    expect(alphaOf(arenaFill(null, 'A', 2))).toBe(alphaOf(arenaFill(null, 'A', 1)));
  });
});

describe('N-side palette (up to 6 sides + neutral)', () => {
  it('falls back to the neutral color for a side outside the palette', () => {
    expect(teamColor('Z')).toBe(COLORS.neutral);
  });

  it('colors an owned point by a third side', () => {
    expect(ownerColor('C')).toBe(teamColor('C'));
  });

  it('health-shades a third side in its own hue', () => {
    expect(healthShade('C', 1)).toBe(teamColor('C'));
    expect(brightness(healthShade('C', 0))).toBeGreaterThan(0);
    expect(brightness(healthShade('C', 0.2))).toBeLessThan(brightness(healthShade('C', 0.8)));
  });

  it('tints a capture arena in a third side’s color, deepening with progress', () => {
    expect(rgbOf(arenaFill(null, 'C', 0.5))).toBe(`rgba(${hexTriple(teamColor('C'))}`);
    expect(alphaOf(arenaFill(null, 'C', 1))).toBeGreaterThan(alphaOf(arenaFill(null, 'C', 0.5)));
  });
});

describe('healthShade per-dot health tint', () => {
  it('draws a full-health dot in the full team color', () => {
    expect(healthShade('A', 1)).toBe(teamColor('A'));
    expect(healthShade('B', 1)).toBe(teamColor('B'));
  });

  it('darkens monotonically as health drops', () => {
    expect(brightness(healthShade('A', 0.2))).toBeLessThan(brightness(healthShade('A', 0.8)));
    expect(brightness(healthShade('A', 0.8))).toBeLessThan(brightness(healthShade('A', 1)));
  });

  it('never goes fully black — a barely-alive dot is still visible', () => {
    expect(brightness(healthShade('A', 0))).toBeGreaterThan(0);
    expect(brightness(healthShade('B', 0))).toBeGreaterThan(0);
  });
});

describe('rgbaStyle', () => {
  it('is the same string as building rgba() with toFixed(3), for every alpha including rounding ties', () => {
    // Ties on the third decimal, out-of-range and non-finite alphas, a flash's alpha mid-fade.
    const alphas: number[] = [0, -0, 1, 0.0005, 0.0015, 0.1235, 0.5005, 0.9995, 1.2, -0.01, -0.0001, NaN, Infinity, -Infinity, 0.35 + 0.6 * 0.3333];
    for (let i = 0; i <= 200_000; i++) alphas.push(i / 200_000);
    for (let i = 0; i < 1000; i++) alphas.push((i + 0.5) / 1000);
    const mismatches = alphas.filter(a => rgbaStyle('196, 48, 43', a) !== `rgba(196, 48, 43, ${a.toFixed(3)})`);
    expect(mismatches).toEqual([]);
  });
});
