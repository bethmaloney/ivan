import type { Locator, Page } from '@playwright/test';
import { Boot, Consumed, Drew, Press, Start, WaitForPoll } from './live.ts';
import { expect, test } from './page.ts';
import { RecordingFor, Replay } from './replay.ts';

const Game = '?seed=999&text=/draw.log&sfx=off&music=off';
const Story = (page: Page) => page.getByRole('dialog', { name: 'Story' });
const Text = (page: Page) => Story(page).getByRole('region', { name: 'Story text' });

const Pages = [[
  "You couldn't possibly have guessed this day would differ from any other. "
  + 'It began just as always. You woke up at dawn and drove off the giant spider '
  + 'resting on your face. On your way to work you had serious trouble avoiding '
  + 'the lions and pythons roaming wild around the village. After getting kicked '
  + 'by colony masters for being late you performed your twelve-hour routine of '
  + 'climbing trees, gathering bananas, climbing trees, gathering bananas, chasing '
  + 'monkeys that stole the first gathered bananas, carrying bananas to the village '
  + 'and trying to look happy when real food was distributed.',
  'Finally you were about to enjoy your free time by taking a quick dip in the '
  + 'nearby crocodile bay. However, at this point something unusual happened. '
  + 'You were summoned to the mansion of Richel Decos, the viceroy of the '
  + 'colony, and were led directly to him.'
], [
  '"I have a task for you, citizen", said the viceroy picking his golden '
  + 'teeth, "The market price of bananas has taken a deep dive and yet the '
  + 'central government is about to raise taxes. I have sent appeals to high '
  + 'priest Petrus but received no response. I fear my enemies in Attnam are '
  + 'plotting against me and intercepting my messages before they reach him!"',
  "\"That is why you must travel to Attnam with a letter I'll give you and "
  + 'deliver it to Petrus directly. Alas, you somehow have to cross the sea '
  + "between. Because it's winter, all Attnamese ships are trapped by ice and "
  + 'I have none. Therefore you must venture through the small underwater tunnel '
  + 'connecting our islands. It is infested with monsters, but since you have '
  + 'stayed alive here so long, the trip will surely cause you no trouble."',
  "You have never been so happy! According to the mansion's traveling "
  + 'brochures, Attnam is a peaceful but bustling world city on a beautiful '
  + 'snowy fell surrounded by frozen lakes glittering in the arctic sun just '
  + 'like the diamonds of the imperial treasury. Not that you would believe a '
  + 'word. The point is that tomorrow you can finally forget your home and '
  + 'face the untold adventures ahead.'
]];

async function CheckPage(page: Page, Index: number): Promise<void> {
  await expect(Text(page)).toBeFocused();
  const Paragraphs = Text(page).locator('p');
  await expect(Paragraphs).toHaveText(Pages[Index]!);
  expect(await Paragraphs.allTextContents()).toEqual(Pages[Index]);
}

async function Begin(page: Page): Promise<void> {
  await Boot(page, Game);
  await Press(page, Start.slice(0, 2));
  await CheckPage(page, 0);
}

async function Fitted(page: Page): Promise<void> {
  expect(await Story(page).boundingBox()).toEqual(await page.locator('#canvas').boundingBox());
}

async function Lines(Paragraph: Locator): Promise<number> {
  return Paragraph.evaluate(Node => {
    const Range = document.createRange();
    Range.selectNodeContents(Node);
    return Range.getClientRects().length;
  });
}

test('the two story pages use game typography and take exactly one dismissal each', async ({ page, context }) => {
  await Begin(page);
  await Fitted(page);
  await expect(Story(page)).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  await expect(Text(page)).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(Text(page)).toHaveCSS('font-family', 'Spectral, Georgia, serif');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const Session = await context.newCDPSession(page);
  await Session.send('DOM.enable');
  await Session.send('CSS.enable');
  const { root } = await Session.send('DOM.getDocument');
  const { nodeId } = await Session.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.story-text p' });
  const { fonts } = await Session.send('CSS.getPlatformFontsForNode', { nodeId });
  expect(fonts).toEqual([expect.objectContaining({ postScriptName: 'Spectral-SemiBold', isCustomFont: true })]);
  const Paragraphs = Text(page).locator('p');
  expect(await Lines(Paragraphs.first())).toBeGreaterThan(1);
  const First = (await Paragraphs.first().boundingBox())!;
  const Second = (await Paragraphs.last().boundingBox())!;
  expect(Second.y - First.y - First.height).toBeGreaterThan(10);

  const Before = await Consumed(page);
  await page.keyboard.down('Enter');
  await CheckPage(page, 1);
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await CheckPage(page, 1);
  expect(await Consumed(page)).toEqual([...Before, 13]);

  const Fade = await page.evaluateHandle(() => {
    const Frame = globalThis.ivanFrame;
    const Present = Frame.present;
    const First = { clean: false };
    Frame.present = (Pixels, Width, Height, Linear) => {
      Frame.present = Present;
      First.clean = !Pixels.subarray(0, Width * 90).some(Boolean);
      return Present(Pixels, Width, Height, Linear);
    };
    return First;
  });
  await page.keyboard.down('Escape');
  await expect(Story(page)).toHaveCount(0);
  await expect(page.locator('#canvas')).toBeFocused();
  await WaitForPoll(page);
  expect(await Fade.evaluate(First => First.clean), 'no name prompt in the first generation frame').toBe(true);
  await page.keyboard.down('Escape');
  await page.keyboard.up('Escape');
  await Press(page, Start.slice(4));
  expect(await Consumed(page)).toEqual([...Before, 13, 13, 331, 328, 62]);
  expect(await Drew(page, "You couldn't possibly have guessed")).toBe(false);
  expect(await Drew(page, 'I have a task for you, citizen')).toBe(false);
});

test('narrow story pages reflow, scroll without advancing, and continue with a pointer', async ({ page }) => {
  await Begin(page);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const WideLines = await Lines(Text(page).locator('p').first());
  await page.setViewportSize({ width: 320, height: 600 });
  await expect.poll(() => Story(page).boundingBox()).toEqual(await page.locator('#canvas').boundingBox());
  expect(await Lines(Text(page).locator('p').first())).toBeGreaterThan(WideLines);
  const Scroll = () => Text(page).evaluate(Node => ({
    top: Node.scrollTop,
    bottom: Node.scrollHeight - Node.clientHeight,
    overflowX: Node.scrollWidth - Node.clientWidth
  }));
  const { bottom, overflowX } = await Scroll();
  expect(bottom).toBeGreaterThan(0);
  expect(overflowX).toBe(0);
  const Before = await Consumed(page);
  await Text(page).hover();
  await page.mouse.wheel(0, 100);
  await expect.poll(async () => (await Scroll()).top).toBeGreaterThan(0);
  await page.keyboard.press('End');
  await expect.poll(async () => (await Scroll()).top).toBe(bottom);
  await page.keyboard.press('Home');
  await expect.poll(async () => (await Scroll()).top).toBe(0);
  expect(await Consumed(page)).toEqual(Before);

  const Continue = Story(page).getByRole('button', { name: 'Continue' });
  await page.keyboard.press('Tab');
  await expect(Continue).toBeFocused();
  await Continue.click();
  await CheckPage(page, 1);
  expect((await Scroll()).top).toBe(0);
  expect(await Consumed(page)).toEqual([...Before, 13]);
  await Continue.click();
  await expect(Story(page)).toHaveCount(0);
  await expect(page.locator('#canvas')).toBeFocused();
  await WaitForPoll(page);
  expect(await Consumed(page)).toEqual([...Before, 13, 13]);
});

test('disabling the page bridge leaves both raster story pages playable', async ({ page }) => {
  await Boot(page, Game + '&page=off');
  await Press(page, Start.slice(0, 2));
  await expect.poll(() => Drew(page, "You couldn't possibly have guessed")).toBe(true);
  await expect(Story(page)).toHaveCount(0);
  await Press(page, ['KeyX']);
  await expect.poll(() => Drew(page, 'I have a task for you, citizen')).toBe(true);
  await expect(Story(page)).toHaveCount(0);
  await Press(page, ['Space', ...Start.slice(4)]);
  expect(await Consumed(page)).toEqual([13, 13, 120, 32, 331, 328, 62]);
});

test('browser replay uses the original raster pages even with the page bridge installed', async ({ page }) => {
  const Finished = page.waitForEvent('console', {
    predicate: Message => Message.text().startsWith('harness: replay of /compare.rec exhausted')
  });
  await Replay(page, 'text=/draw.log', await RecordingFor('noncombat'));
  await Finished;
  expect(await page.evaluate(() => !!globalThis.ivanModal)).toBe(true);
  expect(await Drew(page, 'face the untold adventures ahead.')).toBe(true);
  expect(await Drew(page, "You couldn't possibly have guessed")).toBe(true);
  await expect(Story(page)).toHaveCount(0);
});
