import { GLDriver } from '../platform/gl-driver.ts';

export type Fallback = 'opt_out' | 'context_loss' | 'creation_failure' | 'load_failure' | 'render_failure';

const Capacity = 1024;

function Samples() {
  const Values = new Float32Array(Capacity);
  let Count = 0;
  return {
    add(Value: number): void {
      Values[Count++ % Capacity] = Value;
    },
    stats() {
      const Used = Math.min(Count, Capacity);
      if(!Used)
        return { median: null, p95: null, count: 0 };
      const Sorted = Values.subarray(0, Used).sort();
      const Mid = Math.floor(Used / 2);
      return {
        median: (Sorted[Mid]! + Sorted[Math.floor((Used - 1) / 2)]!) / 2,
        p95: Sorted[Math.ceil(0.95 * Used) - 1]!,
        count: Used
      };
    }
  };
}

function Timings() {
  return { upload: Samples(), submit: Samples(), interval: Samples() };
}

export type MapTelemetry = ReturnType<typeof Collect>;
type Renderer = 'sdl' | 'canvas2d' | 'webgl';

export function Collect(Now: () => number, ReadSDLDriver: () => string | null = () => null) {
  const Sets = { sdl: Timings(), canvas2d: Timings(), webgl: Timings() };
  let Renders = 0;
  let Presents = 0;
  let WebGLPresents = 0;
  let UsingWebGL = false;
  let LastRenderer: Renderer = 'sdl';
  let LastSoftware: Renderer = 'sdl';
  let Last: number | null = null;
  let Reason: Fallback | null = null;
  let Driver: string | null = null;
  let Sent = false;

  return {
    active(): boolean { return !Sent; },
    fallback(Why: Fallback): void {
      if(Why !== 'opt_out' || Reason === null)
        Reason = Why;
      UsingWebGL = false;
    },
    driver(Name: string): void { Driver = Name; },

    present(Draws: number, GL: boolean, Upload: number, Submit: number, Page = -1): void {
      if(Sent)
        return;
      if(Draws <= Renders) {
        Last = null;
        return;
      }
      LastSoftware = Page >= 0 ? 'canvas2d' : 'sdl';
      const Renderer = GL ? 'webgl' : LastSoftware;
      const Set = Sets[Renderer];
      // Navigation can discard SDL's context before visibilitychange or pagehide.
      if(!Presents && Driver === null && Renderer === 'sdl')
        Driver = ReadSDLDriver();
      const Time = Now();
      Set.upload.add(Upload);
      Set.submit.add(Submit + Math.max(Page, 0));
      if(Last !== null && LastRenderer === Renderer)
        Set.interval.add(Time - Last);
      Last = Time;
      LastRenderer = Renderer;
      Renders = Draws;
      Presents++;
      if(GL) {
        UsingWebGL = true;
        WebGLPresents++;
      }
    },

    finish() {
      if(Sent || !Renders)
        return null;
      Sent = true;
      const Renderer = UsingWebGL ? 'webgl' : LastSoftware;
      const Set = Sets[Renderer];
      const Upload = Set.upload.stats();
      const Submit = Set.submit.stats();
      const Interval = Set.interval.stats();
      return {
        renderer: Renderer,
        gpu: Driver,
        fallback: Reason !== null,
        fallback_reason: Reason,
        renders: Renders,
        presents: Presents,
        webgl_presents: WebGLPresents,
        upload_median_ms: Upload.median,
        upload_p95_ms: Upload.p95,
        submit_median_ms: Submit.median,
        submit_p95_ms: Submit.p95,
        interval_median_ms: Interval.median,
        interval_p95_ms: Interval.p95,
        interval_samples: Interval.count
      };
    }
  };
}

function SDLDriver(): string | null {
  try {
    const GL = Module.ctx;
    return GL && !GL.isContextLost() ? GLDriver(GL) : null;
  } catch {
    return null;
  }
}

export function Observe(Send: (Props: NonNullable<ReturnType<MapTelemetry['finish']>>) => void): MapTelemetry {
  const Map = Collect(() => performance.now(), SDLDriver);
  const Finish = (): void => {
    const Props = Map.finish();
    if(Props)
      Send(Props);
  };
  document.addEventListener('visibilitychange', () => {
    if(document.visibilityState === 'hidden')
      Finish();
  });
  addEventListener('pagehide', Finish);
  const PriorExit = Module.onExit;
  Module.onExit = (Status) => {
    try {
      Finish();
    } finally {
      PriorExit?.(Status);
    }
  };
  return Map;
}
