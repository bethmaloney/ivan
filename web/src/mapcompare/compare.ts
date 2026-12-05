import * as Query from '../platform/query.ts';
import { Inside, Require } from './renderer.ts';
import type { Control, Draw, Rect, Renderer } from './renderer.ts';

export type Runtime = Pick<typeof import('./renderer.ts'), 'Renderer' | 'UnsupportedDraw'>;

const Windows = 3;
const ControlCrop: Rect = [480, 240, 112, 32];

interface Command {
  index: number;
  op: string;
  source: number;
  src: Draw['src'];
  dst: Rect;
  arg: number;
  color: number;
  custom: number;
}

interface Difference {
  render: number;
  x: number;
  y: number;
  software: number;
  shadow: number | null;
  command: Command | null;
}

function Counts() {
  return {
    renders: 0, exactRenders: 0, commands: 0, flushes: 0, sourceVersions: 0, aliasCuts: 0,
    worldRenders: 0, pixels: 0, compared: 0, matched: 0, mismatches: 0, undefinedPixels: 0,
    retained: 0, retainedNonzero: 0, priorityAdmittedPixels: 0, priorityRejectedPixels: 0
  };
}

type Counts = ReturnType<typeof Counts>;
type Frame = Omit<Counts, 'renders' | 'exactRenders' | 'worldRenders'> & {
  render: number;
  area: Rect;
  world: boolean;
  firstMismatch: Difference | null;
  softwareHash?: string;
  shadowHash?: string;
};

function Digest(Pixels: Uint16Array, Stride: number): string {
  let Hash = 0x811c9dc5;
  for(let I = 0; I < Pixels.length; I += Stride) {
    const Word = Pixels[I]!;
    Hash = Math.imul(Hash ^ (Word & 255), 0x01000193);
    Hash = Math.imul(Hash ^ (Word >>> 8), 0x01000193);
  }
  return (Hash >>> 0).toString(16).padStart(8, '0');
}

export function Install(Runtime?: Runtime) {
  const Pick = Query.Setting('mapcompare');
  const Sweep = Pick === 'all';
  let First = -1;
  let Crop: Rect | null = null;
  let Mode: Control = 'exact';
  let Status: 'off' | 'waiting' | 'capturing' | 'complete' | 'unsupported' = 'off';
  let Failure: { render: number | null; command: number; reason: string } | null = null;
  let Expected: { renders: number; commands: number } | null = null;
  let GPU: Renderer | null = null;
  let Driver: string | null = null;
  let Size: Draw['src'] = [0, 0];
  let TileSize: Draw['src'] = [0, 0];
  let TilePriority = false;
  let Area: Rect = [0, 0, 0, 0];
  let Render: number | null = null;
  let World = false;
  let FrameCounts = Counts();
  const Total = Counts();
  const Frames: Frame[] = [];
  const Ops: Record<string, number> = {};
  const BackingOps: Record<string, number> = {};
  const Unsupported: Record<string, number> = {};
  const Effects: Record<string, { draws: number; pixels: number; mismatches: number }> = {};
  let FirstMismatch: Difference | null = null;
  let FirstUnsupported: { render: number | null; op: string; reason: string } | null = null;
  let WorstFrame: Frame | null = null;
  let UntrackedBacking = false;
  let Stamps = new Uint32Array(0);
  const Commands: Command[] = [];

  function Fail(Error_: unknown): false {
    Status = 'unsupported';
    Failure = { render: Render, command: FrameCounts.commands, reason: String(Error_) };
    GPU?.close();
    GPU = null;
    return false;
  }

  function Note(Kind: string, Reason: string): void {
    Unsupported[Kind] = (Unsupported[Kind] ?? 0) + 1;
    FirstUnsupported ??= { render: Render, op: Kind, reason: Reason };
  }

  if(Pick !== null && Pick !== 'off') {
    try {
      Require(Sweep || (/^\d+$/.test(Pick) && Number(Pick) <= 0x7ffffffc),
              'mapcompare must be all or a starting render index');
      const Control = Query.Setting('mapcontrol') ?? 'exact';
      Require(Control === 'exact' || Control === 'unlit' || Control === 'no-priority' || Control === 'discard-map',
              'unknown mapcontrol');
      Mode = Control;
      if(!Sweep) {
        const Value = Query.Setting('mapcrop');
        if(Value === null)
          Crop = ControlCrop;
        else {
          Require(/^\d+,\d+,\d+,\d+$/.test(Value), 'mapcrop must be x,y,width,height');
          Crop = Value.split(',').map(Number) as unknown as Rect;
        }
      }
      First = Sweep ? -2 : Number(Pick);
      Status = 'waiting';
    } catch(Error_) {
      Fail(Error_);
    }
  }

  function NewGPU(): Renderer {
    Require(Runtime, 'the WebGL2 interpreter did not load');
    const Renderer_ = new Runtime.Renderer(Size, TileSize, TilePriority, Mode);
    Driver = Renderer_.driver;
    return Renderer_;
  }

  return {
    firstRender: () => First,

    begin(Index: number, W: number, H: number, TW: number, TH: number, Planes: number,
          IsWorld: number, X: number, Y: number, Width: number, Height: number): boolean {
      if(Status === 'complete' || Status === 'unsupported')
        return false;
      try {
        Render = Index;
        Require(Index === (Sweep ? 0 : First) + Total.renders, `unexpected render index: ${Index}`);
        Area = Crop ?? [X, Y, Width, Height];
        World = !!IsWorld;
        FrameCounts = Counts();
        Commands.length = 0;
        Require(Inside(Area, [0, 0, W, H]), `map area outside the framebuffer: ${Area}`);
        Require(!(Planes & 2), 'map has an unsupported priority plane');
        if(Size[0] !== W || Size[1] !== H || TileSize[0] !== TW || TileSize[1] !== TH
           || TilePriority !== !!(Planes & 1)) {
          GPU?.close();
          GPU = null;
          Size = [W, H];
          TileSize = [TW, TH];
          TilePriority = !!(Planes & 1);
        }
        const New = !GPU;
        GPU ??= NewGPU();
        GPU.begin(Sweep ? [0, 0, W, H] : Area);
        if(New && Sweep && Mode !== 'discard-map')
          GPU.draw({
            op: 'clear', source: 0, dest: 1, src: [0, 0], dst: [0, 0, W, H], arg: 0, color: 0,
            custom: 0, sourceSize: [0, 0], image: 0, alpha: 0, priority: 0
          }, new Uint8Array(0));
        if(Stamps.length !== Area[2] * Area[3])
          Stamps = new Uint32Array(Area[2] * Area[3]);
        else
          Stamps.fill(0);
        Status = 'capturing';
        return true;
      } catch(Error_) {
        return Fail(Error_);
      }
    },

    flush(): void {
      FrameCounts.flushes++;
    },

    draw(Op: string, Source: number, Dest: number, SX: number, SY: number, X: number, Y: number,
         W: number, H: number, Arg: number, Color: number, Custom: number, SW: number, SH: number,
         Image: number, Alpha: number, Priority: number, Heap: Uint8Array, Backing: number): boolean {
      if(!GPU)
        return false;
      const Index = Backing ? BackingOps : Ops;
      if(!Backing)
        FrameCounts.commands++;
      Index[Op] = (Index[Op] ?? 0) + 1;
      if(UntrackedBacking)
        return true;
      const D: Draw = {
        op: Op, source: Source, dest: Dest, src: [SX, SY], dst: [X, Y, W, H], arg: Arg, color: Color,
        custom: Custom, sourceSize: [SW, SH], image: Image >>> 0, alpha: Alpha >>> 0, priority: Priority >>> 0
      };
      try {
        const Box = GPU.draw(D, Heap);
        if(Image && !Backing)
          FrameCounts.sourceVersions++;
        if(Box && !Backing) {
          const [Left, Top, Width, Height] = Area;
          const X0 = Math.max(Box[0], Left) - Left;
          const X1 = Math.min(Box[0] + Box[2], Left + Width) - Left;
          const Y0 = Math.max(Box[1], Top);
          const Y1 = Math.min(Box[1] + Box[3], Top + Height);
          if(X1 > X0 && Y1 > Y0) {
            Commands.push({ index: FrameCounts.commands, op: Op, source: Source, src: D.src, dst: D.dst,
                            arg: Arg, color: Color, custom: Custom });
            for(let Row = Y0; Row < Y1; Row++)
              Stamps.fill(Commands.length, (Row - Top) * Width + X0, (Row - Top) * Width + X1);
          }
        }
      } catch(Error_) {
        if(!Runtime || !(Error_ instanceof Runtime.UnsupportedDraw))
          return Fail(Error_);
        Note(Op, String(Error_));
      }
      return true;
    },

    cut(Reason: string): boolean {
      if(Reason === 'source alias')
        FrameCounts.aliasCuts++;
      else {
        Note(Reason, Reason);
        // A later source may derive from the software map; never upload it.
        UntrackedBacking = true;
      }
      return true;
    },

    effect(Kind: string, X: number, Y: number, Points: Int32Array, Color: number,
           Heap: Uint16Array, Address: number): void {
      if(!GPU || UntrackedBacking)
        return;
      try {
        const Box: Rect = [X, Y, 16, 16];
        Require(Inside(Box, [0, 0, ...Size]), `effect tile outside the framebuffer: ${Box}`);
        const Effect = Effects[Kind] ??= { draws: 0, pixels: 0, mismatches: 0 };
        const Draw: Draw = {
          op: 'fill', source: 0, dest: 1, src: [0, 0], dst: [0, 0, 1, 1], arg: 0, color: Color,
          custom: 0, sourceSize: [0, 0], image: 0, alpha: 0, priority: 0
        };
        const Empty = new Uint8Array(0);
        for(let I = 0; I < Points.length; I += 2)
          GPU.draw({ ...Draw, dst: [X + Points[I]!, Y + Points[I + 1]!, 1, 1] }, Empty);
        const Output = GPU.read(Box);
        Effect.draws++;
        Effect.pixels += Points.length / 2;
        for(let I = 0; I < Points.length; I += 2) {
          const DX = Points[I]!, DY = Points[I + 1]!;
          const Software = Heap[(Address >>> 1) + (Y + DY) * Size[0] + X + DX];
          if(Output[(DY * 16 + DX) * 4] !== Software)
            Effect.mismatches++;
        }
      } catch(Error_) {
        Note(Kind, String(Error_));
      }
    },

    end(Heap: Uint16Array, Address: number): void {
      if(!GPU || Render === null)
        return;
      try {
        const [Left, Top, Width, Height] = Area;
        const Output = GPU.read(Area);
        const { renders: _R, exactRenders: _E, worldRenders: _W, ...Metrics } = FrameCounts;
        const Result: Frame = { render: Render, area: Area, world: World, ...Metrics, firstMismatch: null };
        const Sample = Sweep ? null : new Uint16Array(Stamps.length);
        Result.pixels = Stamps.length;
        for(let Row = 0, I = 0; Row < Height; Row++) {
          let Ref = (Address >>> 1) + (Top + Row) * Size[0] + Left;
          for(let Column = 0; Column < Width; Column++, I++, Ref++) {
            const Software = Heap[Ref]!;
            const Flags = Output[4 * I + 2]!;
            const Shadow = UntrackedBacking || !(Flags & 1) ? null : Output[4 * I]!;
            if(Sample)
              Sample[I] = Software;
            if(Shadow === null)
              Result.undefinedPixels++;
            else {
              Result.compared++;
              if(!Stamps[I] && Total.renders) {
                Result.retained++;
                if(Software)
                  Result.retainedNonzero++;
              }
              if(Stamps[I] && (Flags & 2))
                Result.priorityAdmittedPixels++;
              if(Stamps[I] && (Flags & 4))
                Result.priorityRejectedPixels++;
              if(Shadow === Software)
                Result.matched++;
              else
                Result.mismatches++;
            }
            if(Shadow !== Software)
              Result.firstMismatch ??= { render: Render, x: Left + Column, y: Top + Row,
                                         software: Software, shadow: Shadow, command: Commands[Stamps[I]! - 1] ?? null };
          }
        }
        if(Sample) {
          Result.softwareHash = Digest(Sample, 1);
          Result.shadowHash = Digest(Output, 4);
          Frames.push(Result);
        } else if(Result.firstMismatch && Frames.length < 8) {
          Frames.push(Result);
        }
        for(const Key of Object.keys(Metrics) as (keyof typeof Metrics)[])
          Total[Key] += Result[Key];
        Total.renders++;
        Total.worldRenders += Number(World);
        Total.exactRenders += Number(!Result.firstMismatch);
        FirstMismatch ??= Result.firstMismatch;
        if(Result.firstMismatch && (!WorstFrame || Result.mismatches > WorstFrame.mismatches))
          WorstFrame = Result;
        if(!Sweep && Total.renders === Windows) {
          Status = 'complete';
          GPU.close();
          GPU = null;
        }
      } catch(Error_) {
        Fail(Error_);
      }
    },

    finish(Renders: number, Draws: number): void {
      Expected = { renders: Renders, commands: Draws };
      if(Status === 'capturing') {
        Status = 'complete';
        GPU?.close();
        GPU = null;
      }
    },

    stats: () => ({ status: Status, mode: Mode, crop: Crop, driver: Driver, failure: Failure, expected: Expected,
                    total: { ...Total }, firstMismatch: FirstMismatch, ops: { ...Ops },
                    unsupported: { ...Unsupported }, firstUnsupported: FirstUnsupported, backingOps: { ...BackingOps },
                    effects: structuredClone(Effects), worstFrame: WorstFrame, frames: Frames.slice() })
  };
}
