import { IsApplePlatform, Key, Translate } from '../input/keys.ts';
import * as Query from '../platform/query.ts';
import { Confirmation, type ConfirmationSnapshot } from './confirmation.ts';
import { MainMenu } from './main-menu.ts';
import { MessageHistory } from './message-history.ts';
import * as MessageLog from './message-log.ts';
import { PlainList, type PlainListSnapshot } from './plain-list.ts';
import { StoryPage, type StorySnapshot } from './story-page.ts';

export interface ModalView {
  focus(): void;
  key(E: KeyboardEvent): boolean;
  dismiss(): IvanModalResult | undefined;
  middleClick?: boolean;
}

export function Install(CaptureModalInput: () => void, ReleaseModalInput: () => void): void {
  if(!Query.Enabled('page'))
    return;

  globalThis.ivanMessageLog = MessageLog.Install();
  const Dialog = document.querySelector<HTMLDialogElement>('#game-modal');
  const Title = document.getElementById('game-modal-title');
  const Body = document.getElementById('game-modal-body');
  const Canvas = document.getElementById('canvas');
  const Close = Dialog?.querySelector<HTMLButtonElement>('header button');
  if(!Dialog?.showModal || !Title || !Body || !Canvas || !Close)
    return;

  let View: ModalView | undefined;
  let Menu: ReturnType<typeof MainMenu>;
  let Result: IvanModalResult | undefined;
  let Layout: PlainListSnapshot['layout'] | undefined;
  const Finish = (Value: IvanModalResult) => { Result ??= Value; };
  const Dismiss = () => {
    const Value = View?.dismiss();
    if(Value)
      Finish(Value);
  };
  const Place = () => {
    const { x, y, width, height } = Canvas.getBoundingClientRect();
    Dialog.style.cssText = `--frame-x:${x}px;--frame-y:${y}px;--frame-w:${width}px;--frame-h:${height}px`;
    if(Layout) {
      const ScaleX = width / Layout.frameWidth;
      const ScaleY = height / Layout.frameHeight;
      Dialog.style.setProperty('--list-x', `${x + Layout.x * ScaleX}px`);
      Dialog.style.setProperty('--list-y', `${y + Layout.y * ScaleY}px`);
      Dialog.style.setProperty('--list-width', `${Layout.width * ScaleX}px`);
      Dialog.style.setProperty('--list-height', `${height - (Layout.y + 17) * ScaleY}px`);
      Dialog.style.setProperty('--u', `${ScaleX}px`);
    }
  };

  Close.addEventListener('click', Dismiss);
  Dialog.addEventListener('cancel', (E) => {
    E.preventDefault();
    Dismiss();
  });
  Dialog.addEventListener('keydown', (E) => {
    if(!View || (E.isComposing && Dialog.dataset.screen !== 'confirmation'))
      return;
    const Handled = View.key(E);
    if(!Handled && E.key === 'Escape')
      Dismiss();
    if(Handled || E.key === 'Escape')
      E.preventDefault();
  });
  Dialog.addEventListener('keyup', (E) => {
    if(Dialog.dataset.screen === 'confirmation' && E.key === ' ')
      E.preventDefault();
  });
  Dialog.addEventListener('auxclick', (E) => {
    if(E.button === 1 && View?.middleClick !== false) {
      E.preventDefault();
      Dismiss();
    }
  });

  globalThis.ivanModal = {
    open(Screen, Snapshot) {
      if(Menu || View || Dialog.open)
        return false;

      if(Screen === 'main-menu') {
        if(!Query.Enabled('mainmenu') || !(Menu = MainMenu(Canvas, Snapshot)))
          return false;
        CaptureModalInput();
        Menu.show();
        return true;
      }

      Title.removeAttribute('style');
      Title.classList.remove('list-columns');
      if(Screen === 'message-history') {
        Title.textContent = 'Message history';
        View = MessageHistory(Body, Snapshot, Finish);
      } else if(Screen === 'plain-list') {
        const Model = JSON.parse(Snapshot) as PlainListSnapshot;
        Layout = Model.layout;
        View = PlainList(Title, Body, Model, Finish);
      } else if(Screen === 'story-page') {
        Title.textContent = 'Story';
        View = StoryPage(Body, JSON.parse(Snapshot) as StorySnapshot, Finish);
      } else if(Screen === 'confirmation') {
        View = Confirmation(Title, Body, JSON.parse(Snapshot) as ConfirmationSnapshot, Finish);
        Title.tabIndex = -1;
        Title.autofocus = true;
        Close.hidden = true;
        Dialog.setAttribute('aria-describedby', 'confirmation-hint');
      } else if(Screen === 'high-score-notice') {
        Title.textContent = 'Highscores';
        const Text = document.createElement('p');
        Text.className = 'history-hint';
        Text.tabIndex = -1;
        Text.textContent = JSON.parse(Snapshot) as string;
        Body.replaceChildren(Text);
        const Apple = IsApplePlatform();
        View = {
          focus: () => Text.focus({ preventScroll: true }),
          dismiss: () => 'dismissed',
          key(E) {
            const [Code] = Translate(E, Apple).keys;
            if(Code === undefined || Code === Key.Tab)
              return false;
            if(!E.repeat)
              Finish('dismissed');
            return true;
          }
        };
      } else
        return false;

      Dialog.dataset.screen = Screen;
      Place();
      addEventListener('resize', Place);
      CaptureModalInput();
      Dialog.showModal();
      View.focus();
      return true;
    },
    takeResult() {
      if(Menu) {
        const Taken = Menu.takeResult();
        if(Taken?.kind === 'selected') {
          Menu.close();
          Menu = undefined;
          Canvas.focus({ preventScroll: true });
          ReleaseModalInput();
        }
        return Taken;
      }
      if(Dialog.dataset.screen === 'confirmation' && !Dialog.open)
        Finish({ kind: 'confirmed', answer: false });
      if(!View || !Result)
        return;

      const Taken = Result;
      Result = View = undefined;
      Layout = undefined;
      Dialog.close();
      removeEventListener('resize', Place);
      Body.replaceChildren();
      delete Dialog.dataset.screen;
      Dialog.removeAttribute('aria-describedby');
      Title.removeAttribute('tabindex');
      Title.autofocus = false;
      Close.hidden = false;
      Canvas.focus({ preventScroll: true });
      ReleaseModalInput();
      return Taken;
    }
  };
}
