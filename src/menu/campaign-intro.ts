/**
 * The campaign intro: a ~45 s narrated pass over the table map that sets the scene —
 * the colony, its port and host, the railway, the Empire past the front and General
 * Ruhn, Brand's outpost and Maren's hunters — and ends close on the Kingswood, where the
 * Hunt starts. A pure timeline: `introAt(seconds)` gives the camera shot, the caption,
 * how far each ink wash has spread and whose portraits are pinned. The setting and voice
 * follow `design/launch-presentation/brief.md` and the campaign's voice rules.
 */
import { OVERWORLD } from '../campaign/overworld';
import { FULL_SHOT, mapToSheet, shotAt } from './shots';
import type { Shot } from './shots';

export type Wash = 'colony' | 'rail' | 'empire';

export interface IntroBeat {
  /** When the beat starts (s). */
  at: number;
  caption: string;
  shot: Shot;
  /** The wash this beat spreads, if any. */
  wash?: Wash;
  portraits: readonly string[];
}

const BEAT = 6.5;
/** The camera's move into each beat's shot (s). */
const MOVE = 2.6;
/** How long a wash takes to spread, from just after its beat starts (s). */
const WASH_DELAY = 0.5;
const WASH_SPREAD = 4.2;

const hunt = OVERWORLD.find((node) => node.id === 'hunt')!;
const at = (x: number, y: number, width: number): Shot => ({ ...mapToSheet(x, y), width });

export const INTRO_BEATS: readonly IntroBeat[] = [
  { at: 0, caption: 'Our colony has one port.', shot: FULL_SHOT, wash: 'colony', portraits: [] },
  { at: BEAT, caption: 'Gullhaven feeds the army at Kingsgate.', shot: at(160, 380, 430), portraits: [] },
  { at: BEAT * 2, caption: "The railway out of Coldbeck carries the army's stores and its men.", shot: at(430, 240, 600), wash: 'rail', portraits: [] },
  { at: BEAT * 3, caption: 'The Empire lies beyond the front.', shot: at(860, 280, 470), wash: 'empire', portraits: [] },
  { at: BEAT * 4, caption: 'General Ruhn commands their army. He has been gathering men and guns.', shot: at(880, 250, 400), portraits: ['ruhn'] },
  { at: BEAT * 5, caption: "Captain Brand holds the outpost. Sergeant Maren's hunters keep the Kingswood.", shot: at(810, 395, 380), portraits: ['brand', 'maren'] },
  { at: BEAT * 6, caption: 'This morning, her hunters found two enemy scouts.', shot: at(hunt.x, hunt.y, 300), portraits: ['maren'] },
];

export const INTRO_DURATION = BEAT * INTRO_BEATS.length;

export interface IntroFrame {
  beat: number;
  shot: Shot;
  caption: string;
  /** 0..1, for fading the caption in and out. */
  captionOpacity: number;
  washes: Record<Wash, number>;
  portraits: readonly string[];
  done: boolean;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

export function introAt(seconds: number): IntroFrame {
  let beat = 0;
  while (beat < INTRO_BEATS.length - 1 && INTRO_BEATS[beat + 1]!.at <= seconds) beat++;
  const current = INTRO_BEATS[beat]!;
  const from = beat === 0 ? FULL_SHOT : INTRO_BEATS[beat - 1]!.shot;
  const shot = shotAt({ from, to: current.shot, start: current.at * 1000, duration: MOVE * 1000 }, seconds * 1000);
  const end = beat === INTRO_BEATS.length - 1 ? INTRO_DURATION : INTRO_BEATS[beat + 1]!.at;
  const captionOpacity = clamp01(Math.min((seconds - current.at - 0.3) / 0.6, (end - seconds) / 0.45));
  const washes = { colony: 0, rail: 0, empire: 0 } as Record<Wash, number>;
  for (const b of INTRO_BEATS) if (b.wash) washes[b.wash] = clamp01((seconds - b.at - WASH_DELAY) / WASH_SPREAD);
  return { beat, shot, caption: current.caption, captionOpacity, washes, portraits: current.portraits, done: seconds > INTRO_DURATION };
}

/** Where saved: the player has seen (or skipped) the intro. */
export const INTRO_SEEN_KEY = 'dots.campaign.intro.seen';

export function parseIntroSeen(raw: string | null): boolean {
  return raw === '1';
}

/** Campaign from the menu: a new player gets the intro; anyone who has seen it or won a mission gets the map. */
export function campaignEntry(progress: { completed: readonly string[] }, introSeen: boolean): 'intro' | 'map' {
  return introSeen || progress.completed.length > 0 ? 'map' : 'intro';
}
