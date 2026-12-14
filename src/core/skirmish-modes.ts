/** Playable skirmishes in setup order, shared by solo play and online rooms. */
export const SKIRMISH_MODES = ['linear-cp', 'koth', 'domination', 'attack-defend', 'escort', 'ctf'] as const;
export type SkirmishModeId = typeof SKIRMISH_MODES[number];
