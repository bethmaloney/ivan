#ifndef MAPVIEW_H
#define MAPVIEW_H

class bitmap;

namespace mapview
{
#ifdef IVAN_WASM_BROWSER
  extern const bitmap* CoverageTarget;

  void Mark(int X, int Y, int W, int H);
  void CoverAll(const bitmap*);

  inline void Cover(const bitmap* Target, int X, int Y, int W, int H)
  {
    if(Target && Target == CoverageTarget)
      Mark(X, Y, W, H);
  }

  struct MapWrite
  {
    const bitmap* Saved = CoverageTarget;
    MapWrite() { CoverageTarget = nullptr; }
    ~MapWrite() { CoverageTarget = Saved; }
  };

  void Present(bool Compatible, double Upload, double Submit, double Page, double Frame, unsigned long Renders);
  bool Profile();
#else
  inline void Cover(const bitmap*, int, int, int, int) {}
  inline void CoverAll(const bitmap*) {}
#endif
}

#endif
