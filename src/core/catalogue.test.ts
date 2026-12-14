import { describe, expect, it } from 'vitest';
import {
  ORIENT_ALONG_X,
  ORIENT_ALONG_Y,
  listThemes,
  listCategories,
  listSizes,
  catalogueSlots,
  resolveSlot,
  slotWorldSize,
  slotFootprint,
  selectVariant,
  type AssetSlot,
} from './catalogue';
import { footprintBlocksPoint } from './footprint';
import { DEFAULT_DOT_RADIUS } from './dot';
import { Rng } from './rng';
import { vec } from './vec2';

/** A slot standing in for artwork the catalogue has not selected yet. */
function fixtureSlot(variantIds: readonly string[]): AssetSlot {
  return {
    theme: 'freight-yard',
    category: 'warehouse',
    size: 'test',
    width: 4,
    height: 3,
    blocking: true,
    orientations: [ORIENT_ALONG_X],
    anchor: vec(0, 0),
    variants: variantIds.map((id) => ({ id })),
  };
}

describe('slotFootprint — blocking geometry', () => {
  it('blocks points inside its world footprint and clears points just outside', () => {
    const slot = resolveSlot('freight-yard', 'warehouse', 'medium');
    expect(slot).toBeDefined();
    const fp = slotFootprint(slot!, ORIENT_ALONG_X);
    expect(fp).not.toBeNull();

    const { width, height } = slotWorldSize(slot!);
    const anchor = vec(50, 50);
    // Just inside each world half-extent is blocked; just beyond is clear.
    expect(footprintBlocksPoint(fp!, anchor, anchor.x + width / 2 - 0.5, anchor.y, 0)).toBe(true);
    expect(footprintBlocksPoint(fp!, anchor, anchor.x + width / 2 + 0.5, anchor.y, 0)).toBe(false);
    expect(footprintBlocksPoint(fp!, anchor, anchor.x, anchor.y + height / 2 - 0.5, 0)).toBe(true);
    expect(footprintBlocksPoint(fp!, anchor, anchor.x, anchor.y + height / 2 + 0.5, 0)).toBe(false);
  });
});

describe('slotFootprint — orientation', () => {
  it('rotates the blocking region when placed along a different axis', () => {
    const slot = resolveSlot('freight-yard', 'freight-wagon', 'standard');
    expect(slot).toBeDefined();
    const { width, height } = slotWorldSize(slot!);
    // A wagon is long (width) and thin (height). Probe strictly between the two
    // half-extents so it only lands over the rect along its long axis.
    const probe = (height / 2 + width / 2) / 2;
    const anchor = vec(50, 50);

    const alongX = slotFootprint(slot!, ORIENT_ALONG_X)!;
    expect(footprintBlocksPoint(alongX, anchor, anchor.x + probe, anchor.y, 0)).toBe(true);
    expect(footprintBlocksPoint(alongX, anchor, anchor.x, anchor.y + probe, 0)).toBe(false);

    const alongY = slotFootprint(slot!, ORIENT_ALONG_Y)!;
    // Rotated 90°: the long axis is now world-y, so blocking swaps.
    expect(footprintBlocksPoint(alongY, anchor, anchor.x, anchor.y + probe, 0)).toBe(true);
    expect(footprintBlocksPoint(alongY, anchor, anchor.x + probe, anchor.y, 0)).toBe(false);
  });
});

describe('slotWorldSize', () => {
  it('measures a slot in dot diameters and keeps its aspect ratio', () => {
    const wagon = resolveSlot('freight-yard', 'freight-wagon', 'standard');
    expect(wagon).toBeDefined();
    const size = slotWorldSize(wagon!);
    // One world unit per dot radius: a dot of DEFAULT_DOT_RADIUS spans the width
    // exactly `width` times (i.e. dimensions are measured in dot diameters).
    const dotDiameter = 2 * DEFAULT_DOT_RADIUS;
    expect(size.width / dotDiameter).toBeCloseTo(wagon!.width, 6);
    // Each axis scales independently and the shape is not distorted.
    expect(size.width / size.height).toBeCloseTo(wagon!.width / wagon!.height, 6);
  });

  it('still gives nonblocking decoration a positive world size for its artwork', () => {
    const quay = resolveSlot('harbor', 'quay', 'standard');
    expect(quay).toBeDefined();
    expect(slotFootprint(quay!)).toBeNull();
    const size = slotWorldSize(quay!);
    expect(size.width).toBeGreaterThan(0);
    expect(size.height).toBeGreaterThan(0);
  });
});

describe('resolveSlot', () => {
  it('resolves a valid theme/category/size and rejects unknown triples', () => {
    expect(resolveSlot('harbor', 'seawall', 'medium')).toBeDefined();
    expect(resolveSlot('harbor', 'seawall', 'nonexistent-size')).toBeUndefined();
    // A category the theme does not offer does not resolve.
    expect(resolveSlot('harbor', 'fence', 'short')).toBeUndefined();
  });

  it('returns an isolated copy that cannot mutate the shared catalogue', () => {
    const first = resolveSlot('harbor', 'warehouse', 'medium');
    expect(first).toBeDefined();
    first!.anchor.x = 999;
    first!.orientations[0]!.x = 999;
    first!.variants.push({ id: 'injected' });

    const second = resolveSlot('harbor', 'warehouse', 'medium')!;
    expect(second.anchor.x).toBe(0);
    expect(second.orientations[0]!.x).toBe(1);
    expect(second.variants).toHaveLength(0);
  });
});

describe('catalogueSlots', () => {
  it('gives every blocking slot a footprint and every decoration none', () => {
    const slots = catalogueSlots();
    expect(slots.length).toBeGreaterThan(0);
    for (const slot of slots) {
      const fp = slotFootprint(slot);
      if (slot.blocking) {
        expect(fp).not.toBeNull();
      } else {
        expect(fp).toBeNull();
      }
    }
  });
});

describe('listThemes / listCategories', () => {
  it('lists themes that each offer categories', () => {
    const themes = listThemes();
    expect(themes.length).toBeGreaterThan(0);
    for (const theme of themes) {
      expect(listCategories(theme).length).toBeGreaterThan(0);
    }
  });

  it('makes every category a theme advertises placeable in that theme', () => {
    for (const theme of listThemes()) {
      for (const c of listCategories(theme)) expect(listSizes(theme, c).length).toBeGreaterThan(0);
    }
  });
});

describe('listSizes', () => {
  it('lists sizes that each resolve to a slot', () => {
    const sizes = listSizes('freight-yard', 'warehouse');
    expect(sizes.length).toBeGreaterThan(0);
    for (const size of sizes) {
      expect(resolveSlot('freight-yard', 'warehouse', size)).toBeDefined();
    }
  });

  it('is empty for a category the theme does not offer', () => {
    expect(listSizes('freight-yard', 'seawall')).toHaveLength(0);
  });
});

describe('selectVariant', () => {
  it('reproduces the same choice for the same seed', () => {
    const slot = fixtureSlot(['a', 'b', 'c', 'd', 'e']);
    const first = selectVariant(slot, new Rng(1234));
    const second = selectVariant(slot, new Rng(1234));
    expect(first).not.toBeNull();
    expect(first!.id).toBe(second!.id);
  });

  it('always returns one of the slot approved variants', () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const slot = fixtureSlot(ids);
    for (let seed = 0; seed < 50; seed++) {
      const picked = selectVariant(slot, new Rng(seed));
      expect(picked).not.toBeNull();
      expect(ids).toContain(picked!.id);
    }
  });

  it('depends on the seed (does not always pick the same variant)', () => {
    const slot = fixtureSlot(['a', 'b', 'c', 'd', 'e']);
    const seen = new Set<string>();
    for (let seed = 0; seed < 50; seed++) {
      seen.add(selectVariant(slot, new Rng(seed))!.id);
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it('returns the sole variant for a single-variant slot', () => {
    const slot = fixtureSlot(['only']);
    const picked = selectVariant(slot, new Rng(7));
    expect(picked).not.toBeNull();
    expect(picked!.id).toBe('only');
  });

  it('returns null when no variants are approved', () => {
    const slot = fixtureSlot([]);
    expect(selectVariant(slot, new Rng(7))).toBeNull();
  });

  it('advances the rng by exactly one draw on a hit and none when the slot is empty', () => {
    const rng = new Rng(99);
    const reference = new Rng(99);
    // A non-empty slot consumes exactly one draw, so a caller sharing the stream
    // stays in lockstep with a peer that advanced it once.
    selectVariant(fixtureSlot(['a', 'b', 'c']), rng);
    reference.next();
    expect(rng.state).toBe(reference.state);

    // An empty slot must not touch the stream at all.
    const before = rng.state;
    selectVariant(fixtureSlot([]), rng);
    expect(rng.state).toBe(before);
  });
});
