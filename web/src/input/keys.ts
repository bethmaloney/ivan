/*
 * A DOM key event, as the ints the game reads. docs/port-log.md §11.
 *
 * The values are the ones globalwindowhandler::GetKey returns and a recording
 * holds, so a browser session still replays natively. The rules are
 * ProcessKeyDownMessage's (FeLib/Source/whandler.cpp), applied in its order, and
 * keys.test.ts checks the constants against felibdef.h rather than against this
 * file.
 *
 * Pure on purpose: no document, no listener, nothing but the event's fields.
 */

export const Key = {
  BackSpace: 0x08,
  Tab: 0x09,
  Enter: 0x0D,
  Esc: 0x1B,
  Home: 0x147,
  Up: 0x148,
  PageUp: 0x149,
  Left: 0x14B,
  Right: 0x14D,
  End: 0x14F,
  Down: 0x150,
  PageDown: 0x151,
  Delete: 0x152,
  Insert: 0x153
} as const;

/* Not keys: a request for one of the two handlers in specialkeys.cpp, which the
   C++ side makes before queueing KEY_SPECIAL. PAGE_KEY_CTRL and PAGE_KEY_FN in
   whandler.cpp are the same two numbers. */

export const Ctrl = 0x10000;
export const Fn = 0x20000;

/* The fields of a KeyboardEvent this reads, so a test can hand it a literal. */

export interface Pressed {
  key: string;
  code: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  getModifierState?: (Name: string) => boolean;
}

export interface Translated {
  /* Usually one. Two for a numpad digit with NumLock on, none for a key the
     game does not take. */

  keys: readonly number[];

  /* Alt+Enter, which is the page's to act on. */

  fullscreen: boolean;
}

const Nothing: Translated = { keys: [], fullscreen: false };

function Keys(...Codes: number[]): Translated {
  return { keys: Codes, fullscreen: false };
}

/* The numpad is read by position. With NumLock off the browser already reports
   these as arrows; with it on SDL sent the direction from the key and the digit
   from the text, and a number prompt depends on the second. */

const Numpad: Record<string, number> = {
  Numpad1: Key.End, Numpad2: Key.Down, Numpad3: Key.PageDown,
  Numpad4: Key.Left, Numpad5: 0x2E, Numpad6: Key.Right,
  Numpad7: Key.Home, Numpad8: Key.Up, Numpad9: Key.PageUp,
  NumpadDecimal: 0x2E, NumpadEnter: Key.Enter
};

const Named: Record<string, number> = {
  Enter: Key.Enter, Escape: Key.Esc, Backspace: Key.BackSpace, Tab: Key.Tab,
  ArrowUp: Key.Up, ArrowDown: Key.Down, ArrowLeft: Key.Left, ArrowRight: Key.Right,
  Home: Key.Home, End: Key.End, PageUp: Key.PageUp, PageDown: Key.PageDown,
  Delete: Key.Delete, Insert: Key.Insert
};

/* The Ctrl chords specialkeys::ControlKeyHandler or devcons.cpp answer. Every
   other one is left to the browser. */

const Chords: Record<string, number> = {
  f: 0x66, '`': 0x60, Delete: Key.Delete, ArrowLeft: Key.Left, ArrowRight: Key.Right
};

/* What SDL_TEXTINPUT carried, of which GetKey kept only ASCII. */

function Text(Value: string): number {
  if(Value.length !== 1)
    return 0;

  const Code = Value.charCodeAt(0);

  return Code >= 0x20 && Code < 0x7F ? Code : 0;
}

/* Apple says whether Option is the third-level shift, as it is on a Mac, where
   it is the only way to type `@` or `[` on several layouts. Elsewhere that
   key is AltGr and reports itself. */

export function Translate(E: Pressed, Apple = false): Translated {
  if(E.isComposing || E.metaKey)
    return Nothing;

  const AltGraph = E.getModifierState?.('AltGraph') ?? false;

  /* Windows reports AltGr as Ctrl+Alt, so it has to be asked about first. */

  if(AltGraph || (Apple && E.altKey && !E.ctrlKey)) {
    const Typed = Text(E.key);

    return Typed ? Keys(Typed) : Nothing;
  }

  if(E.ctrlKey && E.altKey)
    return E.key.toLowerCase() === 'e' ? Keys(0x7F) : Nothing;

  if(E.ctrlKey) {
    const Chord = Chords[E.key.length === 1 ? E.key.toLowerCase() : E.key];

    return Chord ? Keys(Ctrl | Chord) : Nothing;
  }

  if(E.altKey)
    return E.key === 'Enter' ? { keys: [], fullscreen: true } : Nothing;

  if(E.shiftKey) {
    if(E.key === 'ArrowLeft')
      return Keys(Key.Home);

    if(E.key === 'ArrowRight')
      return Keys(Key.PageUp);

    /* Every other shifted keydown was dropped, and the character came by text:
       so Shift+Enter is nothing, as it is natively. */

    const Typed = Text(E.key);

    return Typed ? Keys(Typed) : Nothing;
  }

  if(E.key === 'F1')
    return Keys(Fn | 1);

  const Pad = Numpad[E.code];

  if(Pad) {
    const Digit = Text(E.key);

    return Digit && Digit !== Pad ? Keys(Pad, Digit) : Keys(Pad);
  }

  const Typed = Named[E.key] ?? Text(E.key);

  return Typed ? Keys(Typed) : Nothing;
}
