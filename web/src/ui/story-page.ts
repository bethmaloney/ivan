import { IsApplePlatform, Key, Translate } from '../input/keys.ts';
import type { ModalView } from './modal.ts';
import { Color } from './rgb565.ts';

export interface StorySnapshot {
  color: number;
  text: string;
}

export function StoryPage(Body: HTMLElement, Model: StorySnapshot,
                          Finish: (Value: IvanModalResult) => void): ModalView {
  const Scroll = document.createElement('div');
  Scroll.className = 'story-text';
  Scroll.tabIndex = 0;
  Scroll.setAttribute('role', 'region');
  Scroll.setAttribute('aria-label', 'Story text');
  Scroll.style.color = Color(Model.color);

  const Prose = document.createElement('div');
  for(const Each of Model.text.split('\n\n')) {
    const Paragraph = document.createElement('p');
    Paragraph.textContent = Each.replace(/\n/g, ' ');
    Prose.append(Paragraph);
  }
  Scroll.append(Prose);

  const Continue = document.createElement('button');
  Continue.type = 'button';
  Continue.className = 'story-continue';
  Continue.textContent = 'Continue';
  Continue.addEventListener('click', () => Finish('dismissed'));
  Body.replaceChildren(Scroll, Continue);

  const Apple = IsApplePlatform();
  return {
    focus: () => Scroll.focus({ preventScroll: true }),
    dismiss: () => 'dismissed',
    key(E) {
      const [Code] = Translate(E, Apple).keys;
      if(Code === undefined || Code === Key.Tab)
        return false;

      if(Scroll.scrollHeight > Scroll.clientHeight) {
        switch(Code) {
          case Key.Up: Scroll.scrollTop -= 32; return true;
          case Key.Down: Scroll.scrollTop += 32; return true;
          case Key.PageUp: Scroll.scrollTop -= Scroll.clientHeight; return true;
          case Key.PageDown: Scroll.scrollTop += Scroll.clientHeight; return true;
          case Key.Home: Scroll.scrollTop = 0; return true;
          case Key.End: Scroll.scrollTop = Scroll.scrollHeight; return true;
        }
      }

      if(!E.repeat)
        Finish('dismissed');
      return true;
    }
  };
}
