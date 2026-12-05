/*
 * The keyboard, delivered by the page. docs/port-log.md §11.
 *
 * Listens on the canvas, translates with keys.ts and queues ints. The game pulls
 * them: PollEvents drains next() through a synchronous EM_JS, so nothing here
 * ever calls into wasm, and a key waits in the queue for as long as the game
 * goes without polling.
 *
 * Listening on the canvas rather than on window is what keeps keys out of the
 * game while focus is on anything else, and keeps the game's keys from acting on
 * the page: an event this translates is cancelled, and nothing else is.
 */

import { Translate } from './keys.ts';
import type { Pressed } from './keys.ts';

export const Focus = 1;
export const EscapeHeld = 2;
export const LastWasKeyUp = 4;
export const KeyDownSeen = 8;

/* Type-ahead across a long synchronous stretch -- level generation is seconds.
   Past this a held key is repeating into a game that is not reading. */

const Limit = 64;

const Queue: number[] = [];

let Held = false;
let Up = false;
let Seen = false;
let Asked = 0;
let Focused: () => boolean = () => false;

/* True when the event is the game's, which is when its default is cancelled. */

export function Down(E: Pressed, Apple = false): 'key' | 'fullscreen' | null {
  Seen = true;
  Up = false;

  if(E.code === 'Escape')
    Held = true;

  const Got = Translate(E, Apple);

  for(const Each of Got.keys)
    if(Queue.length < Limit)
      Queue.push(Each);

  return Got.fullscreen ? 'fullscreen' : Got.keys.length ? 'key' : null;
}

export function Released(E: { code: string }): void {
  Up = true;

  if(E.code === 'Escape')
    Held = false;
}

/* A key held when focus leaves is released somewhere this cannot hear. */

export function Blurred(): void {
  Held = false;
}

export const Api: IvanInput = {
  /* 0 is the empty queue. Reaching it is also what "seen" is measured from:
     WaitForKeyEvent asks whether a key went down since the last full drain. */

  next(): number {
    const Got = Queue.shift();

    if(Got === undefined) {
      Seen = false;
      return 0;
    }

    return Got;
  },

  state(): number {
    Asked++;

    return (Focused() ? Focus : 0) | (Held ? EscapeHeld : 0)
         | (Up ? LastWasKeyUp : 0) | (Seen ? KeyDownSeen : 0);
  },

  pending(): number {
    return Queue.length;
  },

  asked(): number {
    return Asked;
  }
};

/* For the tests, which share one module instance. */

export function Reset(): void {
  Queue.length = 0;
  Held = Up = Seen = false;
  Asked = 0;
}

export function Install(): boolean {
  const Canvas = document.getElementById('canvas');

  if(!Canvas)
    return false;

  const Apple = /^(Mac|iP)/.test(navigator.platform);

  /* The page's focus, not the canvas's: this only decides whether the stand-by
     animation runs, and a game that froze while the pointer was on the mute
     button would look broken. */

  Focused = () => document.hasFocus();

  function OnDown(E: KeyboardEvent): void {
    const Took = Down(E, Apple);

    if(!Took)
      return;

    E.preventDefault();

    /* shell.html owns the button and what it does; this is still inside the
       gesture, which requestFullscreen needs. */

    if(Took === 'fullscreen' && !E.repeat)
      dispatchEvent(new CustomEvent('ivan-fullscreen'));
  }

  Canvas.addEventListener('keydown', OnDown);
  Canvas.addEventListener('keyup', Released);
  Canvas.addEventListener('blur', Blurred);

  /* A key pressed with nothing focused at all -- after a click on the page's
     margin -- is the game's: there is nothing else it could be for. */

  document.addEventListener('keydown', (E) => {
    if(E.target !== document.body && E.target !== document.documentElement)
      return;

    Canvas.focus({ preventScroll: true });
    OnDown(E);
  });

  return true;
}
