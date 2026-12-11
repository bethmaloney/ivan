import { IsApplePlatform, Key, Translate } from '../input/keys.ts';
import type { ModalView } from './modal.ts';

export interface ConfirmationSnapshot {
  question: string;
  mode: 'default-no' | 'default-yes' | 'required' | 'recovery' | 'menu';
  problems: string[];
}

export function Confirmation(
  Title: HTMLElement, Body: HTMLElement, { question, mode, problems }: ConfirmationSnapshot,
  Finish: (Value: IvanModalResult) => void
): ModalView {
  const Answer = (answer: boolean) => ({ kind: 'confirmed', answer }) as const;
  Title.textContent = question.trim().replace(/ \[[yn]\/[yn]\]$/i, '');

  const Details = document.createElement('div');
  Details.className = 'confirmation-details';
  if(problems.length) {
    Details.tabIndex = 0;
    Details.setAttribute('role', 'region');
    Details.setAttribute('aria-label', 'Save problems');
    const List = document.createElement('ul');
    for(const Problem of problems) {
      const Item = document.createElement('li');
      Item.textContent = Problem;
      List.append(Item);
    }
    Details.append('Problems:', List);
  }

  const ActionRow = document.createElement('div');
  ActionRow.className = 'confirmation-actions';
  function Button(Label: string, Value: boolean, Shortcut?: string): HTMLButtonElement {
    const Control = document.createElement('button');
    Control.type = 'button';
    Control.textContent = Label;
    if(Shortcut)
      Control.setAttribute('aria-keyshortcuts', Shortcut);
    Control.addEventListener('click', () => Finish(Answer(Value)));
    ActionRow.append(Control);
    return Control;
  }
  const Yes = Button('Yes', true, mode === 'menu' ? '1' : 'Y');
  const No = Button('No', false, mode === 'menu' ? '2' : mode === 'recovery' ? undefined : 'N');

  const Hint = document.createElement('p');
  Hint.className = 'confirmation-hint';
  Hint.id = 'confirmation-hint';
  Hint.textContent = mode === 'menu' ? '1: Yes (default) · 2: No'
    : mode === 'recovery' ? 'Lowercase y: Yes · Esc: No · Default: No'
    : mode === 'required' ? 'Choose Yes or No (Y / N).'
    : `Y: Yes · N: No · Default: ${mode === 'default-yes' ? 'Yes' : 'No'}`;
  Body.replaceChildren(...(problems.length ? [Details] : []), ActionRow, Hint);

  const Apple = IsApplePlatform();
  const CanDismiss = mode !== 'required' && mode !== 'menu';
  return {
    focus: () => Title.focus({ preventScroll: true }),
    dismiss: () => CanDismiss ? Answer(false) : undefined,
    middleClick: false,
    key(E) {
      if(E.isComposing)
        return true;
      const [Code] = Translate(E, Apple).keys;
      if(E.key === 'Escape') {
        if(CanDismiss && !E.repeat)
          Finish(Answer(false));
        return true;
      }
      if(E.key === 'Tab')
        return false;
      if(E.target === Details && (E.key === ' ' || Code === Key.Up || Code === Key.Down
        || Code === Key.PageUp || Code === Key.PageDown || Code === Key.Home || Code === Key.End))
        return false;
      // Native button activation must not carry a held key into a new question.
      const Activation = E.key === 'Enter' || E.key === ' ';
      if(E.repeat || E.ctrlKey || E.metaKey || E.altKey)
        return Activation;

      if(Activation && Code !== undefined && (E.target === Yes || E.target === No)) {
        Finish(Answer(E.target === Yes));
        return true;
      }
      if(mode === 'menu') {
        if(Code === Key.Up || Code === Key.Down) {
          (E.target === No ? Yes : No).focus();
          return true;
        }
        if(Code === Key.Enter || E.key === '1' || E.key === '2') {
          Finish(Answer(E.key !== '2'));
          return true;
        }
      } else if(Code !== undefined) {
        if(mode === 'recovery')
          Finish(Answer(E.key === 'y'));
        else if(E.key === 'y' || E.key === 'Y')
          Finish(Answer(true));
        else if(E.key === 'n' || E.key === 'N')
          Finish(Answer(false));
        else if(mode !== 'required')
          Finish(Answer(mode === 'default-yes'));
        else
          return Activation;
        return true;
      }
      return Activation;
    }
  };
}
