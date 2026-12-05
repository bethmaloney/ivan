#ifndef MAPCOMPARE_H
#define MAPCOMPARE_H

#ifdef IVAN_WASM_BROWSER

#include "bitmap.h"

namespace mapcompare
{
  extern bool Active;

  bool Wanted(ulong Render);
  void Begin(ulong Render, const bitmap* Map, const bitmap* Tile,
             int Dungeon, int Level, v2 Camera, v2 Origin, v2 Extent);
  void Flush();
  void Draw(const char* Op, const bitmap* Source, const bitmap* Dest,
            v2 Src, v2 Dst, v2 Size, unsigned Arg, unsigned Color, unsigned Custom);
  void Cut(const char* Reason);
  bool IsTile(const bitmap* Bitmap);
  void End();
}

#endif
#endif
