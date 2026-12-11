import { expect, test } from './page.ts';
import { Boot, Consumed } from './live.ts';

test('the software menu uses the fade hold as its present yield', async ({ page }) => {
  await page.addInitScript(() => {
    let AfterPresent = false;
    const Delays: number[] = [];
    window.setTimeout = new Proxy(window.setTimeout, {
      apply(Schedule, This, Args) {
        if(AfterPresent) {
          AfterPresent = false;
          Delays.push(Number(Args[1] ?? 0));
          document.getElementById('canvas')!.dataset.presentDelays = Delays.join(',');
        }
        return Reflect.apply(Schedule, This, Args);
      }
    });
    Object.defineProperty(globalThis, 'ivanFrame', {
      configurable: true,
      set(Frame: typeof globalThis.ivanFrame) {
        const Present = Frame.present;
        Frame.present = (...Args) => {
          const Painted = Present(...Args);
          AfterPresent = Painted;
          queueMicrotask(() => { AfterPresent = false; });
          return Painted;
        };
        Object.defineProperty(globalThis, 'ivanFrame', { value: Frame, writable: true, configurable: true });
      }
    });
  });
  await Boot(page, '?seed=999');

  // The first suspension after a paced paint should be timed, not a zero-yield followed by the hold.
  // Browser timer clamping affects when it resumes, not the requested delay.
  await expect.poll(async () => {
    const Sample = await page.locator('#canvas').getAttribute('data-present-delays');
    const Delays = Sample?.split(',').map(Number) ?? [];
    return [Delays.some(Delay => Delay > 0), Delays.includes(0)];
  }).toEqual([true, true]);
});

test('an idle software menu admits a timer, paint and keyboard input without another game frame', async ({ page }) => {
  await Boot(page, '?seed=999');
  await page.evaluate(() => {
    const Input = globalThis.ivanInput;
    const Canvas = document.querySelector<HTMLCanvasElement>('#canvas')!;
    const Next = Input.next;
    const Presents = () => {
      const { primaryPresents, sparePresents } = globalThis.ivanFrame.stats();
      return primaryPresents + sparePresents;
    };
    let LastPaint = -1;
    Input.next = () => {
      const Code = Next();
      const Before = Presents();
      if(!Code && Before > 0 && Before === LastPaint) {
        Input.next = Next;
        setTimeout(() => {
          requestAnimationFrame(() => {
            const Probe = document.createElement('span');
            Probe.id = 'idle-timer-probe';
            Probe.textContent = 'Timer ran during input wait';
            document.body.append(Probe);
            requestAnimationFrame(() => {
              Probe.dataset.gamePresents = String(Presents() - Before);
              for(const Type of ['keydown', 'keyup'])
                Canvas.dispatchEvent(new KeyboardEvent(Type, { key: 'Enter', code: 'Enter', bubbles: true }));
            });
          });
        }, 0);
      }
      LastPaint = Before;
      return Code;
    };
  });

  const Probe = page.locator('#idle-timer-probe');
  await expect(Probe).toBeVisible();
  await expect(Probe).toHaveAttribute('data-game-presents', '0');
  await expect.poll(() => Consumed(page)).toEqual([13]);
});
