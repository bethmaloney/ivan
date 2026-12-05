import * as Query from '../platform/query.ts';
import { FitLines } from './overlay.ts';

interface Snapshot {
  name: string;
  rows: { row: number; color: number; label: string; value?: string; base?: number }[];
}

function Color(Value: number): string {
  return `rgb(${Math.round((Value >> 11) * 255 / 31)} ${Math.round((Value >> 5 & 63) * 255 / 63)} ${Math.round((Value & 31) * 255 / 31)})`;
}

export function Install(): IvanPlayerHUD | undefined {
  const Stats = document.getElementById('player-stats');
  const Name = document.getElementById('player-name');
  const NameText = Name?.firstElementChild;
  if(!Stats || !Name || !NameText || !Query.Enabled('page') || !Query.Enabled('hud'))
    return;

  const Fit = FitLines(Stats);

  return {
    show(Json, PanelWidth, X, Y, Width, Height, ScreenWidth, ScreenHeight) {
      const { name, rows } = JSON.parse(Json) as Snapshot;
      const First = rows[0]!.row;
      const Count = rows[rows.length - 1]!.row - First + 1;
      Stats.style.cssText = `width:${100 * PanelWidth / ScreenWidth}%;--hud-width:${PanelWidth};`
        + `--hud-height:${ScreenHeight};--hud-first:${First};--hud-rows:${Count}`;
      Name.style.cssText = `left:${100 * X / ScreenWidth}%;top:${100 * Y / ScreenHeight}%;`
        + `width:${100 * Width / ScreenWidth}%;height:${100 * Height / ScreenHeight}%;--name-height:${Height}`;
      NameText.textContent = name;
      Stats.replaceChildren(...rows.map(({ row, color, label, value, base }) => {
        const Line = document.createElement('div');
        const Text = document.createElement('span');
        Line.style.setProperty('--hud-row', String(row - First));
        Text.style.color = Color(color);
        Text.textContent = value === undefined ? label : label.padEnd(5) + (label.length >= 5 ? ' ' : '') + value;
        if(base !== undefined) {
          const Base = document.createElement('span');
          Base.className = 'hud-base';
          Base.textContent = ' ' + base;
          Text.append(Base);
        }
        Line.append(Text);
        return Line;
      }));
      Name.hidden = !name;
      Stats.hidden = false;
      Fit();
    },
    hide() {
      Name.hidden = Stats.hidden = true;
      Stats.replaceChildren();
      NameText.textContent = '';
    }
  };
}
