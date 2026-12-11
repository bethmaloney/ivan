import type { Page } from '@playwright/test';
import { expect, test } from './page.ts';
import { Boot, Consumed, Drew, Press, Start } from './live.ts';

async function SpaceOnNextYield(page: Page, Screen: 'death' | 'rest'): Promise<void> {
  await page.evaluate(Screen => {
    const Input = globalThis.ivanInput;
    const Space = () => setTimeout(() => {
      const Send = () => {
        const Canvas = document.getElementById('canvas');

        for(const Type of ['keydown', 'keyup'])
          Canvas?.dispatchEvent(new KeyboardEvent(Type, { key: ' ', code: 'Space', bubbles: true }));
      };
      if(Screen === 'rest')
        requestAnimationFrame(Send);
      else
        Send();
    }, 0);

    if(Screen === 'rest') {
      // WaitForKeyEvent drains pointer events after checking the keyboard.
      const Discard = Input.discardPointer;
      Input.discardPointer = () => {
        Input.discardPointer = Discard;
        Discard();
        Space();
      };
    } else {
      // The first empty poll on the death screen is after its fade.
      const Next = Input.next;
      const Decoder = new TextDecoder();
      Input.next = () => {
        const Code = Next();

        if(!Code && /Unfortunately you died\.$/m.test(
          Decoder.decode(globalThis.Module.FS?.readFile('/draw.log')))) {
          Input.next = Next;
          Space();
        }

        return Code;
      };
    }
  }, Screen);
}

test('a browser timer delivers input during the animated death screen', async ({ page }) => {
  await Boot(page, '?seed=999&text=/draw.log');
  await Press(page, [...Start, 'Backquote', 'KeyY', 'Digit0', 'KeyH', 'KeyY']);

  // Decline the adventure review to reach the animated screen.
  await SpaceOnNextYield(page, 'death');
  await Press(page, ['KeyN']);

  await expect.poll(async () => (await Consumed(page)).slice(-2)).toEqual([110, 32]);
  await expect.poll(() => page.evaluate(() => globalThis.ivanMusic.playlist()))
    .toContain('mainmenu.mid');
});

test('a browser timer and animation frame deliver input before a multi-turn wait reaches its next prompt', async ({ page }) => {
  await Boot(page, '?seed=999&text=/draw.log');
  await Press(page, [...Start, 'KeyH', 'Digit9', 'Digit9', 'Digit9', 'Digit9']);

  await SpaceOnNextYield(page, 'rest');
  await Press(page, ['Enter']);

  await expect.poll(() => Drew(page, 'You stop resting.')).toBe(true);
  expect(await Drew(page, 'Continue resting?')).toBe(false);
});
