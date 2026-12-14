import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ART = resolve(__dirname, '../../public/art');

describe('field artwork', () => {
  it('has a WebP twin for every PNG master (src/tools/art-webp.py writes them)', () => {
    const files = readdirSync(ART);
    const missing = files.filter((f) => f.endsWith('.png') && !files.includes(f.replace(/\.png$/, '.webp')));
    expect(missing).toEqual([]);
  });

  it('loads only WebP artwork that exists', () => {
    const source = readFileSync(resolve(__dirname, 'field-art.ts'), 'utf8');
    const loaded = [...source.matchAll(/artUrl\('([^']+)'\)/g)].map((m) => m[1]!);
    expect(loaded.length).toBeGreaterThan(0);
    expect(loaded.filter((f) => !f.endsWith('.webp') || !existsSync(resolve(ART, f)))).toEqual([]);
  });
});
