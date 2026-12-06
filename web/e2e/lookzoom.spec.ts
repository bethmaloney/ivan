import type { Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { LookZoom } from '../src/mapcompare/lookzoom.ts';
import { Boot, Consumed, Drew, Press, Start, WaitForPoll } from './live.ts';
import { expect, test } from './page.ts';

const Query = '?seed=999&visual-seed=6818&text=/draw.log&trace=/game.jsonl&saves=off&sfx=off&music=off&mapprofile=on&webgl=on';

interface Sample {
  zoom: LookZoom;
  software: number[];
  difference: number;
  painted: number;
}

interface Capture {
  sample?: Sample;
  plant?: readonly [number, number, number, number];
  planted: number;
  readbacks: number;
}

declare global {
  var lookTest: Capture;
}

async function Configure(page: Page, Config: string) {
  await page.route('**/ivan-page.js', async Route => {
    const Response = await Route.fetch();
    const Settings = 'StartWithNoPet = 1;\nLookZoom = 1;\n' + Config;
    const Install = `\n;(Module.preRun ||= []).push(() => {
      Module.FS.mkdirTree('/ivan');
      Module.FS.writeFile('/ivan/ivan.conf', ${JSON.stringify(Settings)});
    });\n`;
    await Route.fulfill({ response: Response, body: await Response.text() + Install });
  });
  await page.addInitScript(() => {
    Performance.prototype.now = () => 1024;
    globalThis.lookTest = { planted: 0, readbacks: 0 };
    const Read = WebGL2RenderingContext.prototype.readPixels;
    Object.defineProperty(WebGL2RenderingContext.prototype, 'readPixels', {
      value(this: WebGL2RenderingContext, ...Args: unknown[]) {
        if((this.canvas as HTMLCanvasElement).id === 'map-canvas')
          globalThis.lookTest.readbacks++;
        return Reflect.apply(Read, this, Args);
      }
    });
  });
}

async function AttachOracle(page: Page) {
  await page.evaluate(() => {
    const View = globalThis.ivanMapView;
    const Stream = globalThis.ivanMapCompare;
    const End = Stream.end;
    const Present = View.present;
    const Capture = globalThis.lookTest;
    Stream.end = (Heap, Reference) => {
      End(Heap, Reference);
      if(!Capture.plant || !Capture.sample)
        return;
      const [X, Y, W, H] = Capture.plant;
      const Pitch = Capture.sample.zoom[2] + 104;
      for(let Row = Y; Row < Y + H; Row++) {
        const Start = (Reference >>> 1) + Row * Pitch + X;
        Heap.fill(0x07e0, Start, Start + W);
      }
      Capture.planted++;
    };

    function CaptureFrame() {
      const Zoom = View.stats().lookZoom.current;
      if(!Zoom)
        return;
      const [,, X, Y, W, H, Factor] = Zoom;
      const Base = document.querySelector<HTMLCanvasElement>('#frame-spare:not([hidden])') ??
                   document.querySelector<HTMLCanvasElement>('#canvas')!;
      const Map = document.querySelector<HTMLCanvasElement>('#map-canvas')!;
      const Width = Map.width, Height = Map.height;
      const LogicalWidth = X + 104, LogicalHeight = Y + 112;
      const Boundary = (At: number, Screen: number, Logical: number) => Math.ceil(At * Screen / Logical - 0.5);
      const Left = Boundary(X, Width, LogicalWidth), Top = Boundary(Y, Height, LogicalHeight);
      const Span = Boundary(X + W * Factor, Width, LogicalWidth) - Left;
      const Rows = Boundary(Y + H * Factor, Height, LogicalHeight) - Top;
      const Expected = Base.getContext('2d')!.getImageData(Left, Top, Span, Rows).data;
      const Copy = document.createElement('canvas');
      Copy.width = Span;
      Copy.height = Rows;
      const Read = Copy.getContext('2d', { willReadFrequently: true })!;
      Read.drawImage(Map, Left, Top, Span, Rows, 0, 0, Span, Rows);
      const Actual = Read.getImageData(0, 0, Span, Rows).data;
      let Difference = 0, Painted = 0;
      for(let I = 0; I < Actual.length; I += 4) {
        if(Actual[I + 3]) {
          Painted++;
          Difference += Number(Actual[I] !== Expected[I] || Actual[I + 1] !== Expected[I + 1] || Actual[I + 2] !== Expected[I + 2]);
        }
      }
      Capture.sample = { zoom: Zoom, software: Array.from(Expected), difference: Difference, painted: Painted };
    }
    View.present = (...Args) => {
      Present(...Args);
      CaptureFrame();
    };
    addEventListener('ivan-frame-size', CaptureFrame);
  });
}

async function Enter(page: Page, WithMap = true) {
  await Boot(page, Query);
  await expect.poll(() => Drew(page, 'Start Game')).toBe(true);
  await Press(page, Start);
  if(WithMap)
    await expect.poll(() => page.evaluate(() => globalThis.ivanMapView.stats().status)).toBe('active');
  await expect(page.locator('#player-stats')).toContainText('HP: 37/37');
}

async function ZoomStats(page: Page) {
  return page.evaluate(() => globalThis.ivanMapView.stats().lookZoom);
}

async function SampleAt(page: Page) {
  return page.evaluate(() => globalThis.lookTest.sample && {
    zoom: globalThis.lookTest.sample.zoom,
    difference: globalThis.lookTest.sample.difference,
    painted: globalThis.lookTest.sample.painted
  });
}

async function BasePixel(page: Page, X: number, Y: number, W = 800, H = 600) {
  return page.evaluate(({ X: Left, Y: Top, W: Width, H: Height }) => {
    const Base = document.querySelector<HTMLCanvasElement>('#frame-spare:not([hidden])') ??
                 document.querySelector<HTMLCanvasElement>('#canvas')!;
    return Array.from(Base.getContext('2d')!.getImageData(
      Math.floor(Left * Base.width / Width), Math.floor(Top * Base.height / Height), 1, 1).data);
  }, { X, Y, W, H });
}

test.use({
  viewport: { width: 1350, height: 710 },
  launchOptions: {
    ...(process.env.IVAN_CHROMIUM ? { executablePath: process.env.IVAN_CHROMIUM } : {}),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  }
});

for(const { DPR, XBRZ, Width } of [{ DPR: 1, XBRZ: false, Width: 800 }, { DPR: 2, XBRZ: true, Width: 1024 }]) {
  test.describe(`look zoom (DPR ${DPR}, xBRZ ${XBRZ})`, () => {
    test.use({ deviceScaleFactor: DPR });

    test('samples the map texture and keeps the exact software fallback', async ({ page }, Info) => {
      await Configure(page, `WindowWidth = ${Width};\nXBRZScale = ${Number(XBRZ)};\n`);
      await Enter(page);
      await AttachOracle(page);
      const Initial = await ZoomStats(page);
      await Press(page, ['l']);
      await expect.poll(async () => (await ZoomStats(page)).current, { message: 'player tile' })
        .toEqual(expect.arrayContaining([Width - 104, 488, 16, 6, XBRZ]));
      expect((await ZoomStats(page)).softwareMapReads).toBe(Initial.softwareMapReads);
      const PlayerTile = await SampleAt(page);
      expect(PlayerTile?.painted).toBeGreaterThan(9000);
      expect(PlayerTile?.difference).toBe(0);

      await Press(page, ['ArrowRight']);
      await expect.poll(async () => (await ZoomStats(page)).current?.[0]).toBe(PlayerTile!.zoom[0] + 16);
      expect((await SampleAt(page))?.difference).toBe(0);
      await Press(page, ['ArrowLeft']);
      await expect.poll(async () => (await ZoomStats(page)).current?.[0]).toBe(PlayerTile!.zoom[0]);
      const Clean = await page.evaluate(() => globalThis.lookTest.sample?.software);

      await page.evaluate(() => {
        const [SX, SY,,, W, H] = globalThis.lookTest.sample!.zoom;
        globalThis.lookTest.plant = [SX, SY, W, H];
      });
      await Press(page, ['ArrowRight']);
      await Press(page, ['ArrowLeft']);
      await expect.poll(() => page.evaluate(() => globalThis.lookTest.planted)).toBeGreaterThan(0);
      await expect.poll(async () => (await ZoomStats(page)).current?.[0]).toBe(PlayerTile!.zoom[0]);
      expect((await SampleAt(page))?.difference).toBe(0);
      expect((await ZoomStats(page)).softwareMapReads).toBe(Initial.softwareMapReads);
      const Independent = await page.evaluate(() => globalThis.lookTest.sample?.software);
      expect(Independent).toEqual(Clean);
      expect(await BasePixel(page, PlayerTile!.zoom[0] + 8, PlayerTile!.zoom[1] + 8, Width))
        .toEqual([0, 254, 0, 255]);

      await page.evaluate(() => {
        globalThis.ivanMapView.visible = () => false;
      });
      await Press(page, ['ArrowRight', 'ArrowLeft']);
      await expect.poll(async () => (await ZoomStats(page)).softwareMapReads).toBeGreaterThan(Initial.softwareMapReads);
      expect((await ZoomStats(page)).current).toBeNull();
      await expect.poll(() => BasePixel(page, Width - 104 + 40, 488 + 40, Width)).toEqual([0, 254, 0, 255]);
      expect(await page.evaluate(() => globalThis.lookTest.readbacks)).toBe(0);
      await Info.attach('look-zoom.json', {
        contentType: 'application/json',
        body: JSON.stringify({ DPR, XBRZ, PlayerTile, planted: await page.evaluate(() => globalThis.lookTest.planted),
                               stats: await ZoomStats(page) })
      });
    });
  });
}

test('context loss keeps the open zoom and retry resumes look input', async ({ page }, Info) => {
  await Configure(page, 'XBRZScale = 1;\n');
  await Enter(page);
  await AttachOracle(page);
  await Press(page, ['l']);
  await expect.poll(async () => (await ZoomStats(page)).gpuPresents).toBeGreaterThan(0);
  const InLook = (await Consumed(page)).length;
  const Limit = (await ZoomStats(page)).softwareMapReads;
  const Expected = await page.evaluate(() => globalThis.lookTest.sample?.software);

  await page.evaluate(() => {
    const Map = document.querySelector<HTMLCanvasElement>('#map-canvas')!;
    Map.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext();
  });
  await expect(page.locator('#map-canvas')).toHaveCount(0);
  const SameBase = await page.evaluate(({ Expected: RGB }) => {
    const Base = document.querySelector<HTMLCanvasElement>('#canvas')!;
    const [,, X, Y, W, H, Factor] = globalThis.lookTest.sample!.zoom;
    const Pixels = Base.getContext('2d')!.getImageData(X, Y, W * Factor, H * Factor).data;
    return Pixels.length === RGB!.length && Pixels.every((Byte, I) => Byte === RGB![I]);
  }, { Expected });
  expect(SameBase).toBe(true);
  expect((await Consumed(page)).length).toBe(InLook);
  await Info.attach('look-zoom-fallback.png', {
    body: await page.locator('.frame').screenshot(), contentType: 'image/png'
  });

  await Press(page, ['ArrowRight']);
  expect((await ZoomStats(page)).softwareMapReads).toBeGreaterThan(Limit);
  await page.locator('#webgl-map').click();
  await page.locator('#webgl-map').click();
  await Press(page, ['ArrowLeft', 'ArrowRight']);
  await expect.poll(async () => (await ZoomStats(page)).current).not.toBeNull();
  expect((await SampleAt(page))?.difference).toBe(0);
  await Info.attach('look-zoom-restored.png', {
    body: await page.locator('.frame').screenshot(), contentType: 'image/png'
  });
  await WaitForPoll(page);
  await page.locator('#canvas').press('F1');
  await expect.poll(() => Drew(page, 'Direction keys move cursor')).toBe(true);
  await Press(page, ['Escape', 'Escape', 'ArrowRight']);
  await expect.poll(async () => (await ZoomStats(page)).current).toBeNull();
  await expect.poll(() => page.evaluate(() => {
    const Lines = new TextDecoder().decode(Module.FS!.readFile('/game.jsonl')).trim().split('\n');
    return JSON.parse(Lines.at(-1)!).pos;
  })).toEqual([11, 14]);
  expect(await page.evaluate(() => globalThis.lookTest.readbacks)).toBe(0);
});

test('idle DPR repaint retains xBRZ zoom and the spare Canvas 2D base matches', async ({ page }) => {
  await Configure(page, 'XBRZScale = 1;\n');
  await Enter(page);
  await AttachOracle(page);
  await Press(page, ['l']);
  await expect.poll(async () => (await ZoomStats(page)).current).not.toBeNull();
  const Before = await ZoomStats(page);
  const Keys = await Consumed(page);
  const Session = await page.context().newCDPSession(page);
  await Session.send('Emulation.setDeviceMetricsOverride', {
    width: 1350, height: 710, deviceScaleFactor: 2, mobile: false
  });
  await expect.poll(() => page.locator('#map-canvas').evaluate(Map => (Map as HTMLCanvasElement).width)).toBe(1600);
  const Resized = await ZoomStats(page);
  expect(Resized.gpuPresents).toBeGreaterThan(Before.gpuPresents);
  expect(Resized.current).toEqual(Before.current);
  const Repaint = await page.evaluate(() => {
    const View = globalThis.ivanMapView;
    const Old = View.stats();
    dispatchEvent(new Event('ivan-frame-size'));
    const New = View.stats();
    return { gpuPresents: New.lookZoom.gpuPresents - Old.lookZoom.gpuPresents,
             mapRenders: New.renders - Old.renders };
  });
  expect(Repaint).toEqual({ gpuPresents: 1, mapRenders: 0 });
  expect(await SampleAt(page)).toMatchObject({ difference: 0, painted: expect.any(Number) });
  expect((await SampleAt(page))?.painted).toBeGreaterThan(36000);

  const Clip = await page.locator('#canvas').boundingBox();
  const Zoom = { x: Clip!.x + Clip!.width * 696 / 800, y: Clip!.y + Clip!.height * 488 / 600,
                 width: Clip!.width * 96 / 800, height: Clip!.height * 96 / 600 };
  const Primary = await page.screenshot({ clip: Zoom });
  await page.locator('#canvas').dispatchEvent('contextlost');
  await expect.poll(() => page.evaluate(() => globalThis.ivanFrame.stats().route)).toBe('canvas2d-spare');
  expect(await page.screenshot({ clip: Zoom })).toEqual(Primary);
  await page.locator('#webgl-map').click();
  await expect.poll(() => page.evaluate(() => globalThis.ivanMapView.stats().status)).toBe('off');
  expect(await page.screenshot({ clip: Zoom })).toEqual(Primary);
  await page.locator('#canvas').dispatchEvent('contextrestored');
  await expect.poll(() => page.evaluate(() => globalThis.ivanFrame.stats().route)).toBe('canvas2d');
  expect(await page.screenshot({ clip: Zoom })).toEqual(Primary);
  expect(await Consumed(page)).toEqual(Keys);
  expect(await page.evaluate(() => globalThis.lookTest.readbacks)).toBe(0);
  await Press(page, ['Escape']);
});

test('pointer look at an unseen map edge uses the software tile', async ({ page }) => {
  await Configure(page, 'XBRZScale = 0;\n');
  await Enter(page);
  await Press(page, ['l']);
  await expect.poll(async () => (await ZoomStats(page)).current).not.toBeNull();
  const Before = (await ZoomStats(page)).softwareMapReads;
  const Map = await page.evaluate(() => globalThis.ivanMapView.stats().crop);
  const Frame = (await page.locator('#canvas').boundingBox())!;
  await WaitForPoll(page);
  await page.mouse.move(Frame.x + (Map![0] + 8) * Frame.width / 800, Frame.y + (Map![1] + 8) * Frame.height / 600);
  await expect.poll(async () => (await ZoomStats(page)).softwareMapReads).toBeGreaterThan(Before);
  expect((await ZoomStats(page)).current).toBeNull();
  expect(await BasePixel(page, 696 + 48, 488 + 48)).toEqual([0, 0, 0, 255]);
  await Press(page, ['Escape']);
});

test('whole-dungeon xBRZ stretch keeps the existing software look zoom', async ({ page }) => {
  await Configure(page, 'DungeonGfxScale = 2;\nXBRZScale = 1;\n');
  await Enter(page, false);
  await Press(page, ['l']);
  await expect.poll(async () => (await ZoomStats(page)).softwareMapReads).toBeGreaterThan(0);
  expect(await ZoomStats(page)).toMatchObject({ current: null, gpuPresents: 0 });
  const Canvas = page.locator('#canvas');
  const Stage = (await Canvas.boundingBox())!;
  const Clip = { x: Stage.x + 696 * Stage.width / 800, y: Stage.y + 488 * Stage.height / 600,
                 width: 96 * Stage.width / 800, height: 96 * Stage.height / 600 };
  const PageZoom = await page.screenshot({ clip: Clip });
  await page.locator('#webgl-map').click();
  await expect.poll(() => page.evaluate(() => globalThis.ivanMapView.stats().status)).toBe('off');
  expect(await page.evaluate(() => globalThis.ivanFrame.stats().route)).toBe('canvas2d');
  expect(await page.screenshot({ clip: Clip })).toEqual(PageZoom);
  await Press(page, ['Escape']);
});

test('xBRZ clamps to the source tile and leaves a precision tie to the base', async ({ page }) => {
  const Bundle = await build({
    stdin: {
      contents: `export { Renderer } from './renderer.ts'; export { Presenter } from './present.ts';`,
      resolveDir: fileURLToPath(new URL('../src/mapcompare/', import.meta.url))
    },
    bundle: true, write: false, format: 'iife', globalName: 'LookRenderer'
  });
  await page.goto('/');
  await page.addScriptTag({ content: Bundle.outputFiles[0]!.text });
  const Result = await page.evaluate(() => {
    const { LookRenderer: { Renderer, Presenter } } = globalThis as typeof globalThis & {
      LookRenderer: typeof import('../src/mapcompare/renderer.ts') & typeof import('../src/mapcompare/present.ts');
    };
    const Canvas = document.createElement('canvas');
    Canvas.width = Canvas.height = 120;
    const GPU = new Renderer([120, 120], [16, 16], false, 'exact', Canvas);
    const Present = Presenter(GPU);
    const GL = GPU.gl;
    const Crop = [0, 0, 16, 16] as const;
    const Heap = new Uint8Array(514);
    const Pixels = new Uint16Array(Heap.buffer, 2);
    let Seed = 17;
    const Next = () => Seed = (Math.imul(Seed, 1664525) + 1013904223) >>> 0;
    const Palette = Array.from({ length: 8 }, () => Next() >>> 16);
    Palette.splice(0, 3, 0xf81f, 0, 0xffff);
    for(let I = 0; I < Pixels.length; I++)
      Pixels[I] = Palette[(Next() >>> 26) & 7]!;
    const Draw = { op: 'blit', source: 0, dest: 1, src: [0, 0] as const, dst: Crop,
                   arg: 0, color: 0, custom: 0, sourceSize: [16, 16] as const, image: 2, alpha: 0, priority: 0 };
    function Render(Outside: number) {
      GPU.begin(Crop);
      GPU.draw({ ...Draw, op: 'clear', color: Outside }, Heap);
      GPU.draw(Draw, Heap);
      Present(Crop, new Uint8Array(256), 120, 120, [0, 0, 20, 20, 16, 16, 6, true]);
      const Bytes = new Uint8Array(96 * 96 * 4);
      GL.bindFramebuffer(GL.FRAMEBUFFER, null);
      GL.readPixels(20, 4, 96, 96, GL.RGBA, GL.UNSIGNED_BYTE, Bytes);
      return Bytes;
    }
    try {
      const A = Render(0x07e0), B = Render(0xf800);
      const At = (X: number, Y: number) => Array.from(A.subarray(((95 - Y) * 96 + X) * 4, ((95 - Y) * 96 + X) * 4 + 4));
      return { clamped: A.every((Byte, I) => Byte === B[I]), tie: At(60, 72), besideTie: At(59, 72) };
    } finally {
      GPU.close();
    }
  });
  expect(Result).toEqual({ clamped: true, tie: [0, 0, 0, 0], besideTie: [172, 121, 230, 255] });
});
