#ifndef __PLAYERHUD_H__
#define __PLAYERHUD_H__

#include <string>

#include "festring.h"

class playerhud
{
 public:
  explicit playerhud(cfestring& Name);
  void Line(int Row, col16 Color, cchar* Text);
  void Stat(int Row, col16 Color, cchar* Label, cfestring& Value, int LabelWidth);
  void Attribute(int Row, col16 Color, cchar* Label, int Value, int Base);
  void Finish();

  static void Init();
  static void DeInit();

 private:
  void Append(int Row, col16 Color, cchar* Label, cfestring* Value = nullptr,
              const int* Base = nullptr);
  void Print(int Row, col16 Color, cchar* Text) const;

  std::string Snapshot;
  unsigned Generation;
  bool Publish, Raster, FirstRow = true;
};

#endif
