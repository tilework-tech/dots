/**
 * The table top, painted procedurally on a canvas: walnut planks running left to right,
 * each with its own tone, long wavering grain, the odd knot and a dark seam between
 * planks. No downloaded texture, so nothing to licence and nothing to fetch.
 */
import { seeded } from './rand';

const PLANK_TONES = ['#4a2e1b', '#55351f', '#432918', '#4f3220', '#3f2716'];

/** `encode`: the canvas will be encoded to an image, so keep it in CPU memory (no GPU readback). */
export function paintWood(width: number, height: number, planks = 5, encode = false): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: encode })!;
  const rand = seeded(7);
  const plankH = height / planks;
  for (let p = 0; p < planks; p++) {
    const y0 = p * plankH;
    ctx.fillStyle = PLANK_TONES[p % PLANK_TONES.length]!;
    ctx.fillRect(0, y0, width, plankH);
    // Long grain: many thin wavering lines, darker and lighter than the plank.
    const lines = Math.round(plankH / 2.2);
    const phase = rand() * 100;
    for (let i = 0; i < lines; i++) {
      const y = y0 + (i + rand()) * (plankH / lines);
      const dark = rand() < 0.62;
      ctx.strokeStyle = dark ? `rgba(20,10,4,${0.12 + rand() * 0.22})` : `rgba(150,96,58,${0.06 + rand() * 0.12})`;
      ctx.lineWidth = 0.6 + rand() * (dark ? 1.8 : 1.2);
      ctx.beginPath();
      const amp = 1.5 + rand() * 4;
      const freq = 0.002 + rand() * 0.004;
      for (let x = 0; x <= width; x += 16) {
        const wobble = Math.sin(x * freq + phase + i * 0.21) * amp + Math.sin(x * freq * 3.7 + i) * amp * 0.25;
        if (x === 0) ctx.moveTo(x, y + wobble);
        else ctx.lineTo(x, y + wobble);
      }
      ctx.stroke();
    }
    // A knot or two, with the grain rings drawn round them.
    const knots = rand() < 0.7 ? 1 + Math.floor(rand() * 2) : 0;
    for (let k = 0; k < knots; k++) {
      const kx = rand() * width;
      const ky = y0 + plankH * (0.3 + rand() * 0.4);
      for (let r = 2; r < 22; r += 2.5) {
        ctx.strokeStyle = `rgba(22,11,5,${0.35 - r / 80})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(kx, ky, r * 2.6, r * 0.9, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(25,12,6,.7)';
      ctx.beginPath();
      ctx.ellipse(kx, ky, 4, 2, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // The seam: a dark gap and a lit lip on the plank below.
    ctx.fillStyle = 'rgba(10,5,2,.85)';
    ctx.fillRect(0, y0, width, 2);
    ctx.fillStyle = 'rgba(160,110,70,.18)';
    ctx.fillRect(0, y0 + 2, width, 1);
    // Plank ends, staggered.
    const end = rand() * width;
    ctx.fillStyle = 'rgba(10,5,2,.7)';
    ctx.fillRect(end, y0, 2, plankH);
  }
  // Old varnish: a warm sheen and worn, lighter patches.
  for (let i = 0; i < 14; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const r = 60 + rand() * 220;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(170,110,60,${0.05 + rand() * 0.06})`);
    g.addColorStop(1, 'rgba(170,110,60,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  return canvas;
}
