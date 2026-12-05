/*
 * Analytics, against whichever bundle dist/ was assembled with.
 *
 * Built without IVAN_POSTHOG_KEY -- a developer's machine -- the page must ask
 * for nothing outside its own origin. Built with one -- CI, which tests the
 * artifact it publishes -- the same page must report itself, and e2e/page.ts
 * answers those requests so none of it reaches PostHog. One of the two always
 * skips; ivanPage.modules says which.
 */

import { Events, expect, test } from './page.ts';

/* posthog-js drops everything from a browser that looks like a bot, and a
   headless Chromium under Playwright looks like one three ways -- right for
   production, wrong for the one test that has to see an event. */

test.use({
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) '
             + 'Chrome/140.0.0.0 Safari/537.36'
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
    Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => undefined });
  });
});

async function Boot(Page: import('@playwright/test').Page): Promise<boolean> {
  await Page.goto('/play/?seed=4242');
  await expect(Page.locator('#veil')).toBeHidden();

  return Page.evaluate(() => globalThis.ivanPage.modules.includes('analytics'));
}

test('a build with no key asks for nothing outside its own origin', async ({ page, outside }) => {
  test.skip(await Boot(page), 'this dist/ was built with IVAN_POSTHOG_KEY');

  await page.locator('#canvas').press('Enter');
  await page.evaluate(() => globalThis.ivanHarness.report('a report by hand'));

  /* Long enough for posthog-js's 3s batch timer, were it there to have one. */

  await page.waitForTimeout(4000);

  expect(outside.map((Each) => Each.url)).toEqual([]);
  expect(await page.evaluate(() => document.cookie)).toBe('');
});

test('a build with a key reports the page, a game and a crash, and keeps no identity', async ({ page, outside }) => {
  test.skip(!await Boot(page), 'this dist/ was built without IVAN_POSTHOG_KEY');

  const Build = await page.evaluate(() => globalThis.ivanPage.build);

  /* Four Enters take the default character from the menu to the world map
     (tools/play/play.py's START_KEYS); any more land on a map that ignores
     them. Pressed until the event shows rather than counted, because each one
     is only consumed when the game next asks for a key. */

  await expect.poll(async () => {
    await page.locator('#canvas').press('Enter');
    return Events(outside).map((Each) => Each.event);
  }, { intervals: [1000] }).toContain('game started');

  await page.evaluate(() => globalThis.ivanHarness.report('a report by hand'));

  await expect.poll(() => Events(outside).map((Each) => Each.event))
    .toEqual(expect.arrayContaining(['$pageview', 'game started', '$exception']));

  const Sent = Events(outside);

  for(const Each of Sent)
    expect(Each.properties['build'], Each.event).toBe(Build);

  expect(Sent.find((Each) => Each.event === 'game started')?.properties['how']).toBe('new');

  const Crash = Sent.find((Each) => Each.event === '$exception');

  expect(Crash?.properties).toMatchObject({ what: 'reported by hand', seed: '4242' });
  expect(Crash?.properties['$exception_list']).toBeTruthy();

  /* Events and nothing else: no flags, no remote config, no recorder script. */

  expect(outside.map((Each) => new URL(Each.url).pathname)
                .filter((Path) => !/^\/(e|i\/v0\/e|batch)\/?$/.test(Path))).toEqual([]);

  /* persistence: 'memory'. Whatever is in localStorage is the page's own. */

  const Kept = await page.evaluate(() => ({
    cookie: document.cookie,
    keys: Object.keys(localStorage)
  }));

  expect(Kept.cookie).toBe('');
  expect(Kept.keys.filter((Key) => /^ph_|posthog/i.test(Key))).toEqual([]);
});
