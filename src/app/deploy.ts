/**
 * Build-time deployment knobs, kept as pure functions so the browser boundary
 * (`main.ts`, the moodboard) passes in `import.meta.env` values and tests do not.
 *
 * - `VITE_BASE` sets Vite's `base` (see vite.config.ts); public-directory files
 *   (`public/art`, `public/moodboard`) must then be addressed through
 *   `import.meta.env.BASE_URL`, because Vite does not rewrite string paths in code.
 * - `VITE_ONLINE=false` marks a static build with no rooms server behind it (e.g.
 *   GitHub Pages), so the online entry is replaced by a notice.
 */

/** The URL of a public-directory file under the build's base path (which ends in `/`). */
export function assetUrl(base: string, path: string): string {
  return base + path.replace(/^\/+/, '');
}

/** Whether this build has a `/game` rooms server; only `VITE_ONLINE=false` turns it off. */
export function onlinePlayAvailable(flag: string | undefined): boolean {
  return flag !== 'false';
}
