// Exercise the production bundle entirely offline. No request reaches Dots or PostHog.
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const browser = await chromium.connectOverCDP(process.env.DOTS_CDP_URL ?? 'http://127.0.0.1:9222');
const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' });
const origin = 'https://dots.noriagentic.com';
const events = [];
const unexpected = [];
const errors = [];
await context.route('**/*', async route => {
  const req = route.request();
  const url = new URL(req.url());
  if (url.origin === origin) {
    return route.fulfill({ path: 'dist/web' + (url.pathname === '/' ? '/index.html' : url.pathname) });
  }
  if (url.origin === 'https://us.i.posthog.com' && url.pathname === '/e/' && req.method() === 'POST') {
    const body = req.postDataBuffer();
    const payload = JSON.parse(body[0] === 31 ? gunzipSync(body).toString() : body.toString());
    events.push(...payload.batch);
  } else {
    unexpected.push(url.pathname);
  }
  return route.fulfill({ json: { status: 1 }, headers: { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' } });
});
const page = await context.newPage();
page.on('pageerror', error => errors.push(error.message));
try {
  await page.addInitScript(() => {
    localStorage.setItem('dots.fx', JSON.stringify({ music: false }));
    Object.defineProperty(navigator, 'webdriver', { value: false });
    if (location.search.includes('disabled')) window.__DOTS_NO_ANALYTICS__ = true;
    if (location.search.includes('dnt')) Object.defineProperty(navigator, 'doNotTrack', { value: '1' });
  });
  for (const query of ['disabled', 'dnt', 'trailer']) {
    await page.goto(origin + '/?' + query, { waitUntil: 'networkidle' });
    await page.locator('[data-entry="guide"]').click();
  }
  await page.goto(origin + '/?source=private#private', { waitUntil: 'networkidle' });
  const guide = page.locator('[data-entry="guide"]');
  await guide.evaluate(el => {
    el.setAttribute('data-ph-capture-attribute-test', 'private');
    el.textContent = 'private';
  });
  await guide.click();
  await guide.click();
  for (const link of await page.locator('.menu-links a').all()) {
    await link.evaluate(el => el.addEventListener('click', e => e.preventDefault()));
    await link.click();
  }
  await page.locator('[data-entry="online"]').click();
  await page.locator('input[name="room"]').fill('SECR');
  await page.locator('input[name="room"]').blur();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Quick Start' }).click();
  await page.locator('#hud').waitFor();
  await page.waitForTimeout(3500);
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
  const names = events.map(e => e.event);
  assert.equal(names.filter(n => n === '$pageview').length, 1);
  assert.equal(names.filter(n => n === 'menu_opened').length, 1);
  assert.equal(names.filter(n => n === 'how_to_play_opened').length, 1);
  assert.equal(names.filter(n => n === '$autocapture').length, 4);
  const starts = events.filter(e => e.event === 'match_started');
  assert.equal(starts.length, 1);
  const { quick_start, mode, difficulty, online, map_type, fog, villages } = starts[0].properties;
  assert.deepEqual([quick_start, mode, difficulty, online, map_type, fog, villages],
    [true, 'domination', 'medium', false, 'random', 'hidden', 4]);
  assert.ok(!('seed' in starts[0].properties));
  assert.deepEqual(events.filter(e => e.event === 'cta_clicked').map(e => e.properties.cta), ['github', 'nori_agentic', 'jiro']);
  assert.ok(!/private|SECR|\$elements|\$referrer|\$set/.test(JSON.stringify(events)));
  for (const { properties } of events) {
    assert.equal(properties.$ip, '0.0.0.0');
    assert.equal(properties.$geoip_disable, true);
    assert.equal(properties.$process_person_profile, false);
    assert.equal(properties.$current_url, origin + '/');
  }
  let blocked = false;
  await page.route('**/assets/module.no-external*.js', route => {
    blocked = true;
    return route.abort();
  });
  await page.goto(origin, { waitUntil: 'networkidle' });
  await guide.click();
  assert.ok(blocked);
  assert.equal(await guide.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(errors, []);
  console.log('Verified anonymous page, menu, guide and Quick Start captures with opt-outs and private inputs.');
} finally {
  await context.close();
  await browser.close();
}
