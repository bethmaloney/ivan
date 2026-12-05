#include <cstring>
#include <utility>

#ifdef IVAN_WASM_BROWSER
#include <emscripten.h>
#endif

#include "playerhud.h"
#include "rawbit.h"
#include "game.h"
#include "graphics.h"
#include "igraph.h"
#include "harness.h"
#include "messagecover.h"
#include "uisnapshot.h"

namespace
{
  constexpr int PanelWidth = 96;
  constexpr int NameX = 16;
  constexpr int NameHeight = 9;
  bool UseBrowser = false;
  bool Drawn = false;
  unsigned DrawGeneration;
  std::string Pending, Shown;
  v2 ShownScreen, ShownNamePos, ShownNameSize;

  v2 NamePos() { return v2(NameX, 45 + (game::GetMaxScreenYSize() << 4)); }
  v2 NameSize() { return v2(game::GetMaxScreenXSize() << 4, NameHeight); }

#ifdef IVAN_WASM_BROWSER
  EM_JS(int, HasBrowserHUD, (), {
    return !!globalThis.ivanPlayerHUD;
  });

  EM_JS(void, ShowBrowserHUD, (const char* Snapshot, int PanelWidth,
                              int NameX, int NameY, int NameWidth, int NameHeight,
                              int ScreenWidth, int ScreenHeight), {
    var HUD = globalThis.ivanPlayerHUD;
    if(HUD) HUD.show(UTF8ToString(Snapshot), PanelWidth, NameX, NameY, NameWidth,
                     NameHeight, ScreenWidth, ScreenHeight);
  });

  EM_JS(void, HideBrowserHUD, (), {
    var HUD = globalThis.ivanPlayerHUD;
    if(HUD) HUD.hide();
  });
#endif

  void PresentHUD(bitmap*)
  {
    const bool Visible = Drawn && uisnapshot::CanPresent(DrawGeneration);
    if(!Visible)
      Drawn = false;
    const std::string Empty;
    const auto& Next = Visible ? Pending : Empty;
    const bool Changed = Next != Shown;
    const v2 Pos = NamePos(), Size = NameSize();
    if(!Changed && (!Visible || (RES == ShownScreen && Pos == ShownNamePos && Size == ShownNameSize)))
      return;

    if(Changed && harness::IsTracingHUD())
    {
      const char* Op = !Visible ? "hide" : Shown.empty() ? "show" : "replace";
      std::string Event = "{\"v\":1,\"surface\":\"player-hud\",\"turn\":"
                          + std::to_string(game::GetTurn()) + ",\"op\":\"" + Op + '"';
      if(Visible)
        Event += ",\"snapshot\":" + Next;
      harness::TraceHUD((Event + '}').c_str());
    }

#ifdef IVAN_WASM_BROWSER
    if(UseBrowser)
    {
      if(Visible)
        ShowBrowserHUD(Next.c_str(), PanelWidth, Pos.X, Pos.Y, Size.X, Size.Y, RES.X, RES.Y);
      else
        HideBrowserHUD();
    }
#endif
    Shown = Next;
    ShownScreen = RES;
    ShownNamePos = Pos;
    ShownNameSize = Size;
  }
}

playerhud::playerhud(cfestring& Name)
  : Generation(messagecover::Generation()),
    Publish((UseBrowser || harness::IsTracingHUD()) && uisnapshot::CanPresent(Generation)),
    Raster(!UseBrowser || !Publish)
{
  igraph::BlitBackGround(NamePos(), NameSize());
  if(Raster)
    FONT->Printf(DOUBLE_BUFFER, NamePos(), WHITE, "%s", Name.CStr());
  if(Publish)
  {
    Snapshot = "{\"name\":";
    uisnapshot::AppendJSONString(Snapshot, Name.CStr(), Name.GetSize());
    Snapshot += ",\"rows\":[";
  }
}

void playerhud::Print(int Row, col16 Color, cchar* Text) const
{
  FONT->Printf(DOUBLE_BUFFER, v2(RES.X - PanelWidth, Row * 10), Color, "%s", Text);
}

void playerhud::Append(int Row, col16 Color, cchar* Label, cfestring* Value, const int* Base)
{
  if(!Publish)
    return;
  if(!FirstRow)
    Snapshot += ',';
  FirstRow = false;

  Snapshot += "{\"row\":" + std::to_string(Row) + ",\"color\":" + std::to_string(Color) + ",\"label\":";
  uisnapshot::AppendJSONString(Snapshot, Label, std::strlen(Label));
  if(Value)
  {
    Snapshot += ",\"value\":";
    uisnapshot::AppendJSONString(Snapshot, Value->CStr(), Value->GetSize());
  }
  if(Base)
    Snapshot += ",\"base\":" + std::to_string(*Base);
  Snapshot += '}';
}

void playerhud::Line(int Row, col16 Color, cchar* Text)
{
  if(Raster)
    Print(Row, Color, Text);
  Append(Row, Color, Text);
}

void playerhud::Stat(int Row, col16 Color, cchar* Label, cfestring& Value, int LabelWidth)
{
  if(Raster)
  {
    festring Text(Label);
    Text.Resize(LabelWidth);
    Text << Value;
    Print(Row, Color, Text.CStr());
  }
  Append(Row, Color, Label, &Value);
}

void playerhud::Attribute(int Row, col16 Color, cchar* Label, int Number, int Base)
{
  festring Value;
  Value << Number;
  if(Raster)
  {
    festring Text(Label);
    Text.Resize(5);
    Text << Value;
    Text.Resize(8);
    Print(Row, Color, Text.CStr());
    if(Number != Base)
      FONT->Printf(DOUBLE_BUFFER, v2(RES.X - PanelWidth + 9 * 8, Row * 10), LIGHT_GRAY, "%d", Base);
  }
  Append(Row, Color, Label, &Value, Number != Base ? &Base : nullptr);
}

void playerhud::Finish()
{
  if(Publish)
  {
    Snapshot += "]}";
    Pending = std::move(Snapshot);
    DrawGeneration = Generation;
  }
  Drawn = Publish;
}

void playerhud::Init()
{
#ifdef IVAN_WASM_BROWSER
  UseBrowser = HasBrowserHUD();
#endif
  if(UseBrowser || harness::IsTracingHUD())
    graphics::AddDrawAboveAll(&PresentHUD, 110000, "PlayerHUD");
}

void playerhud::DeInit()
{
  Drawn = false;
  PresentHUD(nullptr);
}
