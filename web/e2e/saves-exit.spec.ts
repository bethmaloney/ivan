import { expect, test } from './page.ts';

test('Quit commits an in-flight save before closing IndexedDB', async ({ page }) => {
  const Errors: string[] = [];
  page.on('pageerror', Error_ => Errors.push(Error_.message));
  await page.goto('/play/?sfx=off&music=off');
  await expect(page.locator('#veil')).toBeHidden();

  const Scan = page.waitForEvent('console', {
    predicate: Message => Message.text() === 'save probe: scan held'
  });
  const Quit = page.waitForEvent('console', {
    predicate: Message => /^save probe: (flush|exit)$/.test(Message.text())
  });
  await page.evaluate(() => {
    const Open = IDBIndex.prototype.openKeyCursor;
    const Success = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess')!;
    const Flush = globalThis.ivanSaves.flush;
    const OnExit = Module.onExit;

    globalThis.ivanSaves.flush = () => {
      console.log('save probe: flush');
      return Flush();
    };
    Module.onExit = Status => {
      document.body.dataset.quitStatus = String(Status);
      console.log('save probe: exit');
      OnExit?.(Status);
    };

    // Pause one sync between reading the index and opening IDBFS's write transaction.
    IDBIndex.prototype.openKeyCursor = function (...Args: Parameters<typeof Open>) {
      const Request = Open.apply(this, Args);
      IDBIndex.prototype.openKeyCursor = Open;
      Object.defineProperty(Request, 'onsuccess', {
        set(Handle: (Event_: Event) => void) {
          Success.set!.call(Request, (Event_: Event) => {
            if(Request.result) {
              Handle(Event_);
            } else {
              document.addEventListener('release-save-scan', () => Handle(Event_), { once: true });
              console.log('save probe: scan held');
            }
          });
        }
      });
      return Request;
    };
    Module.FS!.writeFile('/ivan/exit-probe.sav', 'saved on Quit');
  });
  await Scan;

  await page.keyboard.press('ArrowUp'); // Wrap from Start Game to Quit.
  await page.keyboard.press('Enter');
  await Quit;
  await page.evaluate(() => document.dispatchEvent(new Event('release-save-scan')));
  await expect(page.locator('body')).toHaveAttribute('data-quit-status', '0');

  await page.reload();
  await expect(page.locator('#veil')).toBeHidden();
  const Saved = await page.evaluate(() => {
    const Path = '/ivan/exit-probe.sav';
    return globalThis.ivanSaves.files().some(File => File.path === Path)
      ? new TextDecoder().decode(Module.FS!.readFile(Path)) : null;
  });
  expect({ Errors, Saved }).toEqual({ Errors: [], Saved: 'saved on Quit' });
});
