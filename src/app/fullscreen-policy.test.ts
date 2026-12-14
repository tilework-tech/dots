import { describe, expect, it } from 'vitest';
import { FullscreenPolicy } from './fullscreen-policy';

const android = { supported: true, standalone: false, touch: true, hintDismissed: false, exitedEarlier: false };
const iphone = { supported: false, standalone: false, touch: true, hintDismissed: false, exitedEarlier: false };
const desktop = { supported: true, standalone: false, touch: false, hintDismissed: false, exitedEarlier: false };

describe('fullscreen on a phone that has the Fullscreen API', () => {
  it('goes fullscreen on the first touch tap, and shows the button', () => {
    const policy = new FullscreenPolicy(android);
    expect(policy.buttonVisible).toBe(true);
    expect(policy.shouldAutoEnter('touch', false)).toBe(true);
  });

  it('does not ask again while already fullscreen', () => {
    const policy = new FullscreenPolicy(android);
    policy.changed(true);
    expect(policy.shouldAutoEnter('touch', true)).toBe(false);
  });

  it('stops forcing fullscreen once the player leaves it', () => {
    const policy = new FullscreenPolicy(android);
    policy.changed(true);
    policy.changed(false);
    expect(policy.shouldAutoEnter('touch', false)).toBe(false);
    expect(policy.shouldAutoEnter('touch', false)).toBe(false);
  });

  it('keeps retrying on later taps while the browser has not let it in yet', () => {
    const policy = new FullscreenPolicy(android);
    expect(policy.shouldAutoEnter('touch', false)).toBe(true);
    expect(policy.shouldAutoEnter('touch', false)).toBe(true);
  });

  it('treats leaving with the button as leaving', () => {
    const policy = new FullscreenPolicy(android);
    policy.changed(true);
    expect(policy.pressButton(true)).toBe('exit');
    policy.changed(false);
    expect(policy.shouldAutoEnter('touch', false)).toBe(false);
  });

  it('opts back in to automatic fullscreen when the button enters it again', () => {
    const policy = new FullscreenPolicy(android);
    policy.changed(true);
    policy.changed(false);
    expect(policy.pressButton(false)).toBe('enter');
    expect(policy.shouldAutoEnter('touch', false)).toBe(true);
  });

  it('stops forcing again after a second exit', () => {
    const policy = new FullscreenPolicy(android);
    policy.changed(true);
    policy.changed(false);
    policy.pressButton(false);
    policy.changed(true);
    policy.changed(false);
    expect(policy.shouldAutoEnter('touch', false)).toBe(false);
  });

  it('remembers a player who left fullscreen earlier in this tab, and lets the button opt back in', () => {
    const policy = new FullscreenPolicy({ ...android, exitedEarlier: true });
    expect(policy.shouldAutoEnter('touch', false)).toBe(false);
    policy.pressButton(false);
    expect(policy.shouldAutoEnter('touch', false)).toBe(true);
  });

  it('reports when the player has opted out, so the choice can be remembered', () => {
    const policy = new FullscreenPolicy(android);
    expect(policy.optedOut).toBe(false);
    policy.changed(true);
    policy.changed(false);
    expect(policy.optedOut).toBe(true);
  });

  it('does not force fullscreen on an app already launched from the home screen', () => {
    expect(new FullscreenPolicy({ ...android, standalone: true }).shouldAutoEnter('touch', false)).toBe(false);
  });

  it('never shows the add-to-home-screen hint', () => {
    expect(new FullscreenPolicy(android).hintVisible).toBe(false);
  });
});

describe('fullscreen with a mouse', () => {
  it('only enters from the button, never from a click on the game', () => {
    const policy = new FullscreenPolicy(desktop);
    expect(policy.buttonVisible).toBe(true);
    expect(policy.shouldAutoEnter('mouse', false)).toBe(false);
    expect(policy.pressButton(false)).toBe('enter');
  });

  it('does not auto-enter on a touch event when the device reports no touch screen', () => {
    expect(new FullscreenPolicy(desktop).shouldAutoEnter('touch', false)).toBe(false);
  });
});

describe('fullscreen on an iPhone (no element Fullscreen API)', () => {
  it('hides the button and never tries to enter', () => {
    const policy = new FullscreenPolicy(iphone);
    expect(policy.buttonVisible).toBe(false);
    expect(policy.shouldAutoEnter('touch', false)).toBe(false);
  });

  it('shows the add-to-home-screen hint until it is dismissed', () => {
    const policy = new FullscreenPolicy(iphone);
    expect(policy.hintVisible).toBe(true);
    policy.dismissHint();
    expect(policy.hintVisible).toBe(false);
    expect(new FullscreenPolicy({ ...iphone, hintDismissed: true }).hintVisible).toBe(false);
  });

  it('shows no hint once launched from the home screen', () => {
    expect(new FullscreenPolicy({ ...iphone, standalone: true }).hintVisible).toBe(false);
  });

  it('shows no hint on a desktop browser without the API', () => {
    expect(new FullscreenPolicy({ ...iphone, touch: false }).hintVisible).toBe(false);
  });
});
