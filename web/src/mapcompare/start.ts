import * as Query from '../platform/query.ts';
import { Available, Selection } from './setting.ts';
import { Show } from './status.ts';
import type { MapTelemetry } from '../analytics/map.ts';
import type { Runtime } from './compare.ts';
import type { Status } from './status.ts';
import type { Install as InstallView } from './view.ts';

type View = ReturnType<typeof InstallView>;
export type ViewBridge = Omit<View, 'stream'>;

function LoadMap(): Promise<typeof import('./view.ts')> {
  const Path = './ivan-map-view.mjs';
  return import(Path);
}

export function Start(Use: (View: View) => void, UseProbe: (Runtime: Runtime) => void,
                      Telemetry?: MapTelemetry): ViewBridge {
  const Button = document.querySelector<HTMLButtonElement>('#webgl-map')!;
  const Allowed = Available();
  const Profile = Query.Setting('mapprofile') === 'on';
  const Choice = Allowed ? Selection() : null;
  const Enabled = Choice === 'on';
  if(IVAN_POSTHOG_KEY && Choice === 'off')
    Telemetry?.fallback('opt_out');
  let State: Status = Allowed ? 'off' : 'unavailable';
  let Reason = Allowed ? null : 'Visible map is disabled in this page mode';
  let Failure: string | null = null;
  let Requested = Enabled;
  const Bridge: ViewBridge = {
    tracking: () => false,
    visible: () => false,
    profile: () => IVAN_POSTHOG_KEY ? Telemetry?.active() ?? false : false,
    present: IVAN_POSTHOG_KEY && Telemetry
      ? (_Compatible, _Mask, Upload, Submit, _Frame, Renders = 0) => Telemetry.present(Renders, false, Upload, Submit)
      : () => {},
    stats: () => ({ enabled: Requested, status: State, reason: Reason, visible: false, failure: Failure,
                    driver: null, renders: 0, presents: 0, crop: null, frames: [],
                    backdrop: { resets: 0, copiedPixels: 0, skippedPixels: 0 } })
  };

  async function Load(Event?: MouseEvent): Promise<void> {
    if(Event?.detail)
      document.getElementById('canvas')?.focus();
    Button.disabled = true;
    Requested = Enabled || !!Event;
    if(Requested) {
      Failure = null;
      State = 'loading';
      Reason = 'Loading the map module; SDL is still active';
      Show(State, Reason);
    }
    try {
      const Map = await LoadMap();
      Use(Map.Install(!!Event, IVAN_POSTHOG_KEY ? Telemetry : undefined));
      Button.onclick = null;
    } catch(Error_) {
      Button.disabled = !Allowed;
      Failure = Reason = `Could not load the WebGL map module (${String(Error_)})`;
      State = 'failed';
      if(IVAN_POSTHOG_KEY)
        Telemetry?.fallback('load_failure');
      Show(State, Reason);
    }
  }

  Button.disabled = !Allowed;
  Button.setAttribute('aria-pressed', String(Enabled));
  Show(State, Reason);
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
    return Bridge;
  }
  Button.onclick = Load;
  if(Enabled || Profile)
    void Load();
  return Bridge;
}
