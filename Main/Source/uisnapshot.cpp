#include "uisnapshot.h"
#include "game.h"
#include "messagecover.h"

extern bool bDrawMapOverlayEnabled;

bool uisnapshot::CanPresent(unsigned Generation)
{
  return Generation == messagecover::Generation() && !messagecover::Active()
         && game::IsRunning() && !game::IsGenerating() && !game::IsQuestionMode()
         && !bDrawMapOverlayEnabled;
}
