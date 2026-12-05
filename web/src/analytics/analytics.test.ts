/* Tests for src/analytics/, against a fake client: nothing here loads posthog-js
   or opens a socket. bundle.test.ts checks the library's absence. */

import { test } from 'node:test';
import { deepStrictEqual, match, ok, strictEqual } from 'node:assert';
import { setTimeout as Sleep } from 'node:timers/promises';
import * as Analytics from './analytics.ts';
import type { Client, Properties } from './analytics.ts';
import * as Harness from '../harness/report.ts';

interface Sent {
  Event: string;
  Props: Properties;
  Cause?: Error;
}

interface World {
  Made: { Key: string; Host: string }[];
  Sent: Sent[];
  Handlers: Map<string, ((Event_: unknown) => void)[]>;
  Warnings: string[];
  Module: {
    onAbort?: (Reason: unknown) => void;
    onExit?: (Status: number) => void;
    print?: (...Line: unknown[]) => void;
  };
  Make: Analytics.Maker;
}

interface Fake {
  Key?: string;
  Host?: string;
  Search?: string;
  Hidden?: boolean;
  ClientThrows?: boolean;
}

const Recording = 'ivan-record 1 seed=999 ivan=0.59\n'
                  + 'K 1 0 0 66\t# B\n'
                  + 'K 2 0 0 111\t# o\n'
                  + 'K 3 0 0 98\t# b\n';

function Define(Name: string, Value: unknown): void {
  Object.defineProperty(globalThis, Name, { configurable: true, writable: true, value: Value });
}

function Page(Options: Fake = {}): World {
  Analytics.Reset();
  Harness.Reset();

  const World_: World = {
    Made: [],
    Sent: [],
    Handlers: new Map(),
    Warnings: [],
    Module: {},

    Make: (Key, Host) => {
      World_.Made.push({ Key, Host });

      const Fail = (): void => {
        if(Options.ClientThrows)
          throw new Error('the network is down');
      };

      const Made: Client = {
        capture: (Event, Props) => { Fail(); World_.Sent.push({ Event, Props }); },
        exception: (Cause, Props) => {
          Fail();
          World_.Sent.push({ Event: '$exception', Props, Cause });
        }
      };

      return Made;
    }
  };

  Define('IVAN_POSTHOG_KEY', Options.Key ?? '');
  Define('IVAN_POSTHOG_HOST', Options.Host ?? '');
  Define('IVAN_BUILD_ID', 'v059-test');
  Define('IVAN_CRASH_ENDPOINT', '');

  Define('location', { search: Options.Search ?? '', href: 'https://playivan.pages.dev/play/' });
  Define('navigator', { userAgent: 'test-agent' });
  Define('document', { visibilityState: Options.Hidden ? 'hidden' : 'visible' });
  Define('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });

  Define('Module', Object.assign(World_.Module, {
    FS: { readFile: () => new TextEncoder().encode(Recording) }
  }));

  Define('addEventListener', (Name: string, Fn: (Event_: unknown) => void) => {
    World_.Handlers.set(Name, [...(World_.Handlers.get(Name) ?? []), Fn]);
  });

  console.error = () => {};
  console.warn = (Message: string) => void World_.Warnings.push(Message);

  return World_;
}

/* The wiring main.ts does, so the crash tests go through the harness's real
   listeners rather than calling Crashed() and proving nothing about the path. */

function Wire(World_: World): boolean {
  Harness.OnCrash((What, Cause, Made) => {
    Analytics.Crashed(What, Cause,
                      Made && { seed: Made.seed, ivan: Made.ivan, keys: Made.keys });
  });

  Harness.Install();

  return Analytics.Install(World_.Make, { heartbeatMs: 20 });
}

function Fire(World_: World, Name: string, Event_: unknown = {}): void {
  for(const Fn of World_.Handlers.get(Name) ?? [])
    Fn(Event_);
}

function Events(World_: World): string[] {
  return World_.Sent.map((Each) => Each.Event);
}

/* ---- off ---------------------------------------------------------------- */

test('with no key nothing is initialised, listened to or sent', async () => {
  const World_ = Page();

  strictEqual(Analytics.Install(World_.Make, { heartbeatMs: 5 }), false);
  strictEqual(Analytics.Enabled(), false);

  Analytics.Playlist('newgame.mid');
  Analytics.Crashed('aborted', new Error('x'), null);
  await Sleep(30);

  deepStrictEqual(World_.Made, []);
  deepStrictEqual(World_.Sent, []);
  deepStrictEqual([...World_.Handlers.keys()], []);
});

test('a crash with no key sends nothing', () => {
  const World_ = Page();

  strictEqual(Wire(World_), false);
  Fire(World_, 'unhandledrejection', { reason: new Error('unreachable') });

  deepStrictEqual(World_.Made, []);
  deepStrictEqual(World_.Sent, []);
});

test('?analytics=off turns a keyed build off', () => {
  const World_ = Page({ Key: 'phc_test', Search: '?analytics=off' });

  strictEqual(Analytics.Install(World_.Make), false);
  deepStrictEqual(World_.Made, []);
});

/* ---- usage -------------------------------------------------------------- */

test('a keyed build announces the page, with the build id, to the given host', () => {
  const World_ = Page({ Key: 'phc_test', Host: 'https://eu.i.posthog.com' });

  strictEqual(Analytics.Install(World_.Make), true);

  deepStrictEqual(World_.Made, [{ Key: 'phc_test', Host: 'https://eu.i.posthog.com' }]);
  deepStrictEqual(World_.Sent, [{ Event: '$pageview', Props: { build: 'v059-test' } }]);
});

test('no host means PostHog US cloud', () => {
  const World_ = Page({ Key: 'phc_test' });

  Analytics.Install(World_.Make);
  strictEqual(World_.Made[0]?.Host, 'https://us.i.posthog.com');
});

test('a new game, a death, a loaded game and a quit are read off the playlist', () => {
  const World_ = Page({ Key: 'phc_test' });

  Analytics.Install(World_.Make);
  World_.Sent.length = 0;

  /* The sequence game.cpp and dungeon.cpp actually push, empties included:
     ClearMIDIPlaylist goes out ahead of every LoadMIDIFile. */

  for(const Names of ['mainmenu.mid', '', 'newgame.mid', '', 'world.mid', '',
                      'attnam.mid', 'attnam.mid,attnam2.mid', '', 'defeat.mid', '',
                      'mainmenu.mid', '', 'world.mid', '', 'mainmenu.mid',
                      '', 'mainmenu.mid'])
    Analytics.Playlist(Names);

  deepStrictEqual(World_.Sent.map((Each) => [Each.Event, Each.Props['how']]), [
    ['game started', 'new'],
    ['game ended', 'death'],
    ['game started', 'loaded'],
    ['game ended', 'quit']
  ]);

  ok(World_.Sent.every((Each) => Each.Props['build'] === 'v059-test'));
});

/* Paths and flags as a browser session produced them. Only a load opens the
   world map to read; the Continue menu reads .sav headers and a save writes .tmp. */

test('a save loaded on the world map is a game started, and the menu listing is not', () => {
  const World_ = Page({ Key: 'phc_test' });
  const Read = 32768;
  const Write = 33345;

  Analytics.Install(World_.Make);
  World_.Sent.length = 0;

  Analytics.Playlist('mainmenu.mid');
  Analytics.Opened('/ivan/Save', 622592);
  Analytics.Opened('/ivan/Save/Bob_20261205.sav', Read);
  Analytics.Opened('/ivan/.QuestionHistory_What_is_your_name.txt', Read);
  Analytics.Opened('/ivan/Save/Bob_20261205.wm.tmp', Write);
  strictEqual(World_.Sent.length, 0);

  Analytics.Opened('/ivan/Save/Bob_20261205.sav', Read);
  Analytics.Opened('/ivan/Save/Bob_20261205.wm', Read);
  Analytics.Opened('/ivan/Save/Bob_20261205.wm', Read);
  Analytics.Playlist('');
  Analytics.Playlist('attnam.mid');
  Analytics.Playlist('');
  Analytics.Playlist('mainmenu.mid');

  deepStrictEqual(World_.Sent.map((Each) => [Each.Event, Each.Props['how']]), [
    ['game started', 'loaded'],
    ['game ended', 'quit']
  ]);

  ok(!JSON.stringify(World_.Sent).includes('Bob'));
});

test('a win is not reported as a death', () => {
  const World_ = Page({ Key: 'phc_test' });

  Analytics.Install(World_.Make);

  for(const Names of ['mainmenu.mid', 'world.mid', 'victory.mid', 'mainmenu.mid'])
    Analytics.Playlist(Names);

  strictEqual(World_.Sent.at(-1)?.Props['how'], 'victory');
});

test('a heartbeat needs somebody at the keyboard, and never says which key', async () => {
  const World_ = Page({ Key: 'phc_test' });

  Analytics.Install(World_.Make, { heartbeatMs: 20 });
  World_.Sent.length = 0;

  await Sleep(70);
  deepStrictEqual(Events(World_), []);

  Fire(World_, 'keydown', { key: 'B', code: 'KeyB' });
  await Sleep(70);

  /* One, not three: the flag is spent by the beat that reports it. */

  deepStrictEqual(Events(World_), ['session heartbeat']);
  deepStrictEqual(Object.keys(World_.Sent[0]?.Props ?? {}).sort(),
                  ['build', 'minutes', 'playing']);

  Analytics.Reset();
});

test('a hidden tab does not beat', async () => {
  const World_ = Page({ Key: 'phc_test', Hidden: true });

  Analytics.Install(World_.Make, { heartbeatMs: 20 });
  World_.Sent.length = 0;

  Fire(World_, 'pointerdown');
  await Sleep(70);

  deepStrictEqual(Events(World_), []);
  Analytics.Reset();
});

/* ---- crashes ------------------------------------------------------------ */

test('a trap unwinding out of asyncify is captured with its stack and build', () => {
  const World_ = Page({ Key: 'phc_test' });

  strictEqual(Wire(World_), true);
  World_.Sent.length = 0;

  const Trap = new Error('memory access out of bounds');

  Trap.name = 'RuntimeError';
  Trap.stack = 'RuntimeError: memory access out of bounds\n'
               + '    at character::Move (wasm://wasm/ivan.wasm-0a1b:wasm-function[412]:0x1f3a2)';

  Fire(World_, 'unhandledrejection', { reason: Trap });

  strictEqual(World_.Sent.length, 1);

  const Caught = World_.Sent[0];

  strictEqual(Caught?.Event, '$exception');
  strictEqual(Caught?.Cause?.name, 'RuntimeError');
  strictEqual(Caught?.Cause?.message, 'memory access out of bounds');
  match(String(Caught?.Cause?.stack), /character::Move/);

  strictEqual(Caught?.Props['build'], 'v059-test');
  strictEqual(Caught?.Props['what'], 'unhandled rejection');
  strictEqual(Caught?.Props['seed'], '999');
  strictEqual(Caught?.Props['keys'], 3);
  match(String(Caught?.Props['stack']), /wasm-function\[412\]/);
});

test('a wasm abort is captured, and the rejection that follows it is not a second crash', () => {
  const World_ = Page({ Key: 'phc_test' });

  Wire(World_);
  World_.Sent.length = 0;

  World_.Module.onAbort?.('Assertion failed: Size > 0');
  Fire(World_, 'unhandledrejection', { reason: new Error('Aborted(Assertion failed)') });

  strictEqual(World_.Sent.length, 1);
  strictEqual(World_.Sent[0]?.Props['what'], 'aborted');
  strictEqual(World_.Sent[0]?.Cause?.message, 'Assertion failed: Size > 0');

  /* The reason is a string; the stack is the one taken inside onAbort. */

  match(String(World_.Sent[0]?.Props['stack']), /\n\s+at /);
});

/* The game's own ABORT(): a message on stdout and exit(4), which throws
   nothing. A save path in it is the character's name, as above. */

test('a fatal ABORT is captured with its message, and a normal quit is not', () => {
  const World_ = Page({ Key: 'phc_test' });

  Wire(World_);
  World_.Sent.length = 0;

  World_.Module.onExit?.(0);
  strictEqual(World_.Sent.length, 0);

  World_.Module.print?.("Can't open /ivan/Save/Bob.sav for output!");
  World_.Module.onExit?.(4);

  strictEqual(World_.Sent.length, 1);
  strictEqual(World_.Sent[0]?.Props['what'], 'exited with status 4');
  strictEqual(World_.Sent[0]?.Props['build'], 'v059-test');
  strictEqual(World_.Sent[0]?.Props['seed'], '999');
  strictEqual(World_.Sent[0]?.Cause?.message, "Can't open /ivan/<path> for output!");
  match(String(World_.Sent[0]?.Props['stack']), /\n\s+at /);
  ok(!JSON.stringify(World_.Sent[0]).includes('Bob'));
});

test('an uncaught error on the main thread is captured', () => {
  const World_ = Page({ Key: 'phc_test' });

  Wire(World_);
  World_.Sent.length = 0;

  Fire(World_, 'error', { error: new TypeError('x is not a function'), message: 'x' });

  strictEqual(World_.Sent[0]?.Cause?.name, 'TypeError');
  strictEqual(World_.Sent[0]?.Props['what'], 'uncaught error');
});

test('the recording, and a save path naming the character, never leave the page', () => {
  const World_ = Page({ Key: 'phc_test' });

  Wire(World_);
  World_.Sent.length = 0;

  World_.Module.onAbort?.("Can't open /ivan/Save/Bob.sav for output!");

  const Wire_ = JSON.stringify([World_.Sent[0]?.Props, World_.Sent[0]?.Cause?.message,
                                World_.Sent[0]?.Cause?.stack]);

  ok(!Wire_.includes('Bob'), Wire_);
  ok(!Wire_.includes('K 1 0 0'), Wire_);
  match(Wire_, /\/ivan\/<path>/);
  deepStrictEqual(Object.keys(World_.Sent[0]?.Props ?? {}).sort(),
                  ['build', 'ivan', 'keys', 'minutes', 'playing', 'seed', 'stack', 'what']);
});

test('a client that throws does not replace the crash being reported', () => {
  const World_ = Page({ Key: 'phc_test', ClientThrows: true });

  Wire(World_);
  Fire(World_, 'unhandledrejection', { reason: new Error('unreachable') });
  Analytics.Playlist('newgame.mid');

  ok(World_.Warnings.some((Line) => Line.includes('ivanAnalytics')));
});

test('a client that cannot be made leaves analytics off', () => {
  const World_ = Page({ Key: 'phc_test' });

  strictEqual(Analytics.Install(() => { throw new Error('init failed'); }), false);
  strictEqual(Analytics.Install(() => null), false);
  strictEqual(Analytics.Enabled(), false);
  deepStrictEqual(World_.Sent, []);
});
