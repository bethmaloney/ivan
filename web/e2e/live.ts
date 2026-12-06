import type { Page } from '@playwright/test';
import { expect } from './page.ts';

export const Start = ['Enter', 'Enter', 'Enter', 'Enter', 'ArrowLeft', 'ArrowUp', 'Shift+Period'];

export function Recorded(Text: string): number[] {
  return [...Text.matchAll(/^K \d+ \d+ \d+ (\d+)/gm)].map((Line) => Number(Line[1]));
}

export async function Consumed(page: Page): Promise<number[]> {
  return Recorded(await page.evaluate(() => globalThis.ivanHarness.text() ?? ''));
}

export async function Boot(page: Page, Query = ''): Promise<void> {
  await page.goto('/play/' + Query);
  await expect(page.locator('#veil')).toBeHidden();
}

// GET_KEY(true) discards keys typed during the preceding fade.
export async function WaitForPoll(page: Page, OrStory = false): Promise<void> {
  const Asked = await page.evaluate(() => globalThis.ivanInput.asked());

  await expect.poll(() => page.evaluate(({ Asked, OrStory }) => globalThis.ivanInput.asked() > Asked
    || (OrStory && !!document.querySelector('dialog[open][data-screen="story-page"]')),
  { Asked, OrStory })).toBe(true);
}

export async function Press(page: Page, Keys: string[]): Promise<void> {
  for(const Each of Keys) {
    const Before = (await Consumed(page)).length;
    await WaitForPoll(page, true);
    if(await page.locator('dialog[open][data-screen="story-page"]').count())
      await page.keyboard.press(Each);
    else
      await page.locator('#canvas').press(Each);
    await expect.poll(async () => (await Consumed(page)).length, { message: Each })
      .toBeGreaterThan(Before);
  }
}

export async function Drew(page: Page, Text: string): Promise<boolean> {
  return page.evaluate(Needle =>
    new TextDecoder().decode(globalThis.Module.FS?.readFile('/draw.log')).includes(Needle), Text);
}

export async function RefuseMap(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const Get = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value(this: HTMLCanvasElement, Type: string, Options?: unknown) {
        return this.id === 'map-canvas' && Type === 'webgl2' ? null : Reflect.apply(Get, this, [Type, Options]);
      }
    });
  });
}
