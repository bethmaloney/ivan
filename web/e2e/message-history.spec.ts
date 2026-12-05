import { Boot, Consumed, Drew, Press, Start } from './live.ts';
import { expect, test } from './page.ts';

test('history takes exclusive input, scrolls natively, and returns focus without replaying keys', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await Boot(page, '?seed=999&message-trace=/messages.jsonl');
  const Canvas = page.locator('#canvas');
  const History = page.getByRole('dialog', { name: 'Message history' });
  const Entries = History.getByRole('region', { name: 'History entries' });
  const Lines = Entries.locator('[data-entry-id]');
  const Log = page.getByRole('log', { includeHidden: true });
  const Scroll = () => Entries.evaluate(Node => Node.scrollTop);

  await Press(page, [...Start, 'Shift+KeyM']);
  await expect(Entries).toBeFocused();
  const Frame = (await Canvas.boundingBox())!;
  const Box = (await History.boundingBox())!;
  expect(Box.x).toBeGreaterThan(Frame.x);
  expect(Box.y).toBeGreaterThan(Frame.y);
  expect(Box.x + Box.width).toBeLessThan(Frame.x + Frame.width);
  const Short = Box.height;
  await page.keyboard.press('Escape');
  await expect(Canvas).toBeFocused();

  await Press(page, ['ArrowRight', ...Array.from({ length: 14 }, () => ['Shift+Period', 'Shift+Comma']).flat()]);
  const Before = await Consumed(page);
  await Press(page, ['Shift+KeyM']);
  await expect(History).toBeVisible();
  expect((await History.boundingBox())!.height).toBeGreaterThan(Short);
  await expect(Entries).toBeFocused();
  await expect(Log).toBeHidden();
  await expect(Entries).toHaveCSS('font-family', 'Spectral, Georgia, serif');
  await expect(Entries).toHaveCSS('user-select', 'text');
  await expect(Entries.locator('.message-clock').first()).toHaveCSS('font-family', '"IBM Plex Mono", monospace');
  await expect(Lines.first()).toContainText('You commence your journey to Attnam');
  await expect(Lines.last()).toContainText("You can't go up.");
  const Ids = await Lines.evaluateAll(Nodes => Nodes.map(Node => Node.getAttribute('data-entry-id')));
  expect(Ids).toEqual(Ids.map((_, I) => String(I)));
  const Snapshots = await page.evaluate(() => {
    const Events = new TextDecoder().decode(globalThis.Module.FS?.readFile('/messages.jsonl')).trim();
    return Events.split('\n').map(Line => JSON.parse(Line))
      .filter(Event => Event.surface === 'message-history');
  });
  expect(Snapshots).toMatchObject([
    { op: 'open' }, { op: 'close' },
    { op: 'open', snapshot: { rows: Ids.map(id => ({ id: Number(id) })) } }
  ]);

  const Bottom = await Entries.evaluate(Node => Node.scrollHeight - Node.clientHeight);
  expect(Bottom).toBeGreaterThan(0);
  await expect.poll(Scroll).toBeCloseTo(Bottom, 0);
  await Entries.hover();
  await page.mouse.wheel(0, -130);
  await expect.poll(Scroll).toBeLessThan(Bottom);
  await page.keyboard.press('Home');
  await expect.poll(Scroll).toBeCloseTo(Bottom, 0);
  await page.keyboard.press('PageDown');
  await expect.poll(Scroll).toBeLessThan(Bottom);
  await page.keyboard.press('ArrowUp');
  await expect.poll(Scroll).toBeCloseTo(Bottom, 0);
  await page.keyboard.press('End');
  await expect.poll(Scroll).toBe(0);
  await page.keyboard.press('F1');
  await expect(History.getByText('Down / Page Down:', { exact: false })).toBeVisible();
  await page.keyboard.press('Control+f');
  const Filter = History.getByRole('searchbox');
  await expect(Filter).toBeFocused();
  await Filter.fill("can't go down");
  await page.keyboard.press('Enter');
  expect(await Lines.count()).toBeLessThan(Ids.length);
  await page.keyboard.press('Control+Delete');
  await expect(Lines).toHaveCount(Ids.length);

  await page.keyboard.press('Shift+KeyQ');
  await page.keyboard.press('ArrowLeft');
  await page.locator('body').dispatchEvent('keydown', { key: 'q', code: 'KeyQ', bubbles: true });
  await Canvas.dispatchEvent('keydown', { key: 'q', code: 'KeyQ', bubbles: true });
  await Entries.click();
  await expect(History).toBeVisible();
  await expect.poll(() => Consumed(page)).toEqual([...Before, 77]);
  expect(await page.evaluate(() => globalThis.ivanInput.pending())).toBe(0);

  await page.keyboard.down('Escape');
  await expect(History).toBeHidden();
  await expect(Canvas).toBeFocused();
  await page.keyboard.down('Escape'); // repeats after wasm has reclaimed focus
  await page.keyboard.up('Escape');
  await expect(Log).toBeVisible();
  await Press(page, ['ArrowLeft']);
  await expect.poll(() => Consumed(page)).toEqual([...Before, 77, 27, 331]);

  await Press(page, ['Shift+KeyM']);
  await History.getByRole('button', { name: 'Close' }).click();
  await expect(History).toBeHidden();
  await expect(Canvas).toBeFocused();
  await expect.poll(() => Consumed(page)).toEqual([...Before, 77, 27, 331, 77, 27]);

  await Press(page, ['Shift+KeyM']);
  await page.keyboard.press('End');
  await page.keyboard.press('Space');
  await expect(History).toBeHidden();
  await expect(Canvas).toBeFocused();
  await expect.poll(() => Consumed(page)).toEqual([...Before, 77, 27, 331, 77, 27, 77, 27]);
});

test('page-off message history still uses the legacy list', async ({ page }) => {
  await Boot(page, '?seed=999&page=off&text=/draw.log');
  await Press(page, [...Start, 'Shift+KeyM']);
  await expect.poll(() => Drew(page, 'Message history')).toBe(true);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const Before = await Consumed(page);
  await Press(page, ['Escape']);
  await expect.poll(() => Consumed(page)).toEqual([...Before, 27]);
});
