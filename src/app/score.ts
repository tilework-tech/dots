import type { SoundEvents } from './sound-cues';

/** Four beats at 96 bpm. All three players share the same sixteenth-note grid. */
export const BAR_SECONDS = 2.5;
export type Scene = 'match' | 'menu';
type Drum = 'kick' | 'floor' | 'low';
export interface Stroke {
  drum: Drum;
  time: number;
  gain: number;
  rate: number;
  take: number;
}

// A digit marks a stroke and its dynamic. Each line fills one bar.
const calls = [
  '8... .... ..4. ....', '7... ..3. .... ....',
  '8... .... .... ....', '6... .... 5... ..3.',
  '8... .3.. .... ....', '.... 6... ..4. ....',
  '7... .... .... 4...', '5... ..4. ...3 ....',
];
const answers = [
  '.... ..5. .... 7...', '.... 4... ...6 ..3.',
  '6... .... .4.. 7...', '.... ...4 7... ....',
  '..3. 6... .... .4..', '7... .... 4... ..53',
  '.... .5.. ..7. ....', '.... 7... .... 5.3.',
];
const rolls = [
  '..4. 6..3 5... ..43', '.... .53. .4.. 7.42',
  '.... 5.43 .... ..63', '..52 .... ..43 .6..',
  '6..3 ..4. .5.. ..4.', '.... ..64 ..3. 6.42',
  '...4 5... ..5. .42.', '..4. ..5. .... 6.43',
];

export class TaikoScore {
  private number = 0;
  private activity = 0;
  private pressure = 0;

  /** Accumulate visible events before effects are thinned for the speaker. */
  observe(events: SoundEvents): void {
    this.activity += events.hits + 4 * events.deaths + 5 * events.ownDeaths + 16 * events.captures.length;
  }

  bar(scene: Scene): Stroke[] {
    const n = this.number++;
    this.pressure = Math.min(80, this.pressure * 0.55 + this.activity);
    this.activity = 0;
    const notes: Stroke[] = [];
    const phrase = Math.floor(n / 4);
    const line = (drum: Drum, pattern: string, level: number) => {
      let step = 0;
      for (const c of pattern) {
        if (c === ' ') continue;
        if (c !== '.') {
          const accent = Number(c);
          const variation = (n * 17 + step * 7 + notes.length * 3) % 13;
          const time = step * BAR_SECONDS / 16 + variation * 0.0009;
          const gain = level * (accent / 8) * (0.94 + variation * 0.01);
          // A fill can land on a stroke the same drummer already has.
          const existing = notes.findIndex(note => note.drum === drum && Math.abs(note.time - time) < 0.02);
          const stroke = {
            drum, time, gain,
            rate: (drum === 'low' ? 0.80 : 0.91) + variation * 0.005,
            take: (accent >= 6 ? 2 : 0) + variation % 2,
          };
          if (existing < 0) notes.push(stroke);
          else if (notes[existing]!.gain < gain) notes[existing] = stroke;
        }
        step++;
      }
    };

    if (scene === 'menu') {
      if (n % 8 !== 7) line('kick', n % 4 === 2 ? '5... .... ...2 ....' : '5...', 0.38);
      if (n % 3 === 0) line('floor', n % 2 ? '.... .... 3...' : '4...', 0.34);
      return notes;
    }

    // Leave a breath at phrase ends, even when the battlefield stays busy.
    const rest = n % 16 === 15;
    const push = !rest && this.pressure >= 33;
    const surge = push && this.pressure >= 62 && n % 8 !== 6;
    if (this.pressure < 10 && n % 8 === 7) return notes;
    const call = rest ? '6...' : calls[(n + phrase * 3) % calls.length]!;
    if (this.pressure < 10 && n % 3 === 2) line('floor', call, 0.22);
    else line('kick', call, push ? 0.42 : 0.27);
    if (rest) return notes;
    if (this.pressure >= 10) {
      line('floor', answers[(n * 3 + Math.floor(n / 5)) % answers.length]!, push ? 0.34 : 0.25);
    } else if (n % 4 === 0 && n % 3 !== 2) {
      line('floor', '4...', 0.24);
    }
    if (push) line('low', rolls[(phrase + n * 5) % rolls.length]!, surge ? 0.31 : 0.23);
    if (surge) {
      if (n % 4 === 3) line('floor', '.... .... .... .356', 0.29);
      else line('kick', n % 2 ? '...4 .... 7...' : '.... ..5. .... 6...', 0.37);
    }
    return notes;
  }
}

export function ending(result: 'win' | 'lose'): Stroke[] {
  if (result === 'lose') return [{ drum: 'floor', time: 0, gain: 0.46, take: 0, rate: 0.72 }];
  return [
    { drum: 'kick', time: 0, gain: 0.95, take: 3, rate: 0.83 },
    { drum: 'floor', time: 0.006, gain: 0.8, take: 3, rate: 0.86 },
    { drum: 'low', time: 0.013, gain: 0.62, take: 2, rate: 0.79 },
  ];
}
