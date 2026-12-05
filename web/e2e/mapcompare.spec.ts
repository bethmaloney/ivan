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

async function Replay(page: Page, Query: string, Corpus = 'autoplay-2000'): Promise<void> {
  const Recording = await readFile(new URL(`../../tools/corpora/${Corpus}.rec`, import.meta.url), 'utf8');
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

test('live SDL dungeon matches three consecutive offscreen WebGL2 renders', async ({ page }, Info) => {
  test.setTimeout(150_000);
  await Replay(page, 'mapcompare=3814');
  const Result = await ResultOf(page, Info);
  await expect(page.locator('#canvas')).toBeVisible();
  await Info.attach('SDL canvas', { body: await page.locator('#canvas').screenshot(), contentType: 'image/png' });
  expect(Result).toMatchObject({ status: 'complete', crop: [480, 240, 112, 32], failure: null });
  expect(Result.frames).toHaveLength(3);
  for(const [I, Frame] of Result.frames.entries()) {
    expect(Frame).toMatchObject({ render: 3814 + I, compared: 3584, undefinedPixels: 0, mismatches: 0,
                                  firstMismatch: null, priorityRejectedPixels: 0 });
    expect(Frame.priorityAdmittedPixels).toBeGreaterThan(0);
    expect(Frame.shadowHash).toBe(Frame.softwareHash);
  }
  expect(Result.frames[0]).toMatchObject({ commands: 178, flushes: 2, aliasCuts: 1, sourceVersions: 160,
                                          softwareHash: 'f2b83711' });
  expect(Result.frames[1]?.retained).toBe(768);
  expect(Result.frames[1]?.retainedNonzero).toBeGreaterThan(0);
  expect(Result.frames[2]?.softwareHash).not.toBe(Result.frames[0]?.softwareHash);
});

test('lighting control reports the first live pixel mismatch', async ({ page }, Info) => {
  await Replay(page, 'headless&mapcompare=3814&mapcontrol=unlit');
  const Result = await ResultOf(page, Info);
  expect(Result).toMatchObject({ status: 'complete', mode: 'unlit', failure: null });
  expect(Result.frames[0]).toMatchObject({
    compared: 3584, undefinedPixels: 0, softwareHash: 'f2b83711',
    firstMismatch: { x: 480, y: 240, software: 0x5225, shadow: 0x5a66 }
  });
  expect(Result.frames[0]?.mismatches).toBeGreaterThan(0);
});

test('discarding the previous map loses the carried pixels', async ({ page }, Info) => {
  await Replay(page, 'headless&mapcompare=3814&mapcontrol=discard-map');
  const Result = await ResultOf(page, Info);
  expect(Result).toMatchObject({ status: 'complete', mode: 'discard-map', failure: null });
  expect(Result.frames[0]).toMatchObject({ compared: 3584, mismatches: 0 });
  expect(Result.frames[1]).toMatchObject({ compared: 2816, undefinedPixels: 768, retained: 0 });
});

test('no opt-in leaves the map bridge dormant during a dungeon draw', async ({ page }) => {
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
  page.on('pageerror', Error_ => Errors.push(Error_.message));
  await Replay(page, 'draw-trace=/map-draws', 'noncombat');
  await expect.poll(() => page.evaluate(() => {
    try {
      return new TextDecoder().decode(globalThis.Module.FS?.readFile('/map-draws'));
    } catch {
      return '';
    }
  })).toContain('"render":4,');
  expect(await page.evaluate(() => globalThis.ivanMapCompare.stats()))
    .toMatchObject({ status: 'off', driver: null, failure: null, frames: [] });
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
