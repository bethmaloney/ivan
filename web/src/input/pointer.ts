type Point = [x: number, y: number];
type Sample = [...Point, buttons: number];
type Entry = [...Point, button: number, wheel: number];

const Queue: Entry[] = [];
const Outside: Point = [-1, -1];

let Position = Outside;
let Buttons = 0;
let Touch: number | undefined;
let WheelRemainder = 0;

export function Next(): Entry | undefined {
  return Queue.shift();
}

export function State(): Sample {
  return [...Position, Buttons | (Touch === undefined ? 0 : 1)];
}

export function Discard(): void {
  Queue.length = 0;
}

export function Reset(): void {
  Discard();
  Buttons = 0;
  Touch = undefined;
  Position = Outside;
  WheelRemainder = 0;
}

export function Install(Canvas: HTMLCanvasElement, Enabled: () => boolean): void {
  function Locate(E: MouseEvent): Point {
    const Box = Canvas.getBoundingClientRect();
    const X = E.clientX - Box.left;
    const Y = E.clientY - Box.top;

    return X >= 0 && Y >= 0 && X < Box.width && Y < Box.height
      ? [X / Box.width, Y / Box.height] : Outside;
  }

  function Move(To: Point): void {
    if(To === Outside || (To[0] === Position[0] && To[1] === Position[1]))
      return;

    Position = To;
    const Last = Queue[Queue.length - 1];
    const Motion: Entry = [...To, 0, 0];

    if(Last && Last[2] === 0 && Last[3] === 0)
      Queue[Queue.length - 1] = Motion;
    else
      Queue.push(Motion);
  }

  Canvas.addEventListener('pointerleave', (E) => {
    if(E.pointerType !== 'touch')
      Position = Outside;
  });

  // Mouse events report each button of a chord; pointerdown/up report the first/last.
  Canvas.addEventListener('mousedown', (E) => {
    if(Enabled() && E.button >= 0 && E.button < 3)
      Buttons |= 1 << E.button;
  });

  document.addEventListener('mouseup', (E) => {
    if(!Enabled() || E.button < 0 || E.button >= 3)
      return;

    const Mask = 1 << E.button;
    const WasDown = Buttons & Mask;
    Buttons &= ~Mask;

    if(!WasDown || E.target !== Canvas)
      return;

    const To = Locate(E);

    if(To !== Outside) {
      Queue.push([...To, E.button + 1, 0]);
      E.preventDefault();
    }
  });

  // SDL supplied one emulated left button for the primary touch.
  Canvas.addEventListener('pointerdown', (E) => {
    if(!Enabled() || E.pointerType !== 'touch' || !E.isPrimary)
      return;

    Touch = E.pointerId;
    E.preventDefault();
    Move(Locate(E));
  });

  // A dialog close can retarget pointerenter without any motion.
  Canvas.addEventListener('pointermove', (E) => {
    if(Enabled() && (E.pointerType !== 'touch' || E.pointerId === Touch)) {
      const To = Locate(E);

      if(To === Outside)
        Position = Outside;
      else
        Move(To);
    }
  });

  Canvas.addEventListener('pointerup', (E) => {
    if(!Enabled() || E.pointerId !== Touch)
      return;

    Touch = undefined;
    const To = Locate(E);

    if(To !== Outside && document.elementFromPoint(E.clientX, E.clientY) === Canvas) {
      Move(To);
      Queue.push([...To, 1, 0]);
    }

    Position = Outside;
  });

  function Cancel(E: PointerEvent): void {
    if(E.pointerId === Touch) {
      Touch = undefined;
      Position = Outside;
    }
  }

  Canvas.addEventListener('pointercancel', Cancel);
  Canvas.addEventListener('lostpointercapture', Cancel);

  Canvas.addEventListener('wheel', (E) => {
    if(!Enabled())
      return;

    E.preventDefault();
    const To = Locate(E);

    if(To === Outside)
      return;

    // Keep SDL's units, direction and fractional wheel accumulation.
    const Mode = E.deltaMode;
    const Delta = -E.deltaY * (Mode === 1 ? 1 / 3 : Mode === 2 ? 80 : 1 / 100);

    if(Delta && WheelRemainder && Math.sign(Delta) !== Math.sign(WheelRemainder))
      WheelRemainder = 0;

    WheelRemainder += Delta;
    const Steps = Math.trunc(WheelRemainder);
    WheelRemainder -= Steps;

    if(Steps)
      Queue.push([...To, 0, Steps]);
  }, { passive: false });

  addEventListener('blur', () => {
    Buttons = 0;
    Touch = undefined;
    Position = Outside;
  });
}
