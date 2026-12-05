/* The canvas's key events, queued as ints for PollEvents to pull. Nothing here
   calls into wasm. web/README.md and docs/port-log.md §11 have the rest. */

import { Text, Translate } from './keys.ts';
import type { Pressed } from './keys.ts';
import * as Pointer from './pointer.ts';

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
let Dead: 'no' | 'armed' | 'composing' = 'no';
let Focused: () => boolean = () => false;
let ModalOwnsInput = false;
const HeldCodes = new Set<string>();
const ModalCodes = new Set<string>();

/* True when the event is the game's, which is when its default is cancelled. */

export function Down(E: Pressed, Apple = false): 'key' | 'fullscreen' | null {
  Seen = true;
  Up = false;

  if(E.code === 'Escape')
    Held = true;

  /* A dead key composes with the key after it, and only that key's keypress
     says what came out: so it is left uncancelled for Composed() below. */

  if(E.key === 'Dead') {
    Dead = 'armed';
    return null;
  }

  const Chord = (E.ctrlKey && !E.getModifierState?.('AltGraph')) || E.metaKey;

  if(Dead === 'armed' && E.key.length === 1 && !Chord) {
    Dead = 'composing';
    return null;
  }

  /* Anything else ends it: Escape after a dead key composes nothing, and a
     keypress that never came must not swallow the keys after it. */

  if(!['Shift', 'Control', 'Alt', 'AltGraph', 'Meta'].includes(E.key))
    Dead = 'no';

  const Got = Translate(E, Apple);

  for(const Each of Got.keys)
    if(Queue.length < Limit)
      Queue.push(Each);

  return Got.fullscreen ? 'fullscreen' : Got.keys.length ? 'key' : null;
}

/* The keypress after a dead key: `^` then Space is `^`. A pair that does not
   compose, `^` then `1`, is two keypresses and both are text. */

export function Composed(E: { key: string }): boolean {
  if(Dead !== 'composing')
    return false;

  const Typed = Text(E.key);

  if(Typed && Queue.length < Limit)
    Queue.push(Typed);

  return Typed !== 0;
}

export function Released(E: { code: string }): void {
  Up = true;

  if(E.code === 'Escape')
    Held = false;
}

/* A key held when focus leaves is released somewhere this cannot hear. */

export function Blurred(): void {
  Held = false;
  Dead = 'no';
}

function ClearForHandoff(): void {
  Queue.length = 0;
  Held = Up = Seen = false;
  Dead = 'no';
  Pointer.Reset();
}

export function CaptureModalInput(): void {
  ModalOwnsInput = true;
  ClearForHandoff();
}

export function ReleaseModalInput(): void {
  for(const Code of HeldCodes)
    ModalCodes.add(Code);
  ClearForHandoff();
  ModalOwnsInput = false;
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

  nextPointer: Pointer.Next,
  pointerState: Pointer.State,
  discardPointer: Pointer.Discard,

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
  Dead = 'no';
  Asked = 0;
}

export function Install(): boolean {
  const Canvas = document.getElementById('canvas');

  if(!(Canvas instanceof HTMLCanvasElement))
    return false;

  Pointer.Install(Canvas, () => !ModalOwnsInput);

  const Apple = /^(Mac|iP)/.test(navigator.platform);

  /* Stand-by animation depends on page focus, not which element has it. */

  Focused = () => document.hasFocus();

  function OnDown(E: KeyboardEvent): void {
    if(ModalOwnsInput)
      return;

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
  Canvas.addEventListener('keyup', (E) => {
    if(!ModalOwnsInput)
      Released(E);
  });
  Canvas.addEventListener('blur', Blurred);

  /* The canvas stays the active element when the whole window loses focus. */

  addEventListener('blur', Blurred);

  Canvas.addEventListener('keypress', (E) => {
    if(!ModalOwnsInput && Composed(E))
      E.preventDefault();
  });

  // The opening and closing keys must not repeat into the next input owner.
  document.addEventListener('keydown', (E) => {
    if(E.repeat && ModalCodes.has(E.code)) {
      E.preventDefault();
      E.stopImmediatePropagation();
      return;
    }
    HeldCodes.add(E.code);
    ModalCodes.delete(E.code);
  }, true);
  document.addEventListener('keyup', (E) => {
    HeldCodes.delete(E.code);
    if(ModalCodes.delete(E.code))
      E.stopImmediatePropagation();
  }, true);

  /* A key pressed with nothing focused at all -- after a click on the page's
     margin -- is the game's: there is nothing else it could be for. */

  document.addEventListener('keydown', (E) => {
    if(ModalOwnsInput || (E.target !== document.body && E.target !== document.documentElement))
      return;

    Canvas.focus({ preventScroll: true });
    OnDown(E);
  });

  return true;
}
