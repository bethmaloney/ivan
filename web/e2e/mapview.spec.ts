import type { Page } from '@playwright/test';
import { Boot, Consumed, Drew, Press, RefuseMap, Start, WaitForPoll } from './live.ts';
import { expect, test } from './page.ts';

const Query = '?seed=999&text=/draw.log&trace=/game.jsonl';

test.use({
  launchOptions: {
    ...(process.env.IVAN_CHROMIUM ? { executablePath: process.env.IVAN_CHROMIUM } : {}),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  }
});

async function Stats(page: Page) {
  return page.evaluate(() => globalThis.ivanMapView.stats());
}

async function Player(page: Page): Promise<[number, number] | undefined> {
  return page.evaluate(() => {
    const Text = new TextDecoder().decode(globalThis.Module.FS?.readFile('/game.jsonl'));
    return (JSON.parse(Text.trim().split('\n').at(-1) ?? '{}') as { pos?: [number, number] }).pos;
  });
}

async function EnterDungeon(page: Page) {
  await Press(page, Start);
  await expect.poll(() => Player(page)).toEqual([7, 13]);
}

async function Visible(page: Page) {
  await expect.poll(() => Stats(page)).toMatchObject({ status: 'active', visible: true, failure: null });
  await expect(page.locator('#webgl-status')).toHaveText('WebGL map active');
  await expect(page.locator('#map-canvas')).toBeVisible();
}

async function WaitingForMap(page: Page) {
  await expect(page.locator('#webgl-status')).toHaveText('WebGL on · waiting for a map');
  await expect.poll(() => Stats(page)).toMatchObject({
    enabled: true, status: 'idle', reason: expect.stringContaining('Waiting for the first map frame'),
    visible: false, failure: null, driver: null, renders: 0, presents: 0
  });
  await expect(page.locator('#map-canvas')).toHaveCount(0);
  await expect(page.locator('#canvas')).toBeVisible();
}

test('a fresh visit shows the WebGL map and opting out persists across reload', async ({ page }) => {
  const Downloaded: string[] = [];
  page.on('request', Request => {
    if(Request.url().endsWith('/ivan-map-view.mjs'))
      Downloaded.push(Request.url());
  });
  await Boot(page, Query + '&wipesaves');
  const Toggle = page.getByRole('button', { name: 'WebGL' });
  await expect(Toggle).toHaveAttribute('aria-pressed', 'true');
  await WaitingForMap(page);
  await EnterDungeon(page);
  await Visible(page);
  expect(await page.evaluate(() => localStorage.getItem('ivan.webglMap'))).toBeNull();
  expect(Downloaded).toHaveLength(1);

  await Toggle.click();
  await expect(page.locator('#webgl-status')).toHaveText('WebGL off · software frame');
  await expect(page.locator('#map-canvas')).toHaveCount(0);
  await expect(page.locator('#frame-spare')).toBeHidden();
  await page.reload();
  await expect(page.locator('#veil')).toBeHidden();
  await expect(Toggle).toHaveAttribute('aria-pressed', 'false');
  await EnterDungeon(page);
  expect(await Stats(page)).toMatchObject({ enabled: false, status: 'off', visible: false, renders: 0, presents: 0 });
  await expect(page.locator('#map-canvas')).toHaveCount(0);
  await expect(page.locator('#frame-spare')).toBeHidden();
  expect(Downloaded).toHaveLength(1);
  await Toggle.click();
  await Visible(page);
});

test('query overrides do not replace a saved renderer choice', async ({ page }) => {
  await Boot(page, Query + '&webgl=off');
  const Toggle = page.getByRole('button', { name: 'WebGL' });
  await expect(Toggle).toHaveAttribute('aria-pressed', 'false');
  await page.evaluate(() => localStorage.setItem('ivan.webglMap', 'on'));
  await page.reload();
  await expect(Toggle).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => localStorage.getItem('ivan.webglMap'))).toBe('on');

  await page.evaluate(() => localStorage.setItem('ivan.webglMap', 'off'));
  await Boot(page, Query + '&webgl=on');
  await WaitingForMap(page);
  expect(await page.evaluate(() => localStorage.getItem('ivan.webglMap'))).toBe('off');
});

test('SDL profiling does not create an opted-out map context', async ({ page }) => {
  await page.addInitScript(() => {
    const Get = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value(this: HTMLCanvasElement, Type: string, Options?: unknown) {
        if(this.id === 'map-canvas' && Type === 'webgl2')
          document.documentElement.dataset.mapContext = 'yes';
        return Reflect.apply(Get, this, [Type, Options]);
      }
    });
  });
  await Boot(page, Query + '&webgl=off&mapprofile=on');
  await EnterDungeon(page);
  expect(await Stats(page)).toMatchObject({ status: 'off', visible: false, driver: null });
  await expect.poll(async () => (await Stats(page)).frames.length).toBeGreaterThan(0);
  expect(await page.locator('html').getAttribute('data-map-context')).toBeNull();
});

test('a refused map context leaves the page-owned software frame and input working', async ({ page }) => {
  await RefuseMap(page);
  await Boot(page, Query);
  await EnterDungeon(page);
  await expect.poll(async () => (await Stats(page)).failure).toContain('WebGL2 unavailable');
  await expect(page.locator('#webgl-status')).toHaveText(/Using software frame:.*WebGL2 unavailable/);
  await expect(page.locator('#map-canvas')).toHaveCount(0);
  await expect(page.locator('#canvas')).toBeVisible();
  await Press(page, ['ArrowRight']);
  await expect.poll(() => Player(page)).toEqual([8, 13]);
});

test('a failed map module download explains the software fallback rather than waiting for a map', async ({ page }) => {
  await page.route('**/ivan-map-view.mjs', Route => Route.abort());
  await Boot(page, Query);
  await expect(page.locator('#webgl-status')).toContainText('Using software frame: Could not load the WebGL map module');
  expect(await Stats(page)).toMatchObject({ status: 'failed', visible: false, failure: expect.any(String) });
  await expect(page.locator('#map-canvas')).toHaveCount(0);
  await expect(page.locator('#canvas')).toBeVisible();
});

test('the visible path does not read back, and context loss reveals the software frame without interrupting input', async ({ page }) => {
  await page.addInitScript(() => {
    const Read = WebGL2RenderingContext.prototype.readPixels;
    WebGL2RenderingContext.prototype.readPixels = function(this: WebGL2RenderingContext, ...Args: unknown[]) {
      if((this.canvas as HTMLCanvasElement).id === 'map-canvas')
        document.documentElement.dataset.mapReadback = 'yes';
      Reflect.apply(Read, this, Args);
    };
  });
  await Boot(page, Query);
  await expect(page.getByRole('button', { name: 'WebGL' })).toHaveAttribute('aria-pressed', 'true');
  await WaitingForMap(page);
  await EnterDungeon(page);
  await Visible(page);
  await Press(page, ['ArrowRight']);
  await expect.poll(() => Player(page)).toEqual([8, 13]);
  expect(await page.locator('html').getAttribute('data-map-readback')).toBeNull();
  await page.locator('#map-canvas').evaluate((Node: HTMLCanvasElement) => {
    Node.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext();
  });
  await expect.poll(async () => (await Stats(page)).failure).toContain('context lost');
  await expect(page.locator('#webgl-status')).toHaveText(/Using software frame:.*context lost/);
  await expect(page.locator('#map-canvas')).toHaveCount(0);
  await expect(page.locator('#canvas')).toBeVisible();
  await Press(page, ['ArrowLeft']);
  await expect.poll(() => Player(page)).toEqual([7, 13]);
  await expect(page.locator('#fault')).toBeHidden();
  const Toggle = page.getByRole('button', { name: 'WebGL' });
  await Toggle.click();
  await Toggle.click();
  await Visible(page);
});

test('an invalid map command drops only WebGL', async ({ page }) => {
  await Boot(page, Query + '&webgl=on');
  await EnterDungeon(page);
  await Visible(page);
  await expect(page.locator('#message-log')).toBeVisible();
  await page.evaluate(() => {
    const Stream = globalThis.ivanMapCompare;
    const Draw = Stream.draw;
    Stream.draw = (_Op, ...Args) => Draw('invalid-test-command', ...Args);
  });
  await expect.poll(async () => (await Stats(page)).failure).toContain('invalid-test-command');
  await expect(page.locator('#map-canvas')).toHaveCount(0);
  await expect(page.locator('#canvas')).toBeVisible();
  await Press(page, ['ArrowRight']);
  await expect.poll(() => Player(page)).toEqual([8, 13]);
});

test('a centred software popup stays above the map while WebGL is switched off', async ({ page }, Info) => {
  await page.setViewportSize({ width: 1350, height: 710 });
  await Boot(page, Query + '&webgl=on');
  await EnterDungeon(page);
  await Visible(page);
  await page.evaluate(() => {
    const View = globalThis.ivanMapView!;
    const Present = View.present;
    View.present = (Compatible, Mask, ...Times) => {
      Present(Compatible, Mask, ...Times);
      const Canvas = document.querySelector('#map-canvas');
      if(Canvas && Compatible)
        Reflect.set(Canvas, 'ivanTestMask', Mask.slice());
    };
  });
  await Press(page, ['l']);
  await expect.poll(() => Drew(page, 'F1 - help')).toBe(true);
  await WaitForPoll(page);
  await page.locator('#canvas').press('F1');
  await expect.poll(() => Drew(page, 'Direction keys move cursor')).toBe(true);
  await Visible(page);
  const Box = (await page.locator('#canvas').boundingBox())!;
  const Clip = { x: Box.x + Box.width * 0.27, y: Box.y + Box.height * 0.43,
                 width: Box.width * 0.46, height: Box.height * 0.14 };
  const Before = await page.screenshot({ clip: Clip, path: Info.outputPath('popup-webgl.png') });
  const Layer = await page.evaluate(() => {
    const View = globalThis.ivanMapView!;
    const Canvas = document.querySelector<HTMLCanvasElement>('#map-canvas')!;
    const [X, Y, W, H] = View.stats().crop!;
    const Mask = Reflect.get(Canvas, 'ivanTestMask') as Uint8Array;
    globalThis.ivanMapCompare.draw('fill', 0, 1, 0, 0, X, Y, W, H, 0, 0xf81f, 0, 0, 0, 0, 0, 0, new Uint8Array(), 1);
    View.present(1, Mask, 0, 0);
    const GL = Canvas.getContext('webgl2')!;
    function Pixel(x: number, y: number): number[] {
      const RGBA = new Uint8Array(4);
      GL.readPixels(x, Canvas.height - 1 - y, 1, 1, GL.RGBA, GL.UNSIGNED_BYTE, RGBA);
      return [...RGBA];
    }
    return { map: Pixel(64, 128), popup: Pixel(400, 300) };
  });
  expect(Layer).toEqual({ map: [255, 0, 255, 255], popup: [0, 0, 0, 0] });
  expect((await page.screenshot({ clip: Clip })).equals(Before)).toBe(true);
  await page.getByRole('button', { name: 'WebGL' }).click();
  await expect(page.locator('#map-canvas')).toHaveCount(0);
  const After = await page.screenshot({ clip: Clip, path: Info.outputPath('popup-software.png') });
  expect(Before.equals(After)).toBe(true);
  await Press(page, ['Escape', 'Escape', 'ArrowRight']);
  await expect.poll(() => Player(page)).toEqual([8, 13]);
});

for(const DPR of [1, 2]) {
  test.describe(`DPR ${DPR}`, () => {
    test.use({ deviceScaleFactor: DPR });

    test('the map stays aligned and pointer targeting works after resize and in fullscreen', async ({ page }) => {
      await Boot(page, Query + '&webgl=on');
      await EnterDungeon(page);
      await Visible(page);
      const Sizes = await page.locator('#canvas, #map-canvas').evaluateAll(Canvases =>
        Canvases.map(Node => [(Node as HTMLCanvasElement).width, (Node as HTMLCanvasElement).height]));
      expect(Sizes).toEqual([[800 * DPR, 600 * DPR], [800 * DPR, 600 * DPR]]);

      async function ClickSquare(X: number, Y: number, Position: [number, number]) {
        const Canvas = page.locator('#canvas');
        const Box = (await Canvas.boundingBox())!;
        expect(await page.locator('#map-canvas').boundingBox()).toEqual(Box);
        await expect.poll(() => Canvas.evaluate(Node => document.elementFromPoint(
          Node.getBoundingClientRect().left + 20, Node.getBoundingClientRect().top + 20)?.id)).toBe('canvas');
        const Pixel = [Box.x + X * Box.width / 800, Box.y + Y * Box.height / 600] as const;
        const Before = (await Consumed(page)).length;
        await page.mouse.move(...Pixel);
        await expect.poll(async () => (await Consumed(page)).slice(Before)).toContain(544);
        await WaitForPoll(page);
        await page.mouse.click(...Pixel);
        await expect.poll(() => Player(page)).toEqual(Position);
      }

      await page.setViewportSize({ width: 1019, height: 747 });
      await ClickSquare(152, 296, [8, 13]);
      await page.getByRole('button', { name: 'Fullscreen' }).click();
      await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('frame');
      await ClickSquare(136, 296, [7, 13]);
      await page.evaluate(() => document.exitFullscreen());
      await Visible(page);

      if(DPR === 1) {
        const Session = await page.context().newCDPSession(page);
        await Session.send('Emulation.setDeviceMetricsOverride', {
          width: 1019, height: 747, deviceScaleFactor: 2, mobile: false
        });
        await expect.poll(() => page.locator('#canvas, #map-canvas').evaluateAll(Canvases =>
          Canvases.map(Node => [(Node as HTMLCanvasElement).width, (Node as HTMLCanvasElement).height])))
          .toEqual([[1600, 1200], [1600, 1200]]);
        await ClickSquare(152, 296, [8, 13]);
      }
    });
  });
}
