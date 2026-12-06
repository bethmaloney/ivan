import type { Page } from '@playwright/test';
import { Boot, Consumed, Drew, Press, Start, WaitForPoll } from './live.ts';
import { expect, test } from './page.ts';

const MouseKey = 544;
const Query = '?seed=999&text=/draw.log&trace=/game.jsonl';

async function Pixel(page: Page, X: number, Y: number): Promise<[number, number]> {
  const Box = await page.locator('#canvas').boundingBox();

  if(!Box)
    throw new Error('Canvas is not visible');

  return [Box.x + X * Box.width / 800, Box.y + Y * Box.height / 600];
}

async function Move(page: Page, X: number, Y: number): Promise<void> {
  const Before = (await Consumed(page)).length;
  await page.mouse.move(...await Pixel(page, X, Y));
  await expect.poll(async () => (await Consumed(page)).slice(Before)).toContain(MouseKey);
  await WaitForPoll(page);
}

async function Player(page: Page): Promise<[number, number] | undefined> {
  return page.evaluate(() => {
    const Text = new TextDecoder().decode(globalThis.Module.FS?.readFile('/game.jsonl'));
    return (JSON.parse(Text.trim().split('\n').at(-1) ?? '{}') as { pos?: [number, number] }).pos;
  });
}

async function LogIsPointerTransparent(page: Page): Promise<void> {
  const Log = page.getByRole('log');
  await expect(Log).toBeVisible();
  const [X, Y] = await Pixel(page, 13, 478);
  const Box = (await Log.boundingBox())!;
  expect(Math.abs(Box.x - X)).toBeLessThan(1);
  expect(Math.abs(Box.y - Y)).toBeLessThan(1);
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id,
    { x: Box.x + Box.width / 2, y: Box.y + Box.height / 2 })).toBe('canvas');
}

async function ChooseEquipment(page: Page): Promise<void> {
  const [x, y] = await Pixel(page, 707, 65);
  expect(await page.evaluate(Pos => document.elementFromPoint(Pos.x, Pos.y)?.id, { x, y })).toBe('canvas');
  await Move(page, 707, 65);
  await page.mouse.click(x, y);
  await expect(page.locator('#player-stats')).toBeHidden();
  await expect.poll(() => Drew(page, 'Choose right hand wielded:')).toBe(true);
  await Press(page, ['Escape']);
  await expect(page.locator('#player-stats')).toBeVisible();
}

async function CommandPage(page: Page): Promise<string | undefined> {
  return page.evaluate(() =>
    [...new TextDecoder().decode(globalThis.Module.FS?.readFile('/draw.log')).matchAll(/Page ([12])\/2/g)]
      .at(-1)?.[1]);
}

test('release selects the main-menu row under a burst of motion', async ({ page }) => {
  await Boot(page, Query);
  const [Left, Top] = await Pixel(page, 400, 155);
  const X = Math.round(Left);
  const Y = Math.round(Top);
  await page.mouse.move(X, Y);
  await expect.poll(() => Consumed(page)).toContain(MouseKey);
  await WaitForPoll(page);
  const Before = (await Consumed(page)).length;

  // A burst in one task cannot interleave with the WASM poll.
  await page.evaluate(({ x, y }) => {
    const Canvas = document.querySelector<HTMLCanvasElement>('#canvas')!;
    const Box = Canvas.getBoundingClientRect();

    for(let I = 0; I < 30; I++)
      Canvas.dispatchEvent(new PointerEvent('pointermove', {
        pointerType: 'mouse',
        clientX: I === 29 ? x : x + I,
        clientY: I === 29 ? y : Box.top + 305 * Box.height / 600
      }));
  }, { x: X, y: Y });
  await expect.poll(async () => (await Consumed(page)).slice(Before)).toEqual([MouseKey]);

  // Event and live state agree on the last point. Pressing does not activate.
  expect((await page.evaluate(() => globalThis.ivanInput.pointerState()))[1]).toBeCloseTo(155 / 600, 2);
  await page.mouse.down();
  await WaitForPoll(page);
  expect((await Consumed(page)).slice(Before)).toEqual([MouseKey]);
  await page.mouse.up();
  await expect.poll(() => Drew(page, 'What is your name?')).toBe(true);
  expect((await Consumed(page)).slice(Before)).toEqual([MouseKey, MouseKey]);
  await expect(page.locator('#canvas')).toBeFocused();
  await Press(page, ['KeyB']);
  expect((await Consumed(page)).at(-1)).toBe(98);
});

for(const DPR of [1, 2]) {
  test.describe(`device scale ${DPR}`, () => {
    test.use({ deviceScaleFactor: DPR, viewport: { width: 1100, height: 790 } });

    test('scaled and fullscreen clicks reach the correct map squares', async ({ page }) => {
      await Boot(page, Query);
      await Press(page, Start);
      await expect.poll(() => Player(page)).toEqual([7, 13]);
      const Canvas = page.locator('#canvas');
      const Windowed = await Canvas.boundingBox();
      expect(Windowed?.width).not.toBe(800);
      expect(await Canvas.evaluate((Node: HTMLCanvasElement) => Node.width)).toBe(800 * DPR);
      await LogIsPointerTransparent(page);

      await Move(page, 152, 296);
      await page.mouse.click(...await Pixel(page, 152, 296));
      await expect.poll(() => Player(page)).toEqual([8, 13]);
      await ChooseEquipment(page);

      await page.locator('#full').click();
      await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('frame');
      expect((await Canvas.boundingBox())?.width).not.toBe(Windowed?.width);
      await expect(Canvas).toBeFocused();
      await LogIsPointerTransparent(page);

      await Move(page, 136, 296);
      await page.mouse.click(...await Pixel(page, 136, 296));
      await expect.poll(() => Player(page)).toEqual([7, 13]);
      await ChooseEquipment(page);

      await page.keyboard.press('Alt+Enter');
      await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
      await Press(page, ['ArrowRight']);
      await expect.poll(() => Player(page)).toEqual([8, 13]);
      await page.setViewportSize({ width: 540, height: 640 });
      await LogIsPointerTransparent(page);
    });
  });
}

test('wheel pages the command list and middle-button release closes it', async ({ page }) => {
  await Boot(page, Query + '&page=off');
  await Press(page, [...Start, 'Shift+Slash']);
  await expect.poll(() => CommandPage(page)).toBe('1');
  await Move(page, 500, 450);
  const Before = (await Consumed(page)).length;

  await page.mouse.wheel(0, 40);
  await WaitForPoll(page);
  expect((await Consumed(page)).slice(Before)).toEqual([]);
  await page.mouse.wheel(0, 60);
  await expect.poll(() => CommandPage(page)).toBe('2');
  expect((await Consumed(page)).slice(Before)).toEqual([MouseKey]);

  await page.mouse.wheel(0, -100);
  await expect.poll(() => CommandPage(page)).toBe('1');
  await page.mouse.click(...await Pixel(page, 500, 450), { button: 'middle' });
  await WaitForPoll(page);
  expect((await Consumed(page)).slice(Before)).toEqual([MouseKey, MouseKey, MouseKey]);
  await Press(page, ['ArrowRight']);
  await expect.poll(() => Player(page)).toEqual([8, 13]);
});

test('records a map click, a wheel page and motion-selected command in consumption order', async ({ page }, Info) => {
  await Boot(page, Query + '&page=off');
  await Press(page, Start);
  await expect.poll(() => Player(page)).toEqual([7, 13]);

  await Move(page, 152, 296);
  await page.mouse.click(...await Pixel(page, 152, 296));
  await expect.poll(() => Player(page)).toEqual([8, 13]);

  await Press(page, ['Shift+Slash']);
  await expect.poll(() => CommandPage(page)).toBe('1');
  await WaitForPoll(page);
  await page.mouse.wheel(0, 100);
  await expect.poll(() => CommandPage(page)).toBe('2');
  await Move(page, 100, 288);
  await Press(page, ['Enter']);
  await expect.poll(() => Drew(page, 'You are not experienced in any weapon skill yet!')).toBe(true);

  const Text = await page.evaluate(() => globalThis.ivanHarness.text() ?? '');
  const Events = [...Text.matchAll(/^K (\d+) \d+ \d+ (\d+)([^#\n]*)/gm)];
  expect(Events.map((M) => Number(M[1]))).toEqual(Events.map((_, I) => I + 1));
  const Tail = Events.slice(Start.length)
    .map((M) => [Number(M[2]), ...M[3]!.trim().split(/\s+/).filter(Boolean).map(Number)]);
  expect(Tail.map(([Key, , , ...Action]) => [Key, ...Action])).toEqual([
    [MouseKey, 0, 0, 1], [MouseKey, 1, 0, 0], [63],
    [MouseKey, 0, -1, 0], [MouseKey, 0, 0, 1], [13]
  ]);
  for(const [I, X, Y] of [[0, 152, 296], [1, 152, 296], [3, 152, 296], [4, 100, 288]] as const) {
    expect(Math.abs(Tail[I]![1]! - X)).toBeLessThanOrEqual(1);
    expect(Math.abs(Tail[I]![2]! - Y)).toBeLessThanOrEqual(1);
  }
  await Info.attach('pointer.rec', { body: Text + `# end keys=${Events.length}\n`, contentType: 'text/plain' });
});

test('an overlay and a release outside the canvas do not deliver game input', async ({ page }) => {
  await Boot(page, Query);
  await Move(page, 400, 155);
  const Before = (await Consumed(page)).length;
  await page.mouse.down();
  await page.mouse.move(5, 5);
  await page.mouse.up();
  await WaitForPoll(page);
  expect((await Consumed(page)).slice(Before)).toEqual([]);
  expect(await page.evaluate(() => globalThis.ivanInput.pointerState())).toEqual([-1, -1, 0]);

  const Overlay = page.locator('#overlay-probe');
  await page.evaluate(() => {
    const Input = document.createElement('input');
    Input.id = 'overlay-probe';
    Input.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    document.getElementById('frame')!.append(Input);
  });

  await Overlay.click();
  await page.mouse.wheel(0, 100);
  await Overlay.pressSequentially('abc');
  await expect(Overlay).toHaveValue('abc');
  await expect(Overlay).toBeFocused();
  await WaitForPoll(page);
  expect((await Consumed(page)).slice(Before)).toEqual([]);
});

test.describe('touch compatibility', () => {
  test.use({ hasTouch: true, deviceScaleFactor: 2 });

  test('one primary tap delivers motion and one release', async ({ page }) => {
    await Boot(page, Query);
    await WaitForPoll(page);
    await page.touchscreen.tap(...await Pixel(page, 400, 155));

    await expect.poll(() => Drew(page, 'What is your name?')).toBe(true);
    await WaitForPoll(page);
    expect(await Consumed(page)).toEqual([MouseKey, MouseKey]);
  });
});
