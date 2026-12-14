import { describe, expect, it } from 'vitest';
import { thumbSelect } from './thumb-setting';

describe('selection setting', () => {
  it('is nearest-first unless the ring was asked for', () => {
    expect(thumbSelect('', null)).toEqual({ mode: 'nearest', store: null });
    expect(thumbSelect('?thumb=other', null)).toEqual({ mode: 'nearest', store: null });
  });
  it('turns on from the URL and is remembered', () => {
    expect(thumbSelect('?scenario=hunt&thumb=nearest', null)).toEqual({ mode: 'nearest', store: 'nearest' });
    expect(thumbSelect('', 'nearest')).toEqual({ mode: 'nearest', store: null });
  });
  it('turns off from the URL and stays off', () => {
    expect(thumbSelect('?thumb=ring', 'nearest')).toEqual({ mode: 'ring', store: 'ring' });
    expect(thumbSelect('', 'ring')).toEqual({ mode: 'ring', store: null });
  });
});
