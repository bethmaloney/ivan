import type { Page } from '@playwright/test';
import { Boot, Consumed, Drew, Press, Start } from './live.ts';
import { expect, test } from './page.ts';

const Game = '?seed=4242&text=/draw.log&sfx=off&music=off';
const Confirmation = (page: Page) => page.locator('dialog[data-screen="confirmation"]');
const Menu = (page: Page) => page.getByRole('region', { name: 'Main menu' });
const SaveQuestion = 'Do you truly wish to save and flee?';
const Continue = (page: Page) => Menu(page).getByRole('button', { name: 'Continue Game' });
const SaveFiles = (page: Page) => page.evaluate(() => ivanSaves.files().filter(File => File.path.endsWith('.sav')));

test.use({ browserMainMenu: true });

test('save-and-flee takes one answer, restores focus, and never saves on a held key', async ({ page }) => {
  await Boot(page, Game);
  await Menu(page).getByRole('button', { name: 'Start Game' }).click();
  await Press(page, Start.slice(1, 4));
  await Press(page, ['S']);
  const Dialog = Confirmation(page);
  await expect(Dialog).toHaveAccessibleName(SaveQuestion);
  await expect(Dialog.getByRole('heading')).toBeFocused();
  await expect(Dialog.getByRole('heading')).toHaveCSS('font-family', 'Spectral, Georgia, serif');
  expect(await Dialog.getByRole('button').allTextContents()).toEqual(['Yes', 'No']);
  expect(await SaveFiles(page)).toEqual([]);

  const Before = await Consumed(page);
  await page.keyboard.down('Enter');
  await expect(Dialog).toBeHidden();
  await expect(page.locator('#canvas')).toBeFocused();
  await Press(page, ['S']);
  await expect(Dialog).toBeVisible();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await page.mouse.click(1, 1);
  await page.mouse.click(1, 1, { button: 'middle' });
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(Dialog).toBeVisible();
  expect(await Consumed(page)).toEqual([...Before, 'n'.charCodeAt(0), 'S'.charCodeAt(0)]);
  expect(await SaveFiles(page)).toEqual([]);

  await Dialog.getByRole('button', { name: 'Yes' }).click({ clickCount: 2 });
  await expect(Menu(page)).toBeVisible();
  expect((await Consumed(page)).slice(Before.length)).toEqual([110, 83, 121]);
  await expect.poll(async () => (await SaveFiles(page)).filter(File => !File.path.includes('.AutoSave.')).length)
    .toBe(1);
});

test('required and affirmative defaults distinguish keys, focus, cancel and forced close', async ({ page }) => {
  // The real game owns the mailbox, so use the canvas menu while probing the isolated view.
  await Boot(page, Game + '&mainmenu=off');
  const Dialog = Confirmation(page);
  async function Open(mode: 'required' | 'default-yes' | 'menu') {
    expect(await page.evaluate(Mode => ivanModal!.open('confirmation', JSON.stringify({
      question: 'Synthetic choice? [Y/n]', mode: Mode, problems: ['<b>fixture</b>']
    })), mode)).toBe(true);
    await expect(Dialog).toHaveAccessibleName('Synthetic choice?');
    await expect(Dialog.getByRole('region', { name: 'Save problems' })).toContainText('<b>fixture</b>');
  }
  async function Take(answer: boolean) {
    expect(await page.evaluate(() => [ivanModal!.takeResult(), ivanModal!.takeResult()]))
      .toEqual([{ kind: 'confirmed', answer }, undefined]);
    await expect(page.locator('#canvas')).toBeFocused();
  }

  await Open('required');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => ivanModal!.takeResult())).toBeUndefined();
  await page.keyboard.press('Tab');
  await expect(Dialog.getByRole('region', { name: 'Save problems' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(Dialog.getByRole('button', { name: 'Yes' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(Dialog.getByRole('button', { name: 'No' })).toBeFocused();
  await page.keyboard.press('Space');
  await Dialog.getByRole('button', { name: 'Yes' }).click();
  await Take(false);

  await Open('required');
  await page.keyboard.press('Y');
  await Take(true);

  await Open('default-yes');
  await page.keyboard.press('Escape');
  await Take(false);
  await Open('default-yes');
  await page.keyboard.press('Enter');
  await Take(true);
  await Open('default-yes');
  await Dialog.evaluate((Node: HTMLDialogElement) => Node.close('yes'));
  await Take(false);

  await Open('menu');
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => ivanModal!.takeResult())).toBeUndefined();
  await page.keyboard.press('ArrowDown');
  await expect(Dialog.getByRole('button', { name: 'No' })).toBeFocused();
  await page.keyboard.press('Enter');
  await Take(false);
  await Open('menu');
  await page.keyboard.press('1');
  await Take(true);
});

async function SeedSave(page: Page, Wizard = false): Promise<string> {
  const Recording = [
    49, 13, 13, 13,
    ...(Wizard ? [96, 121] : []),
    83, 121, 53
  ].map((Key, Index) => `K ${Index + 1} 0 0 ${Key}`);
  await page.addInitScript(Replay => {
    Object.defineProperty(globalThis, 'Module', {
      configurable: true,
      set(Runtime: IvanModule) {
        Object.defineProperty(globalThis, 'Module', { configurable: true, writable: true, value: Runtime });
        const Hooks = Runtime.preRun;
        Runtime.preRun = [...(typeof Hooks === 'function' ? [Hooks] : Hooks ?? []),
          () => Runtime.FS!.writeFile('/confirm-fixture.rec', Replay)];
      }
    });
  }, ['ivan-record 2 seed=4242', ...Recording, `# end keys=${Recording.length}`, ''].join('\n'));
  await Boot(page, Game + '&replay=/confirm-fixture.rec&headless&record=off');
  await expect.poll(async () => (await SaveFiles(page)).filter(File => !File.path.includes('.AutoSave.')).length)
    .toBe(1);
  await page.evaluate(() => ivanSaves.flush());
  await Boot(page, Game);
  const Saves = (await SaveFiles(page)).filter(File => !File.path.includes('.AutoSave.'));
  expect(Saves).toHaveLength(1);
  return Saves[0]!.path.slice(0, -4);
}

async function OpenSaveList(page: Page) {
  const ListFrames = () => page.evaluate(() =>
    new TextDecoder().decode(Module.FS!.readFile('/draw.log')).split('Choose a file and be sorry:').length);
  const Before = await ListFrames();
  await Continue(page).click();
  await expect.poll(ListFrames).toBeGreaterThan(Before);
}

for(const { Name, Wizard, Key, Restore } of [
  { Name: 'normal, Escape', Wizard: false, Key: 'Escape', Restore: false },
  { Name: 'normal, Yes button', Wizard: false, Key: '', Restore: true },
  { Name: 'wizard, uppercase Y', Wizard: true, Key: 'Y', Restore: false },
  { Name: 'wizard, lowercase y', Wizard: true, Key: 'y', Restore: true }
]) {
  test(`backup recovery (${Name}) only overwrites on consent`, async ({ page }) => {
    const Stem = await SeedSave(page, Wizard);
    const Size = await page.evaluate(Path => {
      const FS = Module.FS!;
      const Original = FS.readFile(Path + '.sav');
      const Marker = new Uint8Array(Original.length + 1);
      Marker.set(Original);
      Marker[Original.length] = 42;
      FS.writeFile(Path + '.AutoSave.sav', Marker);
      FS.writeFile(Path + '.AutoSave.sav.bkp', Original);
      FS.writeFile(Path + '.AutoSave.wm', FS.readFile(Path + '.wm'));
      return Original.length;
    }, Stem);
    await OpenSaveList(page);
    await expect.poll(() => Drew(page, 'has backup(s)!')).toBe(true);
    await page.keyboard.down('Enter');
    const Dialog = Confirmation(page);
    await expect(Dialog).toHaveAccessibleName(Wizard
      ? '(Wizard) The autosave is newer. Restore backup anyway?'
      : 'The backup may be unnecessary, restore it anyway?');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(Dialog).toBeVisible();
    if(Key)
      await page.keyboard.press(Key);
    else
      await Dialog.getByRole('button', { name: 'Yes' }).click();
    await expect.poll(() => Drew(page, 'Game loaded successfully.')).toBe(true);
    expect(await page.evaluate(Path => {
      const FS = Module.FS!;
      return [FS.readFile(Path + '.AutoSave.sav').length, FS.readFile(Path + '.AutoSave.sav.bkp').length];
    }, Stem)).toEqual([Size + (Restore ? 0 : 1), Size]);
    expect((await Consumed(page)).at(-1)).toBe(Restore ? 121 : 110);
  });
}

test('the problems-only warning can abandon or load the same save without modifying it', async ({ page }) => {
  const Stem = await SeedSave(page);
  await page.evaluate(Path => Module.FS!.writeFile(Path + '.01', ''), Stem);
  await OpenSaveList(page);
  await Press(page, ['Enter']);
  const Dialog = Confirmation(page);
  await expect(Dialog).toHaveAccessibleName('There are problems with this save, try to load anyway?');
  await expect(Dialog.getByRole('region', { name: 'Save problems' })).toContainText('EmptyFile:');
  await page.keyboard.press('Tab');
  await expect(Dialog.getByRole('region', { name: 'Save problems' })).toBeFocused();
  await page.keyboard.press('PageDown');
  await expect(Dialog).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(Menu(page)).toBeVisible();
  expect((await Consumed(page)).at(-1)).toBe(110);
  await OpenSaveList(page);
  await Press(page, ['Enter']);
  await Dialog.getByRole('button', { name: 'Yes' }).click();
  await expect.poll(() => Drew(page, 'Game loaded successfully.')).toBe(true);
  expect((await Consumed(page)).at(-1)).toBe(121);
  expect(await page.evaluate(Path => Module.FS!.readFile(Path + '.01').length, Stem)).toBe(0);
});

test('the incompatible-save prompt takes No without touching the save, or starts a new game on Yes', async ({ page }) => {
  const Stem = await SeedSave(page);
  await OpenSaveList(page);
  // The list has already accepted the real header. Change only the version the loader reads next.
  const Original = await page.evaluate(Path => {
    const FS = Module.FS!;
    const Bytes = FS.readFile(Path + '.sav');
    const Version = new DataView(Bytes.buffer, Bytes.byteOffset).getInt32(0, true);
    new DataView(Bytes.buffer, Bytes.byteOffset).setInt32(0, Version - 1, true);
    FS.writeFile(Path + '.sav', Bytes);
    return Version;
  }, Stem);
  const Version = (Value?: number) => page.evaluate(({ Path, Value }) => {
    const FS = Module.FS!;
    const Bytes = FS.readFile(Path + '.sav');
    const Header = new DataView(Bytes.buffer, Bytes.byteOffset);
    if(Value !== undefined) {
      Header.setInt32(0, Value, true);
      FS.writeFile(Path + '.sav', Bytes);
    }
    return Header.getInt32(0, true);
  }, { Path: Stem, Value });
  const Dialog = Confirmation(page);
  await Press(page, ['Enter']);
  await expect(Dialog).toHaveAccessibleName('Sorry, this save is incompatible with the new version. Start new game?');
  await Dialog.getByRole('button', { name: 'No' }).click();
  await expect(Menu(page)).toBeVisible();
  expect(await Version()).toBe(Original - 1);
  expect((await Consumed(page)).at(-1)).toBe(50);

  await Version(Original);
  await OpenSaveList(page);
  await Version(Original - 1);
  await page.keyboard.down('Enter');
  await expect(Dialog).toBeVisible();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(Dialog).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('dialog[data-screen="story-page"]')).toBeVisible();
  expect((await Consumed(page)).at(-1)).toBe(49);
});
