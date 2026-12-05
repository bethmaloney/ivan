const Vertex = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const Fragment = `#version 300 es
precision highp int;
uniform highp usampler2D source, before;
uniform ivec2 origin, dest;
uniform int color, alphaValue, light, kind, flags, control;
layout(location=0) out highp uvec4 pixel;

ivec3 rgb565(uint c) {
  return ivec3(c >> 11, (c >> 5) & 63u, c & 31u);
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
  if (kind == 3) {
    pixel.rb = uvec2(uint(color), 1u);
    return;
  }

  uvec4 raw = kind == 2 ? uvec4(uint(color), 0, uint(alphaValue), 0)
                       : texelFetch(source, at - dest + origin, 0);
  bool dynamicSource = (flags & 16) != 0;
  bool defined = !dynamicSource || (raw.b & 1u) != 0u;
  uint coverage = dynamicSource ? raw.b & 6u : 0u;
  if ((flags & 1) != 0 && raw.r == uint(color)) return;
  if ((flags & 8) != 0) {
    coverage |= old.b & 6u;
    bool reject = (raw.g & 15u) < (old.g & 15u) && (raw.g & 240u) < (old.g & 240u);
    if (old.a != 0u) coverage |= reject ? 4u : 2u;
    if (reject && control != 2) {
      pixel.b = coverage | (old.a != 0u ? old.b & 1u : 0u);
      return;
    }
    pixel.ga = uvec2(raw.g, old.a);
    defined = defined && old.a != 0u;
  }

  ivec3 c = rgb565(raw.r);
  if ((flags & 2) != 0 && control != 1) {
    ivec3 offset = ivec3((light >> 18) & 63, (light >> 9) & 127, (light >> 2) & 63);
    c = clamp(c + offset - ivec3(32, 64, 32), ivec3(0), ivec3(31, 63, 31));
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
  ['fillpri', 0], ['fill', 0], ['clear', 0]
]);

const Uniforms = ['source', 'before', 'origin', 'dest', 'color', 'alphaValue',
                  'light', 'kind', 'flags', 'control'] as const;

export function Require(Condition: unknown, Message: string): asserts Condition {
  if(!Condition)
    throw new Error(Message);
}

export function Inside([X, Y, W, H]: Rect, [Left, Top, Width, Height]: Rect): boolean {
  return W > 0 && H > 0 && X >= Left && Y >= Top && X + W <= Left + Width && Y + H <= Top + Height;
}

function Setup(GL: WebGL2RenderingContext) {
  const Program = GL.createProgram();
  Require(Program, 'could not allocate WebGL2 program');
  for(const [Type, Code] of [[GL.VERTEX_SHADER, Vertex], [GL.FRAGMENT_SHADER, Fragment]] as const) {
    const Shader = GL.createShader(Type);
    Require(Shader, 'could not allocate WebGL2 shader');
    GL.shaderSource(Shader, Code);
    GL.compileShader(Shader);
    Require(GL.getShaderParameter(Shader, GL.COMPILE_STATUS), GL.getShaderInfoLog(Shader) ?? 'shader compilation failed');
    GL.attachShader(Program, Shader);
    GL.deleteShader(Shader);
  }
  GL.linkProgram(Program);
  Require(GL.getProgramParameter(Program, GL.LINK_STATUS), GL.getProgramInfoLog(Program) ?? 'shader link failed');
  GL.useProgram(Program);
  GL.bindVertexArray(GL.createVertexArray());
  GL.disable(GL.BLEND);
  GL.disable(GL.DITHER);
  return Object.fromEntries(Uniforms.map(Name => [Name, GL.getUniformLocation(Program, Name)])) as
    Record<typeof Uniforms[number], WebGLUniformLocation | null>;
}

function Texture(GL: WebGL2RenderingContext, Size: Point, Data?: Uint16Array): WebGLTexture {
  const Texture = GL.createTexture();
  Require(Texture, 'could not allocate WebGL2 texture');
  GL.bindTexture(GL.TEXTURE_2D, Texture);
  GL.texStorage2D(GL.TEXTURE_2D, 1, GL.RGBA16UI, ...Size);
  GL.texParameteri(GL.TEXTURE_2D, GL.TEXTURE_MIN_FILTER, GL.NEAREST);
  GL.texParameteri(GL.TEXTURE_2D, GL.TEXTURE_MAG_FILTER, GL.NEAREST);
  if(Data)
    GL.texSubImage2D(GL.TEXTURE_2D, 0, 0, 0, ...Size, GL.RGBA_INTEGER, GL.UNSIGNED_SHORT, Data);
  return Texture;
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

function Upload(GL: WebGL2RenderingContext, D: Draw, Size: Point, Heap: Uint8Array): WebGLTexture {
  const [W, H] = Size, [SW, SH] = D.sourceSize;
  const [SX, SY] = D.src;
  const RGB = new Uint16Array(Heap.buffer, D.image, SW * SH);
  const AlphaPlane = D.alpha ? new Uint8Array(Heap.buffer, D.alpha, SW * SH) : null;
  const PriorityPlane = D.priority ? new Uint8Array(Heap.buffer, D.priority, SW * SH) : null;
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
  return Texture(GL, Size, Data);
}

export class Renderer {
  readonly driver: string;
  private readonly gl: WebGL2RenderingContext;
  private readonly uniforms: ReturnType<typeof Setup>;
  private readonly map: Target;
  private readonly tile: Target;
  private readonly dummy: WebGLTexture;
  private readonly control: Control;

  constructor(MapSize: Point, TileSize: Point, TilePriority: boolean, Mode: Control) {
    Require(typeof OffscreenCanvas !== 'undefined', 'OffscreenCanvas unavailable');
    const GL = new OffscreenCanvas(1, 1).getContext('webgl2', { antialias: false, depth: false, stencil: false });
    Require(GL, 'offscreen WebGL2 unavailable');
    this.gl = GL;
    this.control = Mode;
    try {
      this.uniforms = Setup(GL);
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
    const GL = this.gl, U = this.uniforms;
    const Target = D.dest === 1 ? this.map : D.dest === 2 ? this.tile : null;
    const Source = D.source === 1 ? this.map : D.source === 2 ? this.tile : null;
    let F = Flags.get(D.op);
    Require(Target && F !== undefined, `unsupported command ${D.op} (target ${D.dest})`);
    Require(!Source || Source !== Target, `self blit: ${D.op}`);
    Require(!['blit', 'mask'].includes(D.op) || !(D.arg & 7), `transformed blit: ${D.op}`);

    const Kind = D.op === 'fillpri' ? 1 : D.op === 'pixel' ? 2 : D.op === 'fill' || D.op === 'clear' ? 3 : 0;
    Require(Kind !== 1 || Target.priority, 'fillpri without a priority destination');
    let [X, Y, W, H] = D.dst;
    if(Kind === 1 || D.op === 'clear')
      [X, Y, W, H] = [0, 0, ...Target.size];
    if(Kind === 2)
      W = H = 1;
    if(D.op === 'fast' || D.op === 'fastpos') {
      [W, H] = D.sourceSize;
      Require(D.op !== 'fast' || (W === Target.size[0] && H === Target.size[1]), 'fast blit with unequal sizes');
    }
    const Box: Rect = [X, Y, W, H];
    Require(Inside(Box, [0, 0, ...Target.size]), `destination clipping: ${D.op} ${Box}`);

    let Tex: WebGLTexture | undefined;
    let [SX, SY] = D.src;
    GL.activeTexture(GL.TEXTURE0);
    if(!Kind) {
      Require(Inside([SX, SY, W, H], [0, 0, ...D.sourceSize]), `source clipping: ${D.op} ${D.src}`);
      if(Source) {
        Require(!(F & (Mask | Alpha | Priority)), `conditional render-target read: ${D.op}`);
        F |= Dynamic;
      } else {
        Require(D.image, `missing source: ${D.op}`);
        if(!D.alpha)
          F &= ~Alpha;
        if(!D.priority || !Target.priority)
          F &= ~Priority;
        // Each command gets the source version at its flush, never a pointer-keyed cached texture.
        Tex = Upload(GL, D, [W, H], Heap);
        SX = SY = 0;
      }
    }

    GL.bindFramebuffer(GL.DRAW_FRAMEBUFFER, Target.work.fb);
    // Logical row zero is GL row zero, so readPixels needs no vertical flip.
    GL.viewport(...Box);
    GL.bindTexture(GL.TEXTURE_2D, Source?.state.texture ?? Tex ?? this.dummy);
    GL.activeTexture(GL.TEXTURE1);
    GL.bindTexture(GL.TEXTURE_2D, Target.state.texture);
    GL.uniform1i(U.source, 0);
    GL.uniform1i(U.before, 1);
    GL.uniform2i(U.origin, SX, SY);
    GL.uniform2i(U.dest, X, Y);
    GL.uniform1i(U.color, Kind === 1 ? D.custom : D.color);
    GL.uniform1i(U.alphaValue, Kind === 2 ? D.custom : 0);
    GL.uniform1i(U.light, D.arg);
    GL.uniform1i(U.kind, Kind);
    GL.uniform1i(U.flags, F);
    GL.uniform1i(U.control, this.control === 'unlit' ? 1 : this.control === 'no-priority' ? 2 : 0);
    GL.drawArrays(GL.TRIANGLES, 0, 3);
    GL.bindFramebuffer(GL.READ_FRAMEBUFFER, Target.work.fb);
    GL.bindFramebuffer(GL.DRAW_FRAMEBUFFER, Target.state.fb);
    GL.blitFramebuffer(X, Y, X + W, Y + H, X, Y, X + W, Y + H, GL.COLOR_BUFFER_BIT, GL.NEAREST);
    if(Tex)
      GL.deleteTexture(Tex);
    return Target === this.map && Kind !== 1 ? Box : null;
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
