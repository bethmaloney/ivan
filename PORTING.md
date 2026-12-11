# Porting IVAN to the browser

A fork of [Attnam/ivan](https://github.com/Attnam/ivan) that turns IVAN into a browser game, live at
[playivan.pages.dev](https://playivan.pages.dev). This is the reference: the seams the port is built
around, the harness that proves it, and where the work stands. Commands are in [AGENTS.md](AGENTS.md);
what each finding was and how it was found is in `docs/port-log.md`.

## The shape of the port

- **Keep the game logic.** `Main/` is ~106k lines of 25-year-old C++ and it stays, compiled to WASM
  by Emscripten.
- **Replace the presentation.** Graphics, sound, music, input, UI and config move out of C++/SDL and
  into TypeScript on the page. SDL and everything that exists only to serve it comes out as each
  piece crosses.
- **Host it on Cloudflare Pages.** Project `playivan`; landing page at `/`, game at `/play/`.

## Why the harness exists

IVAN had **no test suite** when the port started. Rewriting or porting 100k+ lines of 25-year-old
C++ with no oracle is how forks die, so the oracle came before the port work. The native FeLib
unit tests now check individual functions; they do not replace whole-session replays.

The harness records a session, replays it deterministically, and hashes every frame so two builds can
be compared byte for byte. It also **captures the screen** — as a PNG and as a text layer — which is
what makes it possible to steer the game to a state worth testing in the first place. With only
hashes there is no way to decide what to press next, so no interesting game state can be reached, so
none can be tested.

### The two seams — do not conflate them

1. **Framebuffer equality**, while C++ still renders. Native and WASM must produce identical frame
   hashes. This validates the *toolchain*: Emscripten, libm, float behaviour, struct layout.
2. **State-stream equality**, once the page takes over rendering. Pixels will legitimately differ
   then — that is the point of the rewrite — and the golden master becomes the state crossing the C
   API. `docs/port-log.md` §7.5. The digest that will be compared exists and has goldens
   (`state.jsonl`, §7.5a); nothing on the page reads it yet.

Seam 1 is where the work is. Pixel comparison validates the *port*; state comparison validates the
*rewrite*. You need both, in that order.

**The determinism rows and the native-vs-WASM rows measure different things, and the second is much
harder.** A build reproducing itself only needs the *program* to be deterministic. Two builds
agreeing needs every place the program leaves a choice to the *compiler or the standard library* to
have been closed as well — §9.4 is a list of a dozen such places that no same-build test could ever
have found.

## Where it stands

**Seam 1 is open and proven on the three original keyboard corpora and the browser pointer
corpus.** The WASM build runs headless under bare node, and native and WASM replays agree on the
traces, text logs and screenshots. On the original three, the world maps and level files were
also byte-identical. The `.sav` differed by one byte — `GetTimeSpent`, a wall-clock second
boundary that no determinism work removes.

**The game is playable in a browser**, which is a second host for the same WASM core and not progress
on seam 1. The browser build has never been compared against a golden and is not an oracle:
`NODERAWFS` is what lets the harness write a trace, and turning it off is the first thing
`WASM_BROWSER` does.

| Crossed into `web/` | Still C++ |
|---|---|
| sound effects (§9.7), music (§9.8), the harness (§9.6), saves (§9.10), keyboard and pointer (§11), visible map presentation (§10), passive message log, message history, ordinary text lists, stats and player-name text, main menu, opening story pages, yes/no confirmations | map commands and SDL fallback, panel graphics, illustrated and specialized lists, typed prompts and other menus |

`audio/` retains the playlist bridge to the page, not the native MIDI engine. `tools/web/` holds
`shell.html`, the build tooling (`dist.py`, `serve.py`) and the landing page; **there is no
JavaScript in it and no `--pre-js` in the build**.

What is left to cross is not a file move: SDL surfaces, an SDL event loop and a C++ menu system, so
each is a rewrite against a browser API. The golden traces still cover all three — which is the
coverage they are about to lose, and why `web/e2e/` exists.

**Phase A of the graphics work has landed and none of it is in `web/`.** The map render appends to a
command buffer instead of blitting, and the same C++ bitmap methods drain it into the same double
buffer at the end of the render (§10.1) — native only, no JavaScript, and every golden either
byte-identical or moved for a written reason. What it bought is the end of two couplings a page could
not have carried: the map render no longer reads the double buffer back (3,943 times a run on
autoplay-2000, now 0 — §10.4), and a square's map memory is a list of draw commands naming tiles by
`graphicid` rather than 524 bytes of raw screen pixels in the save file (§10.3). The list is what
crosses in phase C. Until then graphics is still C++, and the count that says how much of it the
original plan had accounted for is §10.5.

**Phase B has landed too, and it is harness only.** Each map render's list is hashed into a third
trace, `draws.jsonl`, with a golden per corpus (§10.7). Native and WASM agree on it on all three
corpora, and — the point of doing it before phase C rather than during — it agrees with the frame
hash about which corpora match, in both planted directions: change one command and both move; change
only the replay and `compare-targets.sh` reports the two oracles disagreeing. The frame hash is what
phase C retires; this is what is left standing to check the page's input against.

**The phase C comparison is opt-in and offscreen.** The browser can shadow the whole logical
map at every render of the four committed corpora, including the world map, and compare integer
WebGL2 against the C++ software double buffer (§10.8). Separately, WebGL is the default
visible map layer on an interactive browser visit. Canvas 2D presents the complete
software frame in either setting. The browser does not create an SDL window, renderer or
texture; SDL surface and timing calls remain. The offscreen comparison and the existing frame
and draw goldens stay in force. See [renderer selection and oracle boundaries](docs/webgl-map-switch.md).

**Phase D starts with the passive log, not the font renderer.** `msgsystem::Draw` takes the same
eight bottom-anchored rows that `felist::QuickDraw` paints, including wrapped continuation rows
and the age-adjusted colors. It publishes a snapshot and logical framebuffer rectangle when the
canvas presents. The page layers Spectral and IBM Plex Mono over that rectangle without owning
any input or map coordinates. The opaque layer replaces the visible glyphs; the bitmap underneath
remains the fallback when a legacy screen covers it or the page bridge is off. Message folding,
scroll anchor, and save format are unchanged.

Lists, menus, fades and prompts invalidate the staged rectangle. At presentation the producer also
checks the dungeon generation, map overview and game question flags. An animation present alone
does not reshow an invalidated log; it takes another gameplay draw. See the message trace below for
the native/Node oracle and `web/e2e/message-log.spec.ts` for the browser's typography and lifetime.

### Browser modal contract (E1)

`M` is the first browser-drawn interactive screen. The game owns the model and calls
`browsermodal::Open(screen, snapshot)` through `EM_JS`; JavaScript copies the JSON during the call.
If the page bridge is missing/off, the screen is unknown, another modal owns input, or this is a
headless run or replay, opening returns false and C++ takes the software path. `ivan-ui.js` is a
separate browser-surface bundle; the page installs its two message bridges before `main`, and a
missing bundle leaves the C++ fallback.
There is one active modal and no modal stack. The dialog uses the browser's top layer, so the SDL
canvas, any WebGL map layer, and the passive DOM log do not compete with it for focus or z-order.

On acceptance the page clears its pending keys and pointer samples, held Escape, composition state,
and pointer button/touch/wheel state. `showModal()` makes the background inert and the view focuses
its own scroll region; even the canvas input handlers and the body-to-canvas keyboard fallback are
gated. C++ discards the keystrokes and pointer samples it had already prefetched, and invalidates the
passive log using `messagecover`. Until the result is available, `browsermodal::Wait()` sleeps with
explicit `emscripten_sleep(0)` yields. The C++ caller stays blocked on that stack, but the page can
paint, handle input, and scroll. No `GET_KEY`, gameplay, SDL present, or callback into WASM is needed.

An event handler only posts one typed result to the page's mailbox (`dismissed` for history).
WASM pulls it through `takeResult()`; only that pull closes the dialog, clears the handoff state,
and restores canvas focus. Keys still held from the modal cannot repeat into gameplay. Future
screens should return a typed cancellation or value (stable entry ID, validated string, etc.) and
leave gameplay validation and side effects in C++, not pass UI keycodes back to the game.

Yes/no prompts use a separate boolean result. The bridge records one equivalent legacy input
(`y`/`n` or `1`/`2`) for live recordings; native, Node, browser replay and a missing page bridge
still run the software controls. The prompt text is not a policy: `TruthQuestion` has 103
No-default calls, two Yes-default calls (wishing and choosing the main material), and 17
required-answer calls. Some display `[y/N]` even though they require an answer. No current caller
passes the optional alternate Yes key; a caller that does keeps the software path.

| Producer | Answer and cancellation |
|---|---|
| `TruthQuestion` with a default | `Y`/`N` in either case; other recognized game keys use the supplied default. Escape always declines, including on a Yes-default question. |
| `TruthQuestion` requiring an answer | `Y`/`N` in either case, or activate a button. Enter on the question and Escape do not answer. |
| `AlertConfirmMsg` in confirmation mode | Only lowercase `y` affirms by shortcut; other recognized game keys decline. The three callers are normal backup restore, wizard backup restore over a newer autosave, and loading despite save problems. In the two backup branches, No declines restoration but still continues the load. |
| Binary `Yes / No` menus | `1`/`2`, or Up/Down then Enter; a fresh Enter starts with the legacy Yes default, and Escape does not select. This covers an incompatible save's Start new game, overwriting incompatible highscores, and quitting when saving is unavailable. |

Focus starts on the question, not the affirmative button. Tab navigates to the details/buttons;
the focused problem details keep their scrolling keys.
Enter or Space on a focused button is an explicit answer. Repeats, outside/auxiliary clicks and
blur don't answer. A forced close never affirms. C++ still decides whether to load, restore or
replace a file. One-button notices, the three-choice save/quit menu, and typed prompts are out
of scope.

History snapshots are chronological `felist` rows, with timestamp/turn and RGB565 tone from the
same producer as the log. IDs are indices into that immutable snapshot (not saved identifiers);
filtering preserves them. Text is selectable, wheel/touch use native scrolling, and the view opens
at the newest entry. It keeps the inverse list's keyboard directions: Down/Page Down and Space
page older, Up/Page Up page newer, Home goes to newest and End to oldest. Space at the oldest end,
Escape, middle click, or Close dismisses; F1 and Ctrl+F/Ctrl+Delete stay local. The passive scroll
anchor is not changed. It is drawn as the raster lists are -- black panel, `DARK_GRAY` rule, white
topic and `- ... -` footer -- and placed from the canvas over the default list area, so a short
history sits where the raster one would and a long one fills the map. Live recordings write one
canonical Escape for the software replay instead of recording browser-local gestures. A replay never opens a DOM modal, even in the browser.

### Plain text lists

Ordinary callers opt in with `felist::DrawPlain`: in-game settings and key setup, `?` keyboard
layout, weapon skills, stethoscope details, pet actions/orders, crafting, and the materials
manual. Drawers, image rows and special presentation modes still use software, as do inventory,
equipment, main-menu configuration and save chooser, and prompts. The high-score
screen uses the same list in read-only mode from the main menu and after a run that ranks.
C++ loads and formats the existing score file, including the highlight for the last addition.
Empty and incompatible files show the original notice in the same dialog frame and record
one Escape for the software notice on replay.
The page takes the topic, description, layout, colors, rows, filter and list keys from C++. It
renders one page at a time in the history dialog. Page letters (when enabled), explicit
shortcuts, arrows, page keys, filter, help and pointer gestures stay local. The matching rows keep
their original selectable ordinal, including when entries have identical text. C++ checks the
selected and focused ordinals against the filter before persisting it or returning to the caller.

With the browser's default recording on, the harness writes one semantic `K … 545` record for a
DOM list: outcome (1 dismiss, 2 finish, 3 select), original selectable ordinal or `-1`, focused
ordinal or `-1`, and a `-` followed by the filter's UTF-8 bytes in lowercase hex. Navigation and
closing gestures are not gameplay input. At an opted-in list, a replay consumes this result
without opening a dialog; legacy recordings still use the software list and consume the ordinary
keys and pointer samples. There is no save-file change. `web/e2e/plain-list.spec.ts` covers the
actual WASM round trip, including a filtered setting and an alternate command key.

### Story pages

Only the two new-game story pages opt in to `iosystem::StoryPage`, one blocking call per
page. C++ owns the text and RGB565 color and keeps the original `TextScreen` for native,
Node/WASM, replays and browser sessions without the page bridge. In the DOM, single newlines
are the raster's line wraps; blank lines delimit paragraphs. The page reflows those paragraphs
in the in-game Spectral face over the black playfield. When the prose overflows, wheel, touch,
Up/Down, Home/End and paging keys scroll it without advancing. Other game keys (including Enter,
Space and Escape) or Continue advance only the current page. Tab stays local to the dialog.

The modal handoff discards queued input and suppresses held-key repeats across owners. Each
accepted page writes one canonical Enter to the live recording, which the original raster
screen consumes on replay. This primitive is for one-page narrative acknowledgements, not
prompts, animated interludes or status messages.

### Main menu

C++ supplies the numbered actions, license and version to the browser, and handles the selected
entry through the same switch as the software menu. Continue is offered even with no saves: the
engine's chooser decides what is loadable and what notice to show. The title images come from
the preloaded `Graphics/Menu*.png`; the extra-graphics option still changes art and asks C++ for
the original selection sounds. The frame-sized menu leaves the page toolbar available.

The input handoff uses the browser modal mailbox, though the menu itself is not a modal dialog.
Only the selected entry is recorded, as the equivalent `1`–`5` shortcut. The software renderer
still handles headless, native/Node, replay, and browser visits with `?mainmenu=off`.
`web/e2e/main-menu.spec.ts` runs against the packaged browser, crosses both story pages into
gameplay, and creates and reloads a real save.

### What is measured, and what that does and does not cover

| | |
|---|---|
| Each corpus, 8 isolated runs — trace, text log, PNG | **1 distinct outcome**, matching the committed golden |
| The longest corpus, 16 concurrent runs on a saturated machine | **1 distinct outcome**, byte-identical to the unloaded run — 1,703 turns, 28 distinct death messages, 4.8M RNG draws (re-measured on the §7.12 re-recording, 16 runs on 4 cores) |
| Keyboard and effects corpora at thirteen display configs (six zooms, seven windows to 2560x1440), one build | **byte-identical game and state traces**, different frame traces (§10.10) |
| Each corpus at six `--visual-seed` values, one build | **a byte-identical game trace**, and a frame trace that differs — the liveness half (§6.10d) |
| Native vs WASM, all three corpora | trace, text log, screenshot, sidecar, `.wm` and every level file **byte-identical** |
| Native vs WASM, the draw list — 229,297 commands on the longest corpus | **byte-identical digests**, and the same verdict as the frame hash on every corpus (§10.7) |
| Native `--headless` vs native windowed | **byte-identical** on every artifact |
| valgrind uninitialized reads, every corpus | **0 errors / 0 contexts** |
| Uninitialized bytes reaching a level file | **0**, at two `MALLOC_PERTURB_` values |
| Level file across 8 ordinary runs — ASLR on, no heap fill | **1 distinct** |
| Host-libm calls made by the game | **0**, from 27,496 (§6.7) |
| `portmath` under GCC vs under emcc, 14,000 evaluations | **bit-identical** |

The CPU-load row is the meaningful one *for the risk it was designed to test* — wall-clock leaking
into game state. Saturating the machine and still getting identical output is real evidence about the
clock. Its turns/deaths/draws read "2,800 turns, 36 deaths, 9.7M RNG draws" until §6.10 re-measured
them: those figures came from an ad-hoc auto-play run made while the harness was being written,
before any corpus was committed, and never described `autoplay-2000.rec`. The "1 distinct outcome"
half was right then and is right now.

**Read all of it narrowly.** Every number is a property of the levels these three key sequences
generate. Native-vs-WASM is unblocked *for the reached paths* and unproven elsewhere:

- **No corpus generates New Attnam**, and a 116-key browser recording that enters it diverges at
  frame 513 during the town's *generation*, ~1.06M draws in, native taking 3,274 more draws than
  WASM. That is coverage, not a regression — it is the §9.4 hunt again on a level no corpus reaches,
  and the recording reproduces on demand. **Widening the corpora is the single most valuable thing to
  do next.**
- **A clean memcheck means clean on what this corpus touches**, nothing more. §6.6e is the second
  time a corpus change alone surfaced a family that three earlier passes had walked past.
- **`.wm` still has the §6.2 residue**, and no corpus visits enough of the world map to write the
  whole file.
- **Every run above uses one window size and one zoom.** `run-corpus.sh` pins the configuration,
  which is what makes the comparisons mean anything and is also why the player's `DungeonGfxScale`
  sat in the game's random stream unnoticed for the whole port (§6.10). `compare-configs.sh` varies
  both axes and compares the whole game and state traces (§10.10). Its window axis used to stop at
  width 1024, where the backdrop started deciding the character you roll; §7.12 fixed that and
  the sweep now runs to 2560x1440.

## The input seam

Issue #29. **The browser page owns the keyboard and pointer.** Native and the node target are
untouched, and no golden can see live input: a replay returns from the top of `GetKey` (§11.1).

The seam is `globalwindowhandler`'s two buffers. `KeyBuffer` and `MouseBuffer` stay, `GetKey` stays
their only consumer, and what changes per target is what fills them:

| | native, node | browser |
|---|---|---|
| keys | `SDL_KEYDOWN` + `SDL_TEXTINPUT` through `ProcessKeyDownMessage` | `web/src/input/`, pulled by `PollEvents` |
| pointer | `SDL_MOUSE*` through `ProcessMessage` | `web/src/input/pointer.ts`, pulled by `PollEvents` and `UpdateMouse` |
| focus, Escape held, last event a keyup | `SDL_GetWindowFlags`, `SDL_GetKeyboardState`, a static | one read of the page's state |
| gamepad | `SDL_CONTROLLER*` | none, by decision (§11.4) |

**The game pulls; the page never calls in.** `web/src/input/keys.ts` turns a DOM `keydown` into the
ints a recording holds, `input.ts` queues them, and `PollEvents` drains the queue through
`IvanInputNext`, a synchronous `EM_JS` returning an int with 0 for empty. `IvanInputState` is the
other keyboard read: four bits. The pointer reports a normalized position, either with a queued
button/wheel/motion event or as live state for hover. C++ scales it into the existing `mouseclick`
pixel space; `ScreenCoordinatesToPos` and the hit tests are unchanged. All calls are inside the
bridge contract test. No page listener can re-enter a module that Asyncify has unwound.

**The ints are the interface.** They are the recording format, `play.py`'s table and the list under
*Record format* below, and a browser session has to replay natively, so `keys.ts` reproduces
`ProcessKeyDownMessage`'s rules in its order, including the ones that look wrong: Shift+Left is
`HOME`, numpad 5 is `.`, Shift+Enter is nothing. `keys.test.ts` reads its expected values out of
`felibdef.h` and out of the committed recordings, not out of the table. Where the page deliberately
differs from SDL, §11.2 lists it.

**Only the page owns browser display and input.** With SDL's video/event setup no longer on the
browser path, there are no SDL DOM listeners to suppress and no SDL events to poll. The page
owns framebuffer sizing, fullscreen and focus; SDL still supplies the clock and delays.
Native and Node/WASM retain their SDL paths as independent references.

**Keys go to the game only while the canvas has focus**, and only an event the table translates has
its default cancelled, so `Ctrl+R`, `F5`, `F12` and every other browser shortcut the game has no use
for still work. A key pressed with nothing focused focuses the canvas and is delivered; a pointer
click on one of the two buttons hands focus back.

### The staged plan

| stage | what | state |
|---|---|---|
| 1 | keyboard on the page | **landed** (§11) |
| 2 | pointer on the page | implemented (§11.6) |
| 3 | record the pointer and replay the first mouse corpus | implemented (§11.7) |
| 4 | better mouse controls: hover to look, context actions; then squares instead of pixels (needs phase C) and DOM menus (phase E) | after 2 and 3 |
| 5 | SDL out of browser input: a neutral key type for the `SDL_Keycode` leaks, `SDL_GetTicks`/`SDL_Delay` replaced | SDL init and event polling removed; types and timing remain |

One coupling with the graphics track, in either order: **input only arrives at a yield**, and two
loops — the death screen's `while(!READ_KEY())` and a multi-turn action's `WAIT_FOR_KEY_DOWN` — rely
on the explicit `emscripten_sleep(0)` at the browser's frame-present boundary. It applies equally
to the page and SDL presenters.

## Builds

Three targets, three build directories, all needing `-DWIZARD=ON -DPORTABLE_BUILD=ON`. Commands in
[AGENTS.md](AGENTS.md).

| dir | what it is for |
|---|---|
| `build` | native — the reference build, and where gdb, valgrind and ASan apply |
| `build-wasm` | WASM under node — the seam-1 oracle. `NODERAWFS`, no preload |
| `build-web` | WASM in a browser — the actual product |

Use a **separate directory** for each. `build-wasm` is the oracle and the two WASM hosts do not share
a configuration.

### Desktop retirement

The browser is this fork's only supported interactive game. Running native `ivan` with no arguments
prints the browser URL and headless replay guidance instead of starting the game. Explicit CLI
entry points (`--help`, `--version`, `--defgen`, `--defval`, replays, recordings and captures) are unchanged.
The native executable is the reference for debugging and the harness. Node/WASM is the other half
of the parity check, not a replacement for native debugging.

The first deletion is native MIDI playback: RtMidi, the parser and the playback thread are gone.
The old headless path skipped the sound-effect device, but still attempted to open a MIDI
sequencer. Native now reports no music device and never attempts to open one. The C++ music calls,
level playlists, MIDI source assets, config format and browser Web Audio bridge are retained.
The native SDL_mixer sound-effect path remains separate.

The remaining deletion order depends on what the reference builds still use:

| Candidate | Remove only when |
|---|---|
| Native SDL_mixer playback | Keep the C++ sound pattern selection and browser bridge; prove the native build without the mixer, unchanged corpora/parity, and audible effects in the assembled browser. |
| Native controller and window/input paths | Coordinate with the pointer port and renderer comparison. Move `tools/play` off its dummy SDL window and check its replay, text and PNG outputs; keep recorded input and verify headless debugging without a display. |
| Shared software renderer or SDL on the browser target | Keep the reference double buffer and frame oracle until state/draw comparisons and browser validation can cover the new renderer. Keep the native/Node parity builds independently of what the browser no longer links. |

### Dependencies

Native dependencies: `libsdl2-dev libsdl2-mixer-dev libpng-dev`, all three required — without
SDL2_mixer the link fails. The WASM targets take SDL2 and libpng from Emscripten's ports, and not
SDL2_mixer: nothing there calls a `Mix_*` symbol, because playback belongs to the page (§9.13).

**gcc and clang are the only supported compilers.** The top-level `-std=c++11` already assumed it —
MSVC rejects that spelling — so upstream's MSVC paths could never have run, and they are deleted
rather than carried untested. emcc is clang, so the WASM targets need no case of their own.

**SDL2 is the only SDL, and little-endian the only byte order.** `find_package(SDL2 REQUIRED)` is the
only lookup in the tree and Emscripten is pinned to `-sUSE_SDL=2`, so `SDL_MAJOR_VERSION` is 2 on
every target — measured 2.30.0 natively. Upstream's `SDL_MAJOR_VERSION == 1` branches and the
`SDL_BYTEORDER == SDL_BIG_ENDIAN` ones are deleted rather than carried untested: they had no
toolchain here, and they had stopped compiling anyway. The big-endian arm of `graphics.cpp` was the
worse of the two — it replaced `BlitDBToScreen` with a body referencing two identifiers that exist
nowhere in the tree, and put `graphics::Stretch`, every `SetSRegion*`, `DrawAboveAll` and
`PrepareBuffer` in the `#else`, so the file it produced could not have linked. `SDL_VERSION_ATLEAST`
is a different thing and stays: 2.26 moved the mouse position onto `SDL_MouseWheelEvent`, and the
port's SDL may be older than the system's.

**There is no `USE_SDL` any more either.** The top level defined it unconditionally, nothing could
unset it, and none of its sixteen `#ifdef` blocks had an `#else` — it was the switch against
upstream's FeDX backend, and that side went with the DOS build. The configuration it appeared to
protect could not have compiled regardless: `bitmap.h`, `specialkeys.h` and `devcons.cpp` include
`SDL.h` unguarded, and `whandler.h` used `SDL_Event`, `SDL_Keycode`, `SDL_GetTicks` and
`SDL_GameController*` outside its own guards. **SDL is a hard dependency of this codebase and reads
as one now.**

**The toolchain is pinned to emsdk 6.0.6**, and pinning it is the same argument as pinning musl
(§6.7): a different LLVM can change float codegen or struct layout, and the first symptom would be an
unexplained frame-hash divergence thousands of frames from the cause. `latest` is not a toolchain, it
is a moving target.

`savediff` is deliberately `EXCLUDE_FROM_ALL` and links nothing — it is the differential oracle and
must build even when the game build is broken. Same reason `tools/regexdiff/` is outside CMake.

### Flags that are not tuning knobs

- **`-fexceptions`** — Emscripten disables exception *throwing* by default, so `__cxa_throw` lowers
  to `abort()`, and IVAN throws as ordinary control flow: `areachangerequest` on every level change,
  `quitrequest` on quit, `genericException` out of the prototype database. Without it the build dies
  drawing the main menu with a bare `Aborted(undefined)`. It is a compile *and* link flag, globally —
  the compile half emits the landing pads, so a TU built without it cannot catch what another one
  throws.
- **`WASM_ASYNCIFY`** (ON) — for the blocking `SDL_WaitEvent` in `GetKey`. A replay does reach it:
  `iosystem::Menu` and `bitmap::FadeToScreen` call `WaitUntil`, which is `SDL_Delay`, so a replay
  unwinds and rewinds through the menu fade on every run. Leave it on.
- **`WASM_NODERAWFS`** (ON for node, forced off for the browser) — it binds to node's `fs` module. In
  a browser that is a missing filesystem, not a degraded one, so setting both it and `WASM_BROWSER`
  is a hard error rather than a link that half works.
- **`-sFS_DEBUG=1`** on the browser target is **not a debug mode**. It registers the filesystem
  callbacks `web/src/saves/saves.ts` needs, and nothing else — measured, §9.10.
- **`--profiling-funcs`** on the browser target keeps the wasm name section: 800KB, no codegen
  change, and the difference between a crash report that names `character::Die` and one that prints
  byte offsets nothing can resolve (§9.6).
- **`WASM_PRELOAD_AUDIO`** (OFF) no longer governs whether the game makes a sound. §9.7 moved
  playback to the page; turning this ON would put 26MB of wav back into `ivan.data` to populate a
  MEMFS nothing reads. Untested with it ON.

The browser target preloads `Graphics/` and `Script/` to **absolute** paths, because `PORTABLE_BUILD`
makes `game::GetDataDir()` return `"./"` (`game.cpp:5426`) while the module starts with its working
directory at `/`. `GetUserDataDir()` answers `/ivan/` here instead, which is the IDBFS mount holding
everything the player accumulates (§9.10). The one file under `Sound/` that is preloaded,
unconditionally and on its own, is `SoundEffects.cfg` — the pattern table stays in C++, `initSound`
opens it with `fopen`, and without it the game goes silent with **nothing printed** (§9.7). 10KB.

A browser build also needs node and `web/node_modules`; both are checked when CMake configures, so a
missing one names itself rather than failing inside a custom command.

Serve it over HTTP either way — `file://` will not fetch the wasm — and no COOP/COEP headers are
needed, there being no pthreads and no `SharedArrayBuffer`. `emrun` serves `.wasm` as
`application/wasm` without argument, but it is **single-threaded**, so one browser keepalive
connection wedges it for every other client: fine for playing, not fine for a script driving it
repeatedly, which is what `tools/web/serve.py` is for.

## Testing

The opt-in native CTest suite links the real FeLib implementations and runs without an SDL window
or game startup. See [AGENTS.md](AGENTS.md#testing) for local commands. The native CI job runs both
the unit suite and the golden replays.

The whole-game oracle is three keyboard recordings and one browser pointer recording with golden
traces and text logs. `tools/corpora/README.md` has the inputs, the checks and how to regenerate
the goldens. Four scripts answer four different questions:

- **`verify-corpora.sh`** compares a build against the committed goldens: *did this build change?*
- **`compare-targets.sh`** replays each corpus on native and WASM and compares them against each
  other: *do these two builds agree?* It asks that of the pixels and of the draw list separately and
  fails if the two answers differ (§10.7); when the list differs it prints the first differing
  command.
- **`compare-configs.sh`** replays keyboard and effects corpora at every `DungeonGfxScale` and
  several window sizes on one build: *does one build agree with itself when the player configured
  it differently?* It compares game and state traces, not pixels; game samples are independent of
  blits in this check (§10.10). The two axes are swept as a star, not crossed (§6.10a).
- **`fuzz-visual.sh`** replays keyboard corpora varying only `--visual-seed` and compares the game trace:
  *does anything the game draws decide anything the game keeps?* It and `compare-configs.sh` cover
  different mistakes and neither contains the other — the sweep sees a *game*-generator draw behind a
  visibility test, this sees a *presentation*-generator value reaching game state, and a
  game-generator draw that is not camera-gated (`bodypart::DrawScars`) is seen by neither. §6.10c has
  the table. **CI runs only the first** (`deploy.yml`), so no invariance property has a regression
  test.

A change that moves both builds identically passes the second and fails the first; a
compiler-dependent expression (§9.4) does the reverse, which is why a dozen such bugs survived every
determinism test in this repo. The third asks about the *player's* configuration rather than the
build's, and it found a bug the other two could not express: until §6.10 every run in the tree shared
one window size, so nothing could see that the zoom level was moving the game's random stream.

Another recording, `tools/corpora/effects/beams.rec`, sits under `effects/` with **no golden and
deliberately no way to acquire one** — it exists so `compare-configs.sh` has a corpus that casts
something, and its animation is *meant* to differ between zoom levels. It is outside the other two
scripts' globs, which is what §6.10b costs and records.

**Run `verify-corpora.sh` before and after any change to `Main/`, `FeLib/`, the compiler flags or the
build.** A change that moves the goldens has changed the game. That may be correct, but it is never
incidental, and `--update` is a deliberate act with a written reason.

Two things the scripts enforce, both learned by getting them wrong (§6.5a): **every run gets its own
directory**, because a portable build writes saves and question history into the launch directory, and
**the default is 8 runs rather than 2**, because a flaky divergence lets pairs agree by chance often
enough to fool you. `run-corpus.sh` also pins the harness options, because changing them changes the
allocation history and a golden trace only means something if the command line that produced it is
fixed.

Saves are deliberately not compared by `verify-corpora.sh`; `compare-targets.sh` runs savediff and
prints its verdict but never lets it decide the exit status. Level files and `.wm` do reproduce, but
`.sav` carries the `GetTimeSpent` byte, which is a wall-clock flake.

The page's own half is tested from `web/` — `npm run check` (no browser) and `npm run e2e` (Playwright
against an assembled `dist/`). `web/README.md` has both. `npm run check` includes the bridge contract
test, which parses the `EM_JS` blocks out of the C++, **so a renamed `EM_JS` fails a JavaScript
test.** That is deliberate: an `EM_JS` body is a string pasted into `ivan.js`, so a method that no
longer exists is a silent no-op rather than an error, and the corpora cannot see it because a headless
replay makes no sound.

### Steering the game

`tools/play/play.py` replays from the main menu each time and prints the screen's text layer plus a
PNG. **A session is a list of keys, not a live process** — every command rewrites the list and
replays under a pinned seed, which is what makes it reproducible, resumable after a crash and
rewindable. Full notes in `tools/play/README.md`, including the wizard auto-play AI, which is how the
longer corpora were generated.

## The harness

### CLI

```
--record   [file]     Record consumed keys and pointer events to file.
--replay   [file]     Play back a recording instead of reading real input.
--trace    [file]     Write the game's JSONL trace: sample the turn, clock,
                      player, creation counters and RNG counts on a game step
                      or a blit; write only when the sample changes.
--trace-simulation   With --trace, sample at game steps and replay input
                      boundaries instead of blits, so display arms can compare
                      the whole file (§10.10).
--frame-trace [file]  Write the presentation's JSONL trace: one record per frame
                      whose pixels differ from the previous frame's, carrying a
                      hash of the double buffer.
--draw-trace [file]   Write the draw list's JSONL trace: one record per map render
                      whose list differs from the render before, carrying a hash
                      of the commands. Presentation, but it outlives the frame
                      trace: the list is what the page will consume (§10.7).
--draw-list [file]    Write every draw command as a line of text -- the op, the
                      tile it names, where it lands. Tens of megabytes; it is
                      what compare-targets.sh reads when the hashes differ.
--state-trace [file]  Write the state digest: one record per player turn, with the
                      player's stats and a hash per region of the game state
                      (§7.5a). Nothing in it is from the screen either.
--message-trace [file]
                      Write passive game log changes and history open/close events,
                      independent of fonts and pixels.
--hud-trace [file]    Write changes to visible stats and the player-name strip:
                      logical rows, labels, values, and RGB565 tones.
--seed     [number]   Pin the RNG seed. Continuing a saved game ignores this
                      (the seed is stored in the save).
--visual-seed [n|random]
                      Seed the presentation generator (§6.10c), which decides
                      nothing the game keeps. Fixed by default, because frame
                      hashes and screenshots have to reproduce; "random" is the
                      arm that asserts nothing leaks from it into grng.
--visual-checkpoints [dir]
                      In an existing directory, write visual.jsonl and named
                      PNGs of the first dungeon map and composition, plus a
                      map readback when rain is first drawn, if reached (§10.12).
--shot     [file.png] Write the screen when the run ends, plus a file.txt
                      sidecar holding every string on that screen.
--shot-dir [dir]      Write every frame that differs from the one before it to
                      dir/frame-NNNNNN.png, with a .txt sidecar each. About
                      1.4MB per frame and several hundred frames per session,
                      so ~600MB to reach the first dungeon level.
--text     [file]     Log every string the game draws, in draw order, for the
                      whole session.
--headless            Run with no window, no renderer and no audio device. The
                      game still renders in full into the double buffer, so
                      --trace, --shot and --text all work. Required for the
                      WASM build under node; free and byte-identical natively.
```

**`--headless` is what makes the native and WASM command lines the same program.** It skips the
window, the renderer, the streaming texture, the final blit and `Mix_OpenAudio`, and skips nothing
else: rendering is software into the bitmap double buffer either way, and `TraceFrame()` hashes that
buffer before any of the skipped work.

It replaces `SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy`, which still works natively and is still
passed by `run-corpus.sh` belt-and-braces. Two reasons the decision had to move into the program:
Emscripten's SDL2 port binds to the DOM at video init whatever the driver hint says, and **Emscripten
does not forward the process environment into the module**, so under node those variables reach
nothing at all.

### API — `FeLib/Include/harness.h`

```cpp
namespace harness
{
  void ParseArgs(int, char**);
  void Shutdown();

  inline truth IsRecording();      // inline reads of a static bool —
  inline truth IsReplaying();      // zero cost when disabled
  inline truth IsTracing();

  void RecordKey(int);
  truth NextReplayKey(int&);
  void TraceGameStep();            // game::Run's loop, and TraceFrame
  void TraceFrame();               // BlitDBToScreen
  void SetGameStateReader(gamestatereader);
  void TraceStateDigest();         // game::Run's loop, once per player turn
  void SetStateDigestReader(statedigestreader);

  inline truth IsCapturingText();
  void RecordText(const void* Target, int X, int Y, int Color, cchar*);
  void WriteShot(cchar* FileName, cchar* Reason);

  inline truth IsHeadless();       // read by graphics.cpp, whandler.cpp, sfx.cpp

  inline void CountRand();         // ++RandCount, the game generator
  inline ulong GetRandCount();
  inline ulong GetGameRandCount(); // the same count, brackets excluded

  inline void CountVisualRand();   // ++VisualRandCount, the presentation one
  inline ulong GetVisualRandCount();

  inline void EnterSeedBracket();  // femath::SaveSeed/LoadSeed only; Enter
  inline void LeaveSeedBracket();  // counts a bracket entered at depth > 0

  truth HasSeedOverride();
  ulong GetSeedOverride();
  ulong GetVisualSeed();           // --visual-seed; always has a value
}
```

**Zero-cost-when-disabled is a hard requirement** — this ships in the game. The mode queries are
inline static-bool reads; `TraceFrame()` and `RecordKey()` early-out before any allocation,
formatting or I/O.

| File | Hook |
|---|---|
| `FeLib/Source/whandler.cpp` | record/replay at the `GetKey`/`ReadKey` delivery boundary; `IsHeadless()` guards `SDL_ShowWindow`. The browser keyboard and pointer queues sit below the harness (§11) |
| `FeLib/Source/graphics.cpp` | `TraceFrame()` in all three `BlitDBToScreen` definitions; `IsHeadless()` guards `SDL_Init`'s video bit, the window, the renderer, the texture, `SetScale`, `SwitchMode` and the blit |
| `FeLib/Source/femath.cpp` | `CountRand()` in `femath::Rand()`, `CountVisualRand()` in `visualrand::Rand()`; `Enter`/`LeaveSeedBracket()` in `SaveSeed`/`LoadSeed` |
| `FeLib/Source/rawbit.cpp` | `RecordText()` in `Printf` and `PrintfUnshaded` |
| `FeLib/Source/sfx.cpp` | `IsHeadless()` declines to open an audio device |
| `Main/Source/main.cpp` | `ParseArgs`, seed override, `Shutdown`, `--help` text |

`TraceFrame()` hashes **`DOUBLE_BUFFER`, before `PrepareBuffer()`**. This is deliberate:
`PrepareBuffer()` applies stretch regions and xBRZ scaling, so hashing its output would make traces
depend on the user's `GraphicsScale`/`DungeonGfxScale` config and be useless in CI. It is also what
makes `--headless` free, since nothing skipped has run yet.

### Record format

```
# IVAN differential harness recording
# K <seq> <frame> <rng> <key>
ivan-record 2 seed=999 ivan=0.59
K 1 0 0 13	# enter
K 2 0 0 544 152 296 0 0 1	# motion
K 3 0 0 544 152 296 1 0 0	# left release
# end keys=3
```

Version 2 keeps the `K` line for keyboards. `544` (`KEY_MOUSE_EVENT`) adds
`<x> <y> <button> <wheel-y> <motion>`. `x` and `y` are signed integer pixels in the game
double buffer, not CSS pixels, device pixels or map tiles. Button numbers are the existing
release codes (left 1, middle 2, right 3); `0` or `-1` means no button. Wheel steps are signed
(up positive); `motion` is `1` for motion, `0` otherwise. Version 1 still replays as written;
its payload-free `544` gets the old empty pointer event and a warning.

`<seq>` counts delivery to the game, interleaving keys and pointer events on the same sequence.
The recorder is downstream of queue priority, motion coalescing and type-ahead discard, not a
log of DOM/SDL arrival times. `<frame>` and `<rng>` are debug context only. The required
`# end keys=N` trailer counts both keyboard and pointer records. The recorder flushes each
record, so a live snapshot or interrupted recording can be closed at its last complete record
by adding the trailer with the matching count.

Replay needs the same logical layout (e.g. game resolution and menu geometry), but not the
same CSS scale, DPR, fullscreen state or `GraphicsScale`. It does not sample host input or
recreate wall-clock pacing, dropped events, held buttons or continuous hover. `UpdateMouse`
stays pinned during replay, so cosmetic hover and clicks that depend on the last *drawn*
map-note highlight are not reproduced by the queued payload.

Useful key codes: `ENTER`=13, `ESC`=27, `UP`=328, `DOWN`=336, `LEFT`=331, `RIGHT`=333, `HOME`/NW=327,
`PGUP`/NE=329, `END`/SW=335, `PGDN`/SE=337, `>`=62, `?`=63, `S`=83, `` ` ``=96 (wizard mode), `~`=126
(autoplay). **Movement is the arrow and page keys.** The in-game help advertises `789/456/123`, but
those are numpad *scancodes* — the plain ASCII digits do nothing at all. `play.py keys` prints the
whole table.

### Trace format

Four whole-game files, and **which one a fact belongs in is the question worth getting right** (§6.10d). The game
trace and the state digest outlive the renderer; the frame trace is replaced by whatever draws the game next; the draw
trace is presentation that outlives the renderer anyway, because the list it hashes is what the next
renderer is handed (§10.7).

The separate `--message-trace` is the semantic oracle for both browser message surfaces. A v1
`message-log` record carries the game turn and `show`, `replace` or `hide`. The first two include
the selected anchor and rows in reading order, with timestamp/turn separated from prose and the
RGB565 age tone. It records changes, not frames or coordinates. Both `verify-corpora.sh` and
`compare-targets.sh` replay `tools/corpora/messages/log.rec` with `ShowTurn` enabled to cover
wrapped text, repeated messages, scrolling, fades and legacy screens. The same replay also opens
and closes history. Its `message-history` events capture the full snapshot with row IDs on `open`
and the matching `close`, separate from the passive log's golden. Native and Node still draw and
exercise the software list; the semantic snapshot is made from the same producer as the DOM view.

`--hud-trace` uses the same v1 operations for `player-hud`. Its snapshots carry the player-name
strip verbatim (empty in the wilderness) and each row's logical index, label, RGB565 tone and
optional value and unmodified attribute. It records the snapshot at presentation: a modal
invalidates the prior draw, and animation-only draws keep the last full panel. Both corpus scripts
replay `tools/corpora/hud/panel.rec`, which changes attributes, polymorphs from row 15 to row 3,
uses descriptive HP, and covers and restores the HUD. Native, Node WASM and `?hud=off` still draw
the software text.

```json
{"trace":"game","ver":2,"seed":999}
{"step":0,"turn":0,"tick":0,"dl":[0,0],"pos":[0,0],"hp":0,"chars":0,"items":0,"rng":0,"grng":0,"nest":0,"depth":0}
```

```json
{"trace":"frames","ver":2,"visual_seed":6818,"w":800,"h":600}
{"frame":1,"hash":"1f9775f69f20a1a2","vrng":0,"index":0}
```

```json
{"trace":"draws","ver":1,"visual_seed":6818}
{"render":0,"cmds":86,"cuts":0,"hash":"060d7731405ab406","rng":35502,"index":0}
```

The game trace is sampled from `game::Run`'s loop — one iteration is one step of the game, and none
of it depends on anything being drawn. A record is emitted when the game moved, so a game blocked on
a key costs one line. It carries **no frame number on purpose**: that was the one screen-derived
quantity that could have stayed, in the file whose point is not to have any, and a recording's `K`
lines carry `rng` beside the frame, so a key still cross-references to a record through a number
both files take from the game.

The frame trace is sampled from `BlitDBToScreen`. Frames identical to the preceding one are omitted,
so frame numbers skip, and `vrng` — the presentation generator's draws — is the only draw count in
it.

The draw trace is sampled where a map render's capture window closes. `hash` is over the render's
commands written as text — the op, the source by `graphicid` or by content and never by pointer, and
the fields that op reads — with a line for every cut a barrier forced; `cmds` and `cuts` count both.
Renders whose list repeats the one before are omitted, so `render` skips. It carries no frame number,
for the game trace's reason, and `rng` is how a record is found in `game.jsonl`. `--draw-list` writes
the hashed lines themselves, which is how a moved hash becomes a named tile on a named square.

**`rng` is the diagnostic that matters.** When two builds diverge, the RNG counter localises it to a
specific draw — usually long before anything visible changes. Without it you are bisecting pixels;
with it you get something close to a stack trace. Sampling per game step rather than per frame made
it sharper and the goldens larger: `autoplay-2000` went from 2,759 records to 49,152, 273KB to
6.9MB, 64KB to 746KB gzipped. That is the price of localising a divergence to a game step, and the
trigger is one function (`SameState`, `harness.cpp`) if it ever needs paying back.

**The state digest is what the game *is*, where the game trace is when it moved** (§7.5a).
`--state-trace` writes one record per player turn and per level entered, from the same loop:

```json
{"trace":"state","ver":1,"seed":999}
{"turn":0,"tick":0,"dl":[0,0],"pos":[20,25],"rng":35502,"grng":35502,"hp":[37,37],"np":100000,"ap":0,"sta":100000,"money":45,"states":0,"attr":[10,10,10,10,11,10,9,9,10,11,10],"exp":"44c91b731a603cf4","body":"faab89d8292b21f6","inv":[1,"b2984bfcaaa5fa63"],"equip":"cbf29ce484222325","area":[49,49],"terrain":"468a146d94113374","floor":[0,"cbf29ce484222325"],"pop":[1,"f7b6e9cea05595d9"]}
```

The player is in the clear and the rest is a hash per region — `exp`, `body`, `inv`, `equip` for the
player, `terrain`, `floor` and `pop` for the level and everything on it — so the first differing
record names a turn and a region. It is a separate file because it is sampled 20× less often than
the game trace and its field list will grow; `turn`, `tick` and `grng` join the two. **This is the
trace that catches a divergence nothing draws**: a planted change to a monster the player cannot see
moves it and leaves `game.jsonl`, `frames.jsonl`, the text log and the screenshot byte-identical.

`grng`, `nest` and `depth` are the draw-attribution fields of §6.5a. Both count the **game**
generator only: presentation draws are `visualrand`'s and reach neither (§6.10c). `rng` counts every
draw on it including ones inside a `femath::SaveSeed`/`LoadSeed` bracket that are later discarded;
**`grng` is the same count with those excluded, and it is the one to compare first** — it says
whether the *game* diverged or only its animation. `nest` must stay 0, and since §6.10c there is one
bracket left in the tree that could move it (`character::ActivateRandomState`).

### Screen capture

A frame hash proves two builds agree; it says nothing about what is on the screen. Two outputs, and
you want both:

- **PNG of the double buffer** — the map, the sprites, the terrain.
- **Text layer**, captured in `rawbitmap::Printf`/`PrintfUnshaded`, the two funnels every glyph passes
  through, so it is complete by construction rather than by enumeration. The side panel, message log,
  menus, prompts and the in-game help all come back as real text instead of 8×8 pixel blocks.

`--shot` writes both for one frame; `--text` logs every string for the whole session, which is how
you read something that scrolled past. The capture point is **replay exhaustion** — the moment the
game asks for a key it does not have, which is exactly the screen a player would be looking at when
they pressed the next key.

Four details that were not free:

- **Text is handed over one frame late, on purpose.** Strings accumulate as they are drawn and move
  to the "current frame" set at the next `BlitDBToScreen`. Without that two-stage handover a shot
  taken from `Shutdown` — which runs *after* the last blit — would find the accumulator cleared and
  report no text on a screen that plainly has some. A frame that draws nothing keeps the previous set
  and the sidecar says so.
- **Strings overdrawn within one frame are dropped from the layout view.** The panel is redrawn after
  a move, so `Turn 0` and `Turn 1` both land at (704,360) and only the second is visible. The
  chronological draw-order list keeps both.
- **`buf` and `db` tags.** Strings drawn into an offscreen bitmap — how menus, inventory lists and
  the message area are built — are tagged `buf`, with coordinates relative to that bitmap; strings
  drawn straight to the screen are tagged `db`. Both are kept: filtering to `db` would lose every
  menu.
- **The PNG writer is ~90 lines by hand, using deflate stored blocks.** `bitmap::Save(cfestring&)`
  writes a *BMP* despite the name it is usually given, stages it through a `.tmp` moved on close —
  wrong for a capture meant to survive a crash — and emits no BMP row padding, so it is only correct
  when the width is a multiple of four. libpng is linked into FeLib but zlib only transitively, so
  compressing would mean linking one more library than the build needs. Stored blocks need no
  compressor at all. The cost is size, ~1.4MB at 800×600, which is why `--shot-dir` skips frames
  identical to their predecessor.

## savediff — `tools/savediff/`

Compares two saved games. A save is several files (`<stem>.sav`, `<stem>.wm`, and one
`<stem>.<dungeon><level>` per generated level), so the directory form is normal. Files pair by **role
suffix, never by name**, because `game::SaveName` stamps the stem with a timestamp.

```
savediff [options] <dir-a> <dir-b>
  --summary               verdict and hash table only
  --json                  JSONL, one object per role
  --window N              hexdump context around first difference (64)
  --ignore-timespent      SUSPECT verdicts do not affect exit status
  --word-size 32|64       width of long/ulong in the saves (default 64)
  --known-nondeterminism  inventory of legitimate divergences
Exit: 0 all match, 1 something differs, 2 error.
```

**It is a native-vs-WASM oracle, and a sharper one than frame hashing for anything that does not
reach the screen** — which is exactly the class §6.4 is about. §6.8 made `long`/`ulong` write as 8
explicit little-endian bytes on every target, which closed the container-length problem with it, so a
WASM save and a native save are byte-identical but for `GetTimeSpent`. `--word-size` survives for
reading saves written before that change — its help text still describes the world before it, which
§7.9d records. `graphicid` and `configid` were the two remaining raw `sizeof` writes and are
both field-by-field now — `configid` at §7.9, `graphicid` at version 139 (§10.3), where a memorized
square started naming its tiles by one. `graphicid`'s `offsetof` asserts stay: they pin the layout the
browser tile registry will read, and they catch a member added without a line in the serializer. §7.9
has the measurements.

- **Use savediff rather than a hand-rolled `cmp` loop.** The auto-play corpus produces two files
  whose extension is `.40` — `<stem>.40` and `<stem>.AutoSave.40` — so pairing by extension silently
  compares a 892KB file against a 1,067KB one and reports six figures of difference. savediff pairs
  by role. Same reason `.bkp` files need `--include-backups` rather than being globbed in by
  accident.
- **Decoding stops at three cliffs** (`dungeonscript` in `.sav`, `Room` in level files,
  `wsquare::Save` in `.wm`). Past those lies the polymorphic class graph, and a partial reader that
  appears to work on one save will desynchronise on another and emit confidently wrong field labels —
  strictly worse than raw byte offsets. **Do not extend decoding past them.**
- **Level files exist only for levels actually visited.** An `ONLY_A`/`ONLY_B` role is a real finding
  — the runs took different paths — not a pairing bug.
- **The `.<D><L>` extension is ambiguous**: ELPURI_CAVE levels 10–12 and FUNGAL_CAVE levels 0–2 both
  produce `.110`/`.111`/`.112`. Keep it opaque; decompose only for display.
- **`GetTimeSpent` is one byte, and it is flaky rather than fill-dependent.** It is the low byte of an
  8-byte little-endian long that reads 0 or 1 — whether the replay crossed a wall-clock second. 8
  runs at a *fixed* `MALLOC_PERTURB_` give two distinct `.sav` files because of it. That also means a
  two-run `.sav` comparison agreeing proves nothing; §6.5a's eight-run rule applies here too.
- `savediff --known-nondeterminism` prints the full inventory of legitimate divergences.

## Hazards

Things that have cost real time here, beyond the flags above.

- **`PORTABLE_BUILD=ON` is required for testing.** Without it `DATADIR` is baked in as
  `/usr/local/share/ivan` and the binary aborts with `Script/define.dat not found` unless you install
  it. Portable mode resolves data relative to the launch directory — which is also why every test run
  needs its own directory.
- **`FeLib/CMakeLists.txt` uses `file(GLOB ...)`.** An incremental `make` in an existing build
  directory silently misses new files. Re-run `cmake`, don't just `make`.
- **A modal alert during a replay eats a recorded key** and desynchronises the run. Anything that can
  reach `iosystem::AlertConfirmMsg` on a failure path is a hazard for the harness — which is why
  `--headless` declines to open an audio device rather than opening one and handling the failure, and
  why `.bkp` backups are off on the browser target.
- **A `--text`-only difference deserves the same alarm as a cross-target one.** It says the golden is
  not what the game does, it is what the game does *while being watched*. Twice now that has been
  pointing at a real bug in the game rather than at the harness (§6.6, §9.11).
- **valgrind's `write`/`writev` frames name whichever call flushed the buffer**, not the call that
  put the bad bytes in it. Make the stream unbuffered for one diagnostic run (§6.4a) before believing
  the stack.
- **A value that looks like a pointer is evidence about the chunk's history, not the writer's
  intent** (§6.4b). And a raw pointer is not an identity once the object it named can be freed
  (§9.11).
- **A player's configuration is an input to the game's random stream.** `game::PosCurrentlyOnScreen`
  is built from the window size and `DungeonGfxScale`, so a `RAND()` behind a visibility test puts
  the player's zoom into the stream the monsters roll from — four effects were doing it (§6.10).
  Anything that draws per on-screen square, or returns early when something is off screen, belongs on
  `VRAND` (§6.10c); `compare-configs.sh` is the check, and nothing in CI runs it. **The test is not
  "is this drawing pixels"** — a blood stain is not what anyone pictures as a visual effect and is
  the site the §6.10 code read walked past. It is *could the number of times this runs depend on
  anything outside the game*.
- **And a function that draws nothing at all can still read the camera into game state.**
  `level::RevealDistantLightsToPlayer` iterated the on-screen rectangle to decide which map squares
  the player learns, so no `VRAND` and no bracket applied — the fix was to bound it by the game's own
  quantity, the player's `PERCEPTION` (§6.10e). The worst instance was not in the game loop at all:
  the fractal backdrop was sized from `WindowWidth` and spent ~1M unbracketed game draws, so the
  window width decided the character you rolled, and it landed before the player existed (§7.12).
  **Grep for `GetScreenXSize`, `GetCamera` and `RES` outside draw code, not just for `RAND` inside
  it.**
- **A save/restore bracket around a draw is a second generator spelled the expensive way** (§6.10c).
  If the reason for a bracket is "this must not advance the shared stream", the honest shape is a
  separate stream; a bracket is right only when the *same* stream must be rewound, which in this tree
  is one caller.
- **Check the deployed bytes, not the deploy command's exit code.** `wrangler` without
  `--branch main` labels the upload `Preview`, prints a URL that serves the new build perfectly, and
  leaves the production site on the previous deployment (§9.10).

## Reading the log

`docs/port-log.md` keeps the findings under stable `§` numbers, cited from comments across the tree.
The ones worth knowing about before touching anything:

| | |
|---|---|
| §6.3 | architecture facts — the MT width argument, the software double buffer. Don't re-derive these |
| §6.4a | the measurement technique behind every uninitialized-memory fix here |
| §6.5a | the diagnostics in the trace, and the eight-run rule |
| §6.6 | why `= default` on a struct that gets memcmp'd or raw-written is a bug |
| §6.9 | the strict aliasing violation, and why a Heisenbug that evaporates when you take an address is this class's signature |
| §6.10 | the player's zoom in the game's RNG — and why the code read found the sites that did not matter while the differential test found the ones that did |
| §6.10c | the game and presentation generators, why the brackets that preceded them were the same idea at three times the cost, and which mistake each corpus script can and cannot see |
| §6.10d | why the trace is two files, and which facts belong in the half that outlives the renderer |
| §9.4 | the twelve places the program left a choice to the compiler, and the technique that found them |
| §9.7 | why the audio boundary sits below the regex |
| §9.12 | why the bridge contract test exists, and what the browser suite is replacing |
| §10.1 | the draw list, its two barriers, and why intercepting before the delegation makes the capture complete |
| §11.2 | what the page's keyboard does differently from SDL's, and what the scoping pass had wrong |
| §11.3 | why a live trace cannot be compared byte for byte with a golden |
| §10.5 | what the map render actually writes, and the three claims in issue #16 that measurement corrected |
| §10.7 | the draw-list digest: why it is a third trace, what names a source, and the two planted failures that checked it against the frame hash |
