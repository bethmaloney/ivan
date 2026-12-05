import * as Query from '../platform/query.ts';
import { Available, Selected } from './setting.ts';
import type { Runtime } from './compare.ts';
import type { Install as InstallView } from './view.ts';

type View = ReturnType<typeof InstallView>;
export type ViewBridge = Omit<View, 'stream'>;

export const Idle: ViewBridge = {
  tracking: () => false,
  profile: () => false,
  present: () => {},
  stats: () => ({ enabled: false, visible: false, failure: null, driver: null, renders: 0, presents: 0,
                  crop: null, frames: [] })
};

function LoadMap(): Promise<typeof import('./view.ts')> {
  const Path = './ivan-map-view.mjs';
  return import(Path);
}

export function Start(Use: (View: View) => void, UseProbe: (Runtime: Runtime) => void): void {
  const Button = document.querySelector<HTMLButtonElement>('#webgl-map')!;
  const Allowed = Available();
  const Profile = Query.Setting('mapprofile') === 'on';
  const Enabled = Allowed && Selected();

  async function Load(Event?: MouseEvent): Promise<void> {
    if(Event?.detail)
      document.getElementById('canvas')?.focus();
    Button.disabled = true;
    try {
      const Map = await LoadMap();
      Use(Map.Install(!!Event));
      Button.onclick = null;
    } catch(Error_) {
      Button.disabled = !Allowed;
      Button.title = `Using SDL: ${Error_}`;
    }
  }

  Button.disabled = !Allowed;
  Button.setAttribute('aria-pressed', String(Enabled));
  const Probe = Query.Setting('mapcompare');
  if(Probe !== null && Probe !== 'off') {
    const Registered = Module.preRun;
    const Hooks = typeof Registered === 'function' ? [Registered] : Registered ?? [];
    Hooks.push(() => {
      const { addRunDependency: Hold, removeRunDependency: Resume } = Module;
      if(Hold && Resume)
        Hold('ivan-map-probe');
      void LoadMap().then(UseProbe).catch(Error_ => {
        console.warn('ivanMapCompare:', Error_);
      }).finally(() => {
        if(Hold && Resume)
          Resume('ivan-map-probe');
      });
    });
    Module.preRun = Hooks;
    return;
  }
  Button.onclick = Load;
  if(Enabled || Profile)
    void Load();
}
