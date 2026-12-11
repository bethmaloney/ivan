#define DOCTEST_CONFIG_IMPLEMENT_WITH_MAIN
#include <doctest/doctest.h>

#include "browsertime.h"
#include "drawlist.h"
#include "femath.h"
#include "festring.h"
#include "whandler.h"

TEST_CASE("complete character composites borrow only destination RGB rows")
{
  const v2 TileSize(3, 2), MapSize(7, 5), Pos(4, 3);
  bitmap Part(TileSize, TRANSPARENT_COLOR);
  Part.InitPriorityMap(0);
  Part.PowerPutPixel(0, 0, RED, 128, 0x22);
  Part.PowerPutPixel(1, 0, GREEN, 128, 0x22);
  Part.PowerPutPixel(0, 1, BLUE, 128, 0x22);

  bitmap Covered(TileSize, TRANSPARENT_COLOR);
  Covered.InitPriorityMap(0);
  Covered.PowerPutPixel(0, 0, WHITE, 255, 0x33);

  auto Paint = [&](bitmap& Map, bitmap& Tile, bool Captured, bool Split)
  {
    drawlist::composite Composite(&Tile, &Map);
    blitdata B = DEFAULT_BLITDATA;
    B.Bitmap = &Tile;
    B.Src = Pos;
    B.Border = TileSize;
    if(Captured)
      Map.Fill(Pos, TileSize, BLUE);
    Map.NormalBlit(B);
    Tile.FillPriority(0);
    B.Src = v2(0, 0);
    B.Luminance = NORMAL_LUMINANCE;
    Covered.MaskedPriorityBlit(B);
    if(Split)
      drawlist::Flush();
    Part.AlphaPriorityBlit(B);
    Tile.AlphaPutPixel(1, 0, WHITE, NORMAL_LUMINANCE, 128);
    Tile.FastBlit(&Map, Pos);
  };

  bitmap Expected(MapSize, RED), Copied(TileSize, GREEN);
  Copied.InitPriorityMap(0xFF);
  Expected.Fill(Pos, TileSize, BLUE);
  Paint(Expected, Copied, false, false);
  CHECK(Expected.GetPixel(Pos) == WHITE);
  CHECK(Expected.GetPixel(Pos + v2(1, 0)) != BLUE);
  CHECK(Expected.GetPixel(Pos + v2(2, 1)) == BLUE);

  for(bool Split : {false, true})
  {
    CAPTURE(Split);
    bitmap Map(MapSize, RED), Scratch(TileSize, GREEN);
    Scratch.InitPriorityMap(0xFF);
    {
      drawlist::capture Capture(&Map);
      Paint(Map, Scratch, true, Split);
    }
    for(int y = 0; y < MapSize.Y; ++y)
      for(int x = 0; x < MapSize.X; ++x)
        CHECK(Map.GetPixel(x, y) == Expected.GetPixel(x, y));
    for(int y = 0; y < TileSize.Y; ++y)
      for(int x = 0; x < TileSize.X; ++x)
      {
        CHECK(Scratch.GetPixel(x, y) == (Split ? Copied.GetPixel(x, y) : GREEN));
        CHECK(Scratch.GetPriorityMap()[y][x] == Copied.GetPriorityMap()[y][x]);
      }
  }
}

TEST_CASE("replay animation time advances only when the draw tick advances")
{
  const auto WasReplaying = harness::IsReplaying();
  harness::Replaying = true;

  const auto Start = globalwindowhandler::GetAnimationTime();
  CHECK(globalwindowhandler::GetAnimationTime() == Start);
  globalwindowhandler::UpdateTick();
  CHECK(globalwindowhandler::GetAnimationTime() == Start + 40);
  CHECK(globalwindowhandler::GetAnimationTime() == Start + 40);
  globalwindowhandler::UpdateTick();
  CHECK(globalwindowhandler::GetAnimationTime() == Start + 80);

  harness::Replaying = WasReplaying;
  globalwindowhandler::UpdateTick();
}

TEST_CASE("live animation time advances without a draw")
{
  const auto Tick = globalwindowhandler::GetTick();
  const auto Before = SDL_GetTicks64();
  SDL_Delay(10);
  const auto Now = globalwindowhandler::GetAnimationTime();
  CHECK(Now > Before);
  CHECK(Now <= SDL_GetTicks64());
  CHECK(globalwindowhandler::GetTick() == Tick);
}

TEST_CASE("browser millisecond deadlines and elapsed durations survive clock wrap")
{
  using namespace browsertime;
  constexpr Stamp Start = 0xfffffff0;
  CHECK(Elapsed(4, Start) == 20);
  CHECK(Remaining(Start, 4) == 20);
  CHECK(Remaining(4, 4) == 0);
  CHECK(Remaining(5, 4) == 0);
  CHECK(Remaining(4, Start) == 0);
  CHECK(Remaining(0, 0x80000000) == 0);
}

TEST_CASE("femath::Clip preserves alignment and rejects non-overlap")
{
  struct Geometry { int sx, sy, dx, dy, w, h; };
  struct Case { const char* label; Geometry input, expected; bool fits; };
  const Case cases[] = {
    {"exact fit at both right/bottom edges", {2, 4, 0, 1, 6, 2}, {2, 4, 0, 1, 6, 2}, true},
    {"negative source X and destination Y", {-2, 0, 1, -1, 5, 3}, {0, 1, 3, 0, 3, 2}, true},
    {"right clipped by source, bottom by destination", {7, 1, 1, 2, 4, 4}, {7, 1, 1, 2, 1, 1}, true},
    {"zero overlap horizontally", {8, 0, 0, 0, 1, 1}, {}, false},
    {"zero overlap vertically", {0, 0, 0, 3, 1, 1}, {}, false}
  };

  for(const auto& c : cases)
  {
    INFO("case: ", doctest::String(c.label));
    auto g = c.input;
    CHECK(femath::Clip(g.sx, g.sy, g.dx, g.dy, g.w, g.h, 8, 6, 6, 3) == c.fits);
    if(c.fits)
    {
      CHECK(g.sx == c.expected.sx);
      CHECK(g.sy == c.expected.sy);
      CHECK(g.dx == c.expected.dx);
      CHECK(g.dy == c.expected.dy);
      CHECK(g.w == c.expected.w);
      CHECK(g.h == c.expected.h);
    }
  }
}

TEST_CASE("femath::CalculateEnvironmentRectangle clamps a radius to the bounds")
{
  const rect bounds{2, 3, 8, 10};
  struct Case { const char* label; v2 center; int radius; rect expected; };
  const Case cases[] = {
    {"zero radius", {5, 6}, 0, {5, 6, 5, 6}},
    {"top-left corner", {2, 3}, 2, {2, 3, 4, 5}},
    {"bottom-right corner", {8, 10}, 2, {6, 8, 8, 10}},
    {"radius covers the bounds", {5, 6}, 16, bounds}
  };

  for(const auto& c : cases)
  {
    INFO("case: ", doctest::String(c.label));
    rect result{};
    femath::CalculateEnvironmentRectangle(result, bounds, c.center, c.radius);
    CHECK(result.X1 == c.expected.X1);
    CHECK(result.Y1 == c.expected.Y1);
    CHECK(result.X2 == c.expected.X2);
    CHECK(result.Y2 == c.expected.Y2);
  }
}

TEST_CASE("festring::IgnoreCaseFind respects case-insensitive matches and start offsets")
{
  const festring text("a Sword; sWoRd");
  CHECK(festring::IgnoreCaseFind(text, "swOrd") == 2);
  CHECK(festring::IgnoreCaseFind(text, "swOrd", 3) == 9);
  CHECK(festring::IgnoreCaseFind(text, "swOrd", 10) == festring::NPos);
  CHECK(festring::IgnoreCaseFind(text, "axe") == festring::NPos);
  CHECK(festring::IgnoreCaseFind(text, "", 4) == 4);
}
