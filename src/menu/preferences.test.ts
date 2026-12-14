import { describe, expect, it } from 'vitest';
import { parseDifficulty } from '../ai/index';
import { parseCampaignProgress, serializeCampaignProgress } from '../campaign/overworld';
import { campaignDifficulty, chooseDifficulty, parseSetupPreferences, serializeSetupPreferences } from './preferences';

it('restores supported setup choices including seed zero', () => {
  const preferences = { modeId: 'attack-defend', difficulty: 'hard', theme: 'harbor', seed: '0' };
  // Stored before the reinforcements and villages settings existed, so they read as the defaults.
  expect(parseSetupPreferences(JSON.stringify(preferences))).toEqual({ ...preferences, difficultyChosen: true, reinforcements: 100, villages: 4, mapSize: 'normal' });
});

it('restores the villages setting and drops a count that is not offered', () => {
  const saved = (villages: unknown) => parseSetupPreferences(serializeSetupPreferences({ ...parseSetupPreferences(null), villages: villages as 4 })).villages;
  expect(saved(0)).toBe(0);
  expect(saved(8)).toBe(8);
  expect(saved(5)).toBe(4);
  expect(saved('lots')).toBe(4);
});

it('recovers from corrupt storage and validates each saved field', () => {
  const defaults = parseSetupPreferences(null);
  for (const raw of ['{', 'null', '42', '[]']) expect(parseSetupPreferences(raw)).toEqual(defaults);
  expect(parseSetupPreferences(JSON.stringify({ modeId: 'missing', difficulty: 'impossible', theme: 'harbor', seed: '2147483648' })))
    .toEqual({ ...defaults, theme: 'harbor' });
  for (const seed of ['NaN', '1.5', '1e3', ' ', '-2147483649']) {
    expect(parseSetupPreferences(JSON.stringify({ seed })).seed).toBe('');
  }
});

describe('the difficulty a campaign opens on', () => {
  const freshProgress = parseCampaignProgress(null);
  const wonProgress = parseCampaignProgress(serializeCampaignProgress({ completed: ['hunt'] }));
  /** The setup as the menu saves it on every render, then reads it back on the next visit. */
  const resaved = (raw: string | null) => parseSetupPreferences(serializeSetupPreferences(parseSetupPreferences(raw)));

  it('is Easy for a first campaign on fresh storage, while skirmish stays on Medium', () => {
    const fresh = parseSetupPreferences(null);
    expect(campaignDifficulty(fresh, freshProgress)).toBe('easy');
    expect(fresh.difficulty).toBe('medium');
  });

  it('stays Easy after the menu has saved its untouched defaults', () => {
    expect(campaignDifficulty(resaved(null), freshProgress)).toBe('easy');
    expect(resaved(null).difficulty).toBe('medium');
  });

  it('keeps a saved difficulty, including Medium', () => {
    for (const difficulty of ['medium', 'hard', 'easy'] as const) {
      const saved = JSON.stringify({ modeId: 'linear-cp', difficulty, theme: 'freight-yard', seed: '' });
      expect(campaignDifficulty(parseSetupPreferences(saved), freshProgress)).toBe(difficulty);
      expect(campaignDifficulty(resaved(saved), freshProgress)).toBe(difficulty);
    }
  });

  it('keeps a difficulty chosen in a picker once saved', () => {
    const chosen = chooseDifficulty(parseSetupPreferences(null), 'medium');
    expect(campaignDifficulty(parseSetupPreferences(serializeSetupPreferences(chosen)), freshProgress)).toBe('medium');
  });

  it('is not changed for a campaign already under way', () => {
    expect(campaignDifficulty(parseSetupPreferences(null), wonProgress)).toBe('medium');
  });

  it('follows a ?difficulty= link, which is saved for the next visit', () => {
    for (const param of ['hard', 'medium']) {
      const linked = chooseDifficulty(parseSetupPreferences(null), parseDifficulty(param));
      expect(campaignDifficulty(linked, freshProgress)).toBe(param);
      expect(campaignDifficulty(parseSetupPreferences(serializeSetupPreferences(linked)), freshProgress)).toBe(param);
    }
    const saved = JSON.stringify({ difficulty: 'easy' });
    const overridden = chooseDifficulty(parseSetupPreferences(saved), parseDifficulty('hard'));
    expect(campaignDifficulty(parseSetupPreferences(serializeSetupPreferences(overridden)), freshProgress)).toBe('hard');
  });
});
