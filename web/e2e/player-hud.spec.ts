import type { Page } from '@playwright/test';
import { Boot, Drew, Press, Start } from './live.ts';
import { expect, test } from './page.ts';

const Query = '?seed=999&text=/draw.log';

async function CheckLayout(page: Page, FirstRow: number): Promise<void> {
  const Box = (await page.locator('#canvas').boundingBox())!;
  const Stats = page.locator('#player-stats');
  const Rows = Stats.locator(':scope > div');
  const First = (await Rows.first().boundingBox())!;
  expect(Math.abs(First.x - (Box.x + Box.width * 704 / 800))).toBeLessThan(1);
  expect(Math.abs(First.y - (Box.y + Box.height * FirstRow / 600))).toBeLessThan(1);
  const Name = (await page.locator('#player-name').boundingBox())!;
  expect(Math.abs(Name.x - (Box.x + Box.width * 16 / 800))).toBeLessThan(1);
  expect(Math.abs(Name.y - (Box.y + Box.height * 461 / 600))).toBeLessThan(1);
  expect(await page.evaluate(Boxes => Boxes.map(({ x, y, width, height }) =>
    document.elementFromPoint(x + width / 2, y + height / 2)?.id), [First, Name])).toEqual(['canvas', 'canvas']);
  await expect.poll(() => Rows.evaluateAll(Lines => Lines.every(Line => {
    const { right, top, bottom } = Line.getBoundingClientRect();
    const Text = Line.firstElementChild!.getBoundingClientRect();
    return Text.right <= right + 1 && Text.top >= top - 1 && Text.bottom <= bottom + 1;
  }))).toBe(true);
}

test('stats and name follow the canvas and leave covering screens alone', async ({ page }) => {
  await Boot(page, Query);
  const Stats = page.locator('#player-stats');
  const Name = page.locator('#player-name');
  await expect(Stats).toBeHidden();
  await expect(Name).toBeHidden();
  await Press(page, Start);
  await expect(Name).toContainText('the neutral human');
  await expect(Name.locator('span')).toHaveCSS('font-family', 'Spectral, Georgia, serif');
  const First = Stats.locator(':scope > div').first();
  await expect(First).toHaveText(/^AStr\s+\d+$/);
  await expect(First).toHaveCSS('font-family', '"IBM Plex Mono", monospace');
  await expect(First).toHaveCSS('font-variant-numeric', 'tabular-nums');
  await expect(Stats).toContainText('HP: 37/37');
  await expect(Stats).toContainText('UT lvl 1');
  await expect(Stats).toContainText('Turn 2');
  await CheckLayout(page, 150);

  await page.setViewportSize({ width: 390, height: 650 });
  await CheckLayout(page, 150);
  await expect(First).toHaveCSS('font-size', '8px');
  await page.locator('#full').click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('frame');
  await CheckLayout(page, 150);
  await page.keyboard.press('Alt+Enter');
  await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();

  // The history dialog is in the top layer, so it does not cover the HUD the way raster screens do.
  const History = page.getByRole('dialog', { name: 'Message history' });
  await Press(page, ['Shift+KeyM']);
  await expect(History).toBeVisible();
  await expect(Stats).toContainText('Turn 2');
  await expect(Name).toContainText('the neutral human');
  await page.keyboard.press('Escape');
  await expect(History).toBeHidden();
  await expect(Stats).toContainText('Turn 2');
  await expect(Name).toContainText('the neutral human');

  await Press(page, ['KeyI']);
  await expect.poll(() => Drew(page, 'Your inventory (total weight:')).toBe(true);
  await expect(Name).toBeHidden();
  await expect(Stats).toBeHidden();
  await expect(Stats.locator('div')).toHaveCount(0);
  await Press(page, ['Escape']);
  await expect(Stats).toContainText('Turn 2');
  await expect(Name).toContainText('the neutral human');

  await Press(page, ['Shift+KeyQ']);
  const Confirmation = page.getByRole('dialog', { name: /Really quit\?/ });
  await expect(Confirmation).toBeVisible();
  await expect(Stats).toContainText('Turn 2');
  await expect(Name).toContainText('the neutral human');
  await Confirmation.getByRole('button', { name: 'No' }).click();
  await expect(Confirmation).toBeHidden();
  await expect(Stats).toContainText('Turn 2');
  await expect(Name).toContainText('the neutral human');
});

test('stat changes keep their tones and a nonhuman uses its own first row', async ({ page }) => {
  await Boot(page, Query);
  await Press(page, Start);
  const Stats = page.locator('#player-stats');
  const First = Stats.locator('div > span').first();
  await Press(page, ['Backquote', 'KeyY', 'Digit1']);
  await expect(First).toHaveCSS('color', 'rgb(255, 255, 0)');
  await Press(page, ['Digit2']);
  await expect(First).toHaveCSS('color', 'rgb(255, 0, 0)');
  await Press(page, ['BracketLeft']);
  await expect(Stats).toBeHidden();
  await Press(page, ['KeyD', 'KeyO', 'KeyG', 'Enter', 'Digit5', 'Digit0', 'Enter']);
  await expect(page.locator('#player-name')).toContainText('the neutral puppy');
  await expect(First).toHaveText(/^Str\s+5$/);
  await expect(Stats).toContainText('HP: 6/6');
  await expect(Stats).toContainText('Polymorphed');
  await CheckLayout(page, 30);
});

test('the browser can fall back to the software HUD', async ({ page }) => {
  await Boot(page, Query + '&hud=off');
  await Press(page, Start);
  await expect(page.locator('#player-stats')).toBeHidden();
  await expect(page.locator('#player-name')).toBeHidden();
  await expect.poll(() => Drew(page, 'the neutral human')).toBe(true);
  await expect.poll(() => Drew(page, 'HP: 37/37')).toBe(true);
  await expect.poll(() => Drew(page, 'UT lvl 1')).toBe(true);
});

test('a rest prompt keeps the software stats while the DOM HUD is covered', async ({ page }) => {
  await Boot(page, Query);
  await Press(page, Start);
  const Stats = page.locator('#player-stats');
  await expect(Stats).toContainText('HP: 37/37');
  expect(await Drew(page, 'HP: 37/37')).toBe(false);

  await Press(page, ['KeyH']);
  await expect.poll(() => Drew(page, 'How many minutes to wait?')).toBe(true);
  await expect(Stats).toBeHidden();
  await expect(page.locator('#player-name')).toBeHidden();
  expect(await Drew(page, 'HP: 37/37')).toBe(true);

  await Press(page, ['Escape']);
  await expect(Stats).toContainText('HP: 37/37');
  await expect(page.locator('#player-name')).toContainText('the neutral human');
});
