import { Renderer } from '../src/mapcompare/renderer.ts';
import type { Control, Draw, Rect } from '../src/mapcompare/renderer.ts';

export function Probe(Mode: Control) {
  const Size = [4, 1] as const;
  const Crop: Rect = [0, 0, ...Size];
  const Heap = new Uint8Array(40);
  const RGB = new Uint16Array(Heap.buffer);
  const Green = 0x07e0, Blue = 0x001f, Key = 0xf81f;
  RGB.set([Green, Green, Green, Green], 4);
  RGB.set([Blue, Blue, Blue, Key], 8);
  Heap.set([0x88, 0x88, 0x88, 0x88, 0x77, 0x87, 0x78, 0xff, 255, 255, 255, 255], 24);

  const GL = new Renderer(Size, Size, true, Mode);
  const Base: Draw = {
    op: 'fillpri', source: 0, dest: 2, src: [0, 0], dst: Crop, arg: 0x808080,
    color: Key, custom: 0, sourceSize: Size, image: 0, alpha: 0, priority: 0
  };
  try {
    GL.begin(Crop);
    GL.draw(Base, Heap);
    GL.draw({ ...Base, op: 'pri', image: 8, priority: 24 }, Heap);
    GL.draw({ ...Base, op: 'alphapri', image: 16, priority: 28, alpha: 32 }, Heap);
    GL.draw({ ...Base, op: 'fastpos', source: 2, dest: 1 }, Heap);
    const Output = GL.read(Crop);
    return Array.from({ length: Size[0] }, (_, I) => [Output[I * 4], Output[I * 4 + 2]]);
  } finally {
    GL.close();
  }
}
