import type { Locator, Page } from '@playwright/test';
import { Boot, Drew, Press, Start } from './live.ts';
import { expect, test } from './page.ts';

const Query = '?seed=999&text=/draw.log&message-trace=/messages.jsonl';

async function Anchor(Log: Locator): Promise<number> {
  return Number(await Log.getAttribute('data-anchor'));
}

async function MessageOps(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const Bytes = globalThis.Module.FS?.readFile('/messages.jsonl');
    return new TextDecoder().decode(Bytes).trim().split('\n').filter(Boolean)
      .map((Line) => (JSON.parse(Line) as { op: string }).op);
  });
}

test('the passive log wraps, folds repeats, fades old rows, and scrolls eight rows', async ({ page }) => {
  await Boot(page, Query);
  const Log = page.getByRole('log', { includeHidden: true });
  const Rows = Log.locator('.message-row');
  const Last = Rows.last();
  await expect(Log).toBeHidden();
  await Press(page, Start.slice(0, 4));
  await expect(Rows).toHaveText([
    "12:00 You commence your journey to Attnam. Use direction keys to move, '>' to",
    "enter an area and '?' to view other commands."
  ]);
  await expect(Rows.first()).toHaveCSS('font-family', 'Spectral, Georgia, serif');
  await expect(Last.locator('.message-clock')).toHaveCSS('font-family', '"IBM Plex Mono", monospace');
  await expect.poll(() => page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].filter((Face) => Face.status === 'loaded').map((Face) => Face.family);
  })).toEqual(expect.arrayContaining(['Spectral', 'IBM Plex Mono']));

  await Press(page, Start.slice(4));
  await expect(Last).toHaveText('12:03 There is a granite stairway upwards here.');
  await expect.poll(() => MessageOps(page)).toContain('hide'); // world-to-dungeon generation screen
  await Press(page, ['ArrowRight', 'Shift+Period', 'Shift+Period']);
  await expect(Last).toHaveText("12:03 (2x) You can't go down.");
  await expect(Rows.filter({ hasText: "You can't go down." })).toHaveCount(1);

  const Repeated = Rows.filter({ hasText: "(2x) You can't go down." });
  const Fresh = await Repeated.evaluate((Node) => getComputedStyle(Node).color);
  await Press(page, ['ArrowLeft']);
  await expect(Last).toContainText('There is a granite stairway upwards here.');
  await expect(Repeated).not.toHaveCSS('color', Fresh);

  await Press(page, ['ArrowRight', 'Shift+Comma', 'Shift+Comma', 'ArrowLeft', 'ArrowRight',
    'Shift+Period', 'Shift+Digit6']);
  await expect(Rows).toHaveCount(8);
  await expect(Last).toContainText('World seed not currently available.');
  const Bounds = (await Log.boundingBox())!;
  const Oldest = (await Rows.first().boundingBox())!;
  const Newest = (await Last.boundingBox())!;
  expect(Oldest.y).toBeGreaterThanOrEqual(Bounds.y);
  expect(Newest.y + Newest.height).toBeLessThanOrEqual(Bounds.y + Bounds.height);

  const Latest = await Anchor(Log);
  await Press(page, ['Minus']);
  await expect(Log).toHaveAttribute('data-anchor', String(Latest - 1));
  await expect(Last).toContainText("You can't go down.");
  await expect(Rows).toHaveCount(8);
  await Press(page, ['Shift+Equal']);
  await expect(Log).toHaveAttribute('data-anchor', String(Latest));
  await expect(Last).toContainText('World seed not currently available.');
});

test('software inventory covers the DOM log; the DOM confirmation leaves it in place', async ({ page }) => {
  await Boot(page, Query);
  await Press(page, Start);
  const Log = page.getByRole('log', { includeHidden: true });
  const Last = Log.locator('.message-row').last();
  await expect(Last).toContainText('There is a granite stairway upwards here.');

  await Press(page, ['KeyI']);
  await expect.poll(() => Drew(page, 'Your inventory (total weight:')).toBe(true);
  await expect(Log).toBeHidden();
  await expect(Log.locator('.message-row')).toHaveCount(0);
  await Press(page, ['Escape']);
  await expect(Last).toContainText('There is a granite stairway upwards here.');

  await Press(page, ['Shift+KeyQ']);
  const Dialog = page.getByRole('dialog', { name: /Really quit\?/ });
  await expect(Dialog).toBeVisible();
  await expect(Last).toContainText('There is a granite stairway upwards here.');
  await Dialog.getByRole('button', { name: 'No' }).click();
  await expect(Dialog).toBeHidden();
  await expect(Last).toContainText('There is a granite stairway upwards here.');
});
