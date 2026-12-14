import type { MapData } from '../map';
import type { Vec2 } from '../vec2';

export const MAP_SIZES = ['normal', 'large', 'huge'] as const;
export type MapSize = typeof MAP_SIZES[number];

export function parseMapSize(value: unknown): MapSize {
  return value === 'large' || value === 'huge' ? value : 'normal';
}

export function sideScale(size: MapSize): number {
  return size === 'huge' ? 2 : size === 'large' ? Math.SQRT2 : 1;
}

/**
 * Expand a freshly generated layout before validation. Replace vectors because roads,
 * points and spawn zones can share them. Orientations and progress ticks are unchanged.
 */
export function expandLayout(map: MapData, size: MapSize): MapData {
  if (size === 'normal') return map;
  const scale = sideScale(size);
  const point = (p: Vec2): Vec2 => ({ x: p.x * scale, y: p.y * scale });
  map.bounds = { width: map.bounds.width * scale, height: map.bounds.height * scale };
  for (const e of map.entities) {
    e.pos = point(e.pos);
    if (e.kind === 'flag') e.home = point(e.home);
    // Cart and gate clearances stay in world units along the longer road.
    if (e.kind === 'payload') { e.path = e.path.map(point); continue; }
    if (e.kind === 'obstacle') {
      const f = e.footprint;
      if (f.kind === 'circle') f.radius *= scale;
      else { f.halfWidth *= scale; f.halfHeight *= scale; }
    } else if (e.kind === 'region' && e.shape === 'rect') {
      e.width *= scale;
      e.height *= scale;
    } else if ('radius' in e) e.radius *= scale;
  }
  if (map.presentation) {
    map.presentation.id += '-' + size;
    for (const item of map.presentation.scenery) {
      if ('points' in item) item.points = item.points.map(point);
      else item.pos = point(item.pos);
      if ('width' in item) item.width *= scale;
      if ('height' in item) item.height *= scale;
    }
  }
  return map;
}
