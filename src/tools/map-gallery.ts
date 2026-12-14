/** Export a shipped map rotation through the same ground-plan renderer as play. */
import { writeFileSync } from 'node:fs';
import { authoredMap, listAuthoredMaps } from '../core/authored-maps';
import { capturePointsOf, obstaclesOf } from '../core/map';
import { renderFrame } from '../render/renderer';
import type { Canvas2D } from '../render/renderer';
import { fitCamera } from '../render/camera';

const output = process.argv[2] ?? '/tmp/dots-maps.svg';
const modeId = process.argv[3] ?? 'linear-cp';
const entries = listAuthoredMaps(modeId);
if (!entries.length) throw new Error(`No authored maps for '${modeId}'`);
const escape = (s: string) => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const svg = ['<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="2160" viewBox="0 0 1000 2160">',
  '<rect width="1000" height="2160" fill="#ece9df"/>'];
for (const [i, entry] of entries.entries()) {
  const map = authoredMap(modeId,0,entry.id)!;
  svg.push(`<g transform="translate(20,${i*720})"><text x="20" y="35" font-family="monospace" font-size="24">${escape(entry.name)}</text><g transform="translate(0,50)">`);
  let path = '', dash: number[] = [];
  const ctx: Canvas2D = {
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '',
    fillRect(x,y,w,h) { svg.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${this.fillStyle}"/>`); },
    beginPath() { path = ''; },
    moveTo(x,y) { path += `M ${x} ${y} `; },
    lineTo(x,y) { path += `L ${x} ${y} `; },
    arc(x,y,r) { path += `M ${x-r} ${y} a ${r} ${r} 0 1 1 ${2*r} 0 a ${r} ${r} 0 1 1 ${-2*r} 0 `; },
    fill() { svg.push(`<path d="${path}" fill="${this.fillStyle}"/>`); },
    stroke() { svg.push(`<path d="${path}" fill="none" stroke="${this.strokeStyle}" stroke-width="${this.lineWidth}" stroke-dasharray="${dash.join(' ')}"/>`); },
    setLineDash(d) { dash = d; },
    fillText(text,x,y) { svg.push(`<text x="${x}" y="${y}" text-anchor="middle" style="font:${this.font}" fill="${this.fillStyle}">${escape(text)}</text>`); },
  };
  const viewport = {width:960,height:640};
  renderFrame(ctx,{dots:[],capturePoints:capturePointsOf(map),obstacles:obstaclesOf(map),scenery:map.presentation!.scenery},fitCamera(map.bounds,viewport,20),viewport);
  svg.push('</g></g>');
}
svg.push('</svg>');
writeFileSync(output,svg.join('\n'));
console.log(`Wrote ${output}`);
