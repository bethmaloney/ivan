/*
 * Tests for src/input/keys.ts. Run with: npm test
 *
 * The expected values are read out of the C++ and out of the committed
 * recordings rather than out of keys.ts, for the reason contract.test.ts parses
 * EM_JS blocks: a table checked against itself agrees with itself.
 */

import { test } from 'node:test';
import { deepStrictEqual, strictEqual } from 'node:assert';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ctrl, Fn, Key, Translate } from './keys.ts';
import type { Pressed } from './keys.ts';

function RepoRoot(): string {
  let At = dirname(fileURLToPath(import.meta.url));

  while(!statSync(join(At, 'CMakeLists.txt'), { throwIfNoEntry: false })?.isFile()) {
    const Up = dirname(At);

    if(Up === At)
      throw new Error('no CMakeLists.txt above ' + import.meta.url);

    At = Up;
  }

  return At;
}

const Repo = RepoRoot();

function Defines(Path: string, Prefix: string): Record<string, number> {
  const Found: Record<string, number> = {};
  const Text = readFileSync(join(Repo, Path), 'utf8');

  for(const Each of Text.matchAll(new RegExp('^#define (' + Prefix + '\\w+)\\s+(0x[0-9A-Fa-f]+)', 'gm')))
    Found[Each[1] as string] = parseInt(Each[2] as string, 16);

  return Found;
}

const Game = Defines('FeLib/Include/felibdef.h', 'KEY_');

function One(E: Partial<Pressed> & { key: string }, Apple = false): number | null {
  const Got = Translate({ code: '', ...E }, Apple);

  strictEqual(Got.keys.length <= 1, true, E.key + ' gave ' + Got.keys.join(','));
  return Got.keys[0] ?? null;
}

function Char(Value: string): number {
  return Value.charCodeAt(0);
}

test('the special keys are felibdef.h\'s', () => {
  const Want: [string, string][] = [
    ['Backspace', 'KEY_BACK_SPACE'], ['Escape', 'KEY_ESC'], ['Enter', 'KEY_ENTER'],
    ['Home', 'KEY_HOME'], ['ArrowUp', 'KEY_UP'], ['PageUp', 'KEY_PAGE_UP'],
    ['ArrowLeft', 'KEY_LEFT'], ['ArrowRight', 'KEY_RIGHT'], ['End', 'KEY_END'],
    ['ArrowDown', 'KEY_DOWN'], ['PageDown', 'KEY_PAGE_DOWN'], ['Delete', 'KEY_DELETE'],
    ['Insert', 'KEY_INSERT']
  ];

  for(const [Dom, Name] of Want) {
    strictEqual(typeof Game[Name], 'number', Name + ' is not in felibdef.h');
    strictEqual(One({ key: Dom }), Game[Name], Dom);
  }

  strictEqual(One({ key: 'Tab' }), 9);
});

test('the two request masks are whandler.cpp\'s', () => {
  const Masks = Defines('FeLib/Source/whandler.cpp', 'PAGE_KEY_');

  deepStrictEqual(Masks, { PAGE_KEY_CTRL: Ctrl, PAGE_KEY_FN: Fn });
});

/* Every value any committed recording holds has a key that types it. */

test('every key in the corpora can be typed', () => {
  const Dir = join(Repo, 'tools/corpora');
  const Held = new Set<number>();

  for(const Name of readdirSync(Dir).filter((Each) => Each.endsWith('.rec')))
    for(const Line of readFileSync(join(Dir, Name), 'utf8').matchAll(/^K \d+ \d+ \d+ (\d+)/gm))
      Held.add(Number(Line[1]));

  const Typed = new Set([
    One({ key: 'Enter', code: 'Enter' }),
    One({ key: '.', code: 'Period' }),
    One({ key: '>', code: 'Period', shiftKey: true }),
    One({ key: '`', code: 'Backquote' }),
    One({ key: 'y', code: 'KeyY' }),
    One({ key: '~', code: 'Backquote', shiftKey: true }),
    One({ key: 'ArrowUp', code: 'ArrowUp' }),
    One({ key: 'ArrowLeft', code: 'ArrowLeft' })
  ]);

  strictEqual(Held.size > 0, true);
  deepStrictEqual([...Held].filter((Each) => !Typed.has(Each)), []);
});

test('Shift turns two arrows into diagonals and drops the rest', () => {
  strictEqual(One({ key: 'ArrowLeft', shiftKey: true }), Game.KEY_HOME);
  strictEqual(One({ key: 'ArrowRight', shiftKey: true }), Game.KEY_PAGE_UP);
  strictEqual(One({ key: 'ArrowUp', shiftKey: true }), null);
  strictEqual(One({ key: 'Enter', shiftKey: true }), null);
  strictEqual(One({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }), null);
});

test('Ctrl is a request for the handler, for the chords the game answers', () => {
  strictEqual(One({ key: 'f', ctrlKey: true }), Ctrl | Char('f'));
  strictEqual(One({ key: 'F', ctrlKey: true, shiftKey: true }), Ctrl | Char('f'));
  strictEqual(One({ key: '`', ctrlKey: true }), Ctrl | Char('`'));
  strictEqual(One({ key: 'Delete', ctrlKey: true }), Ctrl | (Game.KEY_DELETE as number));
  strictEqual(One({ key: 'ArrowLeft', ctrlKey: true }), Ctrl | (Game.KEY_LEFT as number));
  strictEqual(One({ key: 'ArrowRight', ctrlKey: true }), Ctrl | (Game.KEY_RIGHT as number));
});

test('and every other browser shortcut is left alone', () => {
  for(const Each of ['r', 't', 'w', 'l', 'c', 'v', '+', '-', '0', 'Control'])
    strictEqual(One({ key: Each, ctrlKey: true }), null, 'Ctrl+' + Each);

  for(const Each of ['r', 'f', 'ArrowLeft', 'Meta'])
    strictEqual(One({ key: Each, metaKey: true }), null, 'Meta+' + Each);

  for(const Each of ['F5', 'F11', 'F12', 'PrintScreen', 'CapsLock', 'Dead', 'Unidentified'])
    strictEqual(One({ key: Each }), null, Each);

  strictEqual(One({ key: 'ArrowLeft', altKey: true }), null);
  strictEqual(One({ key: 'd', altKey: true }), null);
});

test('F1 is the help request', () => {
  strictEqual(One({ key: 'F1', code: 'F1' }), Fn | 1);
});

test('Alt+Enter is the page\'s, and queues nothing', () => {
  deepStrictEqual(Translate({ key: 'Enter', code: 'Enter', altKey: true }),
                  { keys: [], fullscreen: true });
  deepStrictEqual(Translate({ key: 'Enter', code: 'NumpadEnter', altKey: true }),
                  { keys: [], fullscreen: true });
  strictEqual(Translate({ key: 'Enter', code: 'Enter', altKey: true }, true).fullscreen, true);
  strictEqual(Translate({ key: 'Enter', code: 'Enter' }).fullscreen, false);
});

test('Ctrl+Alt+E is DEL, as it is natively', () => {
  strictEqual(One({ key: 'e', ctrlKey: true, altKey: true }), 0x7F);
  strictEqual(One({ key: 'x', ctrlKey: true, altKey: true }), null);
});

test('the numpad is directions by position, NumLock off', () => {
  const Want: [string, string, string | number][] = [
    ['Numpad7', 'Home', 'KEY_HOME'], ['Numpad8', 'ArrowUp', 'KEY_UP'],
    ['Numpad9', 'PageUp', 'KEY_PAGE_UP'], ['Numpad4', 'ArrowLeft', 'KEY_LEFT'],
    ['Numpad5', 'Clear', Char('.')], ['Numpad6', 'ArrowRight', 'KEY_RIGHT'],
    ['Numpad1', 'End', 'KEY_END'], ['Numpad2', 'ArrowDown', 'KEY_DOWN'],
    ['Numpad3', 'PageDown', 'KEY_PAGE_DOWN'], ['NumpadDecimal', 'Delete', Char('.')],
    ['NumpadEnter', 'Enter', 'KEY_ENTER']
  ];

  for(const [Code, Dom, Name] of Want)
    strictEqual(One({ key: Dom, code: Code }), typeof Name === 'number' ? Name : Game[Name], Code);
});

/* What SDL delivered: the direction from the keydown and the digit from the
   text input. A number prompt reads the second. */

test('and the direction then the digit, NumLock on', () => {
  deepStrictEqual(Translate({ key: '8', code: 'Numpad8' }).keys, [Game.KEY_UP, Char('8')]);
  deepStrictEqual(Translate({ key: '5', code: 'Numpad5' }).keys, [Char('.'), Char('5')]);
  deepStrictEqual(Translate({ key: '.', code: 'NumpadDecimal' }).keys, [Char('.')]);
  deepStrictEqual(Translate({ key: '0', code: 'Numpad0' }).keys, [Char('0')]);
  deepStrictEqual(Translate({ key: '+', code: 'NumpadAdd' }).keys, [Char('+')]);
});

test('the digit row is digits, never directions', () => {
  strictEqual(One({ key: '8', code: 'Digit8' }), Char('8'));
});

function Type(Text: string): number[] {
  return [...Text].flatMap((Each) =>
    Translate({ key: Each, code: '', shiftKey: Each !== Each.toLowerCase() }).keys);
}

test('a name and a wish arrive as the characters typed', () => {
  deepStrictEqual(Type('Belyer of Attnam'), [...'Belyer of Attnam'].map(Char));
  deepStrictEqual(Type('2 scrolls of wishing'), [...'2 scrolls of wishing'].map(Char));
  strictEqual(One({ key: '?', shiftKey: true }), Char('?'));
  strictEqual(One({ key: '~', shiftKey: true }), Char('~'));
  strictEqual(One({ key: ' ' }), Char(' '));
  strictEqual(One({ key: ' ', shiftKey: true }), Char(' '));
});

test('with Caps Lock it is the character, once', () => {
  deepStrictEqual(Translate({ key: 'A', code: 'KeyA' }).keys, [Char('A')]);
});

test('what GetKey would have dropped is never queued', () => {
  for(const Each of ['\u00e9', '\u00df', '\u20ac', '\u65e5', '\u007f'])
    strictEqual(One({ key: Each }), null, Each);

  strictEqual(One({ key: 'a', isComposing: true }), null);
  strictEqual(One({ key: 'Process', isComposing: true }), null);
});

test('AltGr types, including where it reports as Ctrl+Alt', () => {
  const AltGraph = (Name: string): boolean => Name === 'AltGraph';

  strictEqual(One({ key: '@', code: 'KeyQ', ctrlKey: true, altKey: true,
                    getModifierState: AltGraph }), Char('@'));
  strictEqual(One({ key: '{', code: 'Digit7', getModifierState: AltGraph }), Char('{'));
  strictEqual(One({ key: '\u20ac', code: 'KeyE', getModifierState: AltGraph }), null);
});

test('Option types on a Mac and nowhere else', () => {
  strictEqual(One({ key: '@', code: 'KeyL', altKey: true }, true), Char('@'));
  strictEqual(One({ key: '\u00e5', code: 'KeyA', altKey: true }, true), null);
  strictEqual(One({ key: '@', code: 'KeyL', altKey: true }, false), null);
});

test('a repeat translates like the first press', () => {
  const First = Translate({ key: 'ArrowUp', code: 'ArrowUp' });
  const Again = Translate({ key: 'ArrowUp', code: 'ArrowUp', repeat: true } as Pressed);

  deepStrictEqual(Again, First);
  strictEqual(First.keys[0], Key.Up);
});
