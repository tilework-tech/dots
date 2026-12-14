/** Exercise the war table links in the running app. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.connectOverCDP(process.env.DOTS_CDP_URL ?? 'http://127.0.0.1:9222');
const page = await browser.contexts()[0].newPage();
try {
  await page.addInitScript(() => { window.__DOTS_NO_ANALYTICS__ = true; });
  await page.setViewportSize({ width: 780, height: 360 });
  await page.goto(process.env.DOTS_TEST_URL ?? 'http://127.0.0.1:5173/');
  const menu = page.getByRole('navigation', { name: 'Main menu' });
  await menu.waitFor();
  const links = menu.getByRole('link');
  assert.equal(await links.count(), 3);
  const destinations = [
    ['Source on GitHub', /^https:\/\/github\.com\/tilework-tech\/dots$/],
    ['Nori Agentic', /^https:\/\/noriagentic\.com\/?$/],
    ['Jiro', /^https:\/\/jiro\.bot\/?$/],
  ];
  const settings = menu.getByRole('button', { name: 'Settings' });
  const bounds = await settings.boundingBox();
  let left = 0;
  for (const link of await links.all()) {
    const box = await link.boundingBox();
    assert(box.x >= left && box.x + box.width <= 390);
    assert(box.y >= bounds.y + bounds.height && box.y + box.height <= 360);
    left = box.x + box.width;
  }
  await settings.focus();
  for (const [i, [name, destination]] of destinations.entries()) {
    const link = links.nth(i);
    await page.keyboard.press('Tab');
    assert(await link.evaluate(a => document.activeElement === a));
    assert.equal(await link.getAttribute('aria-label'), name);
    assert.match(await link.getAttribute('href'), destination);
    assert.equal(await link.getAttribute('target'), '_blank');
    assert(await link.evaluate(a => a.relList.contains('noopener')));
    assert.equal(await link.innerText(), '');
    await link.locator('img').evaluate(img => img.decode());
  }

  for (const name of ['Settings', 'How to play', 'Multiplayer', 'Play vs AI']) {
    await menu.getByRole('button', { name }).click();
    assert.equal(await links.count(), 0);
    await page.keyboard.press('Escape');
    assert.equal(await links.count(), 3);
  }
  await menu.getByRole('button', { name: 'Play vs AI' }).click();
  await menu.getByRole('button', { name: 'Start match' }).click();
  await page.locator('#hud').waitFor();
  for (const [name] of destinations) assert(await page.getByRole('link', { name, exact: true }).isHidden());
} finally {
  await page.close();
  await browser.close();
}
