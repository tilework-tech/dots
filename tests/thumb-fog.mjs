/** Real touch/Canvas regression: the loupe must preserve the field's fog mask. */
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const browser = await chromium.connectOverCDP(process.env.DOTS_CDP_URL ?? 'http://127.0.0.1:9222');
const context = browser.contexts()[0];
const page = await context.newPage();
await page.addInitScript(() => { window.__DOTS_NO_ANALYTICS__ = true; });
const cdp = await context.newCDPSession(page);
try {
  await page.bringToFront();
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'landscapePrimary', angle: 90 } });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await cdp.send('Page.navigate', { url: `${process.env.DOTS_TEST_URL ?? 'http://127.0.0.1:5173/'}?solo=3&difficulty=easy` });
  await page.waitForFunction(() => window.__dotsMatch);
  const start = await page.evaluate(() => window.__dotsMatch.toClient(window.__dotsMatch.sim.dots.find(d => d.owner === 'A').pos));
  const touch = async (type, x, y) => { await page.bringToFront(); await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] }); };
  await touch('touchStart', start.x, start.y);
  await page.waitForTimeout(500);
  await touch('touchMove', 600, 235);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const pixels = await page.evaluate(async () => {
    const { activePoint, loupePlacement } = await import('/src/input/thumb.ts');
    const fog = document.querySelector('#fog-layer canvas');
    const rect = fog.getBoundingClientRect();
    // This sample is six CSS pixels from the aim, away from the route/crosshair.
    const expected = [...fog.getContext('2d').getImageData(Math.floor((606 - rect.x) / rect.width * fog.width), Math.floor((201 - rect.y) / rect.height * fog.height), 1, 1).data];
    const at = loupePlacement(activePoint({ x: 600, y: 235 }, { width: 844, height: 390 }, 'touch'), { x: 600, y: 235 }, { width: 844, height: 390 });
    const c = { x: at.x * devicePixelRatio, y: at.y * devicePixelRatio };
    const actual = [...document.querySelector('#game-overlay').getContext('2d').getImageData(Math.round(c.x + 12 * devicePixelRatio), Math.round(c.y + 12 * devicePixelRatio), 1, 1).data];
    return { expected, actual, viewport: [innerWidth, innerHeight, devicePixelRatio] };
  });
  console.log(JSON.stringify(pixels));
  assert.equal(pixels.expected[3], 255, 'sample lies in fully hidden ground');
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(pixels.actual[i] - pixels.expected[i]) <= 3, 'loupe preserves the hidden-ground fog color');
  fs.mkdirSync('probes/proof-thumb', { recursive: true });
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync('probes/proof-thumb/phone-fog-loupe.png', Buffer.from(shot.data, 'base64'));
  await touch('touchEnd');
} finally { await page.close(); await browser.close(); }
