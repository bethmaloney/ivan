import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { Page, TestInfo } from '@playwright/test';
import { expect, test } from './page.ts';

test.use({
  launchOptions: {
    ...(process.env.IVAN_CHROMIUM ? { executablePath: process.env.IVAN_CHROMIUM } : {}),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  }
});

async function RecordingFor(Corpus: string): Promise<string> {
  return readFile(new URL(`../../tools/corpora/${Corpus}.rec`, import.meta.url), 'utf8');
}

async function Replay(page: Page, Query: string, Recording: string): Promise<void> {
  await page.route('**/ivan-page.js', async Route => {
    const Response = await Route.fetch();
    const Bundle = await Response.text();
    // Use the existing replay parser; only stage its input in MEMFS before main.
    const Mount = `\n;(Module.preRun ||= []).push(() => Module.FS.writeFile('/compare.rec', ${JSON.stringify(Recording)}));\n`;
    await Route.fulfill({ response: Response, body: Bundle + Mount });
  });
  await page.goto('/play/?record=off&sfx=off&music=off&replay=/compare.rec&' + Query);
}

async function ResultOf(page: Page, Info: TestInfo) {
  await page.waitForFunction(() => {
    const Status = globalThis.ivanMapCompare?.stats().status;
    return Status === 'complete' || Status === 'unsupported' || !document.querySelector<HTMLElement>('#fault')?.hidden;
  }, null, { timeout: 140_000 });
  const Result = await page.evaluate(() => globalThis.ivanMapCompare.stats());
  await Info.attach('map-comparison.json', { body: JSON.stringify(Result, null, 2), contentType: 'application/json' });
  await expect(page.locator('#fault')).toBeHidden();
  return Result;
}

test('backdrop copies skip the map interior without changing the SDL frame on WebGL loss', async ({ page }) => {
  await page.addInitScript(() => {
    const LoseContext = new URLSearchParams(location.search).get('webgl') === 'on';
    const Frames: { resets: number; skipped: number; hash: number }[] = [];
    let View: typeof globalThis.ivanMapView;
    Object.defineProperty(globalThis, 'ivanMapView', {
      get: () => View,
      set(Next: typeof View) {
        View = Next;
        const Present = Next.present;
        Next.present = (...Args) => {
          const Resets = Args[6] ?? 0, Skipped = Args[8] ?? 0;
          if(Resets > (Frames.at(-1)?.resets ?? 0)) {
            // Sample the actual SDL canvas after its swap, before composing WebGL.
            const Source = document.querySelector<HTMLCanvasElement>('#canvas')!.toDataURL();
            let Hash = 2166136261;
            for(let I = 0; I < Source.length; ++I)
              Hash = Math.imul(Hash ^ Source.charCodeAt(I), 16777619);
            if(LoseContext && Skipped > (Frames.at(-1)?.skipped ?? 0))
              document.querySelector<HTMLCanvasElement>('#map-canvas')!.getContext('webgl2')!
                .getExtension('WEBGL_lose_context')!.loseContext();
            Frames.push({ resets: Resets, skipped: Skipped, hash: Hash });
          }
          Present(...Args);
        };
      }
    });
    Reflect.set(globalThis, 'testBackdropFrames', Frames);
  });

  const Recording = await RecordingFor('effects/beams');
  async function Run(WebGL: 'on' | 'off') {
    const Finished = page.waitForEvent('console', {
      predicate: Message => Message.text().startsWith('harness: replay of /compare.rec exhausted')
    });
    await Replay(page, `webgl=${WebGL}&mapprofile=on&wipesaves&visual-seed=6818&trace=/game`
      + '&frame-trace=/frames&draw-trace=/draws&state-trace=/state', Recording);
    await Finished;
    await expect(page.locator('#fault')).toBeHidden();
    return page.evaluate(() => {
      const Stats = globalThis.ivanMapView.stats();
      const Frames = Reflect.get(globalThis, 'testBackdropFrames') as { resets: number; skipped: number; hash: number }[];
      return {
        backdrop: Stats.backdrop, failure: Stats.failure,
        frames: Frames.map(({ resets, hash }) => ({ resets, hash })),
        traces: ['/frames', '/draws', '/game', '/state'].map(Path =>
          new TextDecoder().decode(globalThis.Module.FS?.readFile(Path)))
      };
    });
  }

  const SDL = await Run('off');
  const WebGL = await Run('on');
  expect(WebGL.failure).toContain('context lost');
  expect(WebGL.backdrop.resets).toBe(SDL.backdrop.resets);
  expect(SDL.backdrop.skippedPixels).toBe(0);
  expect(WebGL.backdrop.skippedPixels).toBeGreaterThan(0);
  expect(WebGL.backdrop.copiedPixels + WebGL.backdrop.skippedPixels).toBe(SDL.backdrop.copiedPixels);
  expect(new Set(SDL.frames.map(({ hash }) => hash)).size).toBeGreaterThan(1);
  expect(WebGL.frames).toEqual(SDL.frames);
  expect(WebGL.traces).toEqual(SDL.traces);
});

async function Sweep(page: Page, Info: TestInfo, Corpus: string, Recording: string) {
  const Started = performance.now();
  const Finished = page.waitForEvent('console', {
    predicate: Message => Message.text().startsWith('harness: replay of /compare.rec exhausted'),
    timeout: 160_000
  });
  await Replay(page, 'headless&mapcompare=all', Recording);
  await Finished;
  const Result = await page.evaluate(() => globalThis.ivanMapCompare.stats());
  const { frames, ...Summary } = Result;
  const Report = { corpus: Corpus, seconds: (performance.now() - Started) / 1000, ...Summary };
  console.log(JSON.stringify(Report));
  await Info.attach('map-comparison.json', {
    body: JSON.stringify({ ...Report, frames }, null, 2), contentType: 'application/json'
  });
  await expect(page.locator('#fault')).toBeHidden();
  expect(Result.status).toBe('complete');
  expect(Result.failure).toBeNull();
  expect(Result.total.renders).toBeGreaterThan(0);
  expect(Result.total).toMatchObject(Result.expected ?? { renders: -1 });
  expect(Result.unsupported).toEqual({});
  return Result;
}

for(const Corpus of ['noncombat', 'autoplay-200', 'autoplay-2000', 'pointer/map-and-menu']) {
  test(`whole map sweep: ${Corpus}`, async ({ page }, Info) => {
    test.setTimeout(180_000);
    const { total, firstMismatch } = await Sweep(page, Info, Corpus, await RecordingFor(Corpus));
    expect(firstMismatch).toBeNull();
    expect(total.exactRenders).toBe(total.renders);
    expect(total.matched).toBe(total.pixels);
  });
}

test('lightning and particle geometry reach the offscreen map between renders', async ({ page }, Info) => {
  const Wishes = (await RecordingFor('effects/beams')).trim().split('\n').slice(0, 59);
  // Keep the two wand wishes; zap both at the player before any teleport or fireball.
  const Zaps = Array.from('zA.zB.', (Key, Index) => `K ${58 + Index} 0 0 ${Key.charCodeAt(0)}`);
  const { effects } = await Sweep(page, Info, 'effects: lightning and acid rain',
                                 [...Wishes, ...Zaps, '# end keys=63', ''].join('\n'));
  for(const Kind of ['lightning', 'particles']) {
    expect(effects[Kind]?.draws).toBeGreaterThan(0);
    expect(effects[Kind]?.pixels).toBeGreaterThan(0);
    expect(effects[Kind]?.mismatches).toBe(0);
  }
});

const ControlRender = 3776;
const ControlCrop = [224, 256, 32, 32];
const ControlQuery = `mapcompare=${ControlRender}&mapcrop=${ControlCrop.join(',')}`;

test('live SDL dungeon matches three consecutive offscreen WebGL2 renders', async ({ page }, Info) => {
  test.setTimeout(150_000);
  await Replay(page, ControlQuery, await RecordingFor('autoplay-2000'));
  const Result = await ResultOf(page, Info);
  await expect(page.locator('#canvas')).toBeVisible();
  const Screenshot = Info.outputPath('sdl-canvas.png');
  await page.locator('#canvas').screenshot({ path: Screenshot });
  await Info.attach('SDL canvas', { path: Screenshot, contentType: 'image/png' });
  expect(Result).toMatchObject({ status: 'complete', crop: ControlCrop, failure: null });
  expect(Result.frames).toHaveLength(3);
  for(const [I, Frame] of Result.frames.entries()) {
    expect(Frame).toMatchObject({ render: ControlRender + I, compared: 1024, undefinedPixels: 0, mismatches: 0,
                                  firstMismatch: null, priorityRejectedPixels: 0 });
    expect(Frame.priorityAdmittedPixels).toBeGreaterThan(0);
    expect(Frame.shadowHash).toBe(Frame.softwareHash);
  }
  expect(Result.frames[0]).toMatchObject({ commands: 149, flushes: 2, aliasCuts: 1, sourceVersions: 131,
                                          softwareHash: '3d02c4c1' });
  expect(Result.frames[1]?.retained).toBe(512);
  expect(Result.frames[1]?.retainedNonzero).toBeGreaterThan(0);
  expect(Result.frames[2]?.softwareHash).not.toBe(Result.frames[0]?.softwareHash);
});

test('lighting control reports the first live pixel mismatch', async ({ page }, Info) => {
  await Replay(page, `headless&${ControlQuery}&mapcontrol=unlit`, await RecordingFor('autoplay-2000'));
  const Result = await ResultOf(page, Info);
  expect(Result).toMatchObject({ status: 'complete', mode: 'unlit', failure: null });
  expect(Result.frames[0]).toMatchObject({
    compared: 1024, undefinedPixels: 0, softwareHash: '3d02c4c1',
    firstMismatch: { x: 224, y: 256, software: 0x51e0, shadow: 0x5a66, command: { op: expect.any(String) } }
  });
  expect(Result.frames[0]?.mismatches).toBeGreaterThan(0);
});

test('discarding the previous map loses the carried pixels', async ({ page }, Info) => {
  await Replay(page, `headless&${ControlQuery}&mapcontrol=discard-map`, await RecordingFor('autoplay-2000'));
  const Result = await ResultOf(page, Info);
  expect(Result).toMatchObject({ status: 'complete', mode: 'discard-map', failure: null });
  expect(Result.frames[0]).toMatchObject({ compared: 1024, mismatches: 0 });
  expect(Result.frames[1]).toMatchObject({ compared: 512, undefinedPixels: 512, retained: 0 });
});

test('a fresh browser replay leaves the map bridge dormant during a dungeon draw', async ({ page }) => {
  await page.addInitScript(() => {
    const Original = OffscreenCanvas.prototype.getContext;
    OffscreenCanvas.prototype.getContext = new Proxy(Original, {
      apply(Target, Canvas, Args) {
        if(Args[0] === 'webgl2')
          throw new Error('offscreen WebGL2 requested without opt-in');
        return Reflect.apply(Target, Canvas, Args);
      }
    });
  });
  const Errors: string[] = [];
  const MapModules: string[] = [];
  page.on('pageerror', Error_ => Errors.push(Error_.message));
  page.on('request', Request => {
    if(Request.url().endsWith('/ivan-map-view.mjs'))
      MapModules.push(Request.url());
  });
  await Replay(page, 'draw-trace=/map-draws', await RecordingFor('noncombat'));
  await expect.poll(() => page.evaluate(() => {
    try {
      return new TextDecoder().decode(globalThis.Module.FS?.readFile('/map-draws'));
    } catch {
      return '';
    }
  })).toContain('"render":4,');
  expect(await page.evaluate(() => globalThis.ivanMapCompare.stats()))
    .toMatchObject({ status: 'off', driver: null, failure: null, frames: [] });
  expect(await page.evaluate(() => globalThis.ivanMapView.stats()))
    .toMatchObject({ enabled: false, status: 'off', visible: false, renders: 0 });
  expect(MapModules).toEqual([]);
  expect(Errors).toEqual([]);
});

test('priority fixture rejects only when both nibbles lose', async ({ page }) => {
  const Script = await build({
    entryPoints: [fileURLToPath(new URL('./mapcompare-priority.ts', import.meta.url))],
    bundle: true, write: false, format: 'iife', globalName: 'PriorityFixture'
  });
  await page.goto('/');
  await page.addScriptTag({ content: Script.outputFiles[0]!.text });
  const Result = await page.evaluate(() => {
    const { PriorityFixture } = globalThis as typeof globalThis & {
      PriorityFixture: typeof import('./mapcompare-priority.ts');
    };
    return { exact: PriorityFixture.Probe('exact'), ignored: PriorityFixture.Probe('no-priority') };
  });
  // Opaque green first, then alpha-255 blue: /256 floors blue to 30, not 31.
  // The fourth pixel is colour-keyed; it must stay green even with priority ignored.
  expect(Result.exact).toEqual([[0x07e0, 7], [0x001e, 3], [0x001e, 3], [0x07e0, 3]]);
  expect(Result.ignored).toEqual([[0x001e, 7], [0x001e, 3], [0x001e, 3], [0x07e0, 3]]);
});
