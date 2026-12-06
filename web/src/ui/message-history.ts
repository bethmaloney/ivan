import { MessageColor, type MessageRow } from './message-log.ts';
import type { ModalView } from './modal.ts';

interface Snapshot {
  rows: (MessageRow & { id: number })[];
}

let Filter = '';

export function MessageHistory(Body: HTMLElement, Json: string,
  Finish: (Result: 'dismissed') => void): ModalView {
  const { rows } = JSON.parse(Json) as Snapshot;
  const Scroll = document.createElement('div');
  const Search = document.createElement('input');
  const Help = document.createElement('p');
  const Status = document.createElement('p');
  Scroll.className = 'history-rows';
  Scroll.tabIndex = 0;
  Scroll.setAttribute('role', 'region');
  Scroll.setAttribute('aria-label', 'History entries');
  Search.type = 'search';
  Search.setAttribute('aria-label', 'Filter messages');
  Search.placeholder = 'Filter messages…';
  Search.hidden = Help.hidden = true;
  Help.className = 'history-hint history-help';
  Status.className = 'history-hint';
  Help.textContent = 'Down / Page Down: older · Up / Page Up: newer · Home: newest · End: oldest'
    + ' · Space: older or close · Ctrl+F: filter · Ctrl+Delete: clear filter';
  Body.replaceChildren(Search, Scroll, Help, Status);

  const Lines = rows.map(({ id, time, text, color }) => {
    const Line = document.createElement('div');
    Line.dataset.entryId = String(id);
    Line.style.color = MessageColor(color);
    const Prefix = time || /^ +/.exec(text)?.[0];
    if(Prefix) {
      const Clock = document.createElement('span');
      Clock.className = 'message-clock';
      Clock.textContent = Prefix;
      Line.append(Clock);
    }
    Line.append(time ? text : text.slice(Prefix?.length ?? 0));
    return Line;
  });

  const Focus = () => Scroll.focus({ preventScroll: true });
  const Newest = () => { Scroll.scrollTop = Scroll.scrollHeight; };
  const Apply = (FilterText: string) => {
    const Needle = FilterText.toLowerCase();
    const Visible = Lines.filter(Line => Line.textContent.toLowerCase().includes(Needle));
    if(!Visible.length)
      return false;
    Filter = FilterText;
    Scroll.replaceChildren(...Visible);
    Status.textContent = Filter
      ? `- Filtered: ${Visible.length} of ${Lines.length} entries (Press F1 for help) -`
      : '- Esc to close (Press F1 for help) -';
    Newest();
    return true;
  };
  if(!Apply(Filter))
    Apply('');

  const EndSearch = () => {
    Search.hidden = true;
    Focus();
  };

  return {
    dismiss: () => 'dismissed',
    focus() {
      Focus();
      Newest();
    },
    key(E) {
      if(E.ctrlKey && E.key.toLowerCase() === 'f') {
        Search.value = Filter;
        Search.setCustomValidity('');
        Search.hidden = false;
        Search.focus();
        Search.select();
        return true;
      }
      if(E.ctrlKey && E.key === 'Delete') {
        Apply('');
        EndSearch();
        return true;
      }
      if(E.key === 'F1') {
        if(!E.repeat)
          Help.hidden = !Help.hidden;
        return true;
      }
      if(E.target === Search) {
        if(E.key === 'Escape') {
          EndSearch();
          return true;
        }
        if(E.key === 'Enter') {
          if(Apply(Search.value))
            EndSearch();
          else {
            Search.setCustomValidity('No matching messages');
            Search.reportValidity();
            Search.setCustomValidity('');
          }
          return true;
        }
        return false;
      }

      // The old history pages run in reverse, although text on each page reads normally.
      const Key = E.ctrlKey && E.key === 'ArrowLeft' ? 'End'
        : E.ctrlKey && E.key === 'ArrowRight' ? 'PageDown' : E.key;
      switch(Key) {
        case ' ':
          if(E.target instanceof HTMLButtonElement)
            return false;
          if(Scroll.scrollTop <= 0) {
            if(!E.repeat)
              Finish('dismissed');
            return true;
          }
          // falls through
        case 'ArrowDown':
        case 'PageDown':
          Scroll.scrollTop -= Scroll.clientHeight;
          return true;
        case 'ArrowUp':
        case 'PageUp':
          Scroll.scrollTop += Scroll.clientHeight;
          return true;
        case 'Home':
          Newest();
          return true;
        case 'End':
          Scroll.scrollTop = 0;
          return true;
        default:
          return false;
      }
    }
  };
}
