#ifdef IVAN_WASM_BROWSER

#include <emscripten.h>
#include <algorithm>
#include <cstring>
#include <vector>

#include "drawlist.h"
#include "mapcompare.h"
#include "mapview.h"

EM_JS(int, IvanMapCompareFirst, (), {
  var Probe = globalThis.ivanMapCompare;
  return Probe ? Probe.firstRender() : -1;
});

EM_JS(int, IvanMapCompareBegin,
      (int Render, int W, int H, int TW, int TH, int Planes, int World,
       int X, int Y, int Width, int Height), {
  var Probe = globalThis.ivanMapCompare;
  return Probe && Probe.begin(Render, W, H, TW, TH, Planes, World, X, Y, Width, Height);
});

EM_JS(void, IvanMapCompareFlush, (), {
  var Probe = globalThis.ivanMapCompare;
  if(Probe) Probe.flush();
});

EM_JS(int, IvanMapCompareDraw,
      (const char* Op, int Source, int Dest, int SX, int SY, int X, int Y, int W, int H,
       unsigned Arg, unsigned Color, unsigned Custom, int SW, int SH,
       const void* Image, const void* Alpha, const void* Priority, int Backing), {
  var Probe = globalThis.ivanMapCompare;
  return Probe && Probe.draw(UTF8ToString(Op), Source, Dest, SX, SY, X, Y, W, H, Arg, Color,
                            Custom, SW, SH, Image, Alpha, Priority, HEAPU8, Backing);
});

EM_JS(int, IvanMapCompareCut, (const char* Reason), {
  var Probe = globalThis.ivanMapCompare;
  return Probe && Probe.cut(UTF8ToString(Reason));
});

EM_JS(void, IvanMapCompareEnd, (const void* Reference), {
  var Probe = globalThis.ivanMapCompare;
  if(Probe) Probe.end(HEAPU16, Reference);
});

EM_JS(void, IvanMapCompareEffect,
      (const char* Kind, int X, int Y, const v2* Points, int Count, unsigned Color, const void* Reference), {
  var Probe = globalThis.ivanMapCompare;
  if(Probe) Probe.effect(UTF8ToString(Kind), X, Y, HEAP32.subarray(Points >>> 2, (Points >>> 2) + 2 * Count),
                         Color, HEAPU16, Reference);
});

EM_JS(void, IvanMapCompareFinish, (int Renders, int Commands), {
  var Probe = globalThis.ivanMapCompare;
  if(Probe) Probe.finish(Renders, Commands);
});

EM_JS(int, IvanMapViewTracking, (), {
  var View = globalThis.ivanMapView;
  return View && View.tracking();
});

EM_JS(int, IvanMapViewVisible, (), {
  var View = globalThis.ivanMapView;
  return View && View.visible();
});

EM_JS(int, IvanMapViewProfile, (), {
  var View = globalThis.ivanMapView;
  return View && View.profile();
});

EM_JS(void, IvanMapViewPresent,
      (int Compatible, const void* Mask, int Length, double Upload, double Submit, double Frame,
       unsigned Renders, unsigned Backdrops, double BackdropCopied, double BackdropSkipped, double Page), {
  var View = globalThis.ivanMapView;
  if(View) View.present(Compatible, HEAPU8.subarray(Mask >>> 0, (Mask >>> 0) + Length),
                        Upload, Submit, Frame, Renders >>> 0, Backdrops >>> 0, BackdropCopied, BackdropSkipped, Page);
});

namespace
{
  const bitmap* Map;
  const bitmap* Tile;
  v2 MapOrigin, MapExtent;
  std::vector<unsigned char> SoftwareCoverage;
  bool MirrorBacking;
  bool FullyCovered;
  unsigned Backdrops;
  double BackdropCopied, BackdropSkipped;

  int Role(const bitmap* Bitmap)
  {
    return Bitmap == Map ? 1 : Bitmap == Tile ? 2 : 0;
  }

  template<class T> const void* Pixels(T** Plane)
  {
    return Plane ? Plane[0] : nullptr;
  }

  bool SendDraw(const char* Op, const bitmap* Source, const bitmap* Dest,
                v2 Src, v2 Dst, v2 Size, unsigned Arg, unsigned Color, unsigned Custom, int Backing)
  {
    const int From = Role(Source);
    const bitmap* External = From ? nullptr : Source;
    const v2 SourceSize = Source ? Source->GetSize() : v2(0, 0);
    return IvanMapCompareDraw(Op, From, Role(Dest), Src.X, Src.Y, Dst.X, Dst.Y,
                              Size.X, Size.Y, Arg, Color, Custom, SourceSize.X, SourceSize.Y,
                              External ? Pixels(External->GetImage()) : nullptr,
                              External ? Pixels(External->GetAlphaMap()) : nullptr,
                              External ? Pixels(External->GetPriorityMap()) : nullptr, Backing);
  }
}

bool mapcompare::Active = false;
const bitmap* mapview::CoverageTarget = nullptr;

void mapview::Mark(int X, int Y, int W, int H)
{
  if(FullyCovered)
    return;

  const int Left = std::max(X - MapOrigin.X, 0);
  const int Top = std::max(Y - MapOrigin.Y, 0);
  const int Right = std::min(X + W - MapOrigin.X, MapExtent.X);
  const int Bottom = std::min(Y + H - MapOrigin.Y, MapExtent.Y);
  if(Left >= Right || Top >= Bottom)
    return;
  FullyCovered = Left == 0 && Right == MapExtent.X && Top == 0 && Bottom == MapExtent.Y;
  if(!FullyCovered)
    for(int Row = Top; Row < Bottom; ++Row)
      std::fill_n(SoftwareCoverage.data() + Row * MapExtent.X + Left, Right - Left, 255);
}

void mapview::CoverAll(const bitmap* Target)
{
  if(Target && Target == CoverageTarget)
    FullyCovered = true;
}

void mapview::Present(bool Compatible, double Upload, double Submit, double Page, double Frame, ulong Renders)
{
  IvanMapViewPresent(Compatible && CoverageTarget && !FullyCovered, SoftwareCoverage.data(),
                     SoftwareCoverage.size(), Upload, Submit, Frame, Renders,
                     Backdrops, BackdropCopied, BackdropSkipped, Page);
}

bool mapview::Profile()
{
  return IvanMapViewProfile();
}

bool mapcompare::Wanted(ulong Render)
{
  const int First = IvanMapCompareFirst();
  MirrorBacking = First == -2;
  if(!MirrorBacking)
    mapview::CoverageTarget = nullptr;
  return MirrorBacking || (First >= 0 && Render >= ulong(First) && Render - ulong(First) < 3);
}

void mapcompare::Begin(ulong Render, const bitmap* MapBitmap, const bitmap* TileBitmap,
                       bool World, v2 Origin, v2 Extent)
{
  Map = MapBitmap;
  Tile = TileBitmap;
  MapOrigin = Origin;
  MapExtent = Extent;
  mapview::CoverageTarget = nullptr;
  const v2 Size = Map->GetSize(), TileSize = Tile->GetSize();
  Active = IvanMapCompareBegin(Render, Size.X, Size.Y, TileSize.X, TileSize.Y,
                              (Tile->GetPriorityMap() ? 1 : 0) | (Map->GetPriorityMap() ? 2 : 0),
                              World, Origin.X, Origin.Y, Extent.X, Extent.Y);
}

void mapcompare::Flush()
{
  IvanMapCompareFlush();
}

void mapcompare::Draw(const char* Op, const bitmap* Source, const bitmap* Dest,
                      v2 Src, v2 Dst, v2 Size, unsigned Arg, unsigned Color, unsigned Custom)
{
  Active = SendDraw(Op, Source, Dest, Src, Dst, Size, Arg, Color, Custom, false);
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
  if(Active)
    IvanMapCompareEnd(Pixels(Map->GetImage()));
  Active = false;
  if(IvanMapViewTracking())
  {
    SoftwareCoverage.assign(MapExtent.X * MapExtent.Y, 0);
    FullyCovered = false;
    mapview::CoverageTarget = Map;
  }
}

bool mapcompare::TrackingBacking(const bitmap* Bitmap)
{
  return MirrorBacking && !Active && Bitmap == Map;
}

void mapcompare::ResetBackdrop(const bitmap* Background, bitmap* Target, v2 Left, v2 Right, v2 Origin, v2 Extent)
{
  const v2 Zero(0, 0);
  const bool Mirrored = TrackingBacking(Target)
    && SendDraw("fast", Background, Target, Zero, Zero, Zero, 0, 0, 0, 1)
    && SendDraw("rect", nullptr, Target, Zero, Left, Right, 0, DARK_GRAY, 1, 1)
    && SendDraw("fill", nullptr, Target, Zero, Origin, Extent, 0, BLACK, 0, 1);

  const v2 Size = Background->GetSize(), End = Origin + Extent;
  int Skipped = 0;
  if(Mirrored && IvanMapViewVisible() && !drawlist::Active() && Background != Target && Size == Target->GetSize()
     && Extent.X > 0 && Extent.Y > 0 && Origin.X >= 0 && Origin.Y >= 0 && End.X <= Size.X && End.Y <= Size.Y)
  {
    // The outline only writes, and the clear overwrites the entire interior before any read or present.
    mapview::Cover(Target, 0, 0, Size.X, Size.Y);
    auto* Dst = Target->GetImage()[0];
    const auto* Src = Background->GetImage()[0];
    const size_t Pixel = sizeof(*Src);
    std::memcpy(Dst, Src, size_t(Origin.Y) * Size.X * Pixel);
    for(int Y = Origin.Y; Y < End.Y; ++Y)
    {
      const size_t Row = size_t(Y) * Size.X;
      std::memcpy(Dst + Row, Src + Row, Origin.X * Pixel);
      std::memcpy(Dst + Row + End.X, Src + Row + End.X, (Size.X - End.X) * Pixel);
    }
    const size_t Bottom = size_t(End.Y) * Size.X;
    std::memcpy(Dst + Bottom, Src + Bottom, size_t(Size.Y - End.Y) * Size.X * Pixel);
    Skipped = Extent.X * Extent.Y;
  }
  else
    Background->FastBlit(Target);

  Target->DrawRectangle(Left, Right, DARK_GRAY, true);
  Target->Fill(Origin, Extent, BLACK);
  ++Backdrops;
  BackdropCopied += Size.X * Size.Y - Skipped;
  BackdropSkipped += Skipped;
}

void mapcompare::Backing(const char* Op, const bitmap* Source, cblitdata& Data, bool SoftwareOverlay)
{
  if(!TrackingBacking(Data.Bitmap))
    return;

  SendDraw(Op, Source, Data.Bitmap, Data.Src, Data.Dest, Data.Border,
           Data.Luminance, Data.MaskColor, Data.CustomData, SoftwareOverlay ? 2 : 1);
}

void mapcompare::Effect(const char* Kind, v2 Origin, const v2* Points, int Count, col16 Color)
{
  static_assert(sizeof(v2) == 2 * sizeof(int) && offsetof(v2, Y) == sizeof(int), "effect points are two ints");
  if(Count)
    IvanMapCompareEffect(Kind, Origin.X, Origin.Y, Points, Count, Color, Pixels(Map->GetImage()));
}

void mapcompare::Finish(ulong Renders, ulong Commands)
{
  if(IvanMapCompareFirst() == -2)
    IvanMapCompareFinish(Renders, Commands);
}

#endif
