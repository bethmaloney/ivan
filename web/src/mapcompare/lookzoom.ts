import { Link } from './renderer.ts';
import type { Renderer } from './renderer.ts';

export type LookZoom = readonly [sourceX: number, sourceY: number, destX: number, destY: number,
                                 width: number, height: number, factor: number, xbrz: boolean];

// The 6x ARGB scaler in xbrzscale/xbrz/xbrz.cpp (Zenju, GPL-3.0).
const Fragment = `#version 300 es
precision highp float;
precision highp int;
uniform highp usampler2D map;
uniform ivec4 lookCrop;
uniform ivec4 lookDest;
uniform int lookFactor;
uniform bool lookXbrz;
uniform vec2 outputSize;
out vec4 color;

vec4 software565(uint rgb) {
  uint g = (rgb >> 5u) & 63u;
  uvec3 bytes = uvec3((rgb >> 11u) * 255u / 31u,
                     (g & 7u) * 255u / 63u + (g & 56u) * 255u / 63u,
                     (rgb & 31u) * 255u / 31u);
  return vec4(vec3(bytes) / 255.0, 1);
}

ivec4 argb(ivec2 at) {
  uint rgb = texelFetch(map, lookCrop.xy + clamp(at, ivec2(0), lookCrop.zw - 1), 0).r;
  // The software wrapper writes RGBA8888 words into an ARGB8888 surface.
  if (rgb == 0xf81fu) return ivec4(252, 248, 0, 248);
  return ivec4((rgb >> 3u) & 252u, (rgb << 3u) & 248u, 255, (rgb >> 8u) & 248u);
}

float distanceArgb(ivec4 a, ivec4 b) {
  if (a.a == 0 || b.a == 0) return float(abs(a.a - b.a));
  vec3 d = vec3(((a.rgb - b.rgb + 255) / 2) * 2 - 255);
  float y = dot(d, vec3(0.2627, 0.6780, 0.0593));
  float distance = length(vec3(y, (d.b - y) * (0.5 / 0.9407), (d.r - y) * (0.5 / 0.7373)));
  return float(min(a.a, b.a)) * distance / 255.0 + float(abs(a.a - b.a));
}

// The software scaler compares double sums of float distances. Leave near ties
// transparent so the independent software tile settles them exactly.
bool nearTie(float a, float b) { return abs(a - b) <= 0.001; }

bool like(ivec4 a, ivec4 b, inout bool uncertain) {
  float d = distanceArgb(a, b);
  uncertain = uncertain || nearTie(d, 30.0);
  return d < 30.0;
}

ivec4 corners(ivec2 p) {
  ivec4 f = argb(p), g = argb(p + ivec2(1, 0)),
        j = argb(p + ivec2(0, 1)), k = argb(p + ivec2(1, 1));
  if ((f == g && j == k) || (f == j && g == k)) return ivec4(0);

  float jg = distanceArgb(argb(p + ivec2(-1, 1)), f) + distanceArgb(f, argb(p + ivec2(1, -1)))
           + distanceArgb(argb(p + ivec2(0, 2)), k) + distanceArgb(k, argb(p + ivec2(2, 0)))
           + 4.0 * distanceArgb(j, g);
  float fk = distanceArgb(argb(p + ivec2(-1, 0)), j) + distanceArgb(j, argb(p + ivec2(1, 2)))
           + distanceArgb(argb(p + ivec2(0, -1)), g) + distanceArgb(g, argb(p + ivec2(2, 1)))
           + 4.0 * distanceArgb(f, k);
  if (nearTie(jg, fk))
    return ivec4(f != g && f != j ? -1 : 0, g != f && g != k ? -1 : 0,
                 j != f && j != k ? -1 : 0, k != j && k != g ? -1 : 0);
  if (jg < fk) {
    int blend = nearTie(3.6 * jg, fk) ? -1 : 3.6 * jg < fk ? 2 : 1;
    return ivec4(f != g && f != j ? blend : 0, 0, 0, k != j && k != g ? blend : 0);
  }
  int blend = nearTie(3.6 * fk, jg) ? -1 : 3.6 * fk < jg ? 2 : 1;
  return ivec4(0, g != f && g != k ? blend : 0, j != f && j != k ? blend : 0, 0);
}

int shallow6(ivec2 p) {
  int slope = 2 * p.y + p.x;
  return slope == 10 ? 25 : slope == 11 ? 75 : slope > 11 ? 100 : 0;
}

int line6(ivec2 p, bool shallow, bool steep) {
  if (shallow && steep) return max(shallow6(p), shallow6(p.yx));
  if (shallow) return shallow6(p);
  if (steep) return shallow6(p.yx);
  int diagonal = p.x + p.y;
  return diagonal == 8 ? 50 : diagonal > 8 ? 100 : 0;
}

int coverage6(ivec2 p, int blend, int adjacentTop, int adjacentLeft,
              ivec2 pos, ivec2 right, ivec2 down, ivec4 e, out ivec4 ink) {
  ivec4 f = argb(pos + right), h = argb(pos + down),
        g = argb(pos + down - right), c = argb(pos + right - down),
        i = argb(pos + right + down);
  float ef = distanceArgb(e, f), eh = distanceArgb(e, h);
  ink = ef <= eh ? f : h;
  bool uncertain = false;
  bool corner = blend != 2 && ((adjacentTop != 0 && !like(e, g, uncertain))
      || (adjacentLeft != 0 && !like(e, c, uncertain))
      || (!like(e, i, uncertain) && like(g, h, uncertain) && like(h, i, uncertain)
          && like(i, f, uncertain) && like(f, c, uncertain)));
  if (uncertain) return -1;
  int weight;
  if (corner) {
    int edge = min(p.x, p.y);
    weight = max(p.x, p.y) != 5 ? 0 : edge == 5 ? 97 : edge == 4 ? 42 : edge == 3 ? 6 : 0;
  } else {
    float fg = distanceArgb(f, g), hc = distanceArgb(h, c);
    bool shallowOK = e != g && argb(pos - right) != g;
    bool steepOK = e != c && argb(pos - down) != c;
    bool shallow = shallowOK && 2.2 * fg <= hc, steep = steepOK && 2.2 * hc <= fg;
    weight = line6(p, shallow, steep);
    bool shallowTie = shallowOK && nearTie(2.2 * fg, hc), steepTie = steepOK && nearTie(2.2 * hc, fg);
    if ((shallowTie && weight != line6(p, !shallow, steep)) || (steepTie && weight != line6(p, shallow, !steep))
        || (shallowTie && steepTie && weight != line6(p, !shallow, !steep)))
      return -1;
  }
  return weight > 0 && f != h && nearTie(ef, eh) ? -1 : weight;
}

ivec4 mixArgb(ivec4 base, ivec4 ink, int weight) {
  if (weight == 0) return base;
  if (weight == 100) return ink;
  int front = ink.a * weight, back = base.a * (100 - weight), sum = front + back;
  return sum == 0 ? ivec4(0) : ivec4((ink.rgb * front + base.rgb * back) / sum, sum / 100);
}

uint xbrz6(ivec2 pos, ivec2 sub) {
  // The vendored pass starts its top and left edge blend state empty.
  ivec4 blend = ivec4(corners(pos).x,
                      pos.y > 0 ? corners(pos - ivec2(0, 1)).z : 0,
                      all(greaterThan(pos, ivec2(0))) ? corners(pos - ivec2(1, 1)).w : 0,
                      pos.x > 0 ? corners(pos - ivec2(1, 0)).y : 0);
  ivec4 base = argb(pos), result = base;
  ivec2 right = ivec2(1, 0), down = ivec2(0, 1);
  for (int i = 0; i < 4; ++i) {
    if (blend.x != 0 && (shallow6(sub) != 0 || shallow6(sub.yx) != 0 || sub.x + sub.y >= 8)) {
      if (blend.x < 0 || (blend.x == 1 && (blend.y < 0 || blend.w < 0))) discard;
      ivec4 ink;
      int weight = coverage6(sub, blend.x, blend.y, blend.w, pos, right, down, base, ink);
      if (weight < 0) discard;
      result = mixArgb(result, ink, weight);
    }
    blend = blend.yzwx;
    sub = ivec2(5 - sub.y, sub.x);
    right = ivec2(right.y, -right.x);
    down = ivec2(down.y, -down.x);
  }
  return uint((result.a & 248) << 8 | (result.r & 252) << 3 | result.g >> 3);
}

void main() {
  vec2 position = vec2(gl_FragCoord.x, outputSize.y - gl_FragCoord.y) / outputSize;
  ivec2 local = ivec2(position * vec2(textureSize(map, 0))) - lookDest.xy;
  if (any(lessThan(local, ivec2(0))) || any(greaterThanEqual(local, lookDest.zw))) discard;
  ivec2 texel = local / lookFactor;
  uvec4 pixel = texelFetch(map, lookCrop.xy + texel, 0);
  if ((pixel.b & 1u) == 0u || (!lookXbrz && pixel.r == 0xf81fu)) discard;
  color = software565(lookXbrz ? xbrz6(texel, local % lookFactor) : pixel.r);
}`;

export function ZoomPresenter(GPU: Renderer) {
  const GL = GPU.gl;
  const Program = Link(GL, Fragment);
  const Crop = GL.getUniformLocation(Program, 'lookCrop');
  const Dest = GL.getUniformLocation(Program, 'lookDest');
  const FactorUniform = GL.getUniformLocation(Program, 'lookFactor');
  const Xbrz = GL.getUniformLocation(Program, 'lookXbrz');
  const Output = GL.getUniformLocation(Program, 'outputSize');

  return ([SX, SY, X, Y, W, H, Factor, XBRZ]: LookZoom, Width: number, Height: number): void => {
    GPU.compose((Map, [LogicalW, LogicalH]) => {
      const Left = Math.floor(X * Width / LogicalW), Top = Math.floor(Y * Height / LogicalH);
      const Right = Math.ceil((X + W * Factor) * Width / LogicalW);
      const Bottom = Math.ceil((Y + H * Factor) * Height / LogicalH);
      GL.activeTexture(GL.TEXTURE0);
      GL.bindTexture(GL.TEXTURE_2D, Map);
      GL.useProgram(Program);
      GL.uniform4i(Crop, SX, SY, W, H);
      GL.uniform4i(Dest, X, Y, W * Factor, H * Factor);
      GL.uniform1i(FactorUniform, Factor);
      GL.uniform1i(Xbrz, Number(XBRZ));
      GL.uniform2f(Output, Width, Height);
      GL.enable(GL.SCISSOR_TEST);
      GL.scissor(Left, Height - Bottom, Right - Left, Bottom - Top);
      try {
        GL.drawArrays(GL.TRIANGLES, 0, 3);
      } finally {
        GL.disable(GL.SCISSOR_TEST);
      }
    });
  };
}
