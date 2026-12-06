import { IsApplePlatform, Key, Translate } from '../input/keys.ts';
import Styles from './main-menu.css';

interface Snapshot {
  entries: string;
  license: string;
  version: string;
  art: string;
  extra: boolean;
}

const FirstShortcut = '1'.charCodeAt(0);

export function MainMenu(Canvas: HTMLElement, Json: string) {
  const Frame = Canvas.parentElement;
  const FS = globalThis.Module?.FS;
  if(!Frame || !FS)
    return;

  const Model = JSON.parse(Json) as Snapshot;
  const Entries = Model.entries.trimEnd().split('\r');
  const Art: string[] = [];
  try {
    for(let I = 0; I < (Model.extra ? Entries.length : 1); ++I) {
      const Data = FS.readFile(`${Model.art}Menu${I + 1}.png`);
      Art.push(URL.createObjectURL(new Blob([new Uint8Array(Data)], { type: 'image/png' })));
    }
  } catch {
    Art.forEach(URL.revokeObjectURL);
    return;
  }

  if(!document.getElementById('main-menu-style')) {
    const Style = document.createElement('style');
    Style.id = 'main-menu-style';
    Style.textContent = Styles;
    document.head.append(Style);
  }

  const Menu = document.createElement('section');
  Menu.className = 'main-menu';
  Menu.setAttribute('aria-label', 'Main menu');

  const Title = document.createElement('h1');
  Title.textContent = 'Iter Vehemens ad Necem';
  const Picture = new Image();
  Picture.alt = '';
  Picture.draggable = false;
  Picture.className = 'main-menu-art';

  const List = document.createElement('ul');
  List.className = 'main-menu-actions';
  const Footer = document.createElement('footer');
  const License = document.createElement('p');
  License.textContent = Model.license.trimEnd().replace(/\r/g, '\n');
  const Version = document.createElement('p');
  Version.textContent = Model.version.trimEnd();
  Footer.append(License, Version);
  Menu.append(Title, Picture, List, Footer);

  let Selected = -1;
  let Changed: number | undefined;
  let Result: Extract<IvanModalResult, { kind: 'selected' }> | undefined;
  const Apple = IsApplePlatform();

  function Highlight(Index: number): void {
    if(Selected === Index)
      return;

    Buttons[Selected]?.classList.remove('main-menu-highlight');
    Buttons[Index]?.classList.add('main-menu-highlight');
    Selected = Index;
    const Source = Art[Model.extra ? Index : 0];
    if(Source && Picture.src !== Source)
      Picture.src = Source;
    if(Model.extra)
      Changed = Index;
  }

  function Choose(Index: number): void {
    Result ??= { kind: 'selected', entry: Index, focus: Index, filter: '' };
  }

  const Buttons = Entries.map((Text, Index) => {
    const Row = document.createElement('li');
    const Button = document.createElement('button');
    Button.type = 'button';
    Button.setAttribute('aria-keyshortcuts', String(Index + 1));
    const Digit = document.createElement('span');
    Digit.setAttribute('aria-hidden', 'true');
    Digit.textContent = `${Index + 1}.`;
    Button.append(Digit, Text);
    Button.addEventListener('focus', () => Highlight(Index));
    Button.addEventListener('pointermove', (E) => {
      if(E.pointerType !== 'touch' && Menu.contains(document.activeElement))
        Button.focus({ preventScroll: true });
    });
    Button.addEventListener('click', () => Choose(Index));
    Row.append(Button);
    List.append(Row);
    return Button;
  });

  const Focus = () => Buttons[Selected]?.focus({ preventScroll: true });
  function Keydown(E: KeyboardEvent): void {
    if(E.isComposing)
      return;
    const { keys, fullscreen } = Translate(E, Apple);
    const [Code] = keys;
    if(fullscreen) {
      E.preventDefault();
      if(!E.repeat)
        dispatchEvent(new CustomEvent('ivan-fullscreen'));
      return;
    }
    const Shortcut = keys.find(Value => Value >= FirstShortcut && Value < FirstShortcut + Entries.length);
    if(Shortcut !== undefined || E.key === 'Enter' || E.key === 'Escape') {
      E.preventDefault();
      if(!E.repeat && (Shortcut !== undefined || Code === Key.Enter))
        Choose(Shortcut === undefined ? Selected : Shortcut - FirstShortcut);
    } else if(Code === Key.Up || Code === Key.Down) {
      E.preventDefault();
      const Next = (Selected + (Code === Key.Up ? -1 : 1) + Entries.length) % Entries.length;
      Buttons[Next]?.focus();
    }
  }

  const PageKey = (E: KeyboardEvent) => {
    if(E.target === document.body || E.target === document.documentElement)
      Keydown(E);
  };
  Menu.addEventListener('keydown', Keydown);
  Menu.addEventListener('click', (E) => {
    if(E.target === Menu)
      Focus();
  });

  return {
    show() {
      Frame.insertBefore(Menu, Frame.querySelector('#veil'));
      Canvas.addEventListener('focus', Focus);
      document.addEventListener('keydown', PageKey);
      Highlight(0);
      Focus();
    },
    close() {
      Canvas.removeEventListener('focus', Focus);
      document.removeEventListener('keydown', PageKey);
      Menu.remove();
      Art.forEach(URL.revokeObjectURL);
    },
    takeResult() {
      if(Result)
        return Result;
      const PendingFocus = Changed;
      Changed = undefined;
      if(PendingFocus !== undefined)
        return { kind: 'focused' as const, focus: PendingFocus };
    }
  };
}
