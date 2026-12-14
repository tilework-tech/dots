import { describe, expect, it } from 'vitest';
import { parseFxPrefs, serializeFxPrefs } from './fx-settings';

describe('feel settings', () => {
  it('shakes by default', () => {
    expect(parseFxPrefs(null, false).shake).toBe(true);
  });

  it('starts without shake for a player who asked the system for reduced motion', () => {
    expect(parseFxPrefs(null, true).shake).toBe(false);
  });

  it('keeps a saved choice across visits, over the system default', () => {
    expect(parseFxPrefs(serializeFxPrefs({ ...parseFxPrefs(null, false), shake: false }), false).shake).toBe(false);
    expect(parseFxPrefs(serializeFxPrefs({ ...parseFxPrefs(null, true), shake: true }), true).shake).toBe(true);
  });

  it('falls back to the defaults when the saved value is unreadable', () => {
    expect(parseFxPrefs('{not json', false).shake).toBe(true);
    expect(parseFxPrefs('{"shake":"yes"}', false).shake).toBe(true);
  });
});

describe('sound setting', () => {
  it('plays sound by default', () => {
    expect(parseFxPrefs(null, false).muted).toBe(false);
  });

  it('remembers a mute across visits', () => {
    expect(parseFxPrefs(serializeFxPrefs({ ...parseFxPrefs(null, false), muted: true }), false).muted).toBe(true);
  });

  it('keeps an older saved setting that has no sound choice', () => {
    const prefs = parseFxPrefs('{"shake":false}', false);
    expect(prefs).toMatchObject({ shake: false, muted: false });
  });
});

it('keeps music independent of master mute, including on older saves', () => {
  const old = parseFxPrefs('{"muted":true}', false);
  expect(old.music).toBe(true);
  expect(parseFxPrefs(serializeFxPrefs({ ...old, muted: false, music: false }), true))
    .toMatchObject({ music: false, muted: false });
  expect(parseFxPrefs('{"music":"no"}', false).music).toBe(true);
});
