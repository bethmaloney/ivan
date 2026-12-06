import { Link, Require } from './renderer.ts';
import type { Rect, Renderer, Timings } from './renderer.ts';
import { ZoomPresenter } from './lookzoom.ts';
import type { LookZoom } from './lookzoom.ts';

const Fragment = `#version 300 es
precision highp float;
precision highp int;
uniform highp usampler2D map;
uniform highp usampler2D coverage;
uniform ivec4 crop;
uniform vec2 outputSize;
out vec4 color;
void main() {
  vec2 position = vec2(gl_FragCoord.x, outputSize.y - gl_FragCoord.y) / outputSize;
  ivec2 at = ivec2(position * vec2(textureSize(map, 0)));
  ivec2 local = at - crop.xy;
  color = vec4(0);
  if (any(lessThan(local, ivec2(0))) || any(greaterThanEqual(local, crop.zw)))
    return;
  uvec4 pixel = texelFetch(map, at, 0);
  if ((pixel.b & 1u) == 0u || texelFetch(coverage, local, 0).r != 0u)
    return;
  uint rgb = pixel.r;
  color = vec4(vec3((rgb >> 11u) & 31u, (rgb >> 5u) & 63u, rgb & 31u) / vec3(31, 63, 31), 1);
}`;

export function Presenter(GPU: Renderer, Time?: Timings) {
  const GL = GPU.gl;
  const Program = Link(GL, Fragment);
  const Mask = GL.createTexture();
  Require(Mask, 'could not allocate software coverage texture');
  const CropUniform = GL.getUniformLocation(Program, 'crop');
  const OutputSize = GL.getUniformLocation(Program, 'outputSize');
  GPU.compose(() => {
    GL.useProgram(Program);
    GL.uniform1i(GL.getUniformLocation(Program, 'map'), 0);
    GL.uniform1i(GL.getUniformLocation(Program, 'coverage'), 1);
  });

  let MaskW = 0, MaskH = 0;
  let Zoom: ReturnType<typeof ZoomPresenter> | null | undefined;
  return (Crop: Rect, Coverage: Uint8Array | null, Width: number, Height: number, Look: LookZoom | null): boolean => {
    const Start = Time ? performance.now() : 0;
    GL.activeTexture(GL.TEXTURE1);
    GL.bindTexture(GL.TEXTURE_2D, Mask);
    if(Coverage) {
      const [, , W, H] = Crop;
      Require(Coverage.length === W * H, 'invalid map presentation mask');
      GL.pixelStorei(GL.UNPACK_ALIGNMENT, 1);
      if(MaskW === W && MaskH === H)
        GL.texSubImage2D(GL.TEXTURE_2D, 0, 0, 0, W, H, GL.RED_INTEGER, GL.UNSIGNED_BYTE, Coverage);
      else {
        GL.texImage2D(GL.TEXTURE_2D, 0, GL.R8UI, W, H, 0, GL.RED_INTEGER, GL.UNSIGNED_BYTE, Coverage);
        GL.texParameteri(GL.TEXTURE_2D, GL.TEXTURE_MIN_FILTER, GL.NEAREST);
        GL.texParameteri(GL.TEXTURE_2D, GL.TEXTURE_MAG_FILTER, GL.NEAREST);
        MaskW = W;
        MaskH = H;
      }
      GL.pixelStorei(GL.UNPACK_ALIGNMENT, 4);
    }
    const Uploaded = Time ? performance.now() : 0;
    GPU.compose(Map => {
      GL.activeTexture(GL.TEXTURE0);
      GL.bindTexture(GL.TEXTURE_2D, Map);
      GL.bindFramebuffer(GL.FRAMEBUFFER, null);
      GL.viewport(0, 0, Width, Height);
      GL.useProgram(Program);
      GL.uniform4i(CropUniform, ...Crop);
      GL.uniform2f(OutputSize, Width, Height);
      GL.drawArrays(GL.TRIANGLES, 0, 3);
    });
    if(Look && Zoom === undefined) {
      try {
        Zoom = ZoomPresenter(GPU);
      } catch {
        Zoom = null;
      }
    }
    if(Look)
      Zoom?.(Look, Width, Height);
    const Error_ = GL.getError();
    Require(!GL.isContextLost(), 'WebGL2 context lost; toggle WebGL off and on to retry');
    Require(Error_ === GL.NO_ERROR, `WebGL2 presentation failed (0x${Error_.toString(16)})`);
    if(Time && Coverage) {
      Time.upload += Uploaded - Start;
      Time.submit += performance.now() - Uploaded;
    }
    return !!Look && !!Zoom;
  };
}
