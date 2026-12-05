const Vertex = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const Fragment = `#version 300 es
precision highp int;
uniform highp usampler2D source, before;
uniform ivec2 origin, dest, stepX, stepY, stride;
uniform ivec4 edges;
uniform int color, alphaValue, light, kind, flags, control;
layout(location=0) out highp uvec4 pixel;

ivec3 rgb565(uint c) {
  return ivec3(c >> 11, (c >> 5) & 63u, c & 31u);
}

bool hline(ivec2 at, int y, bool wide) {
  int dy = abs(at.y - y);
  int cap = wide && dy == 0 ? 1 : 0;
  return dy <= int(wide) && at.x >= edges.x - cap && at.x <= edges.z + cap;
}

bool vline(ivec2 at, int x, bool wide) {
  int dx = abs(at.x - x);
  int cap = wide && dx == 0 ? 1 : 0;
  return dx <= int(wide) && at.y >= edges.y - cap && at.y <= edges.w + cap;
}

void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  uvec4 old = texelFetch(before, at, 0);
  pixel = old;
  if (kind == 1) {
    pixel.ga = uvec2(uint(color), 1u);
    pixel.b &= 1u;
    return;
  }
  if (kind == 3 || kind == 4) {
    bool wide = alphaValue != 0;
    if (kind == 3 || hline(at, edges.y, wide) || hline(at, edges.w, wide)
                  || vline(at, edges.x, wide) || vline(at, edges.z, wide))
      pixel.rb = uvec2(uint(color), 1u);
    return;
  }

  ivec2 offset = at - dest;
  ivec2 from = origin + offset.x * stepX + offset.y * stepY;
  if (stride.x != 0) {
    int i = at.y * stride.y + at.x;
    from = ivec2(i % stride.x, i / stride.x);
  }
  uvec4 raw = kind == 2 ? uvec4(uint(color), 0, uint(alphaValue), 0)
                       : texelFetch(source, from, 0);
  bool dynamicSource = (flags & 16) != 0;
  bool defined = !dynamicSource || (raw.b & 1u) != 0u;
  uint coverage = dynamicSource ? raw.b & 6u : 0u;
  bool masked = (flags & 1) != 0;
  if (masked && !defined) {
    pixel.b &= ~1u;
    if ((flags & 8) != 0) pixel.a = 0u;
    return;
  }
  if (masked && raw.r == uint(color)) return;
  if ((flags & 8) != 0) {
    coverage |= old.b & 6u;
    bool sourcePriorityKnown = !dynamicSource || raw.a != 0u;
    bool testKnown = sourcePriorityKnown && old.a != 0u;
    bool reject = (raw.g & 15u) < (old.g & 15u) && (raw.g & 240u) < (old.g & 240u);
    if (testKnown) coverage |= reject ? 4u : 2u;
    if (control != 2 && !testKnown) {
      pixel.b = coverage;
      pixel.a = 0u;
      return;
    }
    if (control != 2 && reject) {
      pixel.b = coverage | (old.b & 1u);
      return;
    }
    pixel.ga = uvec2(raw.g, uint(sourcePriorityKnown));
  }

  ivec3 c = rgb565(raw.r);
  if ((flags & 2) != 0 && control != 1) {
    ivec3 levels = ivec3((light >> 18) & 63, (light >> 9) & 127, (light >> 2) & 63);
    c = clamp(c + levels - ivec3(32, 64, 32), ivec3(0), ivec3(31, 63, 31));
  }
  if ((flags & 4) != 0) {
    ivec3 d = rgb565(old.r);
    int a = int(raw.b);
    c = d + (((c - d) * a) >> 8);
    defined = (a == 0 || defined) && (old.b & 1u) != 0u;
  }
  pixel.rb = uvec2(uint((c.r << 11) | (c.g << 5) | c.b), coverage | (defined ? 1u : 0u));
}`;

type Point = readonly [number, number];
export type Rect = readonly [number, number, number, number];
export type Control = 'exact' | 'unlit' | 'no-priority' | 'discard-map';

interface Surface {
  texture: WebGLTexture;
  fb: WebGLFramebuffer;
}

interface Target {
  size: Point;
  priority: boolean;
  state: Surface;
  work: Surface;
}

export interface Draw {
  op: string;
  source: number;
  dest: number;
  src: Point;
  dst: Rect;
  arg: number;
  color: number;
  custom: number;
  sourceSize: Point;
  image: number;
  alpha: number;
  priority: number;
}

const Mask = 1, Light = 2, Alpha = 4, Priority = 8, Dynamic = 16;
const Flags = new Map([
  ['blit', 0], ['lum', Light], ['mask', Mask], ['lummask', Light | Mask],
  ['alphamask', Alpha | Mask], ['alphalum', Alpha | Light | Mask],
  ['pri', Priority | Light | Mask], ['alphapri', Priority | Alpha | Light | Mask],
  ['fast', 0], ['fastpos', 0], ['pixel', Alpha | Light],
  ['fillpri', 0], ['fill', 0], ['clear', 0], ['rect', 0]
]);

const Zero = [0, 0] as const;
const UnitX = [1, 0] as const;
const UnitY = [0, 1] as const;
const Uniforms = ['source', 'before', 'origin', 'dest', 'stepX', 'stepY', 'stride', 'edges', 'color', 'alphaValue',
                  'light', 'kind', 'flags', 'control'] as const;

export class UnsupportedDraw extends Error {}

function RequireDraw(Condition: unknown, Message: string): asserts Condition {
  if(!Condition)
    throw new UnsupportedDraw(Message);
}

export function Require(Condition: unknown, Message: string): asserts Condition {
  if(!Condition)
    throw new Error(Message);
}

export function Inside([X, Y, W, H]: Rect, [Left, Top, Width, Height]: Rect): boolean {
  return W > 0 && H > 0 && X >= Left && Y >= Top && X + W <= Left + Width && Y + H <= Top + Height;
}

function CropTo([X, Y, W, H]: Rect, [Width, Height]: Point): Rect | null {
  const Left = Math.max(X, 0), Top = Math.max(Y, 0);
  const Right = Math.min(X + W, Width), Bottom = Math.min(Y + H, Height);
  return Left < Right && Top < Bottom ? [Left, Top, Right - Left, Bottom - Top] : null;
}

function ClipBlit([SX, SY]: Point, [X, Y, W, H]: Rect, [SW, SH]: Point, [TW, TH]: Point): Rect | null {
  const DX = Math.max(0, -SX, -X), DY = Math.max(0, -SY, -Y);
  W = Math.min(W, SW - SX, TW - X) - DX;
  H = Math.min(H, SH - SY, TH - Y) - DY;
  return W > 0 && H > 0 ? [X + DX, Y + DY, W, H] : null;
}

interface Region {
  box: Rect;
  origin: Point;
}

function TransformBlit([X, Y, W, H]: Rect, [SX, SY]: Point, Transform: number, [TW, TH]: Point) {
  const Rotate = !!(Transform & 4), Mirror = !!(Transform & 1), Flip = !!(Transform & 2);
  const ReverseX = Rotate ? !Mirror : Mirror;
  const DX = ReverseX ? -1 : 1, DY = Flip ? -1 : 1;
  const StepX: Point = Rotate ? [0, DX] : [DX, 0];
  const StepY: Point = Rotate ? [DY, 0] : [0, DY];
  const Width = Rotate ? H : W, Height = Rotate ? W : H;
  const Left = X + (ReverseX ? W - Width : 0);
  const Top = Y + (Flip ? H - Height : 0);
  const Regions: Region[] = [];
  // FeLib clips before rotating, then steps through the flat bitmap, even across row boundaries.
  const First = Math.floor(Left / TW), Last = Math.floor((Left + Width - 1) / TW);
  for(let I = First; I <= Last; I++) {
    const RowShift = ReverseX ? Last - (I - First) : I;
    const Start = Math.max(Left, RowShift * TW);
    const End = Math.min(Left + Width, (RowShift + 1) * TW);
    const Box: Rect = [Start - RowShift * TW, Top + RowShift, End - Start, Height];
    RequireDraw(Inside(Box, [0, 0, TW, TH]), 'transformed blit writes outside destination storage');
    const U = ReverseX ? Left + Width - 1 - Start : Start - Left;
    const V = Flip ? Height - 1 : 0;
    Regions.push({ box: Box, origin: Rotate ? [SX + V, SY + U] : [SX + U, SY + V] });
  }
  return { Regions, StepX, StepY };
}

function Overlaps([X, Y, W, H]: Rect, [SX, SY, SW, SH]: Rect): boolean {
  return X < SX + SW && SX < X + W && Y < SY + SH && SY < Y + H;
}

function SelfBlit(Regions: Region[], Box: Rect, StepX: Point, StepY: Point, TW: number): Region[] {
  if(!Regions.some(R => Overlaps(R.box, Box)))
    return Regions;
  if(Regions.length === 1 && Regions[0]!.box[0] === Box[0] && Regions[0]!.box[1] === Box[1] &&
     StepX[0] === 1 && StepY[1] === 1)
    return Regions;

  // Native loops read the live source row by row, which matters on overlapping self blits.
  const Pixels: Region[] = [];
  for(const { box: [X, Y, W, H], origin: [SX, SY] } of Regions)
    for(let V = 0; V < H; V++)
      for(let U = 0; U < W; U++)
        Pixels.push({
          box: [X + U, Y + V, 1, 1],
          origin: [SX + U * StepX[0] + V * StepY[0], SY + U * StepX[1] + V * StepY[1]]
        });
  return Pixels.sort((A, B) => (A.origin[1] - B.origin[1]) * TW + A.origin[0] - B.origin[0]);
}

function FastRows(X: number, Y: number, [SW, SH]: Point, [TW, TH]: Point): Region[] {
  if(Inside([X, Y, SW, SH], [0, 0, TW, TH]))
    return [{ box: [X, Y, SW, SH], origin: Zero }];

  const First = Y * TW + X;
  RequireDraw(Y >= 0 && Y + SH <= TH && First >= 0 && First + (SH - 1) * TW + SW <= TW * TH,
              'fastpos blit writes outside destination storage');
  const Regions: Region[] = [];
  for(let V = 0; V < SH; V++) {
    for(let U = 0; U < SW;) {
      const At = First + V * TW + U;
      const Column = At % TW, W = Math.min(SW - U, TW - Column);
      Regions.push({ box: [Column, Math.floor(At / TW), W, 1], origin: [U, V] });
      U += W;
    }
  }
  return Regions;
}

export function Link(GL: WebGL2RenderingContext, Code: string) {
  const Program = GL.createProgram();
  Require(Program, 'could not allocate WebGL2 program');
  for(const [Type, Source] of [[GL.VERTEX_SHADER, Vertex], [GL.FRAGMENT_SHADER, Code]] as const) {
    const Shader = GL.createShader(Type);
    Require(Shader, 'could not allocate WebGL2 shader');
    GL.shaderSource(Shader, Source);
    GL.compileShader(Shader);
    Require(GL.getShaderParameter(Shader, GL.COMPILE_STATUS), GL.getShaderInfoLog(Shader) ?? 'shader compilation failed');
    GL.attachShader(Program, Shader);
    GL.deleteShader(Shader);
  }
  GL.linkProgram(Program);
  Require(GL.getProgramParameter(Program, GL.LINK_STATUS), GL.getProgramInfoLog(Program) ?? 'shader link failed');
  return Program;
}

function Texture(GL: WebGL2RenderingContext, Size: Point, Data?: Uint16Array): WebGLTexture {
  const Tex = GL.createTexture();
  Require(Tex, 'could not allocate WebGL2 texture');
  GL.bindTexture(GL.TEXTURE_2D, Tex);
  GL.texStorage2D(GL.TEXTURE_2D, 1, GL.RGBA16UI, ...Size);
  GL.texParameteri(GL.TEXTURE_2D, GL.TEXTURE_MIN_FILTER, GL.NEAREST);
  GL.texParameteri(GL.TEXTURE_2D, GL.TEXTURE_MAG_FILTER, GL.NEAREST);
  if(Data)
    GL.texSubImage2D(GL.TEXTURE_2D, 0, 0, 0, ...Size, GL.RGBA_INTEGER, GL.UNSIGNED_SHORT, Data);
  return Tex;
}

const Empty = new Uint32Array(4);

function MakeTarget(GL: WebGL2RenderingContext, Size: Point, HasPriority: boolean): Target {
  function Plane(): Surface {
    const Tex = Texture(GL, Size);
    const FB = GL.createFramebuffer();
    Require(FB, 'could not allocate WebGL2 framebuffer');
    GL.bindFramebuffer(GL.FRAMEBUFFER, FB);
    GL.framebufferTexture2D(GL.FRAMEBUFFER, GL.COLOR_ATTACHMENT0, GL.TEXTURE_2D, Tex, 0);
    Require(GL.checkFramebufferStatus(GL.FRAMEBUFFER) === GL.FRAMEBUFFER_COMPLETE, 'RGBA16UI framebuffer incomplete');
    GL.clearBufferuiv(GL.COLOR, 0, Empty);
    return { texture: Tex, fb: FB };
  }
  return { size: Size, priority: HasPriority, state: Plane(), work: Plane() };
}

function Upload(GL: WebGL2RenderingContext, D: Draw, [SX, SY, W, H]: Rect,
                F: number, Heap: Uint8Array): WebGLTexture {
  const [SW, SH] = D.sourceSize;
  const Pixels = SW * SH;
  function InHeap(Address: number, Bytes: number): boolean {
    return Address > 0 && Address + Bytes <= Heap.buffer.byteLength;
  }
  RequireDraw(D.image % 2 === 0 && InHeap(D.image, Pixels * 2) &&
              (!(F & Alpha) || InHeap(D.alpha, Pixels)) &&
              (!(F & Priority) || InHeap(D.priority, Pixels)), `source planes outside WASM memory: ${D.op}`);
  const RGB = new Uint16Array(Heap.buffer, D.image, Pixels);
  const AlphaPlane = F & Alpha ? new Uint8Array(Heap.buffer, D.alpha, Pixels) : null;
  const PriorityPlane = F & Priority ? new Uint8Array(Heap.buffer, D.priority, Pixels) : null;
  const Data = new Uint16Array(W * H * 4);
  for(let Y = 0; Y < H; Y++) {
    for(let X = 0; X < W; X++) {
      const Src = (SY + Y) * SW + SX + X;
      const Dest = (Y * W + X) * 4;
      Data[Dest] = RGB[Src]!;
      Data[Dest + 1] = PriorityPlane?.[Src] ?? 0;
      Data[Dest + 2] = AlphaPlane?.[Src] ?? 0;
    }
  }
  return Texture(GL, [W, H], Data);
}

export interface Timings {
  upload: number;
  submit: number;
}

export class Renderer {
  readonly driver: string;
  readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly uniforms: Record<typeof Uniforms[number], WebGLUniformLocation | null>;
  private readonly map: Target;
  private readonly tile: Target;
  private readonly dummy: WebGLTexture;
  private readonly control: Control;
  private readonly timings: Timings | undefined;

  constructor(MapSize: Point, TileSize: Point, TilePriority: boolean, Mode: Control,
              Canvas?: HTMLCanvasElement, Profile?: Timings) {
    Require(Canvas || typeof OffscreenCanvas !== 'undefined', 'OffscreenCanvas unavailable');
    const GL = (Canvas ?? new OffscreenCanvas(1, 1)).getContext('webgl2', {
      alpha: true, antialias: false, depth: false, stencil: false
    });
    Require(GL, Canvas ? 'WebGL2 unavailable' : 'offscreen WebGL2 unavailable');
    this.gl = GL;
    this.control = Mode;
    this.timings = Profile;
    try {
      const Program = this.program = Link(GL, Fragment);
      GL.useProgram(Program);
      GL.bindVertexArray(GL.createVertexArray());
      GL.disable(GL.BLEND);
      GL.disable(GL.DITHER);
      this.uniforms = Object.fromEntries(Uniforms.map(Name => [Name, GL.getUniformLocation(Program, Name)])) as
        Record<typeof Uniforms[number], WebGLUniformLocation | null>;
      this.map = MakeTarget(GL, MapSize, false);
      this.tile = MakeTarget(GL, TileSize, TilePriority);
      this.dummy = Texture(GL, [1, 1]);
      const Debug = GL.getExtension('WEBGL_debug_renderer_info');
      this.driver = String(GL.getParameter(Debug?.UNMASKED_RENDERER_WEBGL ?? GL.RENDERER));
    } catch(Error_) {
      this.close();
      throw Error_;
    }
  }

  begin([X, Y, W, H]: Rect): void {
    const GL = this.gl;
    GL.bindFramebuffer(GL.DRAW_FRAMEBUFFER, this.tile.state.fb);
    GL.clearBufferuiv(GL.COLOR, 0, Empty);
    GL.bindFramebuffer(GL.DRAW_FRAMEBUFFER, this.map.state.fb);
    if(this.control === 'discard-map') {
      GL.clearBufferuiv(GL.COLOR, 0, Empty);
      return;
    }
    // Only the audited crop can carry state from another render.
    const [Width, Height] = this.map.size;
    GL.enable(GL.SCISSOR_TEST);
    for(const Box of [[0, 0, Width, Y], [0, Y + H, Width, Height - Y - H],
                      [0, Y, X, H], [X + W, Y, Width - X - W, H]] as const) {
      GL.scissor(Box[0], Box[1], Box[2], Box[3]);
      GL.clearBufferuiv(GL.COLOR, 0, Empty);
    }
    GL.disable(GL.SCISSOR_TEST);
  }

  draw(D: Draw, Heap: Uint8Array): Rect | null {
    const Start = this.timings ? performance.now() : 0;
    const GL = this.gl, U = this.uniforms;
    const Target = D.dest === 1 ? this.map : D.dest === 2 ? this.tile : null;
    const Source = D.source === 1 ? this.map : D.source === 2 ? this.tile : null;
    let F = Flags.get(D.op);
    RequireDraw(Target && F !== undefined, `unsupported command ${D.op} (target ${D.dest})`);
    RequireDraw(D.source === 0 || Source, `unsupported source role ${D.source}`);

    const Kind = D.op === 'fillpri' ? 1 : D.op === 'pixel' ? 2 :
      D.op === 'rect' ? 4 : D.op === 'fill' || D.op === 'clear' ? 3 : 0;
    const [TW, TH] = Target.size;
    const Full: Rect = [0, 0, TW, TH];
    const [DX, DY, DW, DH] = D.dst;
    let Edges: Rect = Full;
    let Regions: Region[];
    let StepX: Point = UnitX, StepY: Point = UnitY, Stride: Point = Zero;
    let UploadBox: Rect | null = null;
    if(Kind) {
      let Box: Rect | null;
      if(Kind === 1 || D.op === 'clear') {
        RequireDraw(Kind !== 1 || Target.priority, 'fillpri without a priority destination');
        Box = Full;
      } else if(Kind === 2) {
        const At = DY * TW + DX;
        RequireDraw(DY >= 0 && DY < TH && At >= 0 && At < TW * TH, 'pixel writes outside destination storage');
        Box = [At % TW, Math.floor(At / TW), 1, 1];
      } else if(Kind === 4) {
        const L = Math.min(DX, DW), R = Math.max(DX, DW);
        const T = Math.min(DY, DH), B = Math.max(DY, DH);
        const Pad = D.custom ? 1 : 0;
        Edges = [L, T, R, B];
        Box = CropTo([L - Pad, T - Pad, R - L + 1 + 2 * Pad, B - T + 1 + 2 * Pad], Target.size);
      } else {
        Box = CropTo(D.dst, Target.size);
      }
      if(!Box)
        return null;
      Regions = [{ box: Box, origin: Zero }];
    } else {
      RequireDraw(Source || D.image, `missing source: ${D.op}`);
      const SourceSize = Source?.size ?? D.sourceSize;
      const [SW, SH] = SourceSize;
      RequireDraw(SW > 0 && SH > 0, `invalid source size: ${D.op} ${SourceSize}`);
      if(Source || !D.alpha)
        F &= ~Alpha;
      if(!(Source ? Source.priority : D.priority) || !Target.priority)
        F &= ~Priority;
      if(Source)
        F |= Dynamic;
      if(D.op === 'fast') {
        // The full overload copies a flat RGB prefix, not a rectangle using the two row strides.
        const Pixels = SW * SH;
        RequireDraw(Pixels <= TW * TH, 'fast blit writes outside destination storage');
        const Rows = Math.floor(Pixels / TW), Tail = Pixels % TW;
        Stride = [SW, TW];
        Regions = [];
        if(Rows)
          Regions.push({ box: [0, 0, TW, Rows], origin: Zero });
        if(Tail)
          Regions.push({ box: [0, Rows, Tail, 1], origin: Zero });
        UploadBox = [0, 0, SW, SH];
      } else if(D.op === 'fastpos') {
        Regions = FastRows(DX, DY, SourceSize, Target.size);
        UploadBox = [0, 0, SW, SH];
      } else {
        const Transform = D.op === 'blit' || D.op === 'mask' ? D.arg & 7 : 0;
        const Box = ClipBlit(D.src, D.dst, SourceSize, Target.size);
        if(!Box)
          return null;
        const SX = D.src[0] + Box[0] - DX, SY = D.src[1] + Box[1] - DY;
        UploadBox = [SX, SY, Box[2], Box[3]];
        const Transformed = TransformBlit(Box, Source ? [SX, SY] : Zero, Transform, Target.size);
        ({ Regions, StepX, StepY } = Transformed);
        if(Source === Target)
          Regions = SelfBlit(Regions, UploadBox, StepX, StepY, TW);
      }
    }

    GL.activeTexture(GL.TEXTURE0);
    // External pixels are uploaded at each command's flush, never cached by address.
    const Tex = !Source && UploadBox ? Upload(GL, D, UploadBox, F, Heap) : null;
    const Uploaded = this.timings ? performance.now() : 0;
    GL.bindTexture(GL.TEXTURE_2D, Source?.state.texture ?? Tex ?? this.dummy);
    GL.activeTexture(GL.TEXTURE1);
    GL.bindTexture(GL.TEXTURE_2D, Target.state.texture);
    GL.uniform1i(U.source, 0);
    GL.uniform1i(U.before, 1);
    GL.uniform2i(U.stepX, ...StepX);
    GL.uniform2i(U.stepY, ...StepY);
    GL.uniform2i(U.stride, ...Stride);
    GL.uniform4i(U.edges, ...Edges);
    GL.uniform1i(U.color, Kind === 1 ? D.custom : D.color);
    GL.uniform1i(U.alphaValue, Kind === 2 || Kind === 4 ? D.custom : 0);
    GL.uniform1i(U.light, D.arg);
    GL.uniform1i(U.kind, Kind);
    GL.uniform1i(U.flags, F);
    GL.uniform1i(U.control, this.control === 'unlit' ? 1 : this.control === 'no-priority' ? 2 : 0);
    let Left = TW, Top = TH, Right = 0, Bottom = 0;
    for(const { box: Box, origin: From } of Regions) {
      const [X, Y, W, H] = Box;
      GL.bindFramebuffer(GL.DRAW_FRAMEBUFFER, Target.work.fb);
      // Logical row zero is GL row zero, so readPixels needs no vertical flip.
      GL.viewport(...Box);
      GL.uniform2i(U.origin, ...From);
      GL.uniform2i(U.dest, X, Y);
      GL.drawArrays(GL.TRIANGLES, 0, 3);
      GL.bindFramebuffer(GL.READ_FRAMEBUFFER, Target.work.fb);
      GL.bindFramebuffer(GL.DRAW_FRAMEBUFFER, Target.state.fb);
      GL.blitFramebuffer(X, Y, X + W, Y + H, X, Y, X + W, Y + H, GL.COLOR_BUFFER_BIT, GL.NEAREST);
      Left = Math.min(Left, X);
      Top = Math.min(Top, Y);
      Right = Math.max(Right, X + W);
      Bottom = Math.max(Bottom, Y + H);
    }
    if(Tex)
      GL.deleteTexture(Tex);
    if(this.timings) {
      this.timings.upload += Tex ? Uploaded - Start : 0;
      this.timings.submit += performance.now() - (Tex ? Uploaded : Start);
    }
    return Target === this.map && Kind !== 1 ? [Left, Top, Right - Left, Bottom - Top] : null;
  }

  compose(Draw: (Map: WebGLTexture) => void): void {
    Draw(this.map.state.texture);
    this.gl.useProgram(this.program);
  }

  read(Crop: Rect): Uint16Array {
    const GL = this.gl;
    const Data = new Uint16Array(Crop[2] * Crop[3] * 4);
    GL.bindFramebuffer(GL.READ_FRAMEBUFFER, this.map.state.fb);
    GL.readPixels(...Crop, GL.RGBA_INTEGER, GL.UNSIGNED_SHORT, Data);
    const Error_ = GL.getError();
    Require(Error_ === GL.NO_ERROR && !GL.isContextLost(), `WebGL2 readback failed (0x${Error_.toString(16)})`);
    return Data;
  }

  close(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
