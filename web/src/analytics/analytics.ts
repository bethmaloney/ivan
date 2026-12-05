/*
 * Usage and crash analytics: is anyone playing, and is it crashing. What is
 * sent, and what deliberately is not, is listed in web/README.md.
 *
 * Off unless the bundle was built with IVAN_POSTHOG_KEY. This module never
 * imports posthog-js: main.ts hands Install() the function that makes a client,
 * and build.mjs swaps that function's module for an empty one when there is no
 * key, so a keyless bundle does not contain the library at all.
 */

import { BuildId, PosthogHost, PosthogKey } from '../platform/build.ts';
import * as Query from '../platform/query.ts';
import * as Game from './game.ts';

export type Properties = Record<string, string | number | boolean | null>;

export interface Client {
  capture(Event: string, Props: Properties): void;
  exception(Cause: Error, Props: Properties): void;
}

export type Maker = (Key: string, Host: string) => Client | null;

/* What Crashed() is told about the session, which is a subset of the harness's
   report and pointedly not all of it: the recording is every key the player
   typed, their character's name included. */

export interface CrashContext {
  seed: string | null;
  ivan: string | null;
  keys: number;
}

const DefaultHost = 'https://us.i.posthog.com';
const HeartbeatMs = 5 * 60 * 1000;
const MaxStack = 8000;

let Active: Client | null = null;
let Began = 0;
let GameBegan = 0;
let Stirred = false;
let Timer: ReturnType<typeof setInterval> | null = null;
let Watcher: Game.Watcher | null = null;

/* Runs on the crash path and from inside an EM_JS call, so like everything in
   harness/report.ts it may not throw. */

function Safely(What: string, Fn: () => void): void {
  try {
    Fn();
  } catch (Error_) {
    console.warn('ivanAnalytics: ' + What + ' failed: ' + Error_);
  }
}

function Minutes(Since: number): number {
  return Math.round((Date.now() - Since) / 6000) / 10;
}

function Send(Event: string, Props: Properties = {}): void {
  const To = Active;

  if(To)
    Safely('sending ' + Event, () => To.capture(Event, { build: BuildId(), ...Props }));
}

export function Enabled(): boolean {
  return Active !== null;
}

/* An abort message can quote the path it failed on, and a save's path is the
   character's name (/ivan/Save/<name>.sav). */

export function Scrub(Text: string): string {
  return Text.replace(/\/ivan\/[^\s'")]*/g, '/ivan/<path>');
}

function AsError(What: string, Cause: unknown): Error {
  const From = Cause instanceof Error ? Cause : null;
  const Made = new Error(Scrub(From ? From.message : String(Cause ?? What)));

  Made.name = From ? From.name : 'Error';

  /* A cause that is not an Error has no stack of its own, and the one `new
     Error` just took is this function's -- true, and of no use to anyone. */

  Made.stack = From?.stack ? Scrub(From.stack) : Made.name + ': ' + Made.message;

  return Made;
}

export function Crashed(What: string, Cause: unknown, Context: CrashContext | null): void {
  const To = Active;

  if(!To)
    return;

  Safely('sending a crash', () => {
    const Made = AsError(What, Cause);

    /* The stack travels twice: parsed by posthog-js into $exception_list, and
       raw here, because its parser was written for JavaScript frames and a
       wasm frame it cannot read is dropped rather than passed through. */

    To.exception(Made, {
      build: BuildId(),
      what: What,
      stack: (Made.stack ?? '').slice(0, MaxStack),
      seed: Context?.seed ?? null,
      ivan: Context?.ivan ?? null,
      keys: Context?.keys ?? 0,
      playing: Watcher?.playing() ?? false,
      minutes: Minutes(Began)
    });
  });
}

/* Called for every playlist the wasm side pushes, ahead of the music module. */

export function Playlist(Names: string): void {
  const To = Watcher;

  if(To)
    Safely('reading the playlist', () => To.playlist(Names));
}

/* Called for every file the game opens under the saves mount. */

export function Opened(Path: string, Flags: number): void {
  const To = Watcher;

  if(To)
    Safely('reading an open', () => To.opened(Path, Flags));
}

function Beat(): void {
  /* A tab left open on the menu overnight is not somebody playing: a beat needs
     the page visible and at least one key or click since the last one. Only
     that there was one is kept, never which. */

  if(!Stirred || globalThis.document?.visibilityState === 'hidden')
    return;

  Stirred = false;
  Send('session heartbeat', { minutes: Minutes(Began), playing: Watcher?.playing() ?? false });
}

export interface Options {
  heartbeatMs?: number;
}

export function Install(Make: Maker, Given: Options = {}): boolean {
  const Key = PosthogKey();

  if(!Key || !Query.Enabled('analytics'))
    return false;

  Safely('starting', () => { Active = Make(Key, PosthogHost() || DefaultHost); });

  if(!Active)
    return false;

  Began = Date.now();

  Watcher = Game.Watch(
    (How) => {
      GameBegan = Date.now();
      Send('game started', { how: How });
    },
    (How) => Send('game ended', { how: How, minutes: Minutes(GameBegan) })
  );

  Send('$pageview');

  const Stir = () => { Stirred = true; };

  addEventListener('keydown', Stir, { capture: true, passive: true });
  addEventListener('pointerdown', Stir, { capture: true, passive: true });

  Timer = setInterval(Beat, Given.heartbeatMs ?? HeartbeatMs);

  return true;
}

/* For the tests, which install more than once in one process. */

export function Reset(): void {
  if(Timer !== null)
    clearInterval(Timer);

  Timer = null;
  Active = null;
  Watcher = null;
  Stirred = false;
}
