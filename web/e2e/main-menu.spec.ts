import { Boot, Consumed, Drew, Press } from './live.ts';
import { expect, test } from './page.ts';

const Game = '?seed=4242&text=/draw.log&sfx=off&music=off';
const SaveFixture = [
  'ivan-record 2 seed=4242',
  'K 1 0 0 49 # Start Game',
  'K 2 0 0 13 # accept the name',
  'K 3 0 0 13 # first story page',
  'K 4 0 0 13 # second story page',
  'K 5 0 0 83 # save and quit',
  'K 6 0 0 121 # confirm the save',
  'K 7 0 0 53 # Quit',
  '# end keys=7',
  ''
].join('\n');

test.use({ browserMainMenu: true });

test('title, license, actions and default Enter work without repeating into the name prompt', async ({ page }) => {
  await Boot(page, Game);
  const Menu = page.getByRole('region', { name: 'Main menu' });
  const Start = Menu.getByRole('button', { name: 'Start Game' });
  const Quit = Menu.getByRole('button', { name: 'Quit' });

  await expect(Menu.getByRole('heading')).toHaveText('Iter Vehemens ad Necem');
  await expect(Menu.locator('img')).toHaveJSProperty('naturalWidth', 800);
  await expect(Menu.getByText('More info: see COPYING', { exact: false })).toBeVisible();
  await expect(Menu.getByText(/^IVAN v/)).toBeVisible();
  await expect(Menu.getByRole('button')).toHaveText([
    '1.Start Game', '2.Continue Game', '3.Configuration', '4.Highscores', '5.Quit'
  ]);
  await expect(Start).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(Quit).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(Start).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(Menu.getByRole('button', { name: 'Continue Game' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Escape');
  await expect(Start).toBeFocused();
  expect(await Consumed(page)).toEqual([]);

  await page.keyboard.down('Enter');
  await expect(Menu).toBeHidden();
  await expect.poll(() => Drew(page, 'What is your name?')).toBe(true);
  await page.keyboard.down('Enter'); // Repeated keydown, not a fresh press.
  await page.keyboard.up('Enter');
  await expect(page.locator('#canvas')).toBeFocused();
  expect(await Consumed(page)).toEqual([49]);
  await Press(page, ['Escape']);
  await expect(Start).toBeFocused();
});

test('Start hands off to the name prompt, both story pages and gameplay in order', async ({ page }) => {
  await Boot(page, Game);
  const Menu = page.getByRole('region', { name: 'Main menu' });
  const Story = page.getByRole('dialog', { name: 'Story' });
  const StoryText = Story.getByRole('region', { name: 'Story text' });
  await expect(Menu.getByRole('button', { name: 'Start Game' })).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(Menu).toBeHidden();
  await expect.poll(() => Drew(page, 'What is your name?')).toBe(true);
  await Press(page, ['Enter']);
  await expect(StoryText).toContainText("You couldn't possibly have guessed");
  await expect(StoryText).toBeFocused();

  await page.keyboard.down('Enter');
  await expect(StoryText).toContainText('I have a task for you, citizen');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(StoryText).toBeFocused();
  await expect.poll(() => Consumed(page)).toEqual([49, 13, 13]);

  await page.keyboard.press('Enter');
  await expect(Story).toBeHidden();
  await expect(page.locator('#canvas')).toBeFocused();
  await expect(page.getByRole('log', { name: 'Game messages' }))
    .toContainText('You commence your journey to Attnam.');
  expect(await Consumed(page)).toEqual([49, 13, 13, 13]);
});

test('4 opens Highscores; pointer opens settings and Continue without a save', async ({ page }) => {
  await Boot(page, Game);
  const Menu = page.getByRole('region', { name: 'Main menu' });
  const Start = Menu.getByRole('button', { name: 'Start Game' });
  const Scores = page.getByRole('dialog', { name: 'Highscores' });

  await page.locator('.stage').click({ position: { x: 1, y: 1 } });
  await page.keyboard.press('4');
  await expect(Menu).toBeHidden();
  await expect(Scores).toBeVisible();
  await Scores.getByRole('button', { name: 'Close' }).click();
  await expect(Start).toBeFocused();
  expect(await Consumed(page)).toEqual([52, 27]);

  await Menu.getByRole('button', { name: 'Configuration' }).click();
  await expect(Menu).toBeHidden();
  await expect.poll(() => Drew(page, 'Which setting do you wish to configure?')).toBe(true);
  await Press(page, ['Escape']);
  await expect(Start).toBeFocused();

  const Continue = Menu.getByRole('button', { name: 'Continue Game' });
  await expect(Continue).toBeEnabled();
  await Continue.click();
  await expect(Menu).toBeHidden();
  await expect.poll(() => Drew(page, "You don't have any previous saves.")).toBe(true);
  await Press(page, ['Escape']);
  await expect(Start).toBeFocused();
  expect(await Consumed(page)).toEqual([52, 27, 51, 27, 50, 27]);
});

test('Continue loads a real save written by this version and persisted through reload', async ({ page }) => {
  await page.addInitScript((Recording) => {
    Object.defineProperty(globalThis, 'Module', {
      configurable: true,
      set(Runtime: IvanModule) {
        Object.defineProperty(globalThis, 'Module', { configurable: true, writable: true, value: Runtime });
        const Hooks = Runtime.preRun;
        Runtime.preRun = [...(typeof Hooks === 'function' ? [Hooks] : Hooks ?? []),
          () => Runtime.FS!.writeFile('/menu-fixture.rec', Recording)];
      }
    });
  }, SaveFixture);
  await Boot(page, Game + '&replay=/menu-fixture.rec&headless&record=off');
  await expect.poll(() => page.evaluate(() => globalThis.ivanSaves.files()
    .some(File => File.path.endsWith('.sav') && !File.path.endsWith('.AutoSave.sav')))).toBe(true);
  await page.evaluate(() => globalThis.ivanSaves.flush());

  await Boot(page, Game);
  const Menu = page.getByRole('region', { name: 'Main menu' });
  await page.keyboard.press('2');
  await expect(Menu).toBeHidden();
  await expect.poll(() => Drew(page, 'Choose a file and be sorry:')).toBe(true);
  await Press(page, ['Escape']);
  await expect(Menu.getByRole('button', { name: 'Start Game' })).toBeFocused();
  await page.keyboard.press('2');
  await Press(page, ['Enter']);
  await expect.poll(() => Drew(page, 'Game loaded successfully.')).toBe(true);
  await expect(page.locator('#canvas')).toBeFocused();
});

test('the menu fits the game frame after resizing and Quit exits once', async ({ page }) => {
  await Boot(page, Game);
  const Menu = page.getByRole('region', { name: 'Main menu' });
  const Quit = Menu.getByRole('button', { name: 'Quit' });
  const Frame = page.locator('#canvas');

  for(const Size of [{ width: 375, height: 740 }, { width: 740, height: 375 }]) {
    await page.setViewportSize(Size);
    await expect.poll(async () => await Menu.boundingBox()).toEqual(await Frame.boundingBox());
    for(const Button of await Menu.getByRole('button').all()) {
      await expect(Button).toBeInViewport({ ratio: 1 });
      expect((await Button.boundingBox())?.height).toBeGreaterThanOrEqual(24);
    }
  }

  await page.evaluate(() => {
    const Exit = Module.onExit;
    Module.onExit = Status => {
      document.body.dataset.exit = [document.body.dataset.exit, String(Status)].filter(Boolean).join(',');
      Exit?.(Status);
    };
  });
  await Quit.click({ clickCount: 2 });
  await expect(Menu).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-exit', '0');
  await expect(page.locator('#fault')).toBeHidden();
});

test('the engine setting switches artwork and plays the existing selection cue', async ({ page }) => {
  await Boot(page, Game);
  await page.evaluate(async () => {
    Module.FS!.writeFile('/ivan/ivan.conf', 'UseExtraMenuGraphics = 1;\nPlaySounds = 1;\nSfxVolume = 64;\n');
    await globalThis.ivanSaves.flush();
  });
  await Boot(page, Game);
  const Menu = page.getByRole('region', { name: 'Main menu' });
  const Art = Menu.locator('img');
  await expect(Art).toHaveJSProperty('naturalWidth', 800);
  const First = await Art.getAttribute('src');

  await page.keyboard.press('ArrowDown');
  await expect(Menu.getByRole('button', { name: 'Continue Game' })).toBeFocused();
  await expect(Art).not.toHaveAttribute('src', First ?? '');
  await expect.poll(() => page.evaluate(() => globalThis.ivanSfx.played().at(-1)))
    .toMatch(/\/blade2\.wav$/);
  expect(await Consumed(page)).toEqual([]);
});
