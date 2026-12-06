import * as Query from '../platform/query.ts';

const Setting = 'ivan.webglMap';

export function Available(): boolean {
  const Probe = Query.Setting('mapcompare');
  return Query.Enabled('page') && !Query.Present('headless') && (Probe === null || Probe === 'off');
}

export function Selection(): 'on' | 'off' | null {
  const Choice = Query.Setting('webgl');
  if(Choice === 'on' || Choice === 'off')
    return Choice;
  const Default = Query.Present('replay') ? null : 'on';
  try {
    const Saved = localStorage.getItem(Setting);
    return Saved === 'on' || Saved === 'off' ? Saved : Default;
  } catch {
    return Default;
  }
}

export function Select(Enabled: boolean): void {
  try {
    localStorage.setItem(Setting, Enabled ? 'on' : 'off');
  } catch {
    // The live setting still works if this browser blocks persistence.
  }
  const URL_ = new URL(location.href);
  if(URL_.searchParams.has('webgl')) {
    URL_.searchParams.delete('webgl');
    history.replaceState(history.state, '', URL_);
  }
}
