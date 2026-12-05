/*
 * The keyboard, delivered by the page (docs/port-log.md §11).
 *
 * The corpora cannot see any of this: a replay returns from the top of GetKey
 * and never reaches the queue the page fills. So the first test is the bridge
 * between the two oracles -- it types a committed recording's keys into a real
 * browser and compares the game's own trace against that recording's golden.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { expect, test } from './page.ts';

const Corpora = join(dirname(fileURLToPath(import.meta.url)), '../../tools/corpora');

function Recorded(Text: string): number[] {
  return [...Text.matchAll(/^K \d+ \d+ \d+ (\d+)/gm)].map((Line) => Number(Line[1]));
}

async function Consumed(page: Page): Promise<number[]> {
  return Recorded(await page.evaluate(() => globalThis.ivanHarness.text() ?? ''));
}

async function Boot(page: Page, Query = ''): Promise<void> {
  await page.goto('/play/' + Query);
  await expect(page.locator('#veil')).toBeHidden();
}

/* One at a time, and only once the game is waiting: GET_KEY empties the buffer
   before most prompts, so a key typed during the fade ahead of one is
   discarded, exactly as it is natively. */

async function Press(page: Page, Keys: string[]): Promise<void> {
  for(const Each of Keys) {
    const Before = (await Consumed(page)).length;
    const Asked = await page.evaluate(() => globalThis.ivanInput.asked());

    await expect.poll(() => page.evaluate(() => globalThis.ivanInput.asked()))
      .toBeGreaterThan(Asked);

    await page.locator('#canvas').press(Each);
    await expect.poll(async () => (await Consumed(page)).length, { message: Each })
      .toBeGreaterThan(Before);
  }
}

const Typed: Record<number, string> = {
  13: 'Enter', 328: 'ArrowUp', 331: 'ArrowLeft', 62: 'Shift+Period'
};

test('typing the noncombat corpus reaches the state its golden records', async ({ page }) => {
  const Keys = Recorded(readFileSync(join(Corpora, 'noncombat.rec'), 'utf8'));
  const Golden = readFileSync(join(Corpora, 'noncombat.game.jsonl'), 'utf8');

  expect(Keys.length).toBe(7);

  await Boot(page, '?seed=999&trace=/game.jsonl');
  await Press(page, Keys.map((Each) => Typed[Each] as string));

  expect(await Consumed(page)).toEqual(Keys);

  /* The golden ends where the replay ran out of keys, which is the prompt this
     session is now sitting at. Not compared byte for byte, because the trace is
     also sampled at every blit and a live game blits on the wall clock where a
     replay counts (§11.3): a live trace is a thinner sampling of the same
     states. So: every record here is one the golden holds, in the golden's
     order, and the last one is the golden's last -- turn, tick, level,
     position, hit points, the item and character counters and both draw
     counts. */

  const States = (Text: string) => Text.trim().split('\n').slice(1).map((Line) => {
    const { step: _, ...Rest } = JSON.parse(Line) as Record<string, unknown>;

    return JSON.stringify(Rest);
  });

  const Want = States(Golden);
  const Trace = async () => States(await page.evaluate(() =>
    new TextDecoder().decode(globalThis.Module.FS?.readFile('/game.jsonl'))));

  await expect.poll(async () => (await Trace()).at(-1)).toBe(Want.at(-1));

  const Got = await Trace();
  let At = 0;

  for(const Each of Got) {
    At = Want.indexOf(Each, At) + 1;
    expect(At, 'not in the golden, or out of order: ' + Each).toBeGreaterThan(0);
  }

  expect(Got.length).toBeGreaterThan(8);
});

test('a name is typed as its characters', async ({ page }) => {
  await Boot(page, '?seed=999');
  await Press(page, ['Enter', 'Shift+KeyI', 'KeyV', 'KeyA', 'KeyN', 'Space', 'Digit2',
                     'Backspace', 'Enter']);

  expect(await Consumed(page)).toEqual([13, 73, 118, 97, 110, 32, 50, 8, 13]);
});

/* Window is where SDL's own listeners are, and they were registered first: by
   the time this one runs, anything SDL was going to cancel is cancelled. */

async function Watch(page: Page): Promise<() => Promise<[string, boolean][]>> {
  await page.evaluate(() => {
    const Seen: [string, boolean][] = [];

    (globalThis as unknown as { ivanSeen: [string, boolean][] }).ivanSeen = Seen;
    addEventListener('keydown', (E) => Seen.push([E.key, E.defaultPrevented]));
  });

  return () => page.evaluate(() =>
    (globalThis as unknown as { ivanSeen: [string, boolean][] }).ivanSeen);
}

test('the game\'s keys do not act on the page, and the browser\'s are left to it', async ({ page }) => {
  await Boot(page);

  const Seen = await Watch(page);
  const Canvas = page.locator('#canvas');

  for(const Each of ['ArrowDown', 'Space', 'PageDown', 'Tab', 'Backspace', 'Slash', 'Quote',
                     'F1', 'Control+KeyF', 'Control+ArrowLeft', 'Shift+ArrowRight'])
    await Canvas.press(Each);

  for(const Each of ['F2', 'Control+KeyB', 'Alt+KeyZ', 'Meta+KeyB'])
    await Canvas.press(Each);

  const Cancelled = (await Seen()).filter(([Key]) =>
    !['Control', 'Shift', 'Alt', 'Meta'].includes(Key));

  expect(Cancelled).toEqual([
    ['ArrowDown', true], [' ', true], ['PageDown', true], ['Tab', true], ['Backspace', true],
    ['/', true], ['\'', true], ['F1', true], ['f', true], ['ArrowLeft', true],
    ['ArrowRight', true],
    ['F2', false], ['b', false], ['z', false], ['b', false]
  ]);

  await expect(Canvas).toBeFocused();
});

test('keys typed anywhere else never reach the game, and SDL leaves them alone', async ({ page }) => {
  await Boot(page);

  const Seen = await Watch(page);

  await page.evaluate(() => {
    const Field = document.createElement('input');

    Field.id = 'probe';
    document.body.append(Field);
  });

  const Before = await Consumed(page);

  await page.locator('#probe').pressSequentially('Belyer');

  /* The four SDL cancelled even with text input on, which is what made an
     input element on this page uneditable. */

  for(const Each of ['Backspace', 'ArrowLeft', 'Tab', 'F1'])
    await page.locator('#probe').press(Each);

  await page.locator('#mute').press('Enter');
  await page.locator('#mute').press('Space');

  expect(await page.locator('#probe').inputValue()).toBe('Belye');
  expect((await Seen()).filter(([, Prevented]) => Prevented)).toEqual([]);
  expect(await page.evaluate(() => globalThis.ivanInput.pending())).toBe(0);

  /* Long enough for the game to have polled several times over. */

  await page.waitForTimeout(500);
  expect(await Consumed(page)).toEqual(Before);
});

test('a click on a button gives the keyboard back, a key press on one does not', async ({ page }) => {
  await Boot(page);

  await page.locator('#mute').click();
  await expect(page.locator('#canvas')).toBeFocused();

  await page.locator('#mute').press('Enter');
  await expect(page.locator('#mute')).toBeFocused();
});

test('a key with nothing focused goes to the game', async ({ page }) => {
  await Boot(page);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  const Before = (await Consumed(page)).length;

  await page.keyboard.press('Enter');

  await expect(page.locator('#canvas')).toBeFocused();
  await expect.poll(async () => (await Consumed(page)).length).toBeGreaterThan(Before);
});

test('Alt+Enter is fullscreen, through the page', async ({ page }) => {
  await Boot(page);
  await page.locator('#canvas').press('Alt+Enter');

  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id ?? null))
    .toBe('frame');
  expect(await Consumed(page)).toEqual([]);
});

/* Live game states that exercise the keyboard outside the ordinary command prompt (§11.5). */

const Start = ['Enter', 'Enter', 'Enter', 'Enter', 'ArrowLeft', 'ArrowUp', 'Shift+Period'];

async function Tick(page: Page): Promise<number> {
  const Last = await page.evaluate(() =>
    new TextDecoder().decode(globalThis.Module.FS?.readFile('/game.jsonl')).trim().split('\n').at(-1));

  return (JSON.parse(Last ?? '{}') as { tick?: number }).tick ?? 0;
}

async function StartRest(page: Page): Promise<number> {
  await Boot(page, '?seed=999&trace=/game.jsonl&text=/draw.log');
  await Press(page, [...Start, 'KeyH', 'Digit9', 'Digit9', 'Digit9', 'Digit9', 'Enter']);

  return Tick(page);
}

test('a key interrupts a multi-turn action', async ({ page }) => {
  /* Left alone, the rest ends when something hostile comes into view. */

  await StartRest(page);

  await expect.poll(() => Drew(page, 'Continue resting?')).toBe(true);
  const Alone = await Tick(page);

  const Began = await StartRest(page);

  await expect.poll(() => Tick(page)).toBeGreaterThan(Began + 100);
  await page.locator('#canvas').press('Space');

  await expect.poll(() => Drew(page, 'You stop resting.')).toBe(true);
  const Interrupted = await Tick(page);

  expect(Interrupted).toBeGreaterThan(Began);
  expect(Interrupted).toBeLessThan(Alone);
});

test('a key leaves the death screen, for the main menu', async ({ page }) => {
  const Playlist = () => page.evaluate(() => globalThis.ivanMusic.playlist());

  await Boot(page, '?seed=999&text=/draw.log');

  /* Wizard mode, lose the head, decline to be saved from it, and say no to
     the inventory and the message history. */

  await Press(page, [...Start, 'Backquote', 'KeyY', 'Digit0', 'KeyH', 'KeyY', 'KeyN', 'KeyN']);
  await expect.poll(() => Drew(page, 'Unfortunately you died.')).toBe(true);
  expect(await Playlist()).not.toContain('mainmenu.mid');

  // Let the six-frame fade finish so this press arrives in the animated READ_KEY loop.
  await page.waitForTimeout(1000);
  const Before = (await Consumed(page)).length;
  await page.locator('#canvas').press('Space');
  await expect.poll(async () => (await Consumed(page)).slice(Before)).toEqual([32]);
  await expect.poll(Playlist).toContain('mainmenu.mid');
});

async function Drew(page: Page, text: string): Promise<boolean> {
  return page.evaluate(needle => new TextDecoder().decode(globalThis.Module.FS?.readFile('/draw.log')).includes(needle), text);
}

test('holding Escape stops wizard auto-play on the next step', async ({ page }) => {
  await Boot(page, '?seed=999&text=/draw.log');
  await Press(page, [...Start, 'Backquote', 'KeyY', 'Shift+Backquote']);
  await expect.poll(() => Drew(page, "I won't rest!")).toBe(true);

  // Consume the Escape event in mode one. In mode two only its held state can stop a period.
  const Before = (await Consumed(page)).length;
  await page.keyboard.down('Escape');
  try {
    await expect.poll(async () => (await Consumed(page)).slice(Before)).toEqual([27]);
    await Press(page, ['Shift+Backquote']);
    await expect.poll(() => Drew(page, "I can't wait anymore!")).toBe(true);
    expect(await Drew(page, 'I can rest now.')).toBe(false);
    await Press(page, ['Period']);
    await expect.poll(() => Drew(page, 'I can rest now.')).toBe(true);
  } finally {
    await page.keyboard.up('Escape');
  }
});
