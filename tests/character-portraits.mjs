/** Real campaign UI smoke check using the session's already-running headed browser. */
import { chromium, devices } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';

const base = process.env.DOTS_TEST_URL ?? 'http://127.0.0.1:5173/';
const output = '.local/pr-proof';
await mkdir(output, { recursive: true });
const manifest = JSON.parse(await readFile('public/art/portraits/manifest.json', 'utf8'));
const browser = await chromium.connectOverCDP(process.env.DOTS_CDP_URL ?? 'http://127.0.0.1:9222');
const results = [];

try {
  for (const [name, options] of Object.entries({
    desktop: { viewport: { width: 1440, height: 900 } },
    'phone-portrait': devices['iPhone 13'],
    'phone-landscape': devices['iPhone 13 landscape'],
  })) {
    const context = await browser.newContext(options);
    try {
      const page = await context.newPage();
      await page.addInitScript(() => { window.__DOTS_NO_ANALYTICS__ = true; });
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(`${base}?campaign`);
      await page.locator('.briefing-cast').waitFor();
      const waitForPortraits = () => page.waitForFunction(() =>
        document.querySelectorAll('.briefing-cast img').length > 0 &&
        [...document.querySelectorAll('.briefing-cast img')].every((img) => img.complete && img.naturalWidth && !img.hidden));
      await waitForPortraits();
      assert.equal(await page.locator('#rotate-overlay').isVisible(), false);
      assert.deepEqual(await page.locator('.briefing-cast-name').allTextContents(),
        ['maren', 'brand', 'tam'].map((id) => manifest[id].name));
      await page.getByRole('button', { name: /Kingsgate,/ }).click();
      await waitForPortraits();
      assert.equal(await page.locator('.briefing-cast').count(), 1);
      assert.deepEqual(await page.locator('.briefing-cast-name').allTextContents(),
        ['brand', 'ruhn'].map((id) => manifest[id].name));
      assert.equal(await page.locator('.briefing-cast-side').textContent(), 'Enemy');
      const urls = await page.locator('.briefing-cast img').evaluateAll((imgs) => imgs.map((img) => img.currentSrc));
      for (const url of urls) assert.ok(url.startsWith(`${base}art/portraits/`));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.ok(await page.locator('.campaign-screen').evaluate((panel) => panel.scrollWidth <= panel.clientWidth));
      await page.locator('.briefing-cast').scrollIntoViewIfNeeded();
      await page.locator('.briefing-cast').screenshot({ path: `${output}/cast-${name}.png` });
      await page.screenshot({ path: `${output}/after-${name}-kingsgate.png`, fullPage: true });

      await page.route('**/art/portraits/**', (route) => route.abort());
      await page.getByRole('button', { name: /The Hunt,/ }).click();
      await page.waitForFunction(() => [...document.querySelectorAll('.briefing-cast img')].every((img) => img.hidden));
      assert.deepEqual(await page.locator('.briefing-cast-name').allTextContents(),
        ['maren', 'brand', 'tam'].map((id) => manifest[id].name));
      for (const caption of await page.locator('.briefing-cast-name').all()) assert.equal(await caption.isVisible(), true);
      assert.equal(await page.locator('.briefing-cast img:visible').count(), 0);
      await page.locator('.briefing-cast').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${output}/fallback-${name}.png`, fullPage: true });
      await page.locator('.campaign-start').scrollIntoViewIfNeeded();
      await page.locator('.campaign-start').click();
      await page.waitForFunction(() => document.querySelector('.campaign-screen') === null);
      if (name === 'phone-portrait') assert.equal(await page.locator('#rotate-overlay').isVisible(), true);
      await page.unroute('**/art/portraits/**');
      assert.deepEqual(errors, []);
      results.push({ name, urls, missingImageNamesVisible: true, missionStarted: true, pageErrors: errors });
      console.log(`PASS ${name}: selection, loading, fallback, orientation, scrolling and launch`);

      if (name === 'desktop') {
        for (const [id, person] of Object.entries(manifest)) {
          for (const [key, size] of [['src', 256], ['src2x', 512]]) {
            const bytes = (await stat(`public/${person[key]}`)).size;
            assert.ok(bytes < 60_000, `${id} exceeds the file budget`);
            const dimensions = await page.evaluate(async (url) => {
              const img = new Image(); img.src = url; await img.decode();
              return [img.naturalWidth, img.naturalHeight];
            }, `${base}${person[key]}`);
            assert.deepEqual(dimensions, [size, size]);
            results.push({ id, size, bytes });
          }
        }
        console.log('PASS assets: all manifest images decode at 256/512px and stay below 60 KB');
      }
    } finally {
      await context.close();
    }
  }
  await writeFile(`${output}/character-portraits.json`, JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}
