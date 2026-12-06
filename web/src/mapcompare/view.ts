import * as Query from '../platform/query.ts';
import { Presenter } from './present.ts';
import { Inside, Renderer, Require } from './renderer.ts';
import type { Rect, Timings } from './renderer.ts';
import { Available, Select, Selection } from './setting.ts';
import { Show } from './status.ts';
import type { Status } from './status.ts';
import type { Fallback, MapTelemetry } from '../analytics/map.ts';

export { Renderer, UnsupportedDraw } from './renderer.ts';

const NoPixels = new Uint8Array(0);

export function Install(Activate: boolean, Telemetry?: MapTelemetry) {
  const SDL = document.querySelector<HTMLCanvasElement>('#canvas');
  const Button = document.querySelector<HTMLButtonElement>('#webgl-map');
  const Allowed = !!SDL && Available();
  const Profile = Query.Setting('mapprofile') === 'on';
  const Timing = Profile || !!(IVAN_POSTHOG_KEY && Telemetry);
  let Enabled = Activate || Selection() === 'on';
  if(Activate)
    Select(true);
  let Failure: string | null = null;
  let Canvas: HTMLCanvasElement | null = null;
  let GPU: Renderer | null = null;
  let Present: ReturnType<typeof Presenter> | null = null;
  let Format = '';
  let Crop: Rect | null = null;
  let Ready = false;
  let Renders = 0;
  let Presents = 0;
  let Backdrop = { resets: 0, copiedPixels: 0, skippedPixels: 0 };
  const GL: Timings = { upload: 0, submit: 0 };
  const Frames: { visible: boolean; sdlUpload: number; sdlSubmit: number; glUpload: number;
                  glSubmit: number; presentCpu: number; interval: number }[] = [];
  let Last = 0;
  let Reported: Status | undefined;

  function CurrentStatus(): Status {
    if(Failure)
      return 'failed';
    if(!Allowed)
      return 'unavailable';
    if(!Enabled)
      return 'off';
    if(Canvas && !Canvas.hidden)
      return 'active';
    return Ready ? 'software' : 'idle';
  }

  function Reason(State: Status): string | null {
    if(State === 'idle')
      return 'Waiting for the first map frame; menus use SDL';
    if(State === 'software')
      return 'The current frame uses the software renderer';
    return Failure;
  }

  function Update(): void {
    const Next = CurrentStatus();
    if(Reported === Next)
      return;
    Reported = Next;
    if(Button) {
      Button.disabled = !Allowed;
      Button.setAttribute('aria-pressed', String(Enabled && Allowed));
    }
    Show(Next, Reason(Next));
  }

  function Release(): void {
    const Old = Canvas;
    Canvas = null;
    Old?.remove();
    GPU?.close();
    GPU = null;
    Present = null;
    Ready = false;
  }

  function Fail(Error_: unknown, Kind?: Fallback): false {
    Failure = String(Error_);
    if(IVAN_POSTHOG_KEY)
      Telemetry?.fallback(Kind ?? 'render_failure');
    Release();
    Update();
    return false;
  }

  Button?.addEventListener('click', (Event) => {
    Enabled = !Enabled;
    Failure = null;
    if(!Enabled) {
      if(IVAN_POSTHOG_KEY)
        Telemetry?.fallback('opt_out');
      Release();
    }
    Select(Enabled);
    Update();
    if(Event.detail > 0)
      SDL?.focus();
  });
  Update();

  const Stream = {
    firstRender(): number {
      return Enabled && Allowed && !Failure ? -2 : -1;
    },

    begin(_Render: number, W: number, H: number, TW: number, TH: number, Planes: number,
          _World: number, X: number, Y: number, Width: number, Height: number): boolean {
      if(Stream.firstRender() !== -2 || !SDL)
        return false;
      Ready = false;
      let Creating = false;
      try {
        Crop = [X, Y, Width, Height];
        Require(Width > 0 && Height > 0 && Inside(Crop, [0, 0, W, H]), 'map rectangle outside the framebuffer');
        Require(!(Planes & 2), 'map has an unsupported priority plane');
        const Next = `${W},${H},${TW},${TH},${Planes}`;
        if(!GPU || Format !== Next) {
          if(IVAN_POSTHOG_KEY)
            Creating = true;
          Release();
          const New = document.createElement('canvas');
          New.id = 'map-canvas';
          New.className = 'map-view';
          New.hidden = true;
          New.setAttribute('aria-hidden', 'true');
          New.width = SDL.width;
          New.height = SDL.height;
          New.addEventListener('webglcontextlost', () => {
            if(Canvas === New)
              Fail('WebGL2 context lost; toggle WebGL off and on to retry', IVAN_POSTHOG_KEY ? 'context_loss' : undefined);
          });
          SDL.after(New);
          Canvas = New;
          GPU = new Renderer([W, H], [TW, TH], !!(Planes & 1), 'exact', New, Timing ? GL : undefined);
          Present = Presenter(GPU, Timing ? GL : undefined);
          if(IVAN_POSTHOG_KEY) {
            Creating = false;
            Telemetry?.driver(GPU.driver);
          }
          Format = Next;
        }
        GPU.begin(Crop);
        return true;
      } catch(Error_) {
        return Fail(Error_, IVAN_POSTHOG_KEY && Creating ? 'creation_failure' : undefined);
      }
    },

    flush(): void {},

    draw(Op: string, Source: number, Dest: number, SX: number, SY: number, X: number, Y: number,
         W: number, H: number, Arg: number, Color: number, Custom: number, SW: number, SH: number,
         Image: number, Alpha: number, Priority: number, Heap: Uint8Array, Backing: number): boolean {
      if(!GPU)
        return false;
      if(Backing === 2)
        return true;
      try {
        GPU.draw({
          op: Op, source: Source, dest: Dest, src: [SX, SY], dst: [X, Y, W, H],
          arg: Arg, color: Color, custom: Custom, sourceSize: [SW, SH],
          image: Image >>> 0, alpha: Alpha >>> 0, priority: Priority >>> 0
        }, Heap);
        return true;
      } catch(Error_) {
        return Fail(Error_);
      }
    },

    cut(Reason: string): boolean {
      return Reason === 'source alias' || Fail(Reason);
    },

    effect(_Kind: string, X: number, Y: number, Points: Int32Array, Color: number): void {
      if(!GPU)
        return;
      try {
        for(let I = 0; I < Points.length; I += 2)
          GPU.draw({ op: 'fill', source: 0, dest: 1, src: [0, 0], dst: [X + Points[I]!, Y + Points[I + 1]!, 1, 1],
                     arg: 0, color: Color, custom: 0, sourceSize: [0, 0], image: 0, alpha: 0, priority: 0 }, NoPixels);
      } catch(Error_) {
        Fail(Error_);
      }
    },

    end(): void {
      Ready = !!GPU;
      Renders++;
    },

    finish(): void {}
  };

  return {
    stream: Stream,
    tracking(): boolean { return Ready; },
    visible(): boolean { return !!Canvas && !Canvas.hidden && !!GPU && !GPU.gl.isContextLost(); },
    profile(): boolean { return Profile || !!(IVAN_POSTHOG_KEY && Telemetry?.active()); },

    present(Compatible: number, Mask: Uint8Array, Upload: number, Submit: number, Frame: number, Renders = 0,
            Resets = 0, CopiedPixels = 0, SkippedPixels = 0): void {
      if(Profile && Resets !== Backdrop.resets)
        Backdrop = { resets: Resets, copiedPixels: CopiedPixels, skippedPixels: SkippedPixels };
      let Visible = false;
      const Start = Profile ? performance.now() : 0;
      if(Canvas && SDL && Present && Crop && Ready) {
        try {
          if(Compatible) {
            if(Canvas.width !== SDL.width)
              Canvas.width = SDL.width;
            if(Canvas.height !== SDL.height)
              Canvas.height = SDL.height;
            Present(Crop, Mask, Canvas.width, Canvas.height);
            Presents++;
            Visible = true;
          }
          Canvas.hidden = !Visible;
          Update();
        } catch(Error_) {
          Fail(Error_);
        }
      }
      if(IVAN_POSTHOG_KEY)
        Telemetry?.present(Renders, Visible, Upload + (Visible ? GL.upload : 0), Submit + (Visible ? GL.submit : 0));
      if(Profile) {
        if(Frames.length < 4096) {
          const Now = performance.now();
          Frames.push({ visible: Visible, sdlUpload: Upload, sdlSubmit: Submit, glUpload: GL.upload,
                        glSubmit: GL.submit, presentCpu: Frame + Now - Start, interval: Last ? Now - Last : 0 });
          Last = Now;
        }
      }
      if(Timing)
        GL.upload = GL.submit = 0;
    },

    stats() {
      const State = CurrentStatus();
      return { enabled: Enabled && Allowed, status: State, reason: Reason(State),
               visible: State === 'active', failure: Failure,
               driver: GPU?.driver ?? null, renders: Renders, presents: Presents, crop: Crop, frames: Frames.slice(),
               backdrop: Backdrop };
    }
  };
}
