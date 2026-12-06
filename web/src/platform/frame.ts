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
  const SDL = document.querySelector<HTMLCanvasElement>('#canvas')!;
  const Canvas = document.querySelector<HTMLCanvasElement>('#software-canvas')!;
  const Profile = Query.Setting('mapprofile') === 'on';
  const Samples: { convert: number; paint: number }[] = [];
  let Enabled = false;
  let Failed = false;
  let Route: 'page' | 'sdl' | null = null;
  let PagePresents = 0;
  let SDLPresents = 0;
  let Context: CanvasRenderingContext2D | null = null;
  let Staging: CanvasRenderingContext2D | null = null;
  let Colors: Uint32Array | undefined;
  let Image: ImageData | undefined;
  let Bytes: Uint32Array | undefined;

  Canvas.addEventListener('contextlost', () => {
    Failed = true;
  });
  Canvas.addEventListener('contextrestored', () => {
    Failed = false;
    if(Route === 'page')
      Route = null;
  });

  return {
    enable(Choice: boolean): void {
      Enabled = Choice;
      Failed = false;
    },

    present(Pixels: Uint16Array, W: number, H: number, Linear: boolean): boolean {
      if(!Enabled || Failed)
        return false;
      const Start = Profile ? performance.now() : 0;
      try {
        Context ??= Canvas.getContext('2d', { alpha: false });
        if(!Context || Context.isContextLost?.())
          throw Error('Canvas 2D is unavailable');
        if(!Image || Image.width !== W || Image.height !== H) {
          Image = Context.createImageData(W, H);
          // The Wasm pixels and the browser's RGBA word stores are little-endian.
          Bytes = new Uint32Array(Image.data.buffer);
        }
        Colors ??= Palette();
        const Out = Bytes!;
        for(let I = 0; I < Pixels.length; I++)
          Out[I] = Colors[Pixels[I]!]!;
        const Paint = Profile ? performance.now() : 0;

        const Width = SDL.width || W, Height = SDL.height || H;
        if(Canvas.width !== Width)
          Canvas.width = Width;
        if(Canvas.height !== Height)
          Canvas.height = Height;
        if(Width === W && Height === H) {
          Context.putImageData(Image, 0, 0);
        } else {
          Staging ??= document.createElement('canvas').getContext('2d', { alpha: false });
          if(!Staging || Staging.isContextLost?.())
            throw Error('Canvas 2D scaling is unavailable');
          if(Staging.canvas.width !== W)
            Staging.canvas.width = W;
          if(Staging.canvas.height !== H)
            Staging.canvas.height = H;
          Staging.putImageData(Image, 0, 0);
          Context.imageSmoothingEnabled = Linear;
          Context.drawImage(Staging.canvas, 0, 0, Width, Height);
        }

        if(Profile && Samples.length < 4096)
          Samples.push({ convert: Paint - Start, paint: performance.now() - Paint });
        PagePresents++;
        if(Route !== 'page') {
          Canvas.hidden = false;
          Route = 'page';
        }
        return true;
      } catch(Error_) {
        Failed = true;
        console.warn('ivanFrame: using the SDL presenter', Error_);
        return false;
      }
    },

    needsPresent(): boolean {
      return (Enabled && !Failed ? 'page' : 'sdl') !== Route;
    },

    sdlPresented(): void {
      SDLPresents++;
      if(Route !== 'sdl') {
        Canvas.hidden = true;
        Route = 'sdl';
      }
    },

    stats() {
      return { route: Route, pagePresents: PagePresents, sdlPresents: SDLPresents, samples: Samples.slice() };
    }
  };
}
