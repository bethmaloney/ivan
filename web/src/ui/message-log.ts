import * as Query from '../platform/query.ts';

interface Snapshot {
  anchor: number;
  rows: { time: string; text: string; color: number }[];
}

function Color(Value: number): string {
  // Raise the floor for thin DOM glyphs without flattening the age ramp.
  const Readable = (Channel: number) => 105 + Math.round(Channel * 150 / 255);
  return `rgb(${Readable((Value >> 8) & 0xf8)} ${Readable((Value >> 3) & 0xfc)} ${Readable((Value << 3) & 0xf8)})`;
}

export function Install(): IvanMessageLog | undefined {
  const Region = document.getElementById('message-log');
  if(!Region || !Query.Enabled('page'))
    return;

  const FitLines = () => {
    for(const Line of Region.children) {
      const Text = Line.firstElementChild as HTMLElement;
      const Width = Text.offsetWidth;
      // Keep each legacy row intact even if proportional glyphs run wider.
      Text.style.transform = Width > Line.clientWidth
        ? `scaleX(${Line.clientWidth / Width})` : '';
    }
  };

  new ResizeObserver(FitLines).observe(Region);
  document.fonts.addEventListener('loadingdone', FitLines);

  return {
    show(Json, X, Y, Width, Height, ScreenWidth, ScreenHeight) {
      const { anchor, rows } = JSON.parse(Json) as Snapshot;
      const Lines = rows.map(({ time, text, color }) => {
        const Line = document.createElement('div');
        const Text = document.createElement('span');
        Text.className = 'message-text';
        Line.className = 'message-row';
        Line.style.color = Color(color);
        const Prefix = time || /^ +/.exec(text)?.[0];
        if(Prefix) {
          const Clock = document.createElement('span');
          Clock.className = 'message-clock';
          Clock.textContent = Prefix;
          Text.append(Clock);
        }
        Text.append(time ? text : text.slice(Prefix?.length ?? 0));
        Line.append(Text);
        return Line;
      });
      Region.replaceChildren(...Lines);
      Region.dataset.anchor = String(anchor);
      Region.style.left = `${100 * X / ScreenWidth}%`;
      Region.style.top = `${100 * Y / ScreenHeight}%`;
      Region.style.width = `${100 * Width / ScreenWidth}%`;
      Region.style.height = `${100 * Height / ScreenHeight}%`;
      Region.style.setProperty('--log-width', String(Width));
      Region.style.setProperty('--log-height', String(Height));
      Region.hidden = false;
      FitLines();
    },
    hide() {
      Region.hidden = true;
      Region.replaceChildren();
      delete Region.dataset.anchor;
    }
  };
}
