#ifdef IVAN_WASM_BROWSER

#include <emscripten.h>

#include "mapcompare.h"

EM_JS(int, IvanMapCompareFirst, (), {
  var Probe = globalThis.ivanMapCompare;
  return Probe ? Probe.firstRender() : -1;
});

EM_JS(int, IvanMapCompareBegin,
      (int Render, int W, int H, int TW, int TH, int Planes, int Dungeon, int Level,
       int CX, int CY, int X, int Y, int Width, int Height, const void* Reference), {
  var Probe = globalThis.ivanMapCompare;
  return Probe && Probe.begin(Render, W, H, TW, TH, Planes, Dungeon, Level, CX, CY,
                             X, Y, Width, Height, HEAPU16, Reference);
});

EM_JS(void, IvanMapCompareFlush, (), {
  var Probe = globalThis.ivanMapCompare;
  if(Probe) Probe.flush();
});

EM_JS(int, IvanMapCompareDraw,
      (const char* Op, int Source, int Dest, int SX, int SY, int X, int Y, int W, int H,
       unsigned Arg, unsigned Color, unsigned Custom, int SW, int SH,
       const void* Image, const void* Alpha, const void* Priority), {
  var Probe = globalThis.ivanMapCompare;
  return Probe && Probe.draw(UTF8ToString(Op), Source, Dest, SX, SY, X, Y, W, H, Arg, Color,
                            Custom, SW, SH, Image, Alpha, Priority, HEAPU8);
});

EM_JS(int, IvanMapCompareCut, (const char* Reason), {
  var Probe = globalThis.ivanMapCompare;
  return Probe && Probe.cut(UTF8ToString(Reason));
});

EM_JS(void, IvanMapCompareEnd, (const void* Reference), {
  var Probe = globalThis.ivanMapCompare;
  if(Probe) Probe.end(HEAPU16, Reference);
});

namespace
{
  const bitmap* Map;
  const bitmap* Tile;

  int Role(const bitmap* Bitmap)
  {
    return Bitmap == Map ? 1 : Bitmap == Tile ? 2 : 0;
  }

  template<class T> const void* Pixels(T** Plane)
  {
    return Plane ? Plane[0] : nullptr;
  }
}

bool mapcompare::Active = false;

bool mapcompare::Wanted(ulong Render)
{
  static const int First = IvanMapCompareFirst();
  return First >= 0 && Render >= ulong(First) && Render - ulong(First) < 3;
}

void mapcompare::Begin(ulong Render, const bitmap* MapBitmap, const bitmap* TileBitmap,
                       int Dungeon, int Level, v2 Camera, v2 Origin, v2 Extent)
{
  Map = MapBitmap;
  Tile = TileBitmap;
  const v2 Size = Map->GetSize(), TileSize = Tile->GetSize();
  Active = IvanMapCompareBegin(Render, Size.X, Size.Y, TileSize.X, TileSize.Y,
                              (Tile->GetPriorityMap() ? 1 : 0) | (Map->GetPriorityMap() ? 2 : 0), Dungeon, Level,
                              Camera.X, Camera.Y, Origin.X, Origin.Y, Extent.X, Extent.Y,
                              Pixels(Map->GetImage()));
}

void mapcompare::Flush()
{
  IvanMapCompareFlush();
}

void mapcompare::Draw(const char* Op, const bitmap* Source, const bitmap* Dest,
                      v2 Src, v2 Dst, v2 Size, unsigned Arg, unsigned Color, unsigned Custom)
{
  const int From = Role(Source);
  const bitmap* External = From ? nullptr : Source;
  const v2 SourceSize = Source ? Source->GetSize() : v2(0, 0);
  Active = IvanMapCompareDraw(Op, From, Role(Dest), Src.X, Src.Y, Dst.X, Dst.Y,
                             Size.X, Size.Y, Arg, Color, Custom, SourceSize.X, SourceSize.Y,
                             External ? Pixels(External->GetImage()) : nullptr,
                             External ? Pixels(External->GetAlphaMap()) : nullptr,
                             External ? Pixels(External->GetPriorityMap()) : nullptr);
}

void mapcompare::Cut(const char* Reason)
{
  Active = IvanMapCompareCut(Reason);
}

bool mapcompare::IsTile(const bitmap* Bitmap)
{
  return Bitmap == Tile;
}

void mapcompare::End()
{
  IvanMapCompareEnd(Pixels(Map->GetImage()));
  Active = false;
}

#endif
