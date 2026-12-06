/* Analytics against whichever bundle dist/ holds: keyed or not, one test always
   skips. web/README.md, "The browser suite and a keyed build". */

import { Events, expect, test } from './page.ts';
import { Boot as BootGame, Press, Start } from './live.ts';

/* posthog-js drops events from anything that looks automated, which headless
   Chromium under Playwright does three ways. */

test.use({
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) '
             + 'Chrome/140.0.0.0 Safari/537.36',
  launchOptions: {
    ...(process.env.IVAN_CHROMIUM ? { executablePath: process.env.IVAN_CHROMIUM } : {}),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  }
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

  /* Pressed until the event shows rather than counted: a key is only consumed
     when the game next asks for one, and extras land on a map that ignores them. */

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

for(const Mode of ['webgl', 'sdl', 'refused'] as const) {
  test(`a keyed ${Mode} map session reports a single timing summary`, async ({ page, outside }) => {
    if(Mode === 'refused') {
      await page.addInitScript(() => {
        const Get = HTMLCanvasElement.prototype.getContext;
        Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
          value(this: HTMLCanvasElement, Type: string, Options?: unknown) {
            return this.id === 'map-canvas' && Type === 'webgl2' ? null : Reflect.apply(Get, this, [Type, Options]);
          }
        });
      });
    }
    await BootGame(page, '?seed=999&sfx=off&music=off' + (Mode === 'sdl' ? '&webgl=off' : ''));
    test.skip(!await page.evaluate(() => globalThis.ivanPage.modules.includes('analytics')),
              'this dist/ was built without IVAN_POSTHOG_KEY');
    const Reports = () => Events(outside).filter((Each) => Each.event === 'map renderer');
    const Hide = () => page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      Reflect.deleteProperty(document, 'visibilityState');
    });
    await Hide();
    await Press(page, [...Start, 'ArrowRight', 'ArrowLeft']);
    const Rendered = Mode === 'webgl';
    if(Rendered)
      await expect(page.locator('#map-canvas')).toBeVisible();
    else if(Mode === 'refused')
      await expect(page.locator('#webgl-status')).toContainText('WebGL2 unavailable');
    const Expected = await page.evaluate(Mode => {
      const GL = Module.ctx;
      const SDLDriver = GL?.getParameter(GL.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? GL.RENDERER);
      const gpu = Mode === 'webgl' ? ivanMapView.stats().driver : Mode === 'sdl' ? SDLDriver : null;
      return { build: ivanPage.build, gpu };
    }, Mode);
    expect(Expected.gpu).toEqual(Mode === 'refused' ? null : expect.any(String));
    expect(Reports()).toHaveLength(0);

    if(Rendered) {
      await Hide();
      await expect.poll(Reports).toHaveLength(1);
    }
    await page.evaluate(() => {
      const GL = Module.ctx;
      // The runtime may already have lost the SDL context at pagehide.
      delete Module.ctx;
      try {
        window.dispatchEvent(new PageTransitionEvent('pagehide'));
      } finally {
        if(GL)
          Module.ctx = GL;
      }
    });
    await expect.poll(Reports).toHaveLength(1);

    const Props = Reports()[0]!.properties;
    expect(Props).toMatchObject({
      ...Expected, renderer: Rendered ? 'webgl' : Mode === 'sdl' ? 'sdl' : 'canvas2d', fallback: !Rendered,
      fallback_reason: Rendered ? null : Mode === 'sdl' ? 'opt_out' : 'creation_failure',
      renders: expect.any(Number), presents: expect.any(Number), webgl_presents: expect.any(Number),
      interval_samples: expect.any(Number)
    });
    expect(Number(Props['renders'])).toBeGreaterThan(0);
    expect(Number(Props['presents'])).toBeGreaterThan(0);
    expect(Number(Props['interval_samples'])).toBeGreaterThan(0);
    if(Rendered)
      expect(Number(Props['webgl_presents'])).toBeGreaterThan(0);
    else
      expect(Props['webgl_presents']).toBe(0);
    for(const Phase of ['upload', 'submit', 'interval']) {
      const Median = Props[`${Phase}_median_ms`];
      const P95 = Props[`${Phase}_p95_ms`];
      expect(Median).toEqual(expect.any(Number));
      expect(P95).toEqual(expect.any(Number));
      expect(Number(Median)).toBeGreaterThanOrEqual(0);
      expect(Number(P95)).toBeGreaterThanOrEqual(Number(Median));
    }
    expect(outside.map((Each) => new URL(Each.url).pathname)
                  .filter((Path) => !/^\/(e|i\/v0\/e|batch)\/?$/.test(Path))).toEqual([]);
  });
}
