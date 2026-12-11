# Browser SDL dependency audit

The browser display is not an SDL-free build. Canvas 2D now presents in both
[map modes](webgl-map-switch.md), without creating SDL display objects. SDL
surface dependencies remain, but the game no longer calls SDL timing functions.
This audit counts dependencies of the packaged
browser target, not the native or Node/WASM references.

## Reproduce

From the repo root, with the pinned emsdk (6.0.6 for this baseline), Node 24,
Ninja and Python 3.9 or newer:

```bash
. "$HOME/emsdk/emsdk_env.sh"
nvm use
npm --prefix web ci
unset IVAN_POSTHOG_KEY IVAN_POSTHOG_HOST IVAN_CRASH_ENDPOINT
B=$(mktemp -d "${TMPDIR:-/tmp}/ivan-sdl.XXXXXX")
emcmake cmake -S . -B "$B" -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DWIZARD=ON -DPORTABLE_BUILD=ON -DWASM_BROWSER=ON \
  -DCMAKE_EXPORT_COMPILE_COMMANDS=ON \
  '-DCMAKE_EXE_LINKER_FLAGS=-Wl,-Map=ivan-browser.map,--why-extract=ivan-browser.extract,--reproduce=ivan-browser.tar,--print-gc-sections'
cmake --build "$B" --target ivan --parallel "$(nproc)" >"$B/build.log" 2>&1
python3 tools/web/audit_sdl.py "$B"
python3 -m unittest discover -s tools/web -p test_audit_sdl.py
```

Use a new build directory and a successful link. The audit reads the existing
files without reconfiguring, relinking, or extracting the tarball. It fails on
missing, stale or unrecognized required evidence rather than reporting a clean
inventory. The linker diagnostics stay in the build directory; they are not
part of `dist/`. For the baseline, the reproduction tarball was 28 MB.

The report separates four kinds of evidence:

1. **Application object references.** SDK `llvm-nm` reads the actual `.o`
   inputs and application archive members captured by `wasm-ld`. Ninja
   identifies which objects/archives belong to `Main/ivan.html` (not other
   executables in the tree). The count is over distinct unmangled undefined
   names starting `SDL_`, including references in code that may not be linked
   or run. Per-object source lines come from spellings in Ninja's recorded
   source/header dependencies, including known SDL macro aliases. They are
   candidates, not a preprocessed trace or runtime coverage. For example,
   `SDL_LoadBMP` spells both `SDL_LoadBMP_RW` and `SDL_RWFromFile` after macro
   expansion. A candidate can be in an inactive preprocessor branch.
2. **Build and link inputs.** The compile database and Ninja link command
   show known Emscripten SDL flags; Ninja's compiler dependencies show SDL
   headers actually read, even for objects with no undefined SDL symbols.
   The reproduction tarball lists the inputs that reached `wasm-ld`, including
   SDL archives even when none of their members were extracted. A port merely
   installed in a shared SDK cache is not evidence that a particular build
   used it.
3. **Extraction, retention and dead stripping.** `ivan-browser.extract`
   records the linker references that pulled members from archives. Those
   are extraction triggers, not a complete dependency graph. The `CODE`
   entries in `ivan-browser.map` show which named definitions survived at
   **wasm-ld**, before Emscripten's post-link transformations. They do not
   prove that every originating callsite survived or executes. A missing
   name alone is not evidence of dead stripping; `build.log` confirms
   individual removals when the linker prints them.
4. **The final package.** The link map is not the optimized Wasm or the JS
   glue. SDL can be statically linked, use host imports with other names, or
   be supplied by JavaScript. On the measured SDL-linked build, the final
   Wasm's `WebAssembly.Module.imports()` had **zero** names starting `SDL_`.
   Checking that list alone would have produced a false all-clear.

## Measured fork baseline

Fork `main` at `ea983450a6e1b135310674b7a9745527c4a5d9e3`, built 2026-12-06 on
Linux x86-64 with emsdk 6.0.6 (`ce75e068`), LLD 24.0.0 (`ff6d537b`),
SDL port 2.32.10, CMake 3.28.3, Ninja 1.11.1, and Node 24.23.0 for bundling.
The build was a fresh Release browser directory with a warm Emscripten cache,
no analytics/crash endpoint, and the diagnostic linker options above. The
inventory also agreed with the pre-#58 `main` at `7e6309c`.

**48** distinct undefined `SDL_*` names across **79** application objects
(nine objects referenced at least one). This is a measurement, not a test
threshold.

| Group | Names | Objects and representative callsites |
| --- | ---: | --- |
| Display | 23 | `graphics.cpp.o`: window/renderer/texture, `BlitDBToScreen` present and upload, mode and scale. `whandler.cpp.o`: `Init` shows the window. |
| Timing | 3 | `whandler.cpp.o`: `GetKey` and `WaitUntil` delay. `bitmap`, `feio`, `whandler`, `game`, `itemset`, `levelset`, and `materset` objects reference inline `ReadTick`/`GetClock` or `GetAnimationTime` in `whandler.h` via `SDL_GetTicks`/`SDL_GetTicks64`. |
| Input/controllers | 7 | `whandler.cpp.o`: `Init` silences page-owned event types; `PollEvents` still polls SDL; `ProcessMessage` contains controller dispatch. The references survive despite browser controller subsystem initialization being disabled; that is not evidence of supported browser gamepad play. |
| Surfaces | 8 | `graphics.cpp.o`: icon load, colour key, and free. `bitmap.cpp.o` and `libxbrzscale.cpp.o`: format allocation, RGBA conversion, and xBRZ surface lifetime. |
| Other | 7 | `graphics.cpp.o`: init/quit, hint/error handling and the file stream behind `SDL_LoadBMP`. `libxbrzscale.cpp.o`: allocation error reporting. |

The compiler and linker both used `-sUSE_SDL=2`; 34 of the 79 objects recorded
51 distinct SDL header paths in total. `libSDL2.a` was present in the actual
linker inputs; no `libSDL2_mixer` archive was present. `SDL_mixer.c.o` is a
member of SDL2 itself, not the separate mixer port. The `CODE` map contained
all 48 direct names and 687 additional `SDL_*` names contributed by SDL2.
The extraction log has 7 non-SDL → SDL, 75 SDL → SDL, and 63 SDL → non-SDL
triggers. For example, `graphics.cpp.o` pulled `SDL.c.o` for `SDL_Init`, and
SDL's Emscripten GL backend pulled `libGL-getprocaddr` for `eglGetProcAddress`.
Conversely, the build log shows `SDL_WaitEvent` discarded from the extracted
`SDL_events.c.o`; the browser's delay branch does not require that function.
That same member's `SDL_WaitEventTimeout` survived in the map even though no
application object referenced it.

```bash
grep -F ':(SDL_WaitEvent)' "$B/build.log"
```

## After migrating display and event setup

A before/after build with the same flags and SDK, based on `c090904` (including
ivan#62 and ivan#59), separates retained code from both the source-level
dependencies and what actually runs:

| Evidence | `c090904` | Page display in both modes |
| --- | ---: | ---: |
| Application objects inspected | 79 | 79 |
| Undefined `SDL_*` names | 48 | 9 |
| Display / input and controller names | 23 / 7 | 0 / 0 |
| SDL header paths (objects) | 51 (34) | 51 (34) |
| SDL `CODE` contributions (members) | 1019 (82) | 87 (20) |
| Additional `SDL_*` `CODE` names | 687 | 61 |

The remaining references are `SDL_Delay`, `SDL_GetTicks`, `SDL_GetTicks64`,
`SDL_AllocFormat`, `SDL_CreateRGBSurface`, `SDL_FreeSurface`, `SDL_GetRGBA`,
`SDL_MapRGBA` and `SDL_GetError`. Both build flags still name SDL2; its archive
remains a linker input. In particular, the `--why-extract` report can still name
SDL's GL and Emscripten event backends: the linker extracted those objects before
section GC, but the new `CODE` map has no SDL init, event polling, video init,
window/renderer/texture creation or presentation entry points.

For the runtime cross-check, relink each arm with `wasm-ld --wrap` on
`SDL_Init`, `SDL_CreateWindow`, `SDL_CreateRenderer`, `SDL_CreateTexture` and
`SDL_CreateRGBSurface`. Call through to the real functions and log only a
successful video init or a returned object. From fresh menu through the
seed-999 dungeon, the baseline recorded one video init, one window, one
renderer and two textures in both map modes; the new arms recorded none.
The DPR 2 xBRZ run still recorded two SDL software surfaces after the menu.
Chromium context acquisition separately saw only the page's 2D canvas
(plus its high-DPI staging canvas) and, when enabled and drawing a map, the
map's own WebGL2 context. Neither browser mode exercised a hidden SDL swap.

## After migrating the game clock and waits

An emsdk 6.0.6 Release build before (`8abe314`) and after the timing migration,
with the same audit flags:

| Evidence | `8abe314` | Browser clock and yields |
| --- | ---: | ---: |
| Application objects inspected | 80 | 80 |
| Undefined `SDL_*` names | 9 | 6 |
| Direct timing names | 3 | 0 |
| SDL header paths (objects) | 51 (35) | 51 (35) |
| SDL `CODE` contributions (members) | 87 (20) | 85 (19) |

Both `SDL_GetTicks` and `SDL_GetTicks64` are absent from the new linker map.
`SDL_Delay` has no application reference, but is still in the pre-optimization
map through the SDL spinlock contention fallback (`SDL_AtomicLock`). In the
optimized Wasm that fallback is inlined; absence of an `SDL_Delay` name there
does not mean the fallback code is gone. It is not the game's delay or its
present yield. `-sUSE_SDL=2` and `libSDL2.a` remain for `SDL_AllocFormat`,
`SDL_CreateRGBSurface`, `SDL_FreeSurface`, `SDL_GetRGBA`, `SDL_MapRGBA` and
`SDL_GetError`. The display and input/controller groups remain empty.

## Accepting an eventual SDL-free browser build

Repeat the commands on the proposed change with an empty, private SDK cache and
ports directory. Set these **after** sourcing the SDK and **before** invoking
`emcmake`; do not prebuild or copy in SDL ports:

```bash
CACHE_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/ivan-ports.XXXXXX")
export EM_CACHE="$CACHE_ROOT/cache" EM_PORTS="$CACHE_ROOT/ports"
mkdir -p "$EM_CACHE" "$EM_PORTS"
# Use another fresh B and run the browser configure/build/audit above.
find "$CACHE_ROOT" \( -iname 'SDL*' -o -iname 'libSDL*' \) -print
```

Require a successful compile and link without unresolved-symbol overrides,
SDL port selectors, SDL header dependencies, SDL-providing linker inputs or
SDL code in the map. The `find` should print nothing. Check that the browser
driver and packaging inputs do not explicitly add an SDL JS library, bundled
SDL source, or an unrecognized SDL provider. The report detects current naming
and flag conventions, not a renamed provider, runtime path execution, or JS
glue provenance. A zero object count is necessary, not sufficient.

Then test the **same** browser build as a packaged game:

```bash
tools/web/dist.py --build "$B/Main"
npm --prefix web exec -- playwright install chromium  # once per pinned revision
npm --prefix web run e2e
```

Run the full packaged suite, including the gameplay/draw comparisons that
still apply and the composed-presentation checks for the replacement. Verify
boot → start → dungeon transition; keyboard and pointer (including focus,
resize/DPR and overlays); visible map and software fallback when WebGL is
unavailable or lost; menu navigation; save/reload/exit; and that browsers
still paint and receive input during long actions and the animated death
screen. Smoke-test audible effects and music after a user gesture. Replace
SDL-specific assertions with checks of the same player-visible behavior
before dropping them. No Web gamepad support is required, and native/Node
parity does not replace these packaged checks.
