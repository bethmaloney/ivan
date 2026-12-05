#define DOCTEST_CONFIG_IMPLEMENT_WITH_MAIN
#include <doctest/doctest.h>

#include "femath.h"
#include "festring.h"
#include "whandler.h"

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
