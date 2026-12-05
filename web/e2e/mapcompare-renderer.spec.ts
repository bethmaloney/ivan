import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { Draw, Rect } from '../src/mapcompare/renderer.ts';
import { expect, test } from './page.ts';

test.use({
  launchOptions: {
    ...(process.env.IVAN_CHROMIUM ? { executablePath: process.env.IVAN_CHROMIUM } : {}),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  }
});

test('offscreen renderer follows FeLib clipping, transforms and primitives', async ({ page }) => {
  const Script = await build({
    entryPoints: [fileURLToPath(new URL('../src/mapcompare/renderer.ts', import.meta.url))],
    bundle: true, write: false, format: 'iife', globalName: 'MapRenderer'
  });
  await page.goto('/');
  await page.addScriptTag({ content: Script.outputFiles[0]!.text });
  const Result = await page.evaluate(() => {
    const { MapRenderer: { Renderer, UnsupportedDraw } } = globalThis as typeof globalThis & {
      MapRenderer: typeof import('../src/mapcompare/renderer.ts');
    };
    const Heap = new Uint8Array(40);
    const RGB = new Uint16Array(Heap.buffer);
    const Default: Draw = {
      op: 'clear', source: 0, dest: 1, src: [0, 0], dst: [0, 0, 0, 0], arg: 0,
      color: 0, custom: 0, sourceSize: [0, 0], image: 0, alpha: 0, priority: 0
    };
    function DrawTo(GL: InstanceType<typeof Renderer>, D: Partial<Draw> = {}) {
      return GL.draw({ ...Default, ...D }, Heap);
    }
    function Read(GL: InstanceType<typeof Renderer>, R: Rect, Plane = 0) {
      return Array.from(GL.read(R)).filter((_, I) => I % 4 === Plane);
    }

    const Small = new Renderer([3, 3], [3, 1], false, 'exact');
    const Large = new Renderer([7, 7], [1, 1], false, 'exact');
    const Fast = new Renderer([4, 3], [3, 1], false, 'exact');
    try {
      const Crop: Rect = [0, 0, 3, 3], BigCrop: Rect = [0, 0, 7, 7], FastCrop: Rect = [0, 0, 4, 3];
      const Image = { image: 2, sourceSize: [3, 3] as const };
      RGB.set([1, 2, 3, 4, 5, 6, 7, 8, 9], 1);
      const Transforms = Array.from({ length: 8 }, (_, Arg) => {
        DrawTo(Small);
        DrawTo(Small, { ...Image, op: 'mask', dst: Crop, arg: Arg, color: 5 });
        return Read(Small, Crop).join('');
      });
      DrawTo(Small);
      const ClippedBox = DrawTo(Small, { ...Image, op: 'blit', src: [-1, 1], dst: [-1, 0, 4, 3], arg: 1 });
      const Clipped = Read(Small, Crop);
      DrawTo(Small);
      DrawTo(Small, { ...Image, op: 'blit', src: [2, 0], dst: [0, 1, 3, 3], arg: 4 });
      const WrappedRotation = Read(Small, Crop);

      DrawTo(Large);
      DrawTo(Large, { op: 'fill', dst: [-1, -1, 3, 3], color: 1 });
      const Noop = DrawTo(Large, { op: 'fill', dst: [0, 10, 20, 20], color: 1 });
      DrawTo(Large, { op: 'rect', dst: [5, 5, 1, 1], color: 2, custom: 1 });
      DrawTo(Large, { op: 'rect', dst: [-1, 2, 2, 4], color: 3 });
      DrawTo(Large, { op: 'pixel', dst: [3, 3, 0, 0], color: 31, custom: 255, arg: 0x808080 });
      const Primitives = Read(Large, BigCrop);

      DrawTo(Fast);
      DrawTo(Fast, { ...Image, sourceSize: [2, 3], op: 'fast', src: [12, 12], dst: [3, 1, 0, 0] });
      const Flat = Read(Fast, FastCrop);
      RGB.set([7, 8, 9], 1);
      DrawTo(Fast, { ...Image, sourceSize: [3, 1], op: 'fastpos', dest: 2 });
      DrawTo(Fast, { op: 'mask', source: 2, dst: [1, 2, 3, 1], color: 8 });
      const Versioned = Read(Fast, FastCrop);
      Fast.begin(FastCrop);
      const Retained = Read(Fast, FastCrop);
      DrawTo(Fast, { op: 'mask', source: 2, dst: [1, 2, 3, 1] });
      const UnknownSource = Read(Fast, [1, 2, 3, 1], 2);

      DrawTo(Small, { ...Image, sourceSize: [3, 1], op: 'fastpos' });
      DrawTo(Small, { op: 'blit', source: 1, dst: [0, 0, 3, 1], arg: 1 });
      const SelfAliased = Read(Small, [0, 0, 3, 1]);

      RGB.set([0xf800, 0x07e0, 0xf81f], 1);
      Heap.set([128, 255, 255], 24);
      const Row: Rect = [0, 0, 3, 1];
      const AlphaDraw = { ...Image, sourceSize: [3, 1] as const, dst: Row, color: 0xf81f };
      DrawTo(Small, { color: 0x8410 });
      DrawTo(Small, { ...AlphaDraw, op: 'alphamask', alpha: 24 });
      const AlphaMask = Read(Small, Row);
      DrawTo(Small, { color: 0x8410 });
      DrawTo(Small, { ...AlphaDraw, op: 'alphalum', arg: 0x008000 });
      const NoAlpha = Read(Small, Row);
      DrawTo(Small, { color: 0x8410 });
      DrawTo(Small, { ...AlphaDraw, op: 'alphapri', arg: 0x008000, alpha: 24 });
      const NoPriority = Read(Small, Row);

      let Unsupported = false;
      try {
        DrawTo(Small, { op: 'none' });
      } catch(Error_) {
        Unsupported = Error_ instanceof UnsupportedDraw;
      }
      return { Transforms, ClippedBox, Clipped, WrappedRotation, Noop, Primitives,
               Flat, Versioned, Retained, UnknownSource, SelfAliased, AlphaMask, NoAlpha, NoPriority, Unsupported };
    } finally {
      Small.close();
      Large.close();
      Fast.close();
    }
  });
  expect(Result.Transforms).toEqual([
    '123406789', '321604987', '789406123', '987604321',
    '741802963', '147208369', '963802741', '369208147'
  ]);
  expect(Result.ClippedBox).toEqual([0, 0, 3, 2]);
  expect(Result.Clipped).toEqual([6, 5, 4, 9, 8, 7, 0, 0, 0]);
  expect(Result.WrappedRotation).toEqual([0, 0, 6, 3, 0, 0, 0, 0, 0]);
  expect(Result.Noop).toBeNull();
  expect(Result.Primitives).toEqual([
    1, 2, 2, 2, 2, 2, 0,
    2, 2, 2, 2, 2, 2, 2,
    3, 3, 3, 2, 2, 2, 2,
    2, 2, 3, 30, 2, 2, 2,
    3, 3, 3, 2, 2, 2, 2,
    2, 2, 2, 2, 2, 2, 2,
    0, 2, 2, 2, 2, 2, 0
  ]);
  expect(Result.Flat).toEqual([1, 2, 3, 4, 5, 6, 0, 0, 0, 0, 0, 0]);
  expect(Result.Versioned).toEqual([1, 2, 3, 4, 5, 6, 0, 0, 0, 7, 0, 9]);
  expect(Result.Retained).toEqual(Result.Versioned);
  expect(Result.UnknownSource).toEqual([0, 0, 0]);
  expect(Result.SelfAliased).toEqual([7, 8, 7]);
  expect(Result.AlphaMask).toEqual([0xba08, 0x07c0, 0x8410]);
  expect(Result.NoAlpha).toEqual([0, 0x07e0, 0x8410]);
  expect(Result.NoPriority).toEqual([0x4208, 0x07c0, 0x8410]);
  expect(Result.Unsupported).toBe(true);
});
