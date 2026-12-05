/* The game's own fatal error, in a real browser, in its own file because the
   module is dead afterwards. web/README.md, "What counts as a crash". */

import type { Page } from '@playwright/test';
import { Events, expect, test } from './page.ts';

/* posthog-js drops events from anything that looks automated (analytics.spec.ts). */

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

const Collector = 'https://collector.test/c';

/* onExit is looked up on Module when the runtime exits, not at startup, so a
   wrapper added after boot still hears it. */

async function Boot(Page_: Page): Promise<void> {
  await Page_.goto('/play/?seed=4242&crashlog=' + encodeURIComponent(Collector));
  await expect(Page_.locator('#veil')).toBeHidden();

  await Page_.evaluate(() => {
    const Seen: number[] = [];
    const Prior = globalThis.Module.onExit;

    (globalThis as unknown as { ivanExits: number[] }).ivanExits = Seen;

    globalThis.Module.onExit = (Status) => {
      Seen.push(Status);
      Prior?.(Status);
    };
  });
}

function Exits(Page_: Page): Promise<number[]> {
  return Page_.evaluate(() => (globalThis as unknown as { ivanExits: number[] }).ivanExits);
}

test('a fatal ABORT is a crash report and a PostHog exception', async ({ page, outside }) => {
  await Boot(page);

  /* The dungeon script is read when a game starts, through an inputfile that
     aborts when the file is missing: ABORT("File %s not found!"), save.cpp:138. */

  await page.evaluate(() => globalThis.Module.FS?.unlink('/Script/dungeon.dat'));

  await expect.poll(async () => {
    await page.locator('#canvas').press('Enter');
    return Exits(page);
  }, { intervals: [500] }).toEqual([4]);

  const Stored = await page.evaluate(() => globalThis.ivanHarness.reports());

  expect(Stored.length).toBe(1);
  expect(Stored[0]?.what).toBe('exited with status 4');
  expect(Stored[0]?.detail).toContain('File ./Script/dungeon.dat not found!');
  expect(Stored[0]?.detail).toContain('game::InitScript');
  expect(Stored[0]?.build).toBe(await page.evaluate(() => globalThis.ivanPage.build));
  expect(Stored[0]?.build).not.toBe('unknown');
  expect(Stored[0]?.seed).toBe('4242');
  expect(Stored[0]?.keys).toBeGreaterThan(0);

  const Posted = () => outside.filter((Each) => Each.url === Collector)
    .map((Each) => JSON.parse(Each.body?.toString('utf8') ?? '{}') as Record<string, unknown>);

  await expect.poll(() => Posted().length).toBe(1);
  expect(Posted()[0]).toMatchObject({ what: 'exited with status 4', seed: '4242',
                                      build: Stored[0]?.build });
  expect(String(Posted()[0]?.['detail'])).toContain('dungeon.dat not found');

  await expect(page.locator('#fault')).toBeVisible();

  /* The same crash in PostHog, when this dist/ was built with a key; without
     one nothing but the collector was asked for anything. */

  if(!await page.evaluate(() => globalThis.ivanPage.modules.includes('analytics'))) {
    await page.waitForTimeout(4000);
    expect(outside.map((Each) => Each.url)).toEqual([Collector]);
    return;
  }

  const Crashes = () => Events(outside).filter((Each) => Each.event === '$exception');

  await expect.poll(() => Crashes().length).toBe(1);

  const Crash = Crashes()[0]?.properties ?? {};

  expect(Crash['what']).toBe('exited with status 4');
  expect(Crash['build']).toBe(Stored[0]?.build);
  expect(Crash['seed']).toBe('4242');

  /* Where it died rather than what it said: the message can name the character
     and stays in the report, and the stack reaches ABORT's caller. */

  expect(String(Crash['stack'])).toContain('globalerrorhandler::Abort');
  expect(String(Crash['stack'])).toContain('game::InitScript');
  expect(JSON.stringify(Crash['$exception_list'])).toContain('exited with status 4');
  expect(JSON.stringify(Crash)).not.toContain('dungeon.dat');
});

test('quitting from the menu is not a crash', async ({ page, outside }) => {
  await Boot(page);

  /* Up from the first entry wraps to the last, which is Quit: main() returns 0. */

  await page.locator('#canvas').press('ArrowUp');
  await page.locator('#canvas').press('Enter');

  await expect.poll(() => Exits(page)).toEqual([0]);

  /* Long enough for posthog-js's 3s batch timer to have sent one. */

  await page.waitForTimeout(4000);

  expect(await page.evaluate(() => globalThis.ivanHarness.reports())).toEqual([]);
  expect(outside.filter((Each) => Each.url === Collector)).toEqual([]);
  expect(Events(outside).filter((Each) => Each.event === '$exception')).toEqual([]);
  await expect(page.locator('#fault')).toBeHidden();
});
