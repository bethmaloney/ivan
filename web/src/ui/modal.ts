import * as Query from '../platform/query.ts';
import { MessageHistory } from './message-history.ts';
import * as MessageLog from './message-log.ts';

export interface ModalView {
  focus(): void;
  key(E: KeyboardEvent): boolean;
}

export function Install(CaptureModalInput: () => void, ReleaseModalInput: () => void): void {
  if(!Query.Enabled('page'))
    return;

  globalThis.ivanMessageLog = MessageLog.Install();
  const Dialog = document.querySelector<HTMLDialogElement>('#game-modal');
  const Title = document.getElementById('game-modal-title');
  const Body = document.getElementById('game-modal-body');
  const Canvas = document.getElementById('canvas');
  if(!Dialog?.showModal || !Title || !Body || !Canvas)
    return;

  let View: ModalView | undefined;
  let Result: ReturnType<IvanModal['takeResult']>;
  const Dismiss = () => { Result ??= 'dismissed'; };
  const Place = () => {
    const { x, y, width } = Canvas.getBoundingClientRect();
    Dialog.style.cssText = `--frame-x:${x}px;--frame-y:${y}px;--frame-w:${width}px`;
  };

  Dialog.querySelector('button')?.addEventListener('click', Dismiss);
  Dialog.addEventListener('cancel', (E) => {
    E.preventDefault();
    Dismiss();
  });
  Dialog.addEventListener('keydown', (E) => {
    if(E.isComposing || !View)
      return;
    const Handled = View.key(E);
    if(!Handled && E.key === 'Escape')
      Dismiss();
    if(Handled || E.key === 'Escape')
      E.preventDefault();
  });
  Dialog.addEventListener('auxclick', (E) => {
    if(E.button === 1) {
      E.preventDefault();
      Dismiss();
    }
  });

  globalThis.ivanModal = {
    open(Screen, Snapshot) {
      if(View || Dialog.open || Screen !== 'message-history')
        return false;

      Title.textContent = 'Message history';
      View = MessageHistory(Body, Snapshot, Dismiss);
      Dialog.dataset.screen = Screen;
      Place();
      addEventListener('resize', Place);
      CaptureModalInput();
      Dialog.showModal();
      View.focus();
      return true;
    },
    takeResult() {
      if(!View || !Result)
        return;

      const Taken = Result;
      Result = View = undefined;
      Dialog.close();
      removeEventListener('resize', Place);
      Body.replaceChildren();
      delete Dialog.dataset.screen;
      Canvas.focus({ preventScroll: true });
      ReleaseModalInput();
      return Taken;
    }
  };
}
