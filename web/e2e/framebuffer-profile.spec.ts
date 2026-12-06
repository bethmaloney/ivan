import { createHash } from 'node:crypto';
import { RefuseMap } from './live.ts';
import { expect, test } from './page.ts';
import { RecordingFor, Replay } from './replay.ts';

test.use({
  launchOptions: {
    ...(process.env.IVAN_CHROMIUM ? { executablePath: process.env.IVAN_CHROMIUM } : {}),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  }
});

function Stats(Values: number[]) {
  const Sorted = Values.toSorted((A, B) => A - B);
  return {
    count: Sorted.length,
    totalMs: Sorted.reduce((Sum, Time) => Sum + Time, 0),
    medianMs: Sorted[Math.ceil(Sorted.length * 0.5) - 1] ?? null,
    p95Ms: Sorted[Math.ceil(Sorted.length * 0.95) - 1] ?? null
  };
}

test('profile matched software and map presentation workloads', async ({ context }, Info) => {
  test.skip(process.env.IVAN_FRAME_PROFILE !== '1', 'set IVAN_FRAME_PROFILE=1 to record timings');
  test.setTimeout(240_000);
  const Corpus = 'autoplay-200';
  const Recording = await RecordingFor(Corpus);
  const Runs = [];
  for(const Name of ['page-opt-out', 'page-software', 'page-webgl'] as const) {
    const Page = await context.newPage();
    if(Name === 'page-software')
      await RefuseMap(Page);
    const Finished = Page.waitForEvent('console', {
      predicate: Message => Message.text().startsWith('harness: replay of /compare.rec exhausted'),
      timeout: 60_000
    });
    const Start = performance.now();
    await Replay(Page, `webgl=${Name === 'page-opt-out' ? 'off' : 'on'}&mapprofile=on&wipesaves&visual-seed=6818`
      + '&trace=/game&state-trace=/state', Recording);
    const End = (await Finished).text();
    const Elapsed = performance.now() - Start;
    await expect(Page.locator('#fault')).toBeHidden();
    const { map, frame, traces } = await Page.evaluate(() => ({
      map: globalThis.ivanMapView.stats(),
      frame: globalThis.ivanFrame.stats(),
      traces: ['/game', '/state'].map(Path => new TextDecoder().decode(globalThis.Module.FS?.readFile(Path)))
    }));
    await Page.close();

    expect(frame.route).toBe('canvas2d');
    expect(frame.sparePresents).toBe(0);
    expect(frame.primaryPresents).toBeGreaterThan(0);
    expect(map.frames.length).toBeGreaterThan(0);
    if(Name === 'page-webgl')
      expect(map.presents).toBeGreaterThan(0);
    if(Name === 'page-software')
      expect(map.failure).toContain('WebGL2 unavailable');
    const Summary = {
      corpus: Corpus, name: Name, replay: End, elapsedMs: Elapsed, primaryPresents: frame.primaryPresents,
      sparePresents: frame.sparePresents, mapPresents: map.presents, mapDriver: map.driver,
      gameAndStateSHA256: traces.map(Trace => createHash('sha256').update(Trace).digest('hex')),
      pageConvert: Stats(frame.samples.map(Sample => Sample.convert)),
      pagePaint: Stats(frame.samples.map(Sample => Sample.paint)),
      presentCpu: Stats(map.frames.map(Sample => Sample.presentCpu)),
      mapUpload: Stats(map.frames.filter(Sample => Sample.visible).map(Sample => Sample.glUpload)),
      mapSubmit: Stats(map.frames.filter(Sample => Sample.visible).map(Sample => Sample.glSubmit))
    };
    Runs.push(Summary);
    await Info.attach(Name + '-profile.json', {
      body: JSON.stringify({ ...Summary, samples: frame.samples, frames: map.frames }, null, 2),
      contentType: 'application/json'
    });
  }
  for(const Run of Runs)
    expect(Run.gameAndStateSHA256).toEqual(Runs[0]!.gameAndStateSHA256);
  console.log(JSON.stringify(Runs, null, 2));
});
