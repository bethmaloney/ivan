import * as Query from '../platform/query.ts';
import { Inside, Renderer, Require } from './renderer.ts';
import type { Control, Rect } from './renderer.ts';

const Windows = 3;
const DefaultCrop: Rect = [480, 240, 112, 32];
const MaxPixels = 8192;

interface Difference {
  x: number;
  y: number;
  software: number;
  shadow: number;
}

interface Frame {
  render: number;
  commands: number;
  flushes: number;
  sourceVersions: number;
  aliasCuts: number;
  compared: number;
  undefinedPixels: number;
  retained: number;
  retainedNonzero: number;
  priorityAdmittedPixels: number;
  priorityRejectedPixels: number;
  mismatches: number;
  firstMismatch: Difference | null;
  softwareHash: string;
  shadowHash: string;
}

interface Counts {
  commands: number;
  flushes: number;
  sourceVersions: number;
  aliasCuts: number;
}

function ReadReference(Heap: Uint16Array, Address: number, Width: number, [X, Y, W, H]: Rect): Uint16Array {
  const Crop = new Uint16Array(W * H);
  for(let Row = 0; Row < H; Row++) {
    const Start = (Address >>> 1) + (Y + Row) * Width + X;
    Crop.set(Heap.subarray(Start, Start + W), Row * W);
  }
  return Crop;
}

function Digest(Pixels: Uint16Array, Stride: number): string {
  let Hash = 0x811c9dc5;
  for(let I = 0; I < Pixels.length; I += Stride) {
    const Word = Pixels[I]!;
    Hash = Math.imul(Hash ^ (Word & 255), 0x01000193);
    Hash = Math.imul(Hash ^ (Word >>> 8), 0x01000193);
  }
  return (Hash >>> 0).toString(16).padStart(8, '0');
}

function CropSetting(): Rect {
  const Value = Query.Setting('mapcrop');
  if(Value === null)
    return DefaultCrop;
  Require(/^\d+,\d+,\d+,\d+$/.test(Value), 'mapcrop must be x,y,width,height');
  const [X, Y, W, H] = Value.split(',').map(Number) as [number, number, number, number];
  Require([X, Y, W, H].every(Number.isSafeInteger) && W > 0 && H > 0 && W * H <= MaxPixels,
          'mapcrop exceeds the 8192-pixel limit or is empty');
  return [X, Y, W, H];
}

export function Install() {
  const Pick = Query.Setting('mapcompare');
  let First = -1;
  let Crop = DefaultCrop;
  let Mode: Control = 'exact';
  let Status: 'off' | 'waiting' | 'capturing' | 'complete' | 'unsupported' = 'off';
  let Failure: { render: number | null; command: number; reason: string } | null = null;
  let GPU: Renderer | null = null;
  let Driver: string | null = null;
  let Scene: string | null = null;
  let Render: number | null = null;
  let Width = 0;
  let Previous: Uint16Array | null = null;
  let Touched: Uint8Array | null = null;
  let Counts = NewCounts();
  const Frames: Frame[] = [];

  function NewCounts(): Counts {
    return { commands: 0, flushes: 0, sourceVersions: 0, aliasCuts: 0 };
  }

  function Release(): void {
    GPU?.close();
    GPU = null;
    Previous = Touched = null;
  }

  function Fail(Error_: unknown): false {
    Status = 'unsupported';
    Failure = { render: Render, command: Counts.commands, reason: String(Error_) };
    Release();
    return false;
  }

  function At(I: number): { x: number; y: number } {
    return { x: Crop[0] + I % Crop[2], y: Crop[1] + Math.floor(I / Crop[2]) };
  }

  if(Pick !== null && Pick !== 'off') {
    try {
      Require(/^\d+$/.test(Pick) && Number(Pick) <= 0x7ffffffc, 'mapcompare must be a render index');
      Crop = CropSetting();
      const Control = Query.Setting('mapcontrol') ?? 'exact';
      Require(Control === 'exact' || Control === 'unlit' || Control === 'no-priority' || Control === 'discard-map',
              'unknown mapcontrol');
      Mode = Control;
      First = Number(Pick);
      Status = 'waiting';
    } catch(Error_) {
      Fail(Error_);
    }
  }

  return {
    firstRender: () => First,

    begin(Index: number, W: number, H: number, TW: number, TH: number, Planes: number,
          Dungeon: number, Level: number, CX: number, CY: number,
          X: number, Y: number, LogicalW: number, LogicalH: number, Heap: Uint16Array, Address: number): boolean {
      if(Status !== 'waiting' && Status !== 'capturing')
        return false;
      Render = Index;
      Counts = NewCounts();
      try {
        Require(Index === First + Frames.length, 'a requested dungeon render was skipped');
        Require(!(Planes & 2), 'map with a priority plane is outside this comparison');
        const Key = [W, H, TW, TH, Planes, Dungeon, Level, CX, CY].join(',');
        Require(!Scene || Scene === Key, 'level, camera, or bitmap geometry changed');
        Require(Inside(Crop, [X, Y, LogicalW, LogicalH]) && Inside(Crop, [0, 0, W, H]), 'crop outside live dungeon map');
        Width = W;
        Scene = Key;
        if(Previous) {
          // Audit intervening off-list writes; no software words initialize a GPU target.
          const Before = ReadReference(Heap, Address, Width, Crop);
          const Changed = Before.findIndex((Word, I) => Word !== Previous?.[I]);
          if(Changed !== -1) {
            const Pos = At(Changed);
            throw new Error(`software crop changed between renders at (${Pos.x},${Pos.y}): ${Previous[Changed]} → ${Before[Changed]}`);
          }
        }
        GPU ??= new Renderer([W, H], [TW, TH], !!(Planes & 1), Mode);
        Driver = GPU.driver;
        GPU.begin(Crop);
        Touched = new Uint8Array(Crop[2] * Crop[3]);
        Status = 'capturing';
        return true;
      } catch(Error_) {
        return Fail(Error_);
      }
    },

    flush(): void {
      Counts.flushes++;
    },

    draw(Op: string, Source: number, Dest: number, SX: number, SY: number, X: number, Y: number,
         W: number, H: number, Arg: number, Color: number, Custom: number, SW: number, SH: number,
         Image: number, Alpha: number, Priority: number, Heap: Uint8Array): boolean {
      if(!GPU || !Touched)
        return false;
      Counts.commands++;
      try {
        const Box = GPU.draw({
          op: Op, source: Source, dest: Dest, src: [SX, SY], dst: [X, Y, W, H], arg: Arg, color: Color,
          custom: Custom, sourceSize: [SW, SH], image: Image >>> 0, alpha: Alpha >>> 0, priority: Priority >>> 0
        }, Heap);
        if(Image)
          Counts.sourceVersions++;
        if(Box) {
          const [Left, Top, Width, Height] = Crop;
          const X0 = Math.max(Box[0], Left) - Left;
          const X1 = Math.min(Box[0] + Box[2], Left + Width) - Left;
          const Y0 = Math.max(Box[1], Top);
          const Y1 = Math.min(Box[1] + Box[3], Top + Height);
          if(X1 > X0)
            for(let Y = Y0; Y < Y1; Y++)
              Touched.fill(1, (Y - Top) * Width + X0, (Y - Top) * Width + X1);
        }
        return true;
      } catch(Error_) {
        return Fail(Error_);
      }
    },

    cut(Reason: string): boolean {
      if(Reason !== 'source alias')
        return Fail(Reason);
      Counts.aliasCuts++;
      return true;
    },

    end(Heap: Uint16Array, Address: number): void {
      if(!GPU || !Touched || Render === null)
        return;
      try {
        const Output = GPU.read(Crop);
        const Software = ReadReference(Heap, Address, Width, Crop);
        const Result: Frame = {
          render: Render, ...Counts, compared: 0, undefinedPixels: 0, retained: 0, retainedNonzero: 0,
          priorityAdmittedPixels: 0, priorityRejectedPixels: 0,
          mismatches: 0, firstMismatch: null, softwareHash: Digest(Software, 1), shadowHash: Digest(Output, 4)
        };
        for(let I = 0; I < Software.length; I++) {
          const Flags = Output[4 * I + 2]!;
          if(!(Flags & 1)) {
            Result.undefinedPixels++;
            continue;
          }
          Result.compared++;
          if(Previous && !Touched[I]) {
            Result.retained++;
            if(Software[I])
              Result.retainedNonzero++;
          }
          if(Touched[I] && (Flags & 2))
            Result.priorityAdmittedPixels++;
          if(Touched[I] && (Flags & 4))
            Result.priorityRejectedPixels++;
          if(Output[4 * I] !== Software[I]) {
            Result.mismatches++;
            Result.firstMismatch ??= { ...At(I), software: Software[I]!, shadow: Output[4 * I]! };
          }
        }
        Previous = Software;
        Frames.push(Result);
        if(Frames.length === Windows) {
          Status = 'complete';
          Release();
        }
      } catch(Error_) {
        Fail(Error_);
      }
    },

    stats: () => ({ status: Status, mode: Mode, crop: Crop, driver: Driver, failure: Failure, frames: Frames.slice() })
  };
}
