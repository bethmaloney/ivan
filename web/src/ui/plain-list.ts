import { Ctrl, IsApplePlatform, Key, Translate } from '../input/keys.ts';
import type { ModalView } from './modal.ts';
import { Color } from './rgb565.ts';

interface Line {
  text: string;
  color: number;
}

interface Row extends Line {
  id: number;
  key: number;
  margin: number;
  help: string;
}

export interface PlainListSnapshot {
  description: [Line, ...Line[]];
  rows: Row[];
  layout: { x: number; y: number; width: number; frameWidth: number; frameHeight: number };
  pageLength: number;
  selected: number;
  selectable: 0 | 1;
  showKeys: 0 | 1;
  mouse: 0 | 1;
  filter: string;
  filterLength: number;
  up: number;
  down: number;
  background: number;
  selectionColor: number;
}

function StyleLine(Element: HTMLElement, { text, color }: Line): void {
  Element.classList.toggle('list-columns', / {2,}\S/.test(text));
  Element.style.setProperty('--line-color', Color(color));
  Element.textContent = text || '\u00a0';
}

function Fold(Text: string): string {
  return Text.replace(/[A-Z]/g, (Letter) => Letter.toLowerCase());
}

export function PlainList(Title: HTMLElement, Body: HTMLElement, Model: PlainListSnapshot,
  Finish: (Result: IvanModalResult) => void): ModalView {
  const Apple = IsApplePlatform();
  const [Topic, ...Descriptions] = Model.description;
  StyleLine(Title, Topic);
  const Description = document.createElement('div');
  Description.className = 'list-description';
  if(Descriptions.length) {
    Description.tabIndex = 0;
    Description.setAttribute('role', 'region');
    Description.setAttribute('aria-label', 'List description');
  }
  for(const Line of Descriptions) {
    const Text = document.createElement('div');
    StyleLine(Text, Line);
    Description.append(Text);
  }

  const Search = document.createElement('input');
  Search.type = 'search';
  Search.maxLength = Model.filterLength;
  Search.setAttribute('aria-label', 'Filter entries');
  Search.placeholder = 'Filter entries…';
  const Scroll = document.createElement('div');
  Scroll.className = 'list-rows';
  Scroll.dataset.pointer = Model.mouse ? 'on' : 'off';
  Scroll.tabIndex = 0;
  Scroll.setAttribute('aria-label', 'List entries');
  Scroll.setAttribute('role', Model.selectable ? 'listbox' : 'region');
  Scroll.style.setProperty('--list-background', Color(Model.background));
  Scroll.style.setProperty('--list-selected', Color(Model.selectionColor));
  const Help = document.createElement('p');
  Help.className = 'history-hint history-help list-help';
  Help.tabIndex = 0;
  Search.hidden = Help.hidden = true;

  const Footer = document.createElement('div');
  Footer.className = 'list-footer';
  const Previous = document.createElement('button');
  const Next = document.createElement('button');
  Previous.type = Next.type = 'button';
  Previous.textContent = '‹ Prev';
  Next.textContent = 'Next ›';
  Previous.setAttribute('aria-label', 'Previous page');
  Next.setAttribute('aria-label', 'Next page');
  const Status = document.createElement('span');
  Status.setAttribute('aria-live', 'polite');
  Footer.append(Previous, Status, Next);
  Body.replaceChildren(Description, Search, Scroll, Help, Footer);

  let Filter = '';
  let Choices: Row[] = [];
  let Pages: Row[][] = [];
  let Selected = Model.selected;
  let Page = 0;
  let Active: HTMLElement | undefined;
  const Options = new Map<number, HTMLElement>();
  const Focus = () => Scroll.focus({ preventScroll: true });
  const State = () => ({ focus: Choices[Selected]?.id ?? -1, filter: Filter });
  const Choose = (Row: Row) => Finish({ kind: 'selected', entry: Row.id, ...State(), focus: Row.id });

  const Highlight = (Reveal: boolean) => {
    Active?.setAttribute('aria-selected', 'false');
    const Row = Choices[Selected];
    Active = Model.selectable && Row ? Options.get(Row.id) : undefined;
    if(Active) {
      Active.setAttribute('aria-selected', 'true');
      Scroll.setAttribute('aria-activedescendant', Active.id);
      if(Reveal)
        Active.scrollIntoView({ block: 'nearest' });
    } else
      Scroll.removeAttribute('aria-activedescendant');
    Help.textContent = `${Row ? `${Row.help || Row.text}\n\n` : ''}`
      + `Arrows: ${Model.selectable ? 'select' : 'page'} · Page Up/Down · Home/End · Space: next page or close\n`
      + 'Ctrl+F: filter · Ctrl+Delete: clear filter · Esc: close'
      + (Model.selectable ? ' · Enter: choose · Ctrl+C: copy entry' : '');
  };

  const Render = () => {
    Options.clear();
    const Content = document.createDocumentFragment();
    let Letter = 65;
    for(const Row of Pages[Page] ?? []) {
      const Line = document.createElement('div');
      StyleLine(Line, Row);
      Line.classList.add('list-row');
      Line.style.setProperty('--hanging', `${Row.margin}ch`);
      if(Model.selectable && Row.id >= 0) {
        Line.id = `list-entry-${Row.id}`;
        Line.dataset.entryId = String(Row.id);
        Line.setAttribute('role', 'option');
        Line.setAttribute('aria-selected', 'false');
        Options.set(Row.id, Line);
        if(Model.showKeys) {
          const Prefix = document.createElement('span');
          Prefix.className = 'list-letter';
          Prefix.textContent = `${String.fromCharCode(Letter++)}: `;
          Line.prepend(Prefix);
        }
      }
      Content.append(Line);
    }
    Scroll.replaceChildren(Content);
    Scroll.scrollTop = 0;
    Previous.disabled = Page === 0;
    Next.disabled = Page >= Pages.length - 1;
    Status.textContent = `${Filter ? `[Filter '${Filter}'] · ` : ''}`
      + `Page ${Page + 1}/${Pages.length} · Esc to close · F1 for help`;
    Highlight(Model.selectable !== 0);
  };

  const Apply = (Value: string) => {
    const Needle = Fold(Value);
    const Rows = Needle ? Model.rows.filter(Row => Row.id >= 0 && Fold(Row.text).includes(Needle))
      : Model.rows;
    if(!Rows.length)
      return false;
    Filter = Value;
    Choices = Rows.filter(Row => Row.id >= 0);
    Selected = Math.max(0, Math.min(Selected, Choices.length - 1));
    Pages = [];
    let Count = 0;
    let Current: Row[] = [];
    for(const Row of Rows) {
      Current.push(Row);
      if((Row.id >= 0 || !Choices.length) && ++Count === Model.pageLength) {
        Pages.push(Current);
        Count = 0;
        Current = [];
      }
    }
    if(Current.length) {
      const Last = Pages[Pages.length - 1];
      if(!Count && Last)
        Last.push(...Current);
      else
        Pages.push(Current);
    }
    Page = Model.selectable ? Math.floor(Selected / Model.pageLength) : 0;
    Render();
    return true;
  };
  if(!Apply(Model.filter))
    Apply('');

  const Select = (Index: number, Reveal = true) => {
    Selected = Index;
    const NewPage = Math.floor(Index / Model.pageLength);
    if(NewPage !== Page) {
      Page = NewPage;
      Render();
    } else
      Highlight(Reveal);
  };

  const Go = (To: number, Last = false) => {
    if(To < 0 || To >= Pages.length)
      return;
    if(Model.selectable && Choices.length) {
      Select(Last ? Choices.length - 1 : To * Model.pageLength);
      Scroll.scrollTop = Last ? Scroll.scrollHeight : 0;
    } else {
      Page = To;
      Render();
    }
  };
  const ScrollReading = (Direction: number, WholePage: boolean) => {
    if(Model.selectable)
      return false;
    const Max = Scroll.scrollHeight - Scroll.clientHeight;
    if(Direction < 0 ? Scroll.scrollTop <= 0 : Scroll.scrollTop >= Max - 1)
      return false;
    Scroll.scrollTop += Direction * (WholePage ? Scroll.clientHeight : 24);
    return true;
  };
  Previous.addEventListener('click', () => { Go(Page - 1); Focus(); });
  Next.addEventListener('click', () => { Go(Page + 1); Focus(); });

  if(Model.mouse) {
    const At = (E: Event) => {
      const Option = E.target instanceof Element ? E.target.closest<HTMLElement>('[data-entry-id]') : null;
      return Option ? Choices.findIndex(Row => Row.id === Number(Option.dataset.entryId)) : -1;
    };
    Scroll.addEventListener('pointermove', (E) => {
      if(E.pointerType === 'touch')
        return;
      const Index = At(E);
      if(Index >= 0 && Index !== Selected)
        Select(Index, false);
    });
    Scroll.addEventListener('click', (E) => {
      const Row = Choices[At(E)];
      if(Row)
        Choose(Row);
    });
    let LastWheel = -Infinity;
    Scroll.addEventListener('wheel', (E) => {
      if(E.ctrlKey || !E.deltaY || Math.abs(E.deltaX) > Math.abs(E.deltaY))
        return;
      const Down = E.deltaY > 0;
      const AtEdge = Down ? Scroll.scrollTop + Scroll.clientHeight >= Scroll.scrollHeight - 1
        : Scroll.scrollTop <= 0;
      if(!AtEdge)
        return;
      E.preventDefault();
      if(E.timeStamp - LastWheel >= 140)
        Go(Page + (Down ? 1 : -1));
      LastWheel = E.timeStamp;
    }, { passive: false });
  }

  const EndSearch = () => {
    Search.hidden = true;
    Focus();
  };
  return {
    focus() {
      Focus();
      Highlight(true);
    },
    middleClick: !!Model.mouse,
    dismiss: () => ({ kind: 'dismissed', ...State() }),
    key(E) {
      const [Code] = Translate(E, Apple).keys;
      if(Code === (Ctrl | 0x66)) {
        Search.value = Filter;
        Search.setCustomValidity('');
        Search.hidden = false;
        Search.focus();
        Search.select();
        return true;
      }
      if(Code === (Ctrl | Key.Delete)) {
        Apply('');
        EndSearch();
        return true;
      }
      if(E.key === 'F1') {
        if(!E.repeat) {
          Help.hidden = !Help.hidden;
          if(Help.hidden && E.target === Help)
            Focus();
        }
        return true;
      }
      if(E.target === Search) {
        if(E.key === 'Escape')
          EndSearch();
        else if(E.key === 'Enter') {
          if(Apply(Search.value))
            EndSearch();
          else {
            Search.setCustomValidity('No matching entries');
            Search.reportValidity();
            Search.setCustomValidity('');
          }
        } else
          return false;
        return true;
      }
      if((E.target === Description || E.target === Help)
         && (Code === Key.Up || Code === Key.Down || Code === Key.PageUp || Code === Key.PageDown
             || Code === Key.Home || Code === Key.End || Code === 32))
        return false;
      if(E.ctrlKey && E.key.toLowerCase() === 'c' && Model.selectable
         && window.getSelection()?.isCollapsed) {
        const Row = Choices[Selected];
        if(Row && navigator.clipboard)
          void navigator.clipboard.writeText(Row.text).catch(() => {});
        return !!Row;
      }
      if(Code === undefined || Code === Key.Tab
         || (E.target instanceof HTMLButtonElement && (Code === Key.Enter || Code === 32)))
        return false;

      if(Model.selectable && Code !== Key.Esc) {
        let Alternate: Row | undefined;
        for(const Row of Choices)
          if(Row.key === Code)
            Alternate = Row;
        const Letter = Code >= 65 && Code <= 90 ? Code - 65 : Code >= 97 && Code <= 122 ? Code - 97 : -1;
        const Choice = Alternate ?? (Model.showKeys && Letter >= 0 && Letter < Model.pageLength
          ? Choices[Page * Model.pageLength + Letter] : undefined);
        if(Choice) {
          if(!E.repeat)
            Choose(Choice);
          return true;
        }
        if(Choices.length) {
          if(Code === Key.Enter) {
            const Row = Choices[Selected];
            if(Row && !E.repeat)
              Choose(Row);
            return true;
          }
          if(Code === Key.Up || Code === Model.up || Code === Key.Down || Code === Model.down) {
            const Step = Code === Key.Up || Code === Model.up ? -1 : 1;
            Select((Selected + Step + Choices.length) % Choices.length);
            return true;
          }
        }
      }

      switch(Code) {
        case Key.Home:
          Go(0);
          return true;
        case Key.End:
        case Ctrl | Key.Left:
          Go(Pages.length - 1, true);
          return true;
        case Key.Up:
        case Key.PageUp:
          if(!ScrollReading(-1, Code === Key.PageUp))
            Go(Page - 1);
          return true;
        case 32:
          if(ScrollReading(1, true))
            return true;
          if(Page >= Pages.length - 1) {
            if(!E.repeat)
              Finish({ kind: 'finished', ...State() });
            return true;
          }
          Go(Page + 1);
          return true;
        case Key.Down:
        case Key.PageDown:
        case Ctrl | Key.Right:
          if(!ScrollReading(1, Code !== Key.Down))
            Go(Page + 1);
          return true;
        default:
          return false;
      }
    }
  };
}
