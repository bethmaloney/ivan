/*
 * Tests for src/input/input.ts. Run with: npm test
 *
 * The queue and the four state bits, which is everything the game reads. The
 * listeners are the browser's to test (e2e/input.spec.ts).
 */

import { test, beforeEach } from 'node:test';
import { deepStrictEqual, strictEqual } from 'node:assert';
import { Api, Blurred, Composed, Down, EscapeHeld, KeyDownSeen, LastWasKeyUp, Released, Reset } from './input.ts';
import { Ctrl, Key } from './keys.ts';

beforeEach(Reset);

function Drain(): number[] {
  const Got: number[] = [];

  for(let Each = Api.next(); Each; Each = Api.next())
    Got.push(Each);

  return Got;
}

test('keys come out in the order they went in', () => {
  Down({ key: 'Enter', code: 'Enter' });
  Down({ key: 'ArrowLeft', code: 'ArrowLeft' });
  Down({ key: '>', code: 'Period', shiftKey: true });

  strictEqual(Api.pending(), 3);
  deepStrictEqual(Drain(), [Key.Enter, Key.Left, 62]);
  strictEqual(Api.next(), 0);
});

test('a key is the game\'s exactly when it was queued or acted on', () => {
  strictEqual(Down({ key: 'ArrowUp', code: 'ArrowUp' }), 'key');
  strictEqual(Down({ key: 'f', code: 'KeyF', ctrlKey: true }), 'key');
  strictEqual(Down({ key: 'Enter', code: 'Enter', altKey: true }), 'fullscreen');
  strictEqual(Down({ key: 'r', code: 'KeyR', ctrlKey: true }), null);
  strictEqual(Down({ key: 'F5', code: 'F5' }), null);
  strictEqual(Down({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }), null);

  deepStrictEqual(Drain(), [Key.Up, Ctrl | 0x66]);
});

/* The game does not ask whether a keydown is a repeat, so neither does this:
   a held arrow is that arrow again each time the browser says so. */

test('a held key repeats', () => {
  for(let Count = 0; Count < 5; Count++)
    Down({ key: 'ArrowDown', code: 'ArrowDown' });

  deepStrictEqual(Drain(), new Array(5).fill(Key.Down));
});

test('but not without limit into a game that is not reading', () => {
  for(let Count = 0; Count < 1000; Count++)
    Down({ key: 'ArrowDown', code: 'ArrowDown' });

  strictEqual(Api.pending(), 64);
});

test('a keydown is seen until the queue is next found empty', () => {
  strictEqual(Api.state() & KeyDownSeen, 0);

  Down({ key: 'Shift', code: 'ShiftLeft', shiftKey: true });
  strictEqual(Api.state() & KeyDownSeen, KeyDownSeen);

  Down({ key: 'a', code: 'KeyA' });
  Api.next();
  strictEqual(Api.state() & KeyDownSeen, KeyDownSeen);

  Api.next();
  strictEqual(Api.state() & KeyDownSeen, 0);
});

test('reads of the state are counted', () => {
  const Before = Api.asked();

  Api.state();
  Api.next();

  strictEqual(Api.asked(), Before + 1);
});

test('Escape is held from its keydown to its keyup', () => {
  Down({ key: 'Escape', code: 'Escape' });
  strictEqual(Api.state() & EscapeHeld, EscapeHeld);

  Released({ code: 'KeyA' });
  strictEqual(Api.state() & EscapeHeld, EscapeHeld);

  Released({ code: 'Escape' });
  strictEqual(Api.state() & EscapeHeld, 0);
});

test('or until focus leaves, taking the keyup with it', () => {
  Down({ key: 'Escape', code: 'Escape' });
  Blurred();

  strictEqual(Api.state() & EscapeHeld, 0);
});

/* German: `^` is a dead key, and `^` then Space is how the character is typed. */

test('a dead key delivers what it composed, once', () => {
  strictEqual(Down({ key: 'Dead', code: 'Backquote' }), null);
  strictEqual(Down({ key: ' ', code: 'Space' }), null);
  strictEqual(Composed({ key: '^' }), true);

  deepStrictEqual(Drain(), [0x5E]);
});

test('and nothing when what it composed is not ASCII', () => {
  Down({ key: 'Dead', code: 'Backquote' });
  Down({ key: 'e', code: 'KeyE' });
  strictEqual(Composed({ key: '\u00ea' }), false);

  deepStrictEqual(Drain(), []);

  strictEqual(Down({ key: 'e', code: 'KeyE' }), 'key');
  deepStrictEqual(Drain(), [0x65]);
});

test('a dead key that composes nothing does not swallow what follows', () => {
  Down({ key: 'Dead', code: 'Backquote' });
  strictEqual(Down({ key: 'Escape', code: 'Escape' }), 'key');
  strictEqual(Down({ key: 'a', code: 'KeyA' }), 'key');

  deepStrictEqual(Drain(), [0x1B, 0x61]);
});

test('a pair that does not compose is both characters', () => {
  Down({ key: 'Dead', code: 'Backquote' });
  Down({ key: 'Shift', code: 'ShiftLeft', shiftKey: true });
  strictEqual(Down({ key: '1', code: 'Digit1' }), null);
  strictEqual(Composed({ key: '^' }), true);
  strictEqual(Composed({ key: '1' }), true);

  strictEqual(Down({ key: 'b', code: 'KeyB' }), 'key');
  strictEqual(Composed({ key: 'b' }), false);

  deepStrictEqual(Drain(), [0x5E, 0x31, 0x62]);
});

test('AltGr after a dead key is text, where it reports as Ctrl+Alt too', () => {
  Down({ key: 'Dead', code: 'Backquote' });
  strictEqual(Down({ key: '{', code: 'Digit7', ctrlKey: true, altKey: true,
                     getModifierState: (Name) => Name === 'AltGraph' }), null);
  Composed({ key: '^' });
  Composed({ key: '{' });

  deepStrictEqual(Drain(), [0x5E, 0x7B]);
});

test('a chord straight after a dead key is still a chord', () => {
  Down({ key: 'Dead', code: 'Backquote' });
  strictEqual(Down({ key: 'f', code: 'KeyF', ctrlKey: true }), 'key');

  deepStrictEqual(Drain(), [Ctrl | 0x66]);
});

test('a keypress with no dead key before it is not text', () => {
  strictEqual(Composed({ key: 'a' }), false);
  deepStrictEqual(Drain(), []);
});

test('the last event was a keyup until the next keydown', () => {
  Down({ key: 'a', code: 'KeyA' });
  strictEqual(Api.state() & LastWasKeyUp, 0);

  Released({ code: 'KeyA' });
  strictEqual(Api.state() & LastWasKeyUp, LastWasKeyUp);

  Down({ key: 'b', code: 'KeyB' });
  strictEqual(Api.state() & LastWasKeyUp, 0);
});
