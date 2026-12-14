/**
 * Behavior tests for the deploy seam: public-asset URLs resolve under the build's
 * base path (a GitHub Pages project site serves from a subpath), and the online
 * rooms entry is switched off only by an explicit build flag.
 */

import { describe, expect, it } from 'vitest';
import { assetUrl, onlinePlayAvailable } from './deploy';

describe('assetUrl', () => {
  it('serves a public asset from the root base unchanged', () => {
    expect(assetUrl('/', '/art/field-atlas.png')).toBe('/art/field-atlas.png');
  });

  it('prefixes a public asset with a subpath base', () => {
    expect(assetUrl('/projects-dots/', '/art/field-atlas.png')).toBe('/projects-dots/art/field-atlas.png');
  });

  it('accepts an asset path without a leading slash', () => {
    expect(assetUrl('/projects-dots/', 'moodboard/01-field-graphite.png')).toBe('/projects-dots/moodboard/01-field-graphite.png');
  });
});

describe('onlinePlayAvailable', () => {
  it('is on when the build sets no flag', () => {
    expect(onlinePlayAvailable(undefined)).toBe(true);
  });

  it('is off when the build sets the flag to false', () => {
    expect(onlinePlayAvailable('false')).toBe(false);
  });

  it('stays on for any value other than false', () => {
    expect(onlinePlayAvailable('0')).toBe(true);
  });
});
