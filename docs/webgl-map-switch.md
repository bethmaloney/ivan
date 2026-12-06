# The visible WebGL map

The offscreen comparison is a development oracle, not a new presentation path.
The browser normally layers the WebGL map over a complete SDL frame. The browser
yield belongs to the game’s present boundary, not to whoever draws the pixels.
Native and Node/WASM stay headless references.

## Switch the map, not the UI

1. **Give the map its own surface.** Keep C++ in charge of camera coordinates,
   dirty tiles, visibility, sprite construction and visual RNG. Define the
   map rect, map reset/resize and retained-tile lifetime explicitly. The SDL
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
   transparency by colour-keying the finished SDL frame. Define an explicit
   layer/mask so a modal can cover the map and a map-only update cannot erase
   it. xBRZ and moving the camera to the page are separate changes.
3. **Keep the fallback current.** Initially keep draining the same map list into
   software, so framebuffer/context creation failure, context loss, an invalid
   command, or a user opt-out can reveal the SDL canvas without a stale region or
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
origin. SDL still draws and presents every frame. The separate WebGL module
normally isn't loaded when opted out; `?mapprofile=on` can load it to time SDL
without creating a map context. Otherwise the map context is first requested
when an enabled map actually draws, not at the menu.

`?headless` and `?page=off` keep the visible map disabled. Browser `?replay=…`
retains the previous policy: SDL with no selection, with WebGL available by
query or saved choice on a non-headless replay (for example, for a paired
timing run). Active `?mapcompare=...` instead loads the same interpreter before
starting the replay for the independent, read-back oracle. `?mapcompare=off`
does not select that oracle.

The shared command interpreter retains its RGB565 map texture only inside the
current logical map rectangle; a resize recreates it, and area/camera resets
mirror the backdrop and clear. Unwritten texels are transparent until C++'s
normal dirty redraw gives them content. Neither enabling mid-game nor retrying
after a loss seeds the texture from an old SDL frame. The presentation shader
expands RGB565 to RGB only when writing to the visible canvas.

Every software composition starts with an empty coverage mask over that
rectangle. Software drawing marks its destination footprint (including
font cells, cursor tiles, translucent overlays and dialog backgrounds).
Covered fragments reveal the complete SDL frame underneath, not a guessed
transparent colour. Effects sent to both renderers don't reset that mask, and
`PrepareBuffer()` can still paint late overlays into it. A full-screen software
paint or a stretched software buffer simply reveals SDL. The map canvas has
the same CSS and backing dimensions as the SDL canvas, doesn't receive pointer
events, and sits below DOM overlays. Failures drop the WebGL layer without
changing the explicit yield after present or saving an opt-out. To retry after
context loss, switch the setting off and on again.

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
- **After the map:** `game::DrawEverythingNoBlit` samples the cursor tile for
  look zoom. `graphics::PrepareBuffer` samples the double buffer for stretched
  regions (including xBRZ). `game::PositionQuestion` help and software lists
  can snapshot and restore the backing bitmap. The HUD, cursor, outlines and
  other overlays still share the prepared frame; coverage tracks where they
  write, not where any of them read.
- **At present and on restore:** SDL uploads and swaps the complete prepared
  frame first. WebGL can expose those pixels for uninitialised texels, full
  software coverage and incompatible frames, or leave all of SDL visible on
  loss/opt-out. Retry rebuilds the GPU map through subsequent dirty draws; it
  does not read a lost context, upload a stored map, or suspend software in
  the meantime.

Before omitting ordinary software raster, establish a complete reconstruction
of the backdrop and retained tiles at an explicit boundary. The first frame
that needs software composition or fallback must already have a current
source, including when context loss happens between draw and present.

## Proving a browser package is SDL-free

These are separate cuts. Skipping a CPU copy doesn't change software frame
upload, `PrepareBuffer`/`DrawAboveAll` or the SDL2 link:

- **Display and fallback:** replace the SDL window, renderer and RGB565
  texture in `graphics.cpp` with a page-owned presenter for the remaining
  software pixels, including menus and fallback, then move sizing, scale,
  fullscreen, cursor and lifecycle off the SDL display. Keep the explicit
  browser yield at the present boundary whether or not pixels were uploaded.
- **Platform loop and timing:** the page queues already supply keyboard,
  pointer and focus. Browser `whandler.cpp` still initialises/polls SDL
  events, can handle window/quit and controller events, and uses SDL delays
  and ticks. Remove those browser dependencies and substitute an explicit
  asynchronous wait and monotonic presentation clock without changing replay
  time or the long-action and death-screen yields. Native input can stay SDL.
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
