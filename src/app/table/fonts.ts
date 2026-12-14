import './fonts.css';

export const HAND = "'Kalam', 'Segoe Print', cursive";
export const TITLE = "'IM Fell English SC', Georgia, serif";
export const NARRATION = "'IM Fell English', Georgia, serif";

/**
 * Wait (at most `timeoutMs`) for the faces a canvas will letter with. Canvas text does
 * not trigger a web font's download by itself and silently falls back, so painters
 * call this first and repaint if a face arrives later.
 */
export async function loadCanvasFonts(timeoutMs = 2500): Promise<boolean> {
  if (typeof document === 'undefined' || !('fonts' in document)) return false;
  const faces = [`700 20px ${HAND}`, `400 20px ${HAND}`, `20px ${TITLE}`, `italic 20px ${NARRATION}`];
  const loaded = Promise.all(faces.map((face) => document.fonts.load(face))).then(() => true, () => false);
  const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs));
  return Promise.race([loaded, timeout]);
}
