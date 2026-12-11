import type { Page, TestInfo } from '@playwright/test';
import { expect, test } from './page.ts';
import { RecordingFor } from './replay.ts';

test.use({
  launchOptions: {
    ...(process.env.IVAN_CHROMIUM ? { executablePath: process.env.IVAN_CHROMIUM } : {}),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  }
});

interface Point {
  x: number;
  y: number;
  color: number;
  raw: number;
}

interface Frame {
  number: number;
  tiles: number;
  points: Point[];
  compatible: boolean;
  visible: boolean;
  covered: boolean[];
  base: number[];
  composed: number[];
  cleanup?: { base: number[]; composed: number[] };
  loss?: { sameFrame: boolean; base: number[] };
}

interface Oracle {
  frames: Frame[];
  samples: number[][];
}

declare global {
  var particleOracle: Oracle;
}

async function Capture(page: Page, WebGL: boolean, Options: {
  Scale: 1 | 2;
  Lose?: boolean;
  Reference?: Frame[];
}): Promise<Oracle> {
  await page.addInitScript(({ Scale, Lose, Reference = [] }) => {
    globalThis.particleOracle = { frames: [], samples: [] };
    const Oracle = globalThis.particleOracle;
    const Composite = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    let FrameNumber = 0;
    let Width = 0;
    let Height = 0;
    let Pending: Point[] = [];
    let Tiles = 0;
    let Began = false;
    let Cleanup: Frame | undefined;

    function Read(Context: CanvasRenderingContext2D, Points: Point[]): number[] {
      return Points.map(({ x, y }) => {
        // FullDungeon stretches from (15,31) to (13,29) to include the border.
        if(Scale === 2) {
          x = 13 + (x - 15) * Scale;
          y = 29 + (y - 31) * Scale;
        }
        const RGB = Context.getImageData(x, y, 1, 1).data;
        return (RGB[0]! << 16) | (RGB[1]! << 8) | RGB[2]!;
      });
    }

    function Sample(Points: Point[], Map?: HTMLCanvasElement | null) {
      const Base = document.querySelector<HTMLCanvasElement>('#canvas')!;
      const Software = Read(Base.getContext('2d')!, Points);
      if(!Map || Map.hidden)
        return { base: Software, composed: Software };
      if(Composite.canvas.width !== Width || Composite.canvas.height !== Height) {
        Composite.canvas.width = Width;
        Composite.canvas.height = Height;
      }
      Composite.drawImage(Base, 0, 0);
      Composite.drawImage(Map, 0, 0);
      return { base: Software, composed: Read(Composite, Points) };
    }

    function Observe<K extends 'ivanFrame' | 'ivanMapCompare' | 'ivanMapView'>(
      Key: K, Install: (Value: typeof globalThis[K]) => void
    ) {
      let Current: typeof globalThis[K];
      Object.defineProperty(globalThis, Key, {
        get: () => Current,
        set(Value: typeof Current) { Current = Value; Install(Value); }
      });
    }

    Observe('ivanFrame', Frame => {
      const Present = Frame.present;
      Frame.present = (Pixels, W, H) => {
        const Output = Present(Pixels, W, H);
        FrameNumber++;
        Width = W;
        Height = H;
        for(const Expected of Reference)
          if(Expected.number === FrameNumber)
            Oracle.samples.push(Sample(Expected.points).base);
        return Output;
      };
    });

    Observe('ivanMapCompare', Stream => {
      const Begin = Stream.begin;
      Stream.begin = (...Args) => {
        Began = true;
        Width = Args[1];
        return Begin(...Args);
      };
      const Effect = Stream.effect;
      Stream.effect = (Kind, X, Y, Points, Color, Heap, Address) => {
        if(Kind === 'particles') {
          Tiles++;
          for(let I = 0; I < Points.length; I += 2) {
            const x = X + Points[I]!, y = Y + Points[I + 1]!;
            Pending.push({ x, y, color: Color, raw: Heap[(Address >>> 1) + y * Width + x]! });
          }
        }
        Effect(Kind, X, Y, Points, Color, Heap, Address);
      };
    });

    Observe('ivanMapView', View => {
      const Present = View.present;
      View.present = (...Args) => {
        Present(...Args);
        const Map = document.querySelector<HTMLCanvasElement>('#map-canvas');
        if(Began && Cleanup) {
          Cleanup.cleanup = Sample(Cleanup.points, Map);
          Cleanup = undefined;
        }
        Began = false;
        if(Pending.length === 0)
          return;
        const [Compatible, Mask] = Args;
        const Crop = View.stats().crop;
        const Covered = Pending.map(({ x, y }) =>
          !!Crop && Mask[(y - Crop[1]) * Crop[2] + x - Crop[0]] === 255);
        const Sampled: Frame = { number: FrameNumber, tiles: Tiles, points: Pending,
                                 compatible: !!Compatible, visible: !!Map && !Map.hidden,
                                 covered: Covered, ...Sample(Pending, Map) };
        Oracle.frames.push(Sampled);
        Pending = [];
        Tiles = 0;
        Cleanup = Sampled;
        if(Lose && Sampled.visible && Sampled.tiles > 1) {
          Map!.addEventListener('webglcontextlost', () => {
            Sampled.loss = { sameFrame: Sampled.number === FrameNumber, base: Sample(Sampled.points).base };
          }, { once: true });
          Map!.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext();
        }
      };
    });
  }, Options);

  const Recording = await RecordingFor('effects/particles');
  const Config = `DungeonGfxScale = ${Options.Scale};\nXBRZScale = 0;\n`;
  await page.route('**/ivan-page.js', async Route => {
    const Response = await Route.fetch();
    const Mount = `\n;(Module.preRun ||= []).push(() => {
      Module.FS.mkdirTree('/ivan');
      Module.FS.writeFile('/ivan/ivan.conf', ${JSON.stringify(Config)});
      Module.FS.writeFile('/particles.rec', ${JSON.stringify(Recording)});
    });\n`;
    await Route.fulfill({ response: Response, body: await Response.text() + Mount });
  }, { times: 1 });

  const Finished = page.waitForEvent('console', {
    predicate: Message => Message.text().startsWith('harness: replay of /particles.rec exhausted')
  });
  await page.goto('/play/?saves=off&sfx=off&music=off&record=off&visual-seed=6818'
                  + `&replay=/particles.rec&webgl=${WebGL ? 'on' : 'off'}`);
  await Finished;
  await expect(page.locator('#fault')).toBeHidden();
  return page.evaluate(() => globalThis.particleOracle);
}

async function Attach(Info: TestInfo, Oracle: Oracle) {
  await Info.attach('particles.json', { body: JSON.stringify(Oracle, null, 2), contentType: 'application/json' });
}

function RGB565(Color: number): number {
  const R = Math.floor((Color >>> 11) * 255 / 31);
  const G = Math.floor(((Color >>> 5) & 63) * 255 / 63);
  const B = Math.floor((Color & 31) * 255 / 31);
  return (R << 16) | (G << 8) | B;
}

for(const Scale of [1, 2] as const) {
  test(`immediate and batched particles match software and clear at ${Scale}× dungeon scale`, async ({ page, context }, Info) => {
    const GL = await Capture(page, true, { Scale });
    await Attach(Info, GL);
    expect(GL.frames.map(Frame => Frame.tiles)).toEqual([1, 9]);
    if(Scale === 1) {
      expect(GL.frames[0]!.covered).toContain(true);
      expect(GL.frames[1]!.covered).toContain(false);
    }
    for(const Frame of GL.frames) {
      expect(Frame.compatible).toBe(Scale === 1);
      expect(Frame.visible).toBe(Scale === 1);
      expect(Frame.points).toHaveLength(10 * Frame.tiles);
      const Colors = Frame.points.map(Point => RGB565(Point.color));
      expect(Frame.composed).toEqual(Colors);
      expect(Frame.base).toEqual(Colors);
      expect(Frame.cleanup?.composed.map((Color, I) => Color === Colors[I])).toEqual(Colors.map(() => false));
      expect(Frame.cleanup?.base.map((Color, I) => Color === Colors[I])).toEqual(Colors.map(() => false));
    }
    const Software = await Capture(await context.newPage(), false, { Scale, Reference: GL.frames });
    expect(Software.samples).toEqual(GL.frames.map(Frame => Frame.composed));
  });
}

test('losing the map during a batched particle effect keeps that exact frame', async ({ page }, Info) => {
  const GL = await Capture(page, true, { Scale: 1, Lose: true });
  await Attach(Info, GL);
  const Batch = GL.frames[1]!;
  expect(Batch.covered).toContain(false);
  const Colors = Batch.points.map(Point => RGB565(Point.color));
  expect(Batch.composed).toEqual(Colors);
  expect(Batch.loss).toEqual({ sameFrame: true, base: Colors });
  await expect(page.locator('#map-canvas')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => globalThis.ivanMapView.stats().failure)).toContain('context lost');
});
