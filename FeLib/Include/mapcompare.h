#ifndef MAPCOMPARE_H
#define MAPCOMPARE_H

#ifdef IVAN_WASM_BROWSER

#include "bitmap.h"

namespace mapcompare
{
  extern bool Active;

  bool Wanted(ulong Render);
  void Begin(ulong Render, const bitmap* Map, const bitmap* Tile,
             bool World, v2 Origin, v2 Extent);
  void Flush();
  void Draw(const char* Op, const bitmap* Source, const bitmap* Dest,
            v2 Src, v2 Dst, v2 Size, unsigned Arg, unsigned Color, unsigned Custom);
  void Cut(const char* Reason);
  bool IsTile(const bitmap* Bitmap);
  bool Visible();
  bool LookSourceUncovered(const bitmap* Target, v2 Origin, v2 Size);
  void LookZoom(v2 Source, v2 Dest, v2 Extent, int Factor, bool XBRZ, bool Independent);
  void ClearLookZoom();
  void End();
  bool TrackingBacking(const bitmap* Bitmap);
  void ResetBackdrop(const bitmap* Background, bitmap* Target, v2 Left, v2 Right, v2 Origin, v2 Extent);
  void Backing(const char* Op, const bitmap* Source, cblitdata& Data, bool SoftwareOverlay = false);
  void Effect(const char* Kind, v2 Origin, const v2* Points, int Count, col16 Color);
  void Finish(ulong Renders, ulong Commands);
}

#endif
#endif
