import type { Locator, Page } from '@playwright/test';
import { Entries, ScoreFile } from './fixtures/high-scores.ts';
import { Boot, Consumed, Drew, Press, Start } from './live.ts';
import { expect, test } from './page.ts';

const Game = '?seed=999&text=/draw.log&sfx=off&music=off';
const Path = '/ivan/ivan-highscore.scores';
const Hall = (page: Page) => page.getByRole('dialog', { name: "Adventurers' Hall of Fame" });
const Rows = (Dialog: Locator) => Dialog.locator('.list-row');
const Notice = (page: Page) => page.getByRole('dialog', { name: 'Highscores' });
const Dim = 'rgb(148, 150, 148)';
const White = 'rgb(255, 255, 255)';

async function Seed(page: Page, Version?: number): Promise<void> {
  await page.evaluate(async ({ Path, Bytes }) => {
    globalThis.Module.FS!.writeFile(Path, Uint8Array.from(Bytes));
    await globalThis.ivanSaves.flush();
  }, { Path, Bytes: [...ScoreFile(Version)] });
}

async function FormattedRows(Dialog: Locator, Expected: string[]): Promise<void> {
  await expect(Rows(Dialog)).toHaveCount(Expected.length);
  expect(await Rows(Dialog).allTextContents()).toEqual(Expected);
}

async function Returned(page: Page): Promise<void> {
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page.locator('#canvas')).toBeFocused();
}

test('main-menu highscores preserve rank, ties, highlight and read-only navigation', async ({ page }) => {
  await Boot(page, Game);
  await Seed(page);
  await Press(page, ['Digit4']);
  const Dialog = Hall(page);
  const List = Dialog.getByRole('region', { name: 'List entries' });
  await expect(List).toBeFocused();
  await FormattedRows(Dialog, Entries.slice(0, 20));
  await expect(Rows(Dialog).nth(0)).toHaveCSS('color', Dim);
  await expect(Rows(Dialog).nth(1)).toHaveCSS('color', White);
  await expect(Rows(Dialog).nth(2)).toHaveCSS('color', Dim);
  await expect(Dialog.getByRole('option')).toHaveCount(0);
  const Before = await Consumed(page);

  await page.keyboard.press('End');
  await FormattedRows(Dialog, Entries.slice(20));
  await page.keyboard.press('Home');
  await FormattedRows(Dialog, Entries.slice(0, 20));
  await Dialog.getByRole('button', { name: 'Next page' }).click();
  await FormattedRows(Dialog, Entries.slice(20));
  await page.keyboard.press('PageUp');
  await FormattedRows(Dialog, Entries.slice(0, 20));

  await page.keyboard.press('F1');
  await expect(Dialog.getByText(/The brave, foolish souls/)).toBeVisible();
  await page.keyboard.press('Control+f');
  await Dialog.getByRole('searchbox').fill('8700');
  await page.keyboard.press('Enter');
  await FormattedRows(Dialog, Entries.slice(1, 3));
  await page.keyboard.press('Escape');
  await Returned(page);
  await expect.poll(() => Consumed(page)).toEqual([...Before, 545]);

  await Press(page, ['Digit4']);
  await FormattedRows(Dialog, Entries.slice(1, 3));
  await page.keyboard.press('Control+Delete');
  await FormattedRows(Dialog, Entries.slice(0, 20));
  await page.keyboard.press('End');
  await page.keyboard.press('Space');
  await Returned(page);
  const Saved = await page.evaluate(Path => [...globalThis.Module.FS!.readFile(Path)], Path);
  expect(Saved).toEqual([...ScoreFile()]);
});

test('the empty and incompatible score notices return to the main menu', async ({ page }) => {
  await Boot(page, Game);
  await Press(page, ['Digit4']);
  const Dialog = Notice(page);
  await expect(Dialog.getByText('There are no entries yet. Play a game to correct this.')).toBeFocused();
  const Before = await Consumed(page);
  await page.keyboard.press('KeyX');
  await Returned(page);
  await expect.poll(() => Consumed(page)).toEqual([...Before, 27]);

  await Seed(page, 128);
  await Press(page, ['Digit4']);
  await expect(Dialog.getByText('The highscore file is for another version of IVAN.')).toBeVisible();
  await page.keyboard.press('Escape');
  await Returned(page);
  await Press(page, ['Digit4']);
  await Dialog.getByRole('button', { name: 'Close' }).click();
  await Returned(page);
});

test('a ranked run shows the same hall after abandoning and on reload', async ({ page }) => {
  await Boot(page, Game);
  await Seed(page);
  await Press(page, [...Start, 'Shift+KeyQ', 'KeyY', 'KeyN']);
  const Dialog = Hall(page);
  await expect(Dialog).toBeVisible();
  await FormattedRows(Dialog, Entries.slice(0, 20));
  await expect(Rows(Dialog).nth(1)).toHaveCSS('color', Dim);
  await page.keyboard.press('End');
  const NewScore = Rows(Dialog).filter({ hasText: 'cowardly quit the game' });
  await expect(NewScore).toHaveText(/^25\s+0\s+.+, cowardly quit the game/);
  await expect(NewScore).toHaveCSS('color', White);
  const Added = await NewScore.textContent();
  await page.keyboard.press('Escape');
  await Returned(page);

  await Press(page, ['Digit4']);
  await page.keyboard.press('End');
  expect(await NewScore.textContent()).toBe(Added);
  await page.keyboard.press('Escape');
  await Returned(page);
  await page.evaluate(() => globalThis.ivanSaves.flush());
  await Boot(page, Game);
  await Press(page, ['Digit4']);
  await page.keyboard.press('End');
  expect(await NewScore.textContent()).toBe(Added);
  await expect(NewScore).toHaveCSS('color', White);
});

test('with the page bridge off, the populated hall and empty notice still draw in software', async ({ page }) => {
  await Boot(page, Game + '&page=off');
  await Press(page, ['Digit4']);
  await expect.poll(() => Drew(page, 'There are no entries yet. Play a game to correct this.')).toBe(true);
  await Press(page, ['Escape']);
  await Seed(page);
  await Press(page, ['Digit4']);
  await expect.poll(() => Drew(page, "Adventurers' Hall of Fame")).toBe(true);
  await expect.poll(() => Drew(page, Entries[0]!)).toBe(true);
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await Press(page, ['Escape']);
});
