import * as Query from '../platform/query.ts';

interface Snapshot {
  anchor: number;
  rows: { time: string; text: string; color: number }[];
}

function Color(Value: number): string {
  // The log's white/gray ramp is neutral; use its highest-precision channel.
  const Tone = 105 + Math.round(((Value >> 3) & 0xfc) * 150 / 255);
  return `rgb(${Tone} ${Tone} ${Tone})`;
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
      Region.style.cssText = `left:${100 * X / ScreenWidth}%;top:${100 * Y / ScreenHeight}%;`
        + `width:${100 * Width / ScreenWidth}%;height:${100 * Height / ScreenHeight}%;`
        + `--log-width:${Width};--log-height:${Height}`;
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
