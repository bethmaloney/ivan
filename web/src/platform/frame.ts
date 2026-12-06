import * as Query from './query.ts';

function Palette(): Uint32Array {
  const Colors = new Uint32Array(65536);
  for(let Pixel = 0; Pixel < Colors.length; Pixel++) {
    const R = Math.floor((Pixel >>> 11) * 255 / 31);
    // SDL's RGB565 fast blit expands the two bytes separately, rounding each down.
    const G = Math.floor(((Pixel >>> 5) & 7) * 255 / 63) + Math.floor(((Pixel >>> 5) & 56) * 255 / 63);
    const B = Math.floor((Pixel & 31) * 255 / 31);
    Colors[Pixel] = (255 << 24) | (B << 16) | (G << 8) | R;
  }
  return Colors;
}

export function Install() {
  const Canvas = document.querySelector<HTMLCanvasElement>('#canvas')!;
  const Spare = document.querySelector<HTMLCanvasElement>('#frame-spare')!;
  const Fullscreen = document.querySelector<HTMLElement>('#frame')!;
  const Profile = Query.Setting('mapprofile') === 'on';
  const Samples: { convert: number; paint: number }[] = [];
  const Contexts = new Map<HTMLCanvasElement, CanvasRenderingContext2D>();
  const Unavailable = new Set<HTMLCanvasElement>();
  let Output: HTMLCanvasElement | null = null;
  let Width = 0, Height = 0;
  let PrimaryPresents = 0, SparePresents = 0;
  let Scale = 1;
  let Linear = false;
  let Staging: HTMLCanvasElement | undefined;
  let Colors: Uint32Array | undefined;
  let Image: ImageData | undefined;
  let Bytes: Uint32Array | undefined;

  function Watch(Surface: HTMLCanvasElement): HTMLCanvasElement {
    Surface.addEventListener('contextlost', () => {
      Unavailable.add(Surface);
      Paint();
    });
    Surface.addEventListener('contextrestored', () => {
      Unavailable.delete(Surface);
      Paint();
    });
    return Surface;
  }

  function Context(Surface: HTMLCanvasElement): CanvasRenderingContext2D | null {
    if(Unavailable.has(Surface))
      return null;
    const Ctx = Contexts.get(Surface) ?? Surface.getContext('2d', { alpha: false });
    if(!Ctx) {
      Unavailable.add(Surface);
      return null;
    }
    Contexts.set(Surface, Ctx);
    return Ctx.isContextLost?.() ? null : Ctx;
  }

  function Resize(Surface: HTMLCanvasElement, W: number, H: number): void {
    if(Surface.width !== W)
      Surface.width = W;
    if(Surface.height !== H)
      Surface.height = H;
  }

  function Paint(): boolean {
    if(!Image)
      return false;
    const W = Image.width, H = Image.height;
    let Target: HTMLCanvasElement | null = null;
    for(const Surface of [Canvas, Spare]) {
      // A lost context can restore between frames. The other canvas never takes input.
      if(Unavailable.has(Surface))
        continue;
      try {
        const Ctx = Context(Surface);
        if(!Ctx)
          continue;
        const DPR = devicePixelRatio * Scale;
        const SW = Math.max(1, Math.round(W * DPR)), SH = Math.max(1, Math.round(H * DPR));
        const Scaled = SW !== W || SH !== H;
        const Source = Scaled ? Context(Staging ??= Watch(document.createElement('canvas'))) : null;
        if(Source) {
          Resize(Source.canvas, W, H);
          Source.putImageData(Image, 0, 0);
          Resize(Surface, SW, SH);
          Ctx.imageSmoothingEnabled = Linear;
          Ctx.drawImage(Source.canvas, 0, 0, SW, SH);
        } else {
          Resize(Surface, W, H);
          Ctx.putImageData(Image, 0, 0);
        }
        Target = Surface;
        if(Surface === Canvas)
          PrimaryPresents++;
        else
          SparePresents++;
        break;
      } catch(Error_) {
        Unavailable.add(Surface);
        console.warn('ivanFrame: could not paint canvas', Error_);
      }
    }
    if(Target)
      Spare.hidden = Target !== Spare;
    const NewWidth = Target?.width ?? 0, NewHeight = Target?.height ?? 0;
    const Changed = NewWidth !== Width || NewHeight !== Height;
    Output = Target;
    Width = NewWidth;
    Height = NewHeight;
    if(Changed)
      dispatchEvent(new Event('ivan-frame-size'));
    return Target !== null;
  }

  Watch(Canvas);
  Watch(Spare);
  function WatchDPR(): void {
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => {
      WatchDPR();
      Paint();
    }, { once: true });
  }
  WatchDPR();

  const IsFullscreen = () => document.fullscreenElement === Fullscreen;
  async function ToggleFullscreen(): Promise<void> {
    const Request = IsFullscreen() ? document.exitFullscreen() : Fullscreen.requestFullscreen?.();
    await Request?.then(() => Canvas.focus(), () => {});
  }
  document.getElementById('full')!.addEventListener('click', () => void ToggleFullscreen());
  addEventListener('ivan-fullscreen', () => void ToggleFullscreen());

  return {
    configure(W: number, H: number, Smooth: boolean): void {
      Canvas.parentElement!.style.setProperty('--game-ratio', String(W / H));
      Linear = Smooth;
    },

    scale(Value: number): void {
      if(Value === Scale)
        return;
      Scale = Value;
      const Before = [Width, Height];
      Paint();
      if(Before[0] === Width && Before[1] === Height)
        dispatchEvent(new Event('ivan-frame-size'));
    },

    present(Pixels: Uint16Array, W: number, H: number): boolean {
      const Start = Profile ? performance.now() : 0;
      if(!Image || Image.width !== W || Image.height !== H) {
        Image = new ImageData(W, H);
        // Keep the converted frame for resize/restore, not a view into the Wasm heap.
        Bytes = new Uint32Array(Image.data.buffer);
      }
      Colors ??= Palette();
      const Out = Bytes!;
      for(let I = 0; I < Pixels.length; I++)
        Out[I] = Colors[Pixels[I]!]!;
      const Ready = Profile ? performance.now() : 0;
      const Painted = Paint();
      if(Painted && Profile && Samples.length < 4096)
        Samples.push({ convert: Ready - Start, paint: performance.now() - Ready });
      return Painted;
    },

    mapSize: () => Scale === 1 ? [Width, Height] as const : [0, 0] as const,
    isFullscreen: IsFullscreen,
    toggleFullscreen: ToggleFullscreen,

    stats() {
      const route = Output === Canvas ? 'canvas2d' : Output === Spare ? 'canvas2d-spare' : null;
      return { route, primaryPresents: PrimaryPresents, sparePresents: SparePresents, samples: Samples.slice() };
    }
  };
}
