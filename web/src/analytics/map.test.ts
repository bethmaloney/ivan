import { test } from 'node:test';
import { deepStrictEqual, equal } from 'node:assert/strict';
import { Collect, Observe } from './map.ts';

test('a map session sends once and only after a map present', () => {
  let Time = 0;
  let Driver: string | null = 'SDL driver';
  const Map = Collect(() => Time, () => Driver);
  Map.present(0, false, 12, 12);
  equal(Map.finish(), null);
  equal(Map.active(), true);
  Map.fallback('opt_out');
  Map.present(2, false, 1, 8);
  Driver = null;
  Time = 5;
  Map.present(3, false, 4, 2);
  Time = 14;
  Map.present(5, false, 3, 0);
  Map.present(5, false, 30, 30);
  Time = 45;
  Map.present(6, false, 2, 4);
  deepStrictEqual(Map.finish(), {
    renderer: 'sdl', gpu: 'SDL driver', fallback: true, fallback_reason: 'opt_out',
    renders: 6, presents: 4, webgl_presents: 0,
    upload_median_ms: 2.5, upload_p95_ms: 4, submit_median_ms: 3, submit_p95_ms: 8,
    interval_median_ms: 7, interval_p95_ms: 9, interval_samples: 2
  });
  equal(Map.active(), false);
  Map.present(10, true, 0, 0);
  equal(Map.finish(), null);
});

test('a fallback retains the driver and separates SDL from visible WebGL timings', () => {
  let Time = 0;
  const Map = Collect(() => Time++);
  Map.driver('WebGL driver');
  Map.present(1, true, 10, 10);
  Map.present(2, true, 20, 20);
  Map.fallback('context_loss');
  Map.fallback('opt_out');
  Map.present(3, false, 1, 2);
  deepStrictEqual(Map.finish(), {
    renderer: 'sdl', gpu: 'WebGL driver', fallback: true, fallback_reason: 'context_loss',
    renders: 3, presents: 3, webgl_presents: 2,
    upload_median_ms: 1, upload_p95_ms: 1, submit_median_ms: 2, submit_p95_ms: 2,
    interval_median_ms: null, interval_p95_ms: null, interval_samples: 0
  });
});

test('only the most recent samples fill the timing window, not the counters', () => {
  let Time = 0;
  const Map = Collect(() => Time++);
  for(let I = 1; I <= 1025; I++)
    Map.present(I, true, I, 0);
  const Props = Map.finish();
  equal(Props?.renderer, 'webgl');
  equal(Props?.presents, 1025);
  equal(Props?.interval_samples, 1024);
  equal(Props?.upload_median_ms, 513.5);
  equal(Props?.upload_p95_ms, 974);
  equal(Props?.fallback, false);
});

test('a software-covered frame does not switch an active WebGL session to SDL', () => {
  const Map = Collect(() => 0);
  Map.present(1, true, 3, 4);
  Map.present(2, false, 1, 2);
  const Props = Map.finish();
  equal(Props?.renderer, 'webgl');
  equal(Props?.upload_median_ms, 3);
  equal(Props?.presents, 2);
});

test('hide, pagehide and runtime exit share a single send', () => {
  const Page = new EventTarget();
  const Tab = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const Exits: number[] = [];
  const Runtime = { onExit: (Status: number) => void Exits.push(Status) };
  const Originals = Object.getOwnPropertyDescriptors(globalThis);
  for(const [Name, Value] of Object.entries({ document: Tab, Module: Runtime, addEventListener: Page.addEventListener.bind(Page) }))
    Object.defineProperty(globalThis, Name, { configurable: true, value: Value });
  try {
    for(const Finish of [
      () => {
        Tab.visibilityState = 'hidden';
        Tab.dispatchEvent(new Event('visibilitychange'));
      },
      () => Page.dispatchEvent(new Event('pagehide')),
      () => Runtime.onExit(0)
    ]) {
      let Reports = 0;
      const Map = Observe(() => { Reports++; });
      Tab.visibilityState = 'visible';
      Tab.dispatchEvent(new Event('visibilitychange'));
      Page.dispatchEvent(new Event('pagehide'));
      equal(Reports, 0);
      Map.present(1, true, 1, 1);
      Tab.dispatchEvent(new Event('visibilitychange'));
      equal(Reports, 0);
      Finish();
      equal(Reports, 1);
      Page.dispatchEvent(new Event('pagehide'));
      Runtime.onExit(4);
      equal(Reports, 1);
    }
    deepStrictEqual(Exits, [4, 4, 0, 4]);
  } finally {
    for(const Name of ['document', 'Module', 'addEventListener']) {
      if(Originals[Name])
        Object.defineProperty(globalThis, Name, Originals[Name]);
      else
        Reflect.deleteProperty(globalThis, Name);
    }
  }
});

test('a lost map reports the page-owned base and does not mix its SDL timings', () => {
  let Time = 0;
  const Map = Collect(() => ++Time);
  Map.present(1, false, 3, 4);
  Map.present(2, true, 5, 6, 1);
  Map.fallback('context_loss');
  Map.present(3, false, 0, 0, 2);
  Map.present(4, false, 0, 0, 3);
  const Props = Map.finish();
  equal(Props?.renderer, 'canvas2d');
  equal(Props?.fallback_reason, 'context_loss');
  equal(Props?.webgl_presents, 1);
  equal(Props?.upload_median_ms, 0);
  equal(Props?.submit_median_ms, 2.5);
  equal(Props?.interval_samples, 1);
});
