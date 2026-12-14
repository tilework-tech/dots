/**
 * The mark an order leaves where it was dropped: a ring on the release point that closes in
 * and fades, so the player sees where the men will gather even once the finger has lifted
 * (on touch the drop sits above the finger, not under it). Pure timing in CSS pixels; the app
 * draws it.
 */

/** Seconds the drop mark stays on screen after release. */
export const DROP_ECHO_SECONDS = 0.8;
/** The mark's radius (CSS px) at release, and as it fades out. */
const FROM_PX = 18;
const TO_PX = 7;
/** With reduced motion the mark keeps one size and only fades. */
const STILL_PX = 11;

/**
 * The drop mark `age` seconds after release: its radius (CSS px) and opacity, or null once gone.
 * A negative age (a frame stamped just before the release) shows it in full. With
 * `reducedMotion` it does not close in, only fades.
 */
export function dropEcho(age: number, reducedMotion = false): { radius: number; alpha: number } | null {
  if (age >= DROP_ECHO_SECONDS) return null;
  const t = Math.max(0, age) / DROP_ECHO_SECONDS;
  return { radius: reducedMotion ? STILL_PX : FROM_PX + (TO_PX - FROM_PX) * t, alpha: 1 - t * t };
}
