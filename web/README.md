# web/ — the browser frontend

The half of the port that is not C++. `Main/` decides what happens; this decides
what the player sees, hears and types. Every line of JavaScript the browser runs
is bundled from here. `tools/web/` is the page emcc wraps around the module
(`shell.html`), the landing page and the tooling that assembles and serves both.

Node 24, pinned in `.nvmrc` at the repo root and in CI. With nvm:

```bash
nvm install 24       # once
nvm use              # in the repo; reads .nvmrc
```

```bash
cd web
npm ci
npm run check        # typecheck + lint + tests. No browser, 9.8s
npm run build        # -> dist/ivan-page.js, dist/ivan-ui.js and the optional ivan-map-view.mjs
npm run e2e          # the browser suite. Needs an assembled ../dist (below)
```

Almost all of that 9.8s is deliberate sleeps, and the suites sleep because they
drive real timers rather than reaching inside a module to fake a clock. `node
--test` runs the files concurrently, so the wall clock is the slowest of them:
saves at 9.1s, of which 4.6s is one case that waits out all ten `.tmp` retries at
400ms to prove a stale temporary file cannot wedge saving for the session, and
most of the rest is six debounce waits at 320ms. Music is 3.1s behind it, from a
500ms drift interval and a 400ms alignment pass. Typecheck is 0.38s and lint
0.21s.

## How the bundle reaches the page

`Main/CMakeLists.txt` runs `build.mjs` into the build directory beside
`ivan.html`, and `tools/web/shell.html` loads it with an ordinary
`<script src="ivan-page.js">` placed after the `Module` literal and before
emcc's own script tag. Both halves of that position matter: the bundle assigns
the globals an `EM_JS` body looks up, so they must exist before `ivan.js` runs,
and it needs `Module` to already be there to hang the saves' `preRun` hook on.
`dist.py` copies it like any other build output.

The target is `ALL` and always runs rather than being dependency-tracked —
esbuild takes single-digit milliseconds, and the failure that buys off is the one
`LINK_DEPENDS` exists for: a stale bundle is silent. A browser build needs node
and `web/node_modules`; both are checked when CMake configures, so a missing one
names itself rather than failing inside a custom command.

What is left of the coupling is small and deliberate: the bundle is an IIFE that
assigns a handful of globals, because the wasm side reaches them by name out of
`EM_JS` bodies (below), and it reaches four things back on `Module` — `FS`,
`IDBFS`, `addRunDependency` and `removeRunDependency`, all named in
`EXPORTED_RUNTIME_METHODS` rather than taken from `ivan.js`'s own scope the way a
`--pre-js` could. None of this is a `--pre-js` link input any more;
`docs/port-log.md` §9.12 has what that cost and why it went.

## The toolchain, and why each piece

| | |
|---|---|
| **esbuild** | bundles and strips types. No config file, sub-100ms. Vite's value is a dev server with HMR, and a game that boots through a multi-megabyte wasm download cannot usefully hot-reload. |
| **tsc `--noEmit`** | the only type checker. esbuild does not check, and oxlint does not either. TypeScript 7, the native compiler — both projects check in 0.24s. |
| **oxlint** | one binary, no plugin tree. Correctness rules only. |
| **`node --test`** | built into Node 24, which also strips the types — so the tests need no runner, no transform and no dependency. |
| **Playwright** | the only thing in the repo that tests a browser. |

**No Prettier, and that is not an oversight.** This tree is hand-formatted —
aligned comment blocks, PascalCase locals matching the C++ house style. A
formatter would churn all of it and then fight it. `.editorconfig` at the repo
root is the formatting authority.

**Tests sit next to what they test**: `query.ts` and `query.test.ts` are siblings,
and there is no `test/` directory. `*.spec.ts` under `e2e/` is the browser suite
and a different runner, so the two never collide.

That makes the tsconfig split load-bearing rather than tidy. `tsconfig.json`
covers `src/` with `lib: es2020 + dom` and **no node types**, so an
`import 'node:fs'` in page code is a compile error — and it `exclude`s
`**/*.test.ts`, because a test beside its subject imports `node:test` and would
otherwise force node's types into the project the guard depends on.
`tsconfig.test.json` picks those files up, along with `e2e/` and the build
scripts, where node is the point. Handing `src/` the node types so the tests
could live in it would give the guard away for nothing.

`erasableSyntaxOnly` confines the whole tree to TypeScript that erases to
nothing — no enums, no parameter properties — because both things that read it
only strip types rather than compiling them.

Nothing in `src/` imports a test, so esbuild never reaches one: the bundle
follows imports from `src/main.ts`.

## The bridge, and the one contract that spans both languages

Eight functions cross from C++ into the page, as `EM_JS` bodies that look their
target up on `globalThis`:

| global | methods | declared in |
|---|---|---|
| `ivanSfx` | `play` | `FeLib/Source/sfx.cpp` |
| `ivanMusic` | `setPlaylist`, `setPlaying`, `setVolume`, `setIntensity`, `currentIndex` | `audio/audio.cpp` |
| `ivanInput` | `next`, `state` | `FeLib/Source/whandler.cpp` |

An `EM_JS` body is a string of JavaScript pasted into `ivan.js`. Nothing checks
it: `Music.setVolume(Level)` resolving to `undefined` is a **silent no-op**, not
an error, and the corpora cannot see it because a headless replay makes no sound.
So the names are declared once in `src/bridge/contract.ts` and checked from both
ends:

- `src/bridge/contract.test.ts` parses the `EM_JS` blocks out of the C++ and
  compares them against `contract.ts`, in both directions — a call that is not
  declared fails, and a declaration nothing calls any more fails too. Parsed
  rather than trusted, for the same reason `dist.py` parses `SoundEffects.cfg`
  instead of globbing `Sound/`: a declaration checked against itself proves
  nothing. Its first run found two bridges no document had ever mentioned, which
  is why the table above is the only one left.
- `e2e/boot.spec.ts` asserts the live page has every one of them as a function.

`contract.ts` covers the C++ → page direction only, and the gap it left was the
*page* → page one: `music.ts` calls `ivanSfx.context()` and `ivanSfx.master()` to
borrow the audio context, and `shell.html` drives the same master gain for mute.
Renaming either would have silenced the music with no error and no failing test.
Both are declared on `IvanSfx` in `src/bridge/globals.d.ts` now and the caller is
inside the tree `tsc` reads. `shell.html` is still outside it.

## The browser suite, and why it has to exist

```bash
emcmake cmake -S . -B build-web -DCMAKE_BUILD_TYPE=Release \
  -DWIZARD=ON -DPORTABLE_BUILD=ON -DWASM_BROWSER=ON
cmake --build build-web -j$(nproc)
tools/web/dist.py
cd web && npm run e2e
```

It runs against an assembled `dist/` served by `tools/web/serve.py`, not a dev
server, so what it exercises is what gets deployed: real wasm, real IDBFS, real
autoplay policy.

**This is what replaces the coverage the golden traces are about to lose.** The
committed corpora prove the game still plays the way it did, and they do it by
hashing the C++ `bitmap` double buffer before it reaches a texture
(`docs/port-log.md` §6.3, §9.3). That works only while rendering is C++. As
graphics, input and the UI cross into this directory, the subject of that hash
crosses with them — the traces will keep passing and cover less. Nothing else in
the repo has ever tested a browser: every node suite in here is a contract test
against stubs, and `shell.html` is untested.

They assert that the page boots without a page error, that the canvas keeps its
800×600 backing store, that it draws more than one colour, that every bridge is
present, that the console APIs exist, that **a keystroke reaches the C++ input
path** (asserted through `ivanHarness.text()`, the live recording, so it covers
the browser, the shell, asyncify and `GET_KEY`), that the query string reaches
the game as argv, that the first gesture releases the audio context, that a crash
report is built, stored, POSTed and survives a reload, that **a fatal `ABORT()`
is one** and a quit from the menu is not (`fatal.spec.ts`, which kills the module
to find out), that the saves are mounted
writable, that **startup was actually held back while they were read**, that **a
save survives a reload**, and that `?saves=off` still plays. Plus the list in
`ivanPage.modules`, so a module that threw on the way up is a failed assertion
rather than a quietly missing feature.

Three of those are about the saves and only one is obvious. The mount and the
round trip through IDBFS would both keep passing with the run dependency removed
entirely — measured, not assumed: with the hold taken out the page boots, mounts,
syncs and survives a reload, and the only test that moves is the one that reads
`Module.totalDependencies` and finds 1 where there should be 2.

### Software-frame pixels

`npm run e2e -- framebuffer.spec.ts --reporter=html` compares the actual composited
game frame from the SDL and page presenters in the same package. It drives the same
live keys and checks their consumed recordings, pins the game seed and stand-by
animation, starts without the animated puppy, and waits for the next input poll
before each screenshot. It refuses only the map's WebGL2 context in the
page-presented arm so both arms show the same software pixels. A separate test
loses a real map context, compares the exposed frame against SDL, and repeats
the comparison after a move.

The report attaches both captures, pixel counts and diff masks, including a
deliberately different popup or player position to prove the comparison can fail.
The entrance lantern can animate between live captures; the diff counts its
narrow tile area separately (yellow) and requires exact equality elsewhere.
It covers DPR 1 and 2, a viewport resize, the HUD and a software popup, and 2× in-game
zoom with xBRZ. Exact screenshots use whole-pixel stage scales: at fractional CSS
scales Chromium can choose different nearest-neighbor samples for a 2D canvas and
an SDL WebGL canvas even when their bounds and backing pixels agree.

For a timing run on the same package:

```bash
IVAN_FRAME_PROFILE=1 npm run e2e -- framebuffer-profile.spec.ts --reporter=list,html
```

The harness replays `autoplay-200.rec` with SDL, the page presenter without a map
context, and the page presenter with the WebGL map. It checks that the game and
state traces match, prints CPU timing summaries, and attaches the raw samples.
Elapsed time includes startup and world generation. The component timings are
browser-side conversion and submission times, not GPU completion timings.

## The keyboard — `src/input/`

The game's keys on the browser target (`docs/port-log.md` §11, `PORTING.md`: the input seam).
`keys.ts` is a pure function from a `KeyboardEvent`'s fields to the ints `GetKey` returns and a
recording holds; `input.ts` is the listeners, the queue and the four state bits. **The game pulls**:
`PollEvents` calls `ivanInput.next()` until it answers 0, and nothing here calls into wasm.

- **It listens on the canvas.** A key reaches the game only while the canvas has focus, and only a
  key the table translates has its default cancelled. A key pressed with nothing focused at all
  focuses the canvas and is delivered.
- **There is no off switch.** SDL's key events are ignored on this target whatever the page does, so
  a page without this module has no keyboard.
- **The table follows `ProcessKeyDownMessage`, oddities included**: Shift+Left is `HOME`, numpad 5 is
  `.`, a numpad digit with NumLock on is the direction and then the digit. `keys.test.ts` takes its
  expected values from `felibdef.h` and the committed recordings. §11.2 lists where the page
  deliberately sends less than SDL did.
- **`ivanInput.pending()` and `ivanInput.asked()`** are for a console and for the browser suite, not
  the game. `asked()` counts reads of the state, which `GetKey` makes once per turn of its wait: a
  script that types before that count has moved is typing ahead of a prompt, and the game discards
  type-ahead.

`e2e/input.spec.ts` is the only test of any of it in a browser — the corpora cannot reach the live
input path at all — and its first case types `noncombat.rec` into the page and compares the game
trace with that corpus's golden.

## The pointer — `src/input/pointer.ts`

The canvas owns pointer position, button releases and the vertical wheel. `PollEvents` pulls the
queue through `ivanInput.nextPointer()`; `UpdateMouse` reads `pointerState()` without consuming any
events. Motion replaces only adjacent motion, not a button or wheel event. The DOM canvas rectangle
determines position, not the backing-store size (which also includes device pixel ratio). C++ still
owns game scale, hit tests and the map-square conversion. `e2e/pointer.spec.ts` tests this against
packaged Wasm, including fullscreen, overlay isolation and a primary tap (§11.6).

## Offscreen map comparison — `src/mapcompare/`

`?mapcompare=all` compares every pixel in the logical map rectangle at the end of each area
draw, including the world map. It is off by default; SDL still presents the visible game.
`ivanMapCompare.stats()` reports the checked and exact renders and pixels, undefined pixels,
unsupported op counts, and the first failure (frame, x/y, RGB565 words, and the last command
whose destination intersects that pixel, if any). `complete` means the replay exhausted, not
that it matched. The expected render and command counts come from the C++ draw recorder.

After assembling `dist/`, run `cd web && npm run e2e -- mapcompare`. The browser CI job runs the
same check: the four unmodified keyboard/pointer recordings are staged in real WASM MEMFS and
replayed to exhaustion in Chromium/ANGLE SwiftShader. The full sweep uses `--headless` to skip
uploading the SDL texture; it still draws the same software reference bitmap. The effects fixture
zaps two wands to exercise lightning and particles between map windows. A separate test runs the
visible SDL canvas and attaches a screenshot.

On `autoplay-2000`, `?mapcompare=3776&mapcrop=224,256,32,32` selects three consecutive renders
of the Underwater Tunnel control crop. `mapcontrol=unlit` and
`mapcontrol=discard-map` deliberately break lighting and persistence, and the priority fixture
deliberately removes two-nibble rejection. See [port log §10.8](../docs/port-log.md#108-the-live-offscreen-map-comparison)
for the seam and [the switch plan](../docs/webgl-map-switch.md) for what remains.

## Player HUD text — `src/ui/player-hud.ts`

WASM pushes the player-name strip and stat rows at presentation, using the same legacy-cover
generation as the message log. It owns the labels, values, tones and first-row offsets. The page
uses Spectral for the name and Plex Mono for tabular stats and sizes both off the logical canvas
rectangle. Both layers are pointer-transparent; equipment hitboxes, the silhouette and other
graphics are still on the canvas. `?hud=off` selects the bitmap text for comparison.

## Sound effects — `src/audio/sfx.ts`

The wasm module decides *what* to play, this decides *how*. Everything up to and
including the choice of file stays in C++ — `Sound/SoundEffects.cfg`, its 153
patterns, the regex match against the message text, and the private xorshift that
picks between several files for one pattern. `docs/port-log.md` §9.7 argues for
that boundary; what crosses it is a path:

```
soundeffects::playSound("The dog bites you!")   [C++]
  -> findMatchingSound  -> "bark.wav"
  -> IvanSfxPlay("./Sound/bark.wav", 127)       [bridge]
  -> ivanSfx.play(...)                          [JS: fetch, decode, schedule]
```

Fire and forget: no return value, nothing calls back into wasm, so asyncify has
nothing to unwind and a slow fetch cannot stall the frame that asked for the
sound. Everything that can fail — a missing file, a decode error, a context the
autoplay policy has not released — fails on the JS side and is silent, which is
what the SDL_mixer path does with a null chunk.

**The level is in the files, and the bus is at unity.** It used not to be: the wavs were mastered at
full scale — 100 of the 159 peaked within 1dB of 0dBFS — so this module took 12dB off everything it
played, the one place the page deliberately disagreed with native (`docs/port-log.md` §9.7a). §9.7b
moved that 12dB into `Sound/` and both builds agree again, 0.07dB apart. What a bus gain could never
have fixed came with it: the five files behind `You.* hit` were spread over 18dB, so how loud a blow
was depended on which one the xorshift picked. `tools/sound/normalize.py` holds the per-category
targets and is what a batch of replacement sounds should be run through.

```js
ivanSfx.stats()     // {played, dropped, failed, cached, voices, trim}
ivanSfx.played()    // the last few hundred paths, newest last
ivanSfx.state()     // AudioContext state, or 'none' before the first sound
ivanSfx.bus()       // the effects gain node; set .gain.value to try a level by ear
```

```
?sfx=off              never play anything (still records what would have)
?sfxbase=<url>        fetch from somewhere other than the page's own Sound/
?sfxgain=<0..1>       the effects bus, default 1, which is what native sounds like
```

`played()` is the useful one when something is wrong, because it records the call
whether or not a sound came out. A path in `played()` with `stats().played` not
moving means the module and the bridge are fine and the problem is the fetch, the
decode or the context.

**When it is silent**, in the order worth checking:

1. **`ivanSfx.played()` is empty.** Nothing is crossing the bridge, so the
   problem is in C++, not here. Almost always `SoundState`: `initSound` reads
   `Sound/SoundEffects.cfg` out of MEMFS, and if the preload is missing it
   settles on `-1` and `playSound` returns before the bridge. Nothing is printed
   when this happens. Check the file is in the package:
   `grep -c SoundEffects.cfg build-web/Main/ivan.js`.
2. **`stats().failed` is climbing.** The wavs are fetched over HTTP, not read
   from `ivan.data`, so `Sound/` has to be served beside `ivan.html`. The build
   symlinks it there; a deploy that copies only the emcc output will not have
   it. One console line per missing file per session.
3. **`state()` is `suspended`.** The autoplay policy has not released the
   context. It resumes on the first `keydown`, `mousedown` or `touchstart`;
   sounds requested before that are dropped rather than queued, deliberately — a
   suspended context does not advance `currentTime`, so queued sounds would all
   fire at once on the first keystroke.
4. **`state()` is `none`.** No sound has been requested yet, or the browser has
   no `AudioContext`.

`sfx.test.ts` pins the parts that are deliberate rather than incidental and that
a reader would otherwise be free to "fix": the 16-voice cap drops rather than
mixes, a failed fetch is cached as a failure so one missing file is one console
line per session, a sound arriving more than 250ms late is thrown away, a
suspended context drops instead of queueing, and every voice is routed through
the bus rather than the master — at unity that changes no sound, which is
exactly why it needs a test: a voice reconnected straight to the master would
ignore `?sfxgain` and `bus()` and nothing else would notice.

## Music — `src/audio/music.ts`

The same split as sfx, one level up: the module says what should be playing, this
plays it. Nothing here synthesizes MIDI — the `.mid` are never fetched by the
page. They are rendered ahead of time into OGG stems. RtMidi, the MIDI
parser and the playback engine are no longer part of the fork.
`docs/port-log.md` §9.8 has the design argument.

The playlist is the game's. `dungeon::PrepareMusic` builds it from the level
scripts and the WASM `audio.cpp` keeps it. What crosses is that list, plus the
master volume and the intensity the game recomputes every turn:

```
dungeon::PrepareMusic          [C++]  playlist for this level
  -> audio::LoadMIDIFile              -> Tracks
  -> IvanMusicPlaylist("Dungeon.mid,Dungeon2.mid")   [bridge]
  -> ivanMusic.setPlaylist(...)       [JS: choose, fetch, loop, mix]

character::Be                  [C++]  every turn
  -> audio::IntensityLevel(127 - worstBodyPartHP)
  -> ivanMusic.setIntensity(...)      [JS: three gain nodes]
```

One value travels back, because `PrepareMusic` branches on it:
`GetCurrentlyPlayedFile` is an `IvanMusicCurrentIndex()` readback resolved against
the playlist by *name*, so it stays right across the reorder a level change
performs. A plain synchronous `EM_JS` returning an `int` — no promise, no callback
into wasm, nothing for asyncify.

### The stems

IVAN's music is adaptive: as the player's worst body part gets worse, some
instrument groups fade out and others fade in. `audio.cpp`'s two volume tables
only ever produce three curves, so each track is pre-rendered as up to three OGG
stems and mixed here by three gain nodes:

| stem | MIDI channels | gain |
|---|---|---|
| `const` | 0–4, 9 | full, always |
| `fadeout` | 5–8, 10 | `127 - intensity` |
| `fadein` | 11–15 | `intensity` |

Regenerate them from the `.mid` with `tools/music/render-stems.py` and commit the
result. `Music/stems.json` says which stems each track has, and is why the page
never probes for a file that was never rendered: six of the eleven tracks have no
notes at all, so "no stems" is a normal answer rather than a fault.

```js
ivanMusic.stats()      // {track, stems, gains, intensity, volume, drift, ...}
ivanMusic.playlist()   // what the module last handed down
```

```
?music=off             never play anything (still records what would have)
?musicbase=<url>       fetch from somewhere other than the page's own Music/
?musiccurve=linear     volume as a straight ratio, not the GM square law
```

`stats().drift` is the one to watch: it is each stem's offset from the leading
one, and drift between stems of the same piece is heard as a doubled attack
rather than as a timing error. Anything under 5ms is left alone, anything over is
pulled back with a playback-rate nudge of at most 0.5% — inaudible, and
`corrections` counts those. Past 50ms the nudge cannot close the gap in
reasonable time and the stem is seeked instead; if `seeks` is climbing in steady
state, this design is the wrong one.

**When it is silent**, in the order worth checking:

1. **`stats().track` is `null` and `playlist()` is empty.** Nothing crossed the
   bridge. Either the game has music off — `ChangeMIDIOutputDevice(0)`, the "Use
   MIDI soundtrack: no" option — or `audio::Init` never ran.
2. **`stats().track` is `null` but `playlist()` is not.** The playlist is all
   silent tracks. Normal on the main menu, the world map, and any dungeon whose
   script names `Empty.mid`. Check `Music/stems.json`.
3. **`stats().failed` is climbing.** A stem in the manifest would not load.
   `Music/` has to be served beside `ivan.html`; the build symlinks it, and a
   deploy that copies only the emcc output will not have it. Or the stems were
   never rendered — `ls Music/*.ogg`.
4. **`state()` is `suspended`.** The autoplay policy. Unlike effects, music is
   picked up when the context resumes rather than dropped, because the main menu
   asks for it before any gesture can have happened.

## The harness — `src/harness/`

Two jobs, and they are the two a browser has no command line for:

```
argv.ts     the query string -> Module.arguments, before the runtime reads it
report.ts   a crash -> a report in localStorage, on the console, and POSTed
```

The goal is that an ordinary session, played with no foresight and no special
flags, produces enough on a crash to find the bug. Two things have to be true
*before* the crash, because neither can be arranged afterwards: the binary has to
carry function names, or a trap prints byte offsets nothing can resolve; and the
session has to have been recording, or there is no way to reproduce it. Both are
on by default in a `WASM_BROWSER` build. `PORTING.md` has the harness reference
and `docs/port-log.md` §9.6 the argument.

### What you get when it crashes

```
ivan: unhandled rejection
RuntimeError: memory access out of bounds
    at character::Move (ivan.wasm:0x...)
    ...

--- crash report ---
build   v059-55-gf7d61e1
seed    1755312345
keys    403
stored  ivanHarness.reports() / ivanHarness.save()

Reproduce it natively:
  ivanHarness.saveRecording()   then
  ./ivan --replay session.rec
```

```js
ivanHarness.reports()        // every stored report, newest first
ivanHarness.save()           // newest one as a .json file
ivanHarness.saveRecording()  // just the .rec, ready for --replay
ivanHarness.text()           // the live recording, crash or no crash
ivanHarness.report('note')   // file one for something that did not crash
ivanHarness.clear()          // forget them
ivanHarness.build            // the build id the report will name
ivanHarness.args()           // the argv this session handed the runtime
ivanHarness.recordingPath()  // where the recording is, or null under ?record=off
ivanHarness.endpoint()       // where a report would be POSTed, '' for nowhere
```

The last three are functions rather than plain values: all three derive from the
query string, and reading them when asked rather than at load is what keeps them
from disagreeing with what the runtime was actually given.

**The recording is the valuable part.** A stack says where it stopped; the
recording says how to get back there, because it carries the seed in its header:
`./ivan --replay session.rec` replays the session on the native build, where gdb,
valgrind and ASan all apply. Recording is on by default and changes nothing about
how the game plays; `?record=off` opts out. Version 2 captures delivered motion,
button releases and wheel steps in game pixels, in the same stream as keys.
See [Record format](../PORTING.md#record-format) for replay limits and how to
close a live or interrupted recording.

### What counts as a crash

Four paths end in a report, and each was triggered in a browser build rather
than read off the code:

| How it dies | What the page sees | `what` in the report |
|---|---|---|
| a runtime assertion, `abort()` | `Module.onAbort` | `aborted` |
| a wasm trap, or anything thrown through wasm frames | an unhandled rejection, because asyncify runs `main` inside a promise | `unhandled rejection` |
| an error thrown on the main thread | the `error` event | `uncaught error` |
| the game's own `ABORT()`, and any other non-zero `exit()` | `Module.onExit` with the status | `exited with status 4` |
| Quit from the menu, a closed window, a replay running out | `Module.onExit` with 0 | nothing: not a crash |

The fourth is the game's own fatal error and was the one missing.
`globalerrorhandler::Abort` prints its message to stdout and calls `exit(4)`
(`error.cpp:105`), which traps nothing, throws nothing and rejects nothing; until
the harness listened for the exit, an `ABORT` left its message on the console and
no report anywhere. The status says that it died and only the output says why,
so the harness chains `Module.print` and `Module.printErr` and keeps the last 12
lines of each. Stdout opens the report's `detail`: the `ABORT` message and its
bug-report footer, preceded by whatever else was printed just before -- the page
cannot tell which lines were the message, and the game prints little else there.
Stderr follows under a `stderr:` line and leads only when stdout was silent,
because the runtime warns there at every new game
(`emscripten_set_main_loop_timing`) and in arrival order that warning led every
abort that followed. Last is the stack taken inside `onExit`, where `exit()`,
`Abort` and its caller are still on it. V8 keeps ten frames by default and the
caller is the eleventh -- every wasm call is three frames deep in asyncify's
wrappers -- so the limit is raised for that one Error.

The listener, and so PostHog, gets the status and that stack and **not the
message**. An `ABORT` message is a format string with the game's values in it,
some of them the character's name (`cmdcraft.cpp` puts `GetName()` in one), and
no rewrite on the page can tell a name from any other word. The stack names the
function that called `ABORT`, which is most of what the message would have said;
the message itself is in the stored report and the `IVAN_CRASH_ENDPOINT` POST,
which already carry the recording and with it the name. Status 1 is the
allocator's handler (`error.cpp:124`) on stdout and a harness failure such as a bad argv
(`harness.cpp:139`) on stderr.

All three hooks are read from `Module` by `ivan.js`, `print` and `printErr` once
at startup, so they are chained in `Install()`, before it loads. `shell.html`
has an `onExit` of its own for the same statuses, which is what puts "The game
stopped" over the canvas.

**Nothing in the four failure paths may throw** — `onAbort`, a rejected promise
for a trap unwinding out of asyncify, the `error` event and `onExit`. All of it runs while
something has *already* gone wrong, so every entry point is wrapped and every
failure is swallowed after a console warning: a handler that throws replaces the
crash being reported with its own, which is worse than the bug being chased
because it is invisible. That is most of what the node tests check.

### Sending reports somewhere

Reports are local-only by default: `localStorage` and the console, with
`ivanHarness.save()` to get one out by hand. The POST hook is wired and inert
until an endpoint is set.

```bash
IVAN_CRASH_ENDPOINT=https://example.com/ivan-crash npm run build
```

```
ivan.html?crashlog=https://example.com/ivan-crash
```

An environment variable, not a CMake cache variable — `-DWASM_CRASH_ENDPOINT`
used to exist and is gone. The value is `--define`d into the bundle by
`build.mjs`, so it is a `web/` concern and nothing in CMake needs to know it. Not
a secret either way: it ships inside `ivan-page.js`, which every player downloads.

It sends the whole report as JSON, `keepalive` so it outlives the page — which a
crash is usually followed by. `keepalive` caps a body at 64KB, so a long recording
is dropped from the POST and kept locally rather than losing the report; the key
count says so, and the stored copy keeps its recording.

### Why the query string is argv

`Module.arguments` is read by the runtime once, at startup, which is the whole
reason the shell's `<script>` sits before `{{{ SCRIPT }}}` and after the `Module`
literal — and the reason the browser suite asserts that `?seed=999` comes back out
of the recording header. Every option the page does not answer itself is forwarded
verbatim, so `?sfx=off` reaches the game as `--sfx off`: `harness::ParseArgs` is
an if/else-if chain with no else (`harness.cpp:357`), so it is ignored rather than
rejected, and the page keeps one list of options rather than two that must agree.

## Analytics — `src/analytics/`

Is anyone playing, is it crashing, and how does the WebGL map perform? Answered with
[PostHog](https://posthog.com), and **off unless the bundle was built with a
key**:

```bash
IVAN_POSTHOG_KEY=phc_... IVAN_POSTHOG_HOST=https://us.i.posthog.com npm run build
```

Environment variables read by `build.mjs`, the same way as `IVAN_CRASH_ENDPOINT`
and for the same reason. The key is a public client-side key, not a secret — it
ships inside `ivan-page.js`. `deploy.yml` takes both from GitHub Actions
repository *variables* of the same names; `IVAN_POSTHOG_HOST` defaults to
PostHog's US cloud when empty.

With no key, off means absent rather than idle. `main.ts` imports the one module
that imports `posthog-js` (`client.ts`), and `build.mjs` resolves that import to
`absent.ts` instead — esbuild cannot drop the library as dead code, because the
package does not declare itself side-effect free. The main bundle is about 30KB
without a key and 249KB (84KB gzipped) with one; `bundle.test.ts` builds both
and checks that neither the library nor the map sampler ships without a key.
The keyed size is posthog-js's slim, no-external build plus the one extension
`client.ts` asks for: the slim build has a `captureException()` with nothing
behind it, which returns undefined and sends nothing, silently. That pair is
214KB minified by itself against 452KB for the default build, and has no session
recorder, surveys, toolbar or autocapture compiled in and no code path that
fetches them from PostHog's CDN afterwards.

So a local build, the corpora and `npm run e2e` on a developer's machine load
nothing and send nothing. `?analytics=off` switches a keyed build off for one
page load.

### What is sent

| event | when | properties |
|---|---|---|
| `$pageview` | the bundle ran | |
| `game started` | the game left the main menu | `how`: `new` or `loaded` |
| `game ended` | the game returned to the main menu | `how`: `death`, `victory` or `quit`; `minutes` |
| `session heartbeat` | every 5 minutes, if the tab is visible and a key or click happened since the last one | `minutes` since load, `playing` |
| `map renderer` | once per page load with map frames, on the first hide, navigation or runtime exit after play | `renderer`, `gpu`, `fallback`, `fallback_reason`, `renders`, `presents`, `webgl_presents`, plus median and p95 `upload`, `submit` and `interval` in milliseconds (`*_median_ms`, `*_p95_ms`), and `interval_samples` |
| `$pageleave` | the tab closed (posthog-js's own) | |
| `$exception` | the harness filed a crash report | `what`, `stack`, `seed`, `ivan`, `keys` (a count), `playing`, `minutes` |

Every one of ours carries `build`, the id `ivanHarness.build` names. posthog-js
adds its usual envelope to each: URL, referrer, browser, OS, screen size,
timezone, and ids for the session and the page load. PostHog's servers see the
IP address and derive a country and city from it; "Discard client IP data" in
the PostHog project's settings is where that is turned off, not here.

The map event reports the active renderer (`webgl`, `canvas2d` or `sdl`, ignoring brief
software-only overlays) and the most recent WebGL failure (`creation_failure`, `context_loss`,
`load_failure`, `render_failure`), or `opt_out` for an explicit SDL choice.
A software frame alone, without an opt-out or failure, is not a fallback. `gpu` is the
WebGL driver string `ivanMapView.stats()` shows, or the same query on the
existing SDL WebGL context at the first map present (`null` if unavailable).
It can distinguish GPU and
driver models; there is no new ID, storage, context creation, or pixel readback.

`renders` counts map draws and `presents` counts frames with a new map draw.
`webgl_presents` is the subset that showed the WebGL map. Timing percentiles use
up to the last 1,024 samples of the reported renderer. Upload and submit are CPU
timings. Submit includes the Canvas 2D conversion and paint when that base is
active, plus map submission for WebGL. The interval is wall time
between consecutive map presents in that mode, including browser scheduling;
its percentiles are `null` if there was no such pair. No raw timings, pixels or
WebGL error text leave the page. Headless and comparison-oracle runs do not
collect map telemetry.

**The game says none of this.** There is no C++ hook for "a game started", so
`game.ts` reads it off two things the wasm side already lets the page see:

- **The music playlist**, which `audio::PushPlaylist` forwards unconditionally
  and whatever the volume. `game.cpp` pushes `newgame.mid` at the top of a new
  game, `mainmenu.mid` whenever `game::End` returns to the menu, and
  `defeat.mid` / `victory.mid` from the two endings. `main.ts` puts the watcher
  in front of `ivanMusic.setPlaylist`.
- **The save files the game opens**, through the same `FS.trackingDelegate` the
  saves module syncs from (`Saves.OnOpen`). `game::Load` sets no music, so a
  save made on the world map resumes with `mainmenu.mid` still on the list —
  the playlist alone missed every such load until the player walked into
  somewhere. What a load does do is open a world or level file to read; the
  Continue menu reads each `.sav` for its header and never touches those.

It is inference and it has edges. `quit` is both "save and flee" and "cowardly
quit", which are indistinguishable from here. A tab closed mid-game ends with a
`$pageleave` and no `game ended`. Under `?saves=off` nothing watches the mount,
so a world-map load is only seen once the music changes.

### Crashes

`harness/report.ts` already owns the four failure paths — `onAbort`, an
unhandled rejection, the `error` event, a non-zero `onExit` — and its `Take()` is the one place they
meet. Analytics is a listener on that (`Harness.OnCrash`), so PostHog's error
tracking gets exactly the crashes a stored report exists for, once each, beside
the `localStorage` copy and the `IVAN_CRASH_ENDPOINT` POST rather than instead of
either. posthog-js's own exception autocapture stays off: it would be a second
set of listeners on three of the same events, and it would still miss the fourth.

The stack goes twice: parsed into `$exception_list`, and raw as `stack`, because
the parser was written for JavaScript frames and drops a wasm frame it cannot
read. A wasm abort hands `onAbort` a string, so the Error is made there, where
`abort()` and its callers are still on the stack. A fatal `ABORT()` is made the
same way inside `onExit`, but its message is only `exited with status 4`: what
the game printed stays in the stored report ("What counts as a crash"). `ivanHarness.report('note')`
goes down the same path and arrives as `what: reported by hand`.

### What is not

- **No identity.** `persistence: 'memory'`: no cookie and nothing in
  `localStorage`, so the id lasts one page load. A player is counted once per
  visit and cannot be followed across visits — "unique users" in PostHog means
  page loads. No person profiles.
- **Nothing typed.** No autocapture, no session recording, no heatmaps, no
  surveys, no feature-flag or remote-config request. The heartbeat's key
  listener keeps one boolean. The `keys` on a crash is a count.
- **No recording, no save, no name.** The crash report's recording contains delivered
  keys (including character names) and pointer events, and it stays in the
  stored report. An abort message can quote a save path, which *is* the name
  (`/ivan/Save/<name>.sav`), so anything under `/ivan/` is rewritten to
  `/ivan/<path>` in the message and the stack before it leaves. The game's own
  `ABORT()` message can hold the name with no path around it, so it is not sent
  at all.
- **No bots.** posthog-js drops events from anything that looks automated,
  headless Chromium included — which is why `e2e/analytics.spec.ts` has to
  disguise itself to see one.

### The browser suite and a keyed build

CI runs Playwright against the artifact it is about to publish, and that
artifact has the real key in it. Every spec therefore imports `test` from
`e2e/page.ts`, which answers any request leaving the page's origin itself: no
CI run files an event in the real project, and the requests become something
`analytics.spec.ts` can read. That spec has one test for each kind of `dist/`
and skips the other.

## Saves — `src/saves/saves.ts`

The game writes saves with `fopen` and knows nothing about any of this. What
changed for it is one line: `GetUserDataDir()` answers `/ivan/` on this target
rather than `PORTABLE_BUILD`'s `"./"` (`save.cpp:838`), and `/ivan` is an IDBFS
mount. `docs/port-log.md` §9.10 has the design argument.

### What is in the mount

Everything the player accumulates, because it is one mount and not three:
`Save/`, `Bones/`, `Scrshot/`, `ivan.cfg`, the highscore table and the answer to
the name prompt. What is *not* in it is `Graphics/` and `Script/`, which are
read-only and live at the MEMFS root that `ivan.data` populates, and
`/session.rec`, which is the crash recording and belongs to `src/harness`.

`.bkp` backups are off on this target (`save.cpp:28`) — they are 35% of a save
set and IndexedDB would keep every byte of them.

### From the console

```js
ivanSaves.stats()      // mounted, dirty, syncs, failures, populateMs, lastError
ivanSaves.files()      // what is in the mount, with sizes
ivanSaves.bytes()      // their total
ivanSaves.estimate()   // navigator.storage.estimate(), in MB
ivanSaves.flush()      // sync now; resolves when IndexedDB has it
ivanSaves.wipe()       // delete every save, then reload
```

```
/play/?saves=off               do not mount; play in a scratch filesystem
/play/?wipesaves               delete the database before mounting
```

**`?wipesaves` is the one to know.** Persistent saves mean a save the game cannot
load fails on every load, and a player who cannot reach the menu cannot use a
console API that lives behind it. It deletes the database before the mount, so
there is no open connection to fight. If another tab has the game open, IndexedDB
queues the delete instead of doing it and the page says so rather than claiming
success.

### When saves do not persist

The game's **Quit** and the end of a replay wait for pending writes before
Emscripten closes the IndexedDB connection. Closing the browser tab is different:
hiding the page skips the debounce, but the browser can still tear it down
before an asynchronous write commits.

In the order worth checking:

1. **`ivanSaves.stats().readOnly` is true.** Three things set it, and all three
   print: another tab holds the lock, IndexedDB refused (a private window, or
   third-party storage blocked), or the page was opened with `?saves=off`.
2. **`stats().writes` stays at 0 while the game plainly saves.** The write
   tracker is `FS.trackingDelegate`, which only exists when the module is linked
   `-sFS_DEBUG=1`. Check with `grep -c trackingDelegate build-web/Main/ivan.js`.
   Without it the mount populates and the game plays, so this fails silently
   except for the one line the module prints at boot.
3. **`stats().failures` is climbing.** Read `stats().lastError`. A full disk
   arrives here as `QuotaExceededError`; the files stay in MEMFS and every later
   write retries.
4. **`stats().dirty` is stuck true with `tempDeferrals` climbing.** A `.tmp` is
   sitting in the mount and the sync is refusing to run over a half-written save.
   After ten attempts it gives up waiting and syncs anyway.

### Two tabs

Two tabs on one origin share one database and each holds its own MEMFS, so
whichever syncs last overwrites the other's saves wholesale. The first tab takes
a Web Lock for the life of the page; a tab that cannot get it plays with syncing
off and says so on the page, which loses that session's progress but not the run
already stored. A browser with no `navigator.locks` at all is not a reason to
stop saving.

## WebGL map

WebGL is the default for the map in interactive browser play. Use **WebGL**
above the game to switch live between the page presenter and SDL. The button
remembers the choice in this browser; `?webgl=on` or `?webgl=off` overrides it
for one page load without saving. With WebGL selected, Canvas 2D presents
the software framebuffer from the first menu. An eligible map is layered on
top; if the map fails, play continues on Canvas 2D without changing the
saved choice. Toggle off and on to retry. Stretched frames (including xBRZ)
use the complete software frame, presented by whichever path is selected.

The offscreen `?mapcompare=...` oracle and visible WebGL are mutually exclusive.
`?headless` and `?page=off` disable the visible map, and browser `?replay=…`
keeps its previous opt-in policy. Native and Node/WASM are unchanged.
For a local timing sample, add `?mapprofile=on` (or `&mapprofile=on`) and read
`ivanMapView.stats()` in the console. `frames` separates SDL upload/submit,
`pageBase` (Canvas 2D), and map upload/submit, and includes CPU time at the
present boundary and wall-clock time between presents. `ivanFrame.stats()`
reports the actual presenter and counts on both paths; with profiling it also
samples Canvas 2D conversion and paint separately. These are not GPU timer queries.

## What is here

```
web/
  src/
    main.ts                 the entry point, and the only place a global is assigned
    env.d.ts                IVAN_BUILD_ID, IVAN_CRASH_ENDPOINT and the two IVAN_POSTHOG_*, esbuild --define
    audio/
      sfx.ts                sound effects, and sfx.test.ts
      music.ts              the soundtrack, and music.test.ts
    harness/
      argv.ts               the query string as argv, and argv.test.ts
      report.ts             crash reports, and report.test.ts
    saves/
      saves.ts              the player's data in IndexedDB, and saves.test.ts
    input/
      keys.ts               a DOM key event as the game's ints, and keys.test.ts
      input.ts              the listeners, the queue and the state bits, and input.test.ts
    analytics/
      analytics.ts          usage events and crash capture, and analytics.test.ts
      game.ts               menu or playing, read off the music playlist
      client.ts             the only import of posthog-js
      absent.ts             what client.ts resolves to with no key
      bundle.test.ts        builds the bundle both ways and reads it
    platform/
      query.ts              the query string, once, for ?sfx=off ... ?wipesaves
      build.ts              the esbuild --define values, readable under node
    bridge/
      contract.ts           the eight EM_JS targets, checked from both ends
      contract.test.ts      parses the C++ and diffs it against contract.ts
      globals.d.ts          the console APIs and the Module object, typed
  e2e/                      Playwright, against an assembled dist/
    page.ts                 the `test` the specs import: nothing leaves the origin
  build.mjs                 esbuild
```

Modules cross into `src/` one at a time, and `src/main.ts` keeps the list it has
initialised so the browser test fails on a module that did not load rather than
on a feature that is quietly missing. All four of the files that used to be in
`tools/web/` are here, and the keyboard and pointer beside them; graphics and the UI are what is
left, and they are still C++.
