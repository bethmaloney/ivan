/*
 * The bundle's entry point, and the only place a global is assigned.
 *
 * The globals below are the module's public surface in both directions: the
 * console API a developer reaches for, and the names the wasm side calls out of
 * EM_JS bodies. They are declared in bridge/globals.d.ts rather than here,
 * because the browser test asserts against the same declarations and cannot see
 * into this module.
 */

import { BuildId } from './platform/build.ts';
import * as Query from './platform/query.ts';
import * as Sfx from './audio/sfx.ts';
import * as Music from './audio/music.ts';
import * as Harness from './harness/report.ts';
import * as Saves from './saves/saves.ts';
import * as PlayerHUD from './ui/player-hud.ts';
import * as Input from './input/input.ts';
import * as MapCompare from './mapcompare/compare.ts';
import * as MapView from './mapcompare/start.ts';
import * as Frame from './platform/frame.ts';
import { Available as MapAvailable } from './mapcompare/setting.ts';
import * as Analytics from './analytics/analytics.ts';
import { Make as MakeAnalyticsClient } from './analytics/client.ts';
import { Observe as ObserveMap } from './analytics/map.ts';

/* What the browser test asserts against, so a module that fails to initialise
   is a failed assertion rather than a page quietly missing a feature. */

const Loaded: string[] = [];

globalThis.ivanPage = {
  build: BuildId(),
  modules: Loaded
};

if(!Query.Enabled('page'))
  console.warn('ivanPage: everything the page owns is off (?page=off)');

/* Assigned unconditionally, including under ?sfx=off: the module still records
   what it would have played, and sfx.cpp's EM_JS body reaches the object either
   way -- a missing global would be a silent no-op rather than a quiet game. */

globalThis.ivanSfx = Sfx.Api;
Loaded.push('sfx');

/* After sfx in this file only because it borrows that module's AudioContext --
   lazily, at the first track, so the order is not load-bearing. Install() is
   the autoplay listener, here rather than at music.ts's top level so that
   importing the module does not require a document. */

globalThis.ivanMusic = {
  ...Music.Api,

  /* The playlist is the only thing the wasm side says that tells a menu from a
     game (analytics/game.ts). A no-op unless analytics was built in. */

  setPlaylist(Names: string): void {
    if(IVAN_POSTHOG_KEY)
      Analytics.Playlist(Names);
    Music.Api.setPlaylist(Names);
  }
};
Music.Install();
Loaded.push('music');

/* Install() has to happen before ivan.js rather than merely before a gesture:
   it puts the query string on Module.arguments, and the runtime reads that once,
   at startup. The shell's <script> order is what guarantees it.

   Deliberately outside the ?page=off warning above: that is a debugging switch,
   and one that also threw away --seed, --headless and the recording would take
   the instrument away at the moment it is being reached for. */

globalThis.ivanHarness = Harness.Api;
Harness.Install();
Loaded.push('harness');

/* Install() puts a hook on Module.preRun rather than on the document, so like
   the harness it depends on this bundle running before ivan.js.

   ?saves=off leaves the API assigned and reporting read-only, because a console
   asking why nothing saved should get an answer rather than a missing object. */

globalThis.ivanSaves = Saves.Api;
Saves.Install();
Loaded.push('saves');

globalThis.ivanPlayerHUD = PlayerHUD.Install();

/* No off switch: the browser build leaves key and pointer delivery to the page. */

globalThis.ivanInput = Input.Api;

if(Input.Install()) {
  Loaded.push('input');
  globalThis.ivanUI?.Install(Input.CaptureModalInput, Input.ReleaseModalInput);
}

/* Off by default, unlike every module above: in the list only when the bundle
   was built with IVAN_POSTHOG_KEY. */

let MapTimings: ReturnType<typeof ObserveMap> | undefined;
if(IVAN_POSTHOG_KEY) {
  Harness.OnCrash((What, Cause, Made) => {
    Analytics.Crashed(What, Cause, Made && { seed: Made.seed, ivan: Made.ivan, keys: Made.keys });
  });

  Saves.OnOpen(Analytics.Opened);

  if(Analytics.Install(MakeAnalyticsClient)) {
    Loaded.push('analytics');
    if(MapAvailable())
      MapTimings = ObserveMap(Analytics.MapRendered);
  }
}

const Probe = globalThis.ivanMapCompare = MapCompare.Install();
globalThis.ivanFrame = Frame.Install();
globalThis.ivanMapView = MapView.Start(globalThis.ivanFrame.enable, View => {
  globalThis.ivanMapView = View;
  globalThis.ivanMapCompare = { ...View.stream, stats: Probe.stats };
}, Runtime => {
  globalThis.ivanMapCompare = MapCompare.Install(Runtime);
}, IVAN_POSTHOG_KEY ? MapTimings : undefined);
