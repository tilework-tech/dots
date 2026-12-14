import { describe, expect, it } from 'vitest';
import { DROP_ECHO_SECONDS, dropEcho } from './drop-marker';

describe('the mark left where an order was dropped', () => {
  it('is fully shown the moment the finger or button lifts', () => {
    expect(dropEcho(0)?.alpha).toBe(1);
  });

  it('is shown on a frame stamped a moment before the release it follows', () => {
    // An animation frame's timestamp is when the frame began, which can be just before the pointer-up.
    expect(dropEcho(-0.01)?.alpha).toBe(1);
  });

  it('stays long enough to see, fading as it goes', () => {
    const early = dropEcho(0.2)!;
    const late = dropEcho(DROP_ECHO_SECONDS * 0.9)!;
    expect(DROP_ECHO_SECONDS).toBeGreaterThanOrEqual(0.6);
    expect(late.alpha).toBeLessThan(early.alpha);
    expect(late.alpha).toBeGreaterThan(0);
  });

  it('closes in on the spot as it fades, so the eye is drawn to where the men will gather', () => {
    expect(dropEcho(DROP_ECHO_SECONDS * 0.9)!.radius).toBeLessThan(dropEcho(0)!.radius);
  });

  it('is gone once its time is up', () => {
    expect(dropEcho(DROP_ECHO_SECONDS)).toBeNull();
    expect(dropEcho(5)).toBeNull();
  });

  it('only fades, without closing in, for players who ask for reduced motion', () => {
    expect(dropEcho(DROP_ECHO_SECONDS * 0.9, true)!.radius).toBe(dropEcho(0, true)!.radius);
    expect(dropEcho(DROP_ECHO_SECONDS * 0.9, true)!.alpha).toBeLessThan(1);
  });
});
