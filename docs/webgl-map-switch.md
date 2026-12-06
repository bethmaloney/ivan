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
