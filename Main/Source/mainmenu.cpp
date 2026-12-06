#include "mainmenu.h"

#include "feio.h"
#include "game.h"
#include "graphics.h"
#include "iconf.h"
#include "igraph.h"

#ifdef IVAN_WASM_BROWSER
#include <algorithm>

#include "browsermodal.h"
#include "harness.h"
#include "jsonstring.h"
#include "sfx.h"
#endif

namespace
{
  constexpr char Entries[] = "Start Game\r"
                             "Continue Game\r"
                             "Configuration\r"
                             "Highscores\r"
                             "Quit\r";
  constexpr char License[] = "Released under the GNU\r"
                             "General Public License\r"
                             "More info: see COPYING\r";
  constexpr char Version[] = "IVAN v" IVAN_VERSION "\r";

#ifdef IVAN_WASM_BROWSER
  const int EntryCount = std::count(Entries, Entries + sizeof Entries - 1, '\r');

  void PlaySelectionSound(int Entry)
  {
#ifndef NOSOUND
    static int Previous = -1;
    if(Entry >= 0 && Entry < EntryCount && Entry != Previous)
    {
      Previous = Entry;
      soundeffects::playSound(festring() << "Main Menu Entry " << (Entry + 1));
    }
#endif
  }

  int DrawBrowserMenu(bool Extra)
  {
    if(!browsermodal::Available())
      return -1;

    festring Art = game::GetDataDir() + "Graphics/";
    std::string Snapshot("{\"entries\":");
    AppendJSONString(Snapshot, Entries, sizeof Entries - 1);
    Snapshot += ",\"license\":";
    AppendJSONString(Snapshot, License, sizeof License - 1);
    Snapshot += ",\"version\":";
    AppendJSONString(Snapshot, Version, sizeof Version - 1);
    Snapshot += ",\"art\":";
    AppendJSONString(Snapshot, Art.CStr(), Art.GetSize());
    Snapshot += Extra ? ",\"extra\":true}" : ",\"extra\":false}";

    if(!browsermodal::Open("main-menu", Snapshot.c_str()))
      return -1;

    const auto Result = browsermodal::Wait(Extra ? PlaySelectionSound : nullptr);
    if(Result.Action != felistoutcome::Selected || Result.Entry < 0 || Result.Entry >= EntryCount)
      return -1;

    // One equivalent software-menu shortcut, regardless of how the action was picked.
    harness::RecordKey('1' + Result.Entry);
    return Result.Entry;
  }
#endif
}

int mainmenu::Draw()
{
  const bool Extra = ivanconfig::GetExtraMenuGraphics();
#ifdef IVAN_WASM_BROWSER
  const int Selected = DrawBrowserMenu(Extra);
  if(Selected >= 0)
    return Selected;
#endif

  return iosystem::Menu(igraph::GetMenuGraphic(),
                        v2(RES.X / 2, RES.Y / 2 - 20),
                        CONST_S("\r"), Entries, LIGHT_GRAY, License, Version, Extra);
}
