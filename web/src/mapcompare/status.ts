export type Status = 'off' | 'unavailable' | 'loading' | 'idle' | 'active' | 'software' | 'failed';

const Labels: Record<Status, string> = {
  off: 'WebGL off · software frame',
  unavailable: 'WebGL unavailable',
  loading: 'WebGL loading · software frame',
  idle: 'WebGL on · waiting for a map',
  active: 'WebGL map active',
  software: 'WebGL paused · software frame',
  failed: 'Using software frame'
};

export function Show(State: Status, Reason: string | null): void {
  const Line = document.getElementById('webgl-status');
  if(!Line)
    return;
  const Text = (State === 'failed' || State === 'unavailable') && Reason ? `${Labels[State]}: ${Reason}` : Labels[State];
  if(Line.textContent !== Text)
    Line.textContent = Text;
  if(Line.title !== (Reason ?? ''))
    Line.title = Reason ?? '';
}
