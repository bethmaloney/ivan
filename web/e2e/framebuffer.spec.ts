import type { Page, TestInfo } from '@playwright/test';
import { Boot, Consumed, Drew, Press, RefuseMap, Start, WaitForPoll } from './live.ts';
import { expect, test } from './page.ts';

const Query = '?seed=999&visual-seed=6818&text=/draw.log&trace=/game.jsonl&saves=off&sfx=off&music=off';
const Zoom = 'DungeonGfxScale = 2;\nXBRZScale = 1;\n';
// Whole-pixel stage scales avoid different nearest-neighbor sampling phases in 2D and WebGL compositing.
const Viewport = { width: 1350, height: 710 };
const ResizedViewport = { width: 1780, height: 1310 };

// The entrance lantern animates between live captures. Bounds use 800×600 stage coordinates.
type Box = [left: number, top: number, right: number, bottom: number];
const Lantern: Record<number, Box> = { 1: [178, 288, 193, 304], 2: [333, 195, 371, 236] };

test.use({
  launchOptions: {
    ...(process.env.IVAN_CHROMIUM ? { executablePath: process.env.IVAN_CHROMIUM } : {}),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  }
});

async function FrameStats(page: Page) {
  return page.evaluate(() => globalThis.ivanFrame.stats());
}

async function Setup(page: Page, Config = '') {
  // Keep the live animation clock fixed without stopping browser timers or RAF.
  await page.addInitScript(() => {
    Performance.prototype.now = () => 1024;
  });
  await page.route('**/ivan-page.js', async Route => {
    const Response = await Route.fetch();
    const Install = `\n;(Module.preRun ||= []).push(() => {
      Module.FS.mkdirTree('/ivan');
      Module.FS.writeFile('/ivan/ivan.conf', ${JSON.stringify('StartWithNoPet = 1;\n' + Config)});
    });\n`;
    await Route.fulfill({ response: Response, body: await Response.text() + Install });
  });
}

async function Player(page: Page) {
  return page.evaluate(() => {
    const Trace = new TextDecoder().decode(Module.FS!.readFile('/game.jsonl'));
    return (JSON.parse(Trace.trim().split('\n').at(-1) ?? '{}') as { pos?: [number, number] }).pos;
  });
}

async function MainMenu(page: Page) {
  await expect.poll(() => Drew(page, 'Start Game')).toBe(true);
  await WaitForPoll(page);
}

async function Dungeon(page: Page) {
  await Press(page, Start);
  await expect.poll(() => Player(page)).toEqual([10, 14]);
  await expect(page.locator('#player-stats')).toContainText('HP: 37/37');
}

async function Shot(page: Page, Info: TestInfo, Name: string) {
  await WaitForPoll(page);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const PNG = await page.locator('.frame').screenshot({ scale: 'device' });
  await Info.attach(Name + '.png', { body: PNG, contentType: 'image/png' });
  return PNG;
}

async function Difference(page: Page, Reference: Buffer, Actual: Buffer, AnimationBounds?: Box) {
  return page.evaluate(async ({ A, B, Animated }) => {
    async function Decode(Source: string) {
      return createImageBitmap(await (await fetch(`data:image/png;base64,${Source}`)).blob());
    }
    const [Left, Right] = await Promise.all([Decode(A!), Decode(B!)]);
    const { width, height } = Left;
    if(width !== Right.width || height !== Right.height)
      throw Error(`Image sizes differ: ${width}×${height} versus ${Right.width}×${Right.height}`);
    const Canvas = document.createElement('canvas');
    Canvas.width = width;
    Canvas.height = height;
    const Context = Canvas.getContext('2d', { willReadFrequently: true })!;
    Context.drawImage(Left, 0, 0);
    const ReferencePixels = Context.getImageData(0, 0, width, height).data;
    Context.drawImage(Right, 0, 0);
    const ActualPixels = Context.getImageData(0, 0, width, height).data;
    const Mask = Context.createImageData(width, height);
    let Different = 0;
    let AnimationPixels = 0;
    let MaxChannelDelta = 0;
    const Colors = new Set<number>();
    for(let I = 0; I < ReferencePixels.length; I += 4) {
      let Delta = 0;
      for(let C = 0; C < 4; ++C)
        Delta = Math.max(Delta, Math.abs(ReferencePixels[I + C]! - ActualPixels[I + C]!));
      if(Delta) {
        ++Different;
        MaxChannelDelta = Math.max(MaxChannelDelta, Delta);
        const X = (I / 4 % width) * 800 / width;
        const Y = Math.floor(I / 4 / width) * 600 / height;
        const IsAnimated = Animated && X >= Animated[0] && Y >= Animated[1]
          && X < Animated[2] && Y < Animated[3];
        if(IsAnimated)
          ++AnimationPixels;
        Mask.data[I] = 255;
        Mask.data[I + (IsAnimated ? 1 : 2)] = 255;
      }
      Mask.data[I + 3] = 255;
      Colors.add((ActualPixels[I]! << 16) | (ActualPixels[I + 1]! << 8) | ActualPixels[I + 2]!);
    }
    Context.putImageData(Mask, 0, 0);
    return {
      different: Different, animated: AnimationPixels, unexpected: Different - AnimationPixels,
      pixels: width * height, maxChannelDelta: MaxChannelDelta, colors: Colors.size,
      mask: Different ? Canvas.toDataURL('image/png').split(',')[1]! : null
    };
  }, { A: Reference.toString('base64'), B: Actual.toString('base64'), Animated: AnimationBounds });
}

async function Compare(page: Page, Info: TestInfo, Name: string, Reference: Buffer, Actual: Buffer, Animated?: Box) {
  const { mask, ...Stats } = await Difference(page, Reference, Actual, Animated);
  if(mask)
    await Info.attach(Name + '-diff.png', { body: Buffer.from(mask, 'base64'), contentType: 'image/png' });
  return Stats;
}

async function WithPresenter(page: Page) {
  await expect.poll(() => FrameStats(page)).toMatchObject({ route: 'canvas2d', sparePresents: 0 });
  expect((await FrameStats(page)).primaryPresents).toBeGreaterThan(0);
  await expect(page.locator('#frame-spare')).toBeHidden();
}

async function CheckAlignment(page: Page, DPR: number) {
  const Input = page.locator('#canvas');
  const Bounds = await Input.boundingBox();
  expect(Bounds).not.toBeNull();
  expect(await Input.evaluate((Canvas: HTMLCanvasElement) => [Canvas.width, Canvas.height]))
    .toEqual([800 * DPR, 600 * DPR]);
  expect(await Input.evaluate(Node => {
    const { left, top, width, height } = Node.getBoundingClientRect();
    return document.elementFromPoint(left + width / 2, top + height / 2)?.id;
  })).toBe('canvas');
}

for(const DPR of [1, 2]) {
  test.describe(`DPR ${DPR}`, () => {
    test.use({ deviceScaleFactor: DPR });

    test('map opt-out and creation fallback match in the menu, dungeon, and help popup', async ({ page }, Info) => {
      await Setup(page, DPR === 2 ? Zoom : '');
      await RefuseMap(page);

      async function Run(Mode: 'refused' | 'off') {
        const Label = DPR === 2 ? 'zoom-xbrz' : 'default';
        await page.setViewportSize(Viewport);
        await Boot(page, Query + (Mode === 'off' ? '&webgl=off' : ''));
        await MainMenu(page);
        await WithPresenter(page);
        const Menu = await Shot(page, Info, `${Label}-${Mode}-menu`);

        await Dungeon(page);
        const Map = page.locator('#map-canvas');
        if(Mode === 'refused' && DPR === 1)
          await expect.poll(() => page.evaluate(() => globalThis.ivanMapView.stats().failure))
            .toContain('WebGL2 unavailable');
        await expect(Map).toHaveCount(0);
        const DungeonFrame = await Shot(page, Info, `${Label}-${Mode}-dungeon-hud`);

        await page.setViewportSize(ResizedViewport);
        await CheckAlignment(page, DPR);
        const ResizedFrame = await Shot(page, Info, `${Label}-${Mode}-resized`);
        await Press(page, ['KeyL']);
        await expect.poll(() => Drew(page, 'F1 - help')).toBe(true);
        await WaitForPoll(page);
        await page.locator('#canvas').press('F1');
        await expect.poll(() => Drew(page, 'Direction keys move cursor')).toBe(true);
        const Popup = await Shot(page, Info, `${Label}-${Mode}-popup`);
        await Press(page, ['Escape', 'Escape', 'ArrowRight']);
        await expect.poll(() => Player(page)).toEqual([11, 14]);
        await WithPresenter(page);
        await expect(page.locator('#fault')).toBeHidden();
        return {
          frames: { menu: Menu, dungeon: DungeonFrame, resized: ResizedFrame, popup: Popup },
          keys: await Consumed(page), stats: await FrameStats(page)
        };
      }

      const Off = await Run('off');
      const Refused = await Run('refused');
      expect(Refused.keys).toEqual(Off.keys);
      expect(Off.keys.length).toBeGreaterThanOrEqual(Start.length + 4);
      const Report: Record<string, unknown> = { DPR, keys: Off.keys, off: Off.stats, refused: Refused.stats };
      for(const Name of Object.keys(Off.frames) as (keyof typeof Off.frames)[]) {
        const Stats = await Compare(page, Info, Name, Off.frames[Name], Refused.frames[Name],
                                    Name === 'menu' ? undefined : Lantern[DPR]);
        Report[Name] = Stats;
        expect.soft(Stats.colors, Name + ' should not be blank').toBeGreaterThan(16);
        expect.soft(Stats.unexpected, Name).toBe(0);
      }
      const Control = await Compare(page, Info, 'positive-popup-control', Refused.frames.resized,
                                    Refused.frames.popup, Lantern[DPR]);
      expect(Control.unexpected).toBeGreaterThan(100);
      await Info.attach('pixel-comparison.json', {
        body: JSON.stringify({ ...Report, positiveControl: Control }, null, 2), contentType: 'application/json'
      });
    });
  });
}

test('an idle Canvas 2D context loss and restoration both resubmit the menu', async ({ page }) => {
  await Setup(page);
  await page.setViewportSize(Viewport);
  await Boot(page, Query);
  await MainMenu(page);
  await WithPresenter(page);
  const Surface = page.locator('#canvas');
  const PageBefore = (await FrameStats(page)).primaryPresents;
  const Reference = await Surface.screenshot();

  await Surface.dispatchEvent('contextlost');
  await expect.poll(() => FrameStats(page)).toMatchObject({ route: 'canvas2d-spare', sparePresents: 1 });
  await expect(page.locator('#frame-spare')).toBeVisible();
  expect((await Surface.screenshot()).equals(Reference)).toBe(true);

  await Surface.dispatchEvent('contextrestored');
  await expect.poll(async () => (await FrameStats(page)).route).toBe('canvas2d');
  await expect(page.locator('#frame-spare')).toBeHidden();
  expect((await Surface.screenshot()).equals(Reference)).toBe(true);
  expect((await FrameStats(page)).primaryPresents).toBeGreaterThan(PageBefore);
});

for(const Map of ['off', 'on'] as const) {
  test(`fresh WebGL ${Map} uses only the page display contexts from startup through gameplay`, async ({ page }, Info) => {
    await page.addInitScript(() => {
      const Contexts = new Set<string>();
      Reflect.set(globalThis, 'testDisplayContexts', Contexts);
      const Get = HTMLCanvasElement.prototype.getContext;
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        value(this: HTMLCanvasElement, Type: string, Options?: unknown) {
          const Context = Reflect.apply(Get, this, [Type, Options]);
          if(Context)
            Contexts.add(`${this.id || '(detached)'}:${Type}`);
          return Context;
        }
      });
    });
    await Setup(page);
    await Boot(page, Query + `&webgl=${Map}`);
    await MainMenu(page);
    await WithPresenter(page);
    const Contexts = () => page.evaluate(() => [...(Reflect.get(globalThis, 'testDisplayContexts') as Set<string>)]);
    expect(await Contexts()).toEqual(['canvas:2d']);

    await Dungeon(page);
    if(Map === 'on')
      await expect(page.locator('#map-canvas')).toBeVisible();
    else
      await expect(page.locator('#map-canvas')).toHaveCount(0);
    await page.locator('#canvas').press('Alt+Enter');
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('frame');
    await expect(page.locator('#canvas')).toBeFocused();
    await Press(page, ['ArrowRight']);
    await expect.poll(() => Player(page)).toEqual([11, 14]);
    await page.locator('#canvas').press('Alt+Enter');
    await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
    await WithPresenter(page);
    await expect(page.locator('#fault')).toBeHidden();
    const Acquired = await Contexts();
    expect(Acquired).toEqual(Map === 'on' ? ['canvas:2d', 'map-canvas:webgl2'] : ['canvas:2d']);
    await Info.attach('display-contexts.json', { body: JSON.stringify(Acquired), contentType: 'application/json' });
  });
}

test('a refused primary Canvas 2D context can boot and play on the spare', async ({ page }) => {
  await page.addInitScript(() => {
    const Get = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value(this: HTMLCanvasElement, Type: string, Options?: unknown) {
        return this.id === 'canvas' ? null : Reflect.apply(Get, this, [Type, Options]);
      }
    });
  });
  await Setup(page);
  await Boot(page, Query + '&webgl=off');
  await MainMenu(page);
  await expect.poll(() => FrameStats(page)).toMatchObject({ route: 'canvas2d-spare', primaryPresents: 0 });
  await expect(page.locator('#frame-spare')).toBeVisible();
  await Dungeon(page);
  await Press(page, ['ArrowRight']);
  await expect.poll(() => Player(page)).toEqual([11, 14]);
  await expect(page.locator('#canvas')).toBeFocused();
  await expect(page.locator('#fault')).toBeHidden();
});

test('losing the map context keeps the page-owned frame and accepts input', async ({ page }, Info) => {
  await Setup(page);
  await page.setViewportSize(Viewport);
  await Boot(page, Query);
  await Dungeon(page);
  await WithPresenter(page);
  const Map = page.locator('#map-canvas');
  await expect(Map).toBeVisible();
  await Shot(page, Info, 'map-active');
  await Map.evaluate((Canvas: HTMLCanvasElement) => {
    Canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext();
  });
  await expect.poll(() => page.evaluate(() => globalThis.ivanMapView.stats().failure)).toContain('context lost');
  await expect(Map).toHaveCount(0);
  const Lost = await Shot(page, Info, 'map-lost-page-frame');
  const Before = await FrameStats(page);
  await Press(page, ['ArrowRight']);
  await expect.poll(() => Player(page)).toEqual([11, 14]);
  await WithPresenter(page);
  expect((await FrameStats(page)).primaryPresents).toBeGreaterThan(Before.primaryPresents);
  const Moved = await Shot(page, Info, 'map-lost-after-move');

  await Boot(page, Query + '&webgl=off');
  await Dungeon(page);
  await WithPresenter(page);
  const Reference = await Shot(page, Info, 'map-off-reference');
  await Press(page, ['ArrowRight']);
  await expect.poll(() => Player(page)).toEqual([11, 14]);
  const ReferenceMoved = await Shot(page, Info, 'map-off-reference-after-move');
  const Stationary = await Compare(page, Info, 'loss', Reference, Lost, Lantern[1]);
  const AfterMove = await Compare(page, Info, 'loss-after-move', ReferenceMoved, Moved, Lantern[1]);
  const Control = await Compare(page, Info, 'positive-move-control', Lost, Moved, Lantern[1]);
  await Info.attach('loss-pixel-comparison.json', {
    body: JSON.stringify({ stationary: Stationary, afterMove: AfterMove, positiveControl: Control }, null, 2),
    contentType: 'application/json'
  });
  expect(Stationary.unexpected).toBe(0);
  expect(AfterMove.unexpected).toBe(0);
  expect(Control.unexpected).toBeGreaterThan(100);
});
