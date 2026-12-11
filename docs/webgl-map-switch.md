# The visible WebGL map

The offscreen comparison is a development oracle, not a new presentation path.
The browser normally layers the WebGL map over a complete software frame. The browser
yield belongs to the game’s present boundary, not to whoever draws the pixels.
Native and Node/WASM stay headless references.

## Switch the map, not the UI

1. **Give the map its own surface.** Keep C++ in charge of camera coordinates,
   dirty tiles, visibility, sprite construction and visual RNG. Define the
   map rect, map reset/resize and retained-tile lifetime explicitly. The C++
   double buffer lets map drawing pick up cursor ink written between windows;
   in the new composition the cursor belongs above the map, not in its backing
   texture. Preserve effect order (points and beam geometry can arrive between
   two map windows). Do not remove software redraws by assuming an unobserved
   target read or write cannot happen.
2. **Present on a separate WebGL canvas.** Bring up the visible path as opt-in
   before switching the default. Align both canvases in the same logical coordinate
   space under resize, DPR and fullscreen. Convert RGB565 at presentation,
   without the shadow’s per-render readback. Keep text, messages, panel, menus,
   dialog and inspection overlays on the software path; do not infer their
   transparency by colour-keying the finished software frame. Define an explicit
   layer/mask so a modal can cover the map and a map-only update cannot erase
   it. xBRZ and moving the camera to the page are separate changes.
3. **Keep the fallback current.** Initially keep draining the same map list into
   software, so framebuffer/context creation failure, context loss, an invalid
   command, or a user opt-out can reveal the software canvas without a stale region or
   a missed input yield. Test startup, loss mid-game, resize, reload and switching
   away during a modal. Before letting one path skip work, prove how it can
   reconstruct a complete map after a fallback or context restore.
4. **Measure before enabling by default.** The probe creates source versions at
   the alias-safe flushes. Measure upload, command submission and frame time on
   real GPUs and browsers after removing readback; then decide whether an atlas
   or batching is needed. Verify unit-sized and transformed primitives, retained
   tiles, camera and area transitions, overlays, save/load, and pointer alignment
   at multiple display configurations in the packaged browser. Chromium
   SwiftShader parity alone is not that test. Retiring SDL in the browser waits
   on text and menus crossing, including their modal/input and persistence
   contracts.

## Default and overrides

On an interactive browser visit, `?webgl=on` or `?webgl=off` wins for this page
load, then an existing saved choice, then the WebGL default. The **WebGL**
button switches live and is the only action that remembers a choice for this
origin. Canvas 2D presents the complete software frame from startup in both
modes. The separate WebGL module normally isn't loaded when opted out;
`?mapprofile=on` can load it to time the presentation pipeline
without creating a map context. Otherwise the map context is first requested
when an enabled map actually draws, not at the menu.

`?headless` and `?page=off` keep the visible map disabled. Browser `?replay=…`
defaults to the software frame with no selection, with WebGL available by
query or saved choice on a non-headless replay (for example, for a paired
timing run). Active `?mapcompare=...` instead loads the same interpreter before
starting the replay for the independent, read-back oracle. `?mapcompare=off`
does not select that oracle.

The shared command interpreter retains its RGB565 map texture only inside the
current logical map rectangle; a resize recreates it, and area/camera resets
mirror the backdrop and clear. Unwritten texels are transparent until C++'s
normal dirty redraw gives them content. Neither enabling mid-game nor retrying
after a loss seeds the texture from an old software frame. The presentation shader
expands RGB565 to RGB only when writing to the visible canvas.

Every software composition starts with an empty coverage mask over that
rectangle. Software drawing marks its destination footprint (including
font cells, cursor tiles, translucent overlays and dialog backgrounds).
Covered fragments reveal the complete software frame underneath, not a guessed
transparent colour. Effects sent to both renderers don't reset that mask, and
`PrepareBuffer()` can still paint late overlays into it. A full-screen software
paint or a stretched software buffer simply reveals the software frame. The map canvas has
the same CSS and backing dimensions as the SDL canvas, doesn't receive pointer
events, and sits below DOM overlays. Failures drop the WebGL layer without
changing the explicit yield after present or saving an opt-out. To retry after
context loss, switch the setting off and on again.

## Presenting the finished software frame

After `PrepareBuffer()` completes xBRZ/stretch and draw-above-all, the browser
hands the finished, contiguous RGB565 pixels to the page synchronously. A
reused `ImageData` and RGB565 lookup table expand into opaque RGBA using the
SDL port's byte expansion, including its separate rounding of the green bits.
Canvas 2D submits the image directly at 1:1. At a different backing size
(logical size × display scale × device pixel ratio), a staging canvas feeds
`drawImage` with the configured nearest/linear filtering. CSS fits the same
aspect ratio to the viewport, including letterboxing in fullscreen. This
trades a full-frame CPU conversion and paint for a simple path
with no WebGL context or framebuffer readback. Canvas 2D linear filtering need
not round identically to SDL's GL sampler.

Map-module failure or loss removes only the separate map canvas; the entire
software frame is already underneath. If the primary 2D context cannot paint,
the page tries a spare 2D canvas without moving focus or changing the pointer
target. Context restoration and DPR changes repaint the retained RGBA image
even on a static screen, without re-entering Wasm; a visible map can recompose
with its committed GPU mask. A browser unable to supply either 2D context
cannot display the software frame until a context becomes available. Browser
fullscreen needs a user activation; a desktop startup preference cannot enter it.

There is no browser SDL video/event initialization or SDL swap. The explicit
browser yield still runs once per game present, even if no pixels were painted.
Native and Node/WASM keep their reference path.

`ivanFrame.stats()` counts successful paints on the primary and spare canvases.
`?mapprofile=on` records CPU conversion/paint and separates `pageBase` from
the map timings. Analytics reports Canvas 2D without a GPU driver or a map
upload measurement; visible WebGL draws report the actual map driver. These
are CPU-side stage times, not GPU
completion or compositor latency. See the packaged framebuffer tests for
the independent browser-pixel oracle.

## Keep the oracles separate

Retain `game.jsonl` / `state.jsonl` as gameplay gates and `draws.jsonl` as the
cross-target command oracle. Keep native vs Node/WASM framebuffer parity while
both still draw the reference. It still catches differences in the C++
interpreter; equal command hashes do not prove a renderer interpreted the
commands correctly. For the browser, keep an opt-in software vs WebGL readback
comparison for the map, plus tests of the actual layered presentation (including
fallback and overlays) once that path exists. A screenshot only of the software
buffer is no evidence for a visible WebGL path.

Before removing `frames.jsonl` from the corpus scripts, replace its liveness
checks one by one while both signals exist:

| Script | Invariant to keep | Replacement liveness signal to validate |
|---|---|---|
| `compare-configs.sh` | Same game RNG position and state digests across configurations | Trace the **resolved** viewport, tile extent and present transform, not the requested config, and observe an actual output change for each arm that should change the picture. Some scale/window arms change composition without changing any map command. |
| `fuzz-visual.sh` | Byte-identical game trace across visual seeds | Trace the effective visual seed and visual RNG progress and require an actual image difference at named visual checkpoints. Prefer map readback where a seed affects the map and composed captures where it affects only backdrop/UI. |
| `compare-targets.sh` | Game/state/draw agreement across native and Node/WASM | Keep reference framebuffer comparison while both targets implement it. Once both no longer produce it, drop the cross-oracle agreement assertion only after separate command and render checks cover the planted failures it used to catch. |

These replacement signals are a plan, not verified substitutes. Run the old
and new checks together, replay all arms, and plant an ignored config, an
ignored visual seed, a changed command and a renderer-only defect. Then remove
the frame trace only after each relevant control fails in the new oracle.
`draws.jsonl` is not a drop-in for either liveness check
([port log §6.10a and §6.10d](port-log.md)).

## The first software raster cut

An area or camera reset copies the decorative backdrop, draws its outline and
clears the map interior. Once the visible map has presented and WebGL accepts
the reset, the browser copies only the backdrop outside that clear. The
outline does not sample the old pixels, and the clear runs before any later
software work can read them. The resulting RGB565 buffer and coverage are
unchanged; nothing has to catch up when a context is lost or the player opts
out. An inactive or failed WebGL layer, active draw capture, or incompatible
copy geometry uses the original copy. `?mapprofile=on` exposes cumulative
`ivanMapView.stats().backdrop` reset, copied-pixel and skipped-pixel counts when
the visible-map module is loaded (including profiling with `?webgl=off`). An
active `?mapcompare=...` offscreen probe leaves the visible-map bridge on its
placeholder; its zero backdrop counts are not measurements.

## Character composite copies and remaining reads

`humanoid::DrawBodyParts` records a `blit scratch src=target`, then priority,
body, equipment and fluid layers, then a `fastpos target src=scratch`. The
trace and WebGL still get those commands unchanged. In software, a complete,
in-bounds group with only supported row-based operations borrows the map's
RGB rows during replay. The priority plane stays local to the tile. Opaque
writes and mask holes no longer need an RGB copy in or out; alpha blends still
read the exact preceding RGB pixel, whether terrain or an earlier part.
Groups split by a source-alias flush, unsupported operations or geometry, and
uncaptured draws such as list portraits keep the copy path. Traced runs report
the number of in-place composites; each 16×16 group avoids two 256-pixel
copies, not the layer raster or any upload.

Matched native replays against `ea98345` kept the frame, draw, game and state
traces byte-identical. `autoplay-2000` replayed 3,471 of 3,762 composites in
place (1,777,152 RGB565 pixel copies avoided); `effects/beams` replayed 44 of
44 in place (22,528 pixel copies avoided). These are work counts, not timings.

**Ordinary map raster is still running in software.** These boundaries still
need current CPU pixels:

- **Inside the map:** priority-alpha blits, non-priority alpha blits and fluid
  drips read the destination; incomplete character groups still seed scratch
  from the target. The map is dirty-drawn, so unmodified pixels survive from
  earlier draws. Beam/particle writes also land between map draws; their
  cleanup requests a tile redraw, and the opt-in oracle compares their result
  against the software bitmap.
- **After the map:** look zoom still samples the double buffer when its selected
  tile cannot be rendered independently (see below). `graphics::PrepareBuffer` samples it for stretched
  regions (including xBRZ). `game::PositionQuestion` help and software lists
  can snapshot and restore the backing bitmap. The HUD, cursor, outlines and
  other overlays still share the prepared frame; coverage tracks where they
  write, not where any of them read.
- **At present and on restore:** Canvas 2D paints the complete prepared
  frame first. WebGL can expose those pixels for uninitialised texels, full
  software coverage and incompatible frames, or leave the software frame visible on
  loss/opt-out. Retry rebuilds the GPU map through subsequent dirty draws; it
  does not read a lost context, upload a stored map, or suspend software in
  the meantime.

Before omitting ordinary software raster, establish a complete reconstruction
of the backdrop and retained tiles at an explicit boundary. The first frame
that needs software composition or fallback must already have a current
source, including when context loss happens between draw and present.

## Look-mode zoom

The normal look zoom is a 16×16 sample before the look/player cursors are
painted. Its 6× destination and outline are outside the map crop. When the
map layer is active, the zoom program samples that same integer WebGL map
texture directly. Nearest and xBRZ both clamp to the sampled tile, not the
surrounding map. The xBRZ shader reproduces the original 6× ARGB scaler,
including the software wrapper's RGBA/ARGB word interpretation and RGB565
re-quantization; the normal map presenter does not run this shader.
WebGL high-precision floats cannot reliably resolve ties in the vendored
double-precision comparisons. The shader leaves near-tie subpixels to the
independent software base, not to a read of the software map.
The page retains the selected tile and destination with the committed
map, so an idle DPR repaint keeps the zoom without a fresh Wasm draw.

The software base must contain the zoom **before** a context is lost, rather
than reconstruct it after the user's next key. For one selected tile, the
software interpreter replays the same commands into a private 16×16 bitmap
at their original alias barriers. It requires a full opaque initialization
and uses separate scratch for a character composite. No command in that
replay can sample the CPU map. The existing software stretch reads this
private tile, so help and other software snapshot consumers still see the
complete frame. The GPU does not upload the private tile or the scaled pixels.
Neither rendering the base nor CPU xBRZ has been removed.

An inactive/failed map, a retained or unsupported source tile, and
software writes touching the source before the zoom keep the normal
software-map read. A later write overlapping the zoom, including a later
map effect touching its source, or incompatible final composition suppresses
the GPU zoom; that includes the current whole-dungeon stretch. The
software zoom is already underneath in each of those cases.

`ivanMapView.stats().lookZoom` reports GPU zoom presents and the number of
legacy software-map zoom reads. The packaged browser tests also poison the
software map tile *after* map replay: neither the GPU zoom nor the independent
base changes. Forcing the legacy source on the same tile makes the zoom
green. They also force and retry actual map context loss with look open.

### Particle points still need the software frame

`lsquare::DrawParticles` mirrors ten opaque points per tile to WebGL and
requests a strong tile redraw to erase them. The packaged `particles.spec.ts`
replays `effects/particles.rec`: zap a wand of haste at the player for an
immediate present, then break it to present a batch. Both paths agree with
software at 1× and 2× nearest dungeon scale. The next map redraw clears the
sampled points.

In a local browser-only control, the current map accepted the effect but the
producer skipped `PutPixel`. None of the 100 emitted samples then matched
the particle color in the RGB565 backing. At 1×, all ten immediate samples
were under the software cursor mask and vanished despite a visible WebGL
map. The batch still showed its 80 uncovered samples; the ten covered
samples vanished. Losing WebGL during that batch erased the other 80 on the
same presented frame, before another present could replace it. At 2× the
stretch used the software source and neither effect appeared.

Keep the software writes. An uncovered point and a healthy context suffice
for WebGL to show it now, not to preserve the last frame after loss. A
replacement would need to reproduce point order above earlier software
coverage, preserve the software stretch input, and recover the committed
effect without waiting for another WASM draw. These are per-emission sample
counts, not unique pixels or a speed measurement.

## Proving a browser package is SDL-free

These are separate cuts. Skipping a CPU copy doesn't change software frame
upload, `PrepareBuffer`/`DrawAboveAll` or the SDL2 link:

- **Display and events (done):** the page owns the finished software frame,
  sizing and fullscreen, along with keyboard, pointer and focus. The browser
  path no longer creates SDL display objects or polls SDL events.
- **Timing:** the browser still uses SDL delays and ticks. Replace these
  with asynchronous waits and a monotonic clock without changing replay time
  or the long-action and death-screen yields. Native input can stay SDL.
- **Software surfaces and headers:** `bitmap.cpp` and `xbrzscale` still use
  SDL surfaces and pixel formats for zoom/stretch. Replace those before
  removing browser SDL headers and the remaining SDL keycode/type uses.
  Audio is already page-owned in the browser; SDL_mixer is not on this link.
- **Build gate:** the browser linker invocation currently has `-sUSE_SDL=2`.
  The browser app objects still have undefined `SDL_*` references (inspect
  with `llvm-nm --undefined-only`, not just stripped WASM exports). Require a
  clean browser build with no SDL port flag, no SDL headers in compiler
  dependencies, and no SDL archive in the linker map, from an Emscripten
  cache that doesn't contain SDL. Run the packaged browser oracle against
  that artifact; keep the native and Node/WASM reference builds and their
  replay parity separate.
