import type { Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { Boot, Consumed, Drew, Press, Start } from './live.ts';
import { expect, test } from './page.ts';

const Game = '?seed=999&sfx=off&music=off&text=/draw.log';
const List = 'dialog[data-screen="plain-list"]';
const Result = 545;

async function Filter(page: Page, Text: string): Promise<void> {
  await page.keyboard.press('Control+f');
  const Search = page.getByRole('searchbox', { name: 'Filter entries' });
  await expect(Search).toBeFocused();
  await Search.fill(Text);
  await Search.press('Enter');
  await expect(Search).toBeHidden();
}

test('plain settings keep pages, filter, selection, focus and a replayable result', async ({ page, context }, Info) => {
  await Boot(page, Game);
  await Press(page, [...Start, 'Backslash']);
  const Dialog = page.locator(List);
  const Rows = Dialog.getByRole('listbox', { name: 'List entries' });
  const Canvas = page.locator('#canvas');
  await expect(Dialog).toHaveAccessibleName(/Which setting/);
  await expect(Rows).toBeFocused();
  await expect(Rows).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  await expect(Dialog.locator('h2')).toHaveCSS('font-family', 'Spectral, Georgia, serif');
  await expect(Dialog.locator('.list-footer')).toContainText('Page 1/3');
  await expect(Dialog.locator('.list-description')).toContainText(/Setting +Value/);
  await expect(Rows.getByRole('option', { selected: true })).toHaveCount(1);
  const Before = await Consumed(page);
  await Canvas.dispatchEvent('keydown', { key: 'q', code: 'KeyQ', bubbles: true });
  await page.locator('body').dispatchEvent('keydown', { key: 'q', code: 'KeyQ', bubbles: true });
  expect(await page.evaluate(() => globalThis.ivanInput.pending())).toBe(0);

  await page.keyboard.press('PageDown');
  await expect(Dialog.locator('.list-footer')).toContainText('Page 2/3');
  await page.keyboard.press('Home');
  await expect(Dialog.locator('.list-footer')).toContainText('Page 1/3');
  await Rows.evaluate(Node => { Node.scrollTop = Node.scrollHeight; });
  await Rows.hover({ position: { x: 5, y: 5 } });
  await page.mouse.wheel(0, 160);
  await expect(Dialog.locator('.list-footer')).toContainText('Page 2/3');
  await page.keyboard.press('End');
  await expect(Rows.getByRole('option').last()).toHaveAttribute('aria-selected', 'true');

  await page.keyboard.press('Control+f');
  const Search = Dialog.getByRole('searchbox');
  await Search.fill('no such setting');
  await Search.press('Enter');
  await expect(Search).toBeVisible();
  await Search.press('Escape');
  await expect(Rows).toBeFocused();
  await expect(Dialog.locator('.list-footer')).toContainText('Page 3/3');

  await Filter(page, 'SHOW GAME TURN');
  const Turn = Rows.getByRole('option', { name: /show game turn/i });
  await expect(Turn).toHaveText(/no\s*$/);
  await expect(Rows.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('F1');
  await expect(Dialog.getByText(/Add a game turn number/)).toBeVisible();
  expect(await Consumed(page)).toEqual(Before);

  await page.keyboard.press('KeyA');
  await expect(Turn).toHaveText(/yes\s*$/);
  await expect(Rows).toBeFocused();
  expect(await Consumed(page)).toEqual([...Before, Result]);
  await Turn.click();
  await expect(Turn).toHaveText(/no\s*$/);
  await page.keyboard.press('Control+Delete');
  await expect(Dialog.locator('.list-footer')).not.toContainText('[Filter');
  await page.keyboard.down('Escape');
  await expect(Dialog).toBeHidden();
  await expect(Canvas).toBeFocused();
  await page.keyboard.down('Escape');
  await page.keyboard.up('Escape');
  const After = [...Before, Result, Result, Result];
  await expect.poll(() => Consumed(page)).toEqual(After);

  const Recording = `${await page.evaluate(() => globalThis.ivanHarness.text())}# end keys=${After.length}\n`;
  await writeFile(Info.outputPath('plain-list.rec'), Recording);
  const Replay = await context.newPage();
  await Replay.addInitScript((Text) => {
    Object.defineProperty(globalThis, 'Module', {
      configurable: true,
      set(Runtime: IvanModule) {
        Object.defineProperty(globalThis, 'Module', { configurable: true, writable: true, value: Runtime });
        const Hooks = Runtime.preRun;
        Runtime.preRun = [...(typeof Hooks === 'function' ? [Hooks] : Hooks ?? []),
          () => Runtime.FS!.writeFile('/plain-list.rec', Text)];
      }
    });
  }, Recording);
  const Exhausted = Replay.waitForEvent('console', {
    predicate: Message => Message.text().startsWith(`harness: replay of /plain-list.rec exhausted after ${After.length} keys`)
  });
  await Replay.goto('/play/' + Game + '&replay=/plain-list.rec&record=off&headless');
  await Exhausted;
  await expect(Replay.locator('#fault')).toBeHidden();
  await expect(Replay.locator('dialog[open]')).toHaveCount(0);
});

test('returning from a software prompt presents the gameplay backdrop before reopening settings', async ({ page }) => {
  await Boot(page, Game);
  await Press(page, [...Start, 'Backslash']);
  const Dialog = page.locator(List);
  const Stats = page.locator('#player-stats');
  await expect(Dialog).toBeVisible();
  await expect(Stats).toBeVisible();
  await page.keyboard.press('KeyA');
  await expect(Dialog).toBeHidden();
  await expect.poll(() => Drew(page, 'Set new default name')).toBe(true);
  await expect(Stats).toBeHidden();
  await Press(page, ['Escape']);
  await expect(Dialog).toBeVisible();
  await expect(Stats).toBeVisible();
  await Dialog.getByRole('button', { name: 'Close' }).click();
  await expect(Dialog).toBeHidden();
});

test('the fullscreen setting reflects the page state after entering and exiting', async ({ page }) => {
  await Boot(page, Game + '&webgl=off');
  await Press(page, [...Start, 'Backslash']);
  await Filter(page, 'full screen mode');
  const Option = page.getByRole('option', { name: /full screen mode/i });
  await expect(Option).toHaveText(/no\s*$/);
  await Option.click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('frame');
  await expect(Option).toHaveText(/yes\s*$/);
  await Option.click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
  await expect(Option).toHaveText(/no\s*$/);
});

test('settings reveal the restored selection on an overflowing page', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 520 });
  await Boot(page, Game);
  await Press(page, [...Start, 'Backslash']);
  const Dialog = page.locator(List);
  const Setting = Dialog.getByRole('option', { name: /^M: Use health level descriptions/ });
  await expect(Setting).toHaveText(/no\s*$/);
  await expect(Setting).not.toBeInViewport();
  await page.keyboard.press('KeyM');
  await expect(Setting).toHaveText(/yes\s*$/);
  await expect(Setting).toHaveAttribute('aria-selected', 'true');
  await expect(Setting).toBeInViewport();
});

test('custom key setup clears the software assignment prompt when the list reopens', async ({ page }) => {
  await Boot(page, Game);
  await Press(page, [...Start, 'Backslash']);
  await Filter(page, 'custom command and movement');
  await page.keyboard.press('Enter');
  const Setup = page.getByRole('dialog', { name: 'Configure custom keys:' });
  await expect(Setup).toBeVisible();
  const Canvas = await page.locator('#canvas').boundingBox();
  expect(Canvas).not.toBeNull();
  const { x, y, width } = Canvas!;
  const Scale = width / 800;
  const Strip = () => page.screenshot({
    clip: { x: x + 16 * Scale, y: y + 7 * Scale, width: 540 * Scale, height: 14 * Scale }
  });
  const Before = await Strip();
  await page.keyboard.press('KeyA');
  await expect(Setup).toBeHidden();
  await expect.poll(() => Drew(page, 'Press a key to assign to the command')).toBe(true);
  await Press(page, ['Escape']);
  await expect(Setup).toBeVisible();
  expect((await Strip()).equals(Before)).toBe(true);
});

test('alternate keyboard layout shortcuts reach software inventory and Mac Option commands', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }));
  await Boot(page, Game);
  await Press(page, [...Start, 'Shift+Slash']);
  const Dialog = page.locator(List);
  await expect(Dialog).toHaveAccessibleName('Keyboard Layout');
  await Filter(page, 'inventory menu');
  await expect(Dialog.getByRole('option')).toHaveCount(1);
  await expect(Dialog.locator('.list-letter')).toHaveCount(0);
  const Before = await Consumed(page);
  await page.keyboard.press('KeyI');
  await expect(Dialog).toBeHidden();
  await expect.poll(() => Drew(page, 'Your inventory (total weight:')).toBe(true);
  await expect.poll(() => Consumed(page)).toEqual([...Before, Result]);
  await Press(page, ['Escape']);

  await Press(page, ['Shift+Slash']);
  await Filter(page, 'show weapon skills');
  await Dialog.getByRole('listbox').dispatchEvent('keydown', {
    key: '@', code: 'KeyL', altKey: true, bubbles: true
  });
  await expect(Dialog).toBeHidden();
  await expect.poll(() => Drew(page, 'You are not experienced in any weapon skill yet!')).toBe(true);
});

test('the fullscreen list owns navigation, pointer dismiss and Space at the end', async ({ page }) => {
  await Boot(page, Game);
  await Press(page, Start);
  await page.locator('#full').click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('frame');
  await Press(page, ['Shift+Slash']);

  const Dialog = page.locator(List);
  const Rows = Dialog.getByRole('listbox');
  const First = await Rows.getByRole('option', { selected: true }).getAttribute('id');
  await page.keyboard.press('ArrowDown');
  await expect(Rows.getByRole('option', { selected: true })).not.toHaveAttribute('id', First!);
  await Rows.click({ button: 'middle' });
  await expect(Dialog).toBeHidden();
  await expect(page.locator('#canvas')).toBeFocused();

  await Press(page, ['Shift+Slash']);
  await page.keyboard.press('End');
  await page.keyboard.press('Space');
  await expect(Dialog).toBeHidden();
  await expect(page.locator('#canvas')).toBeFocused();
  const Transcript = await page.evaluate(() => globalThis.ivanHarness.text());
  expect(Transcript).toMatch(/^K \d+ \d+ \d+ 545 1 -1 \d+ -\s+# FELIST_RESULT$/m);
  expect(Transcript).toMatch(/^K \d+ \d+ \d+ 545 2 -1 \d+ -\s+# FELIST_RESULT$/m);
});

test('main-menu settings and an unavailable page bridge stay on the software list', async ({ page }) => {
  await Boot(page, Game);
  await Press(page, ['Digit3']);
  await expect.poll(() => Drew(page, 'Which setting do you wish to configure?')).toBe(true);
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await Press(page, ['Escape']);

  await Boot(page, Game + '&page=off');
  await Press(page, [...Start, 'Backslash']);
  await expect.poll(() => Drew(page, 'Which setting do you wish to configure?')).toBe(true);
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  const Before = await Consumed(page);
  await Press(page, ['Escape']);
  await expect.poll(() => Consumed(page)).toEqual([...Before, 27]);
});
