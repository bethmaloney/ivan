#ifdef IVAN_WASM_BROWSER
#include <emscripten.h>

#include "browsermodal.h"
#include "harness.h"
#include "v2.h"
#include "whandler.h"
#include "specialkeys.h"

namespace
{
  EM_JS(bool, OpenBrowserModal, (const char* Screen, const char* Snapshot), {
    var Modal = globalThis.ivanModal;
    return !!Modal && Modal.open(UTF8ToString(Screen), UTF8ToString(Snapshot));
  });

  EM_JS(int, TakeBrowserModalResult, (), {
    var Modal = globalThis.ivanModal;
    return Modal.takeResult() === 'dismissed' ? 1 : 0;
  });
}

bool browsermodal::Open(const char* Screen, const char* Snapshot)
{
  if(harness::IsReplaying() || harness::IsHeadless() || !OpenBrowserModal(Screen, Snapshot))
    return false;

  globalwindowhandler::DiscardBufferedInput();
  specialkeys::ClearRequest();
  return true;
}

browsermodal::Result browsermodal::Wait()
{
  // Do not present or pump the game window while a DOM screen owns input.
  int Value;
  do
  {
    emscripten_sleep(0);
    Value = TakeBrowserModalResult();
  }
  while(!Value);

  return static_cast<Result>(Value);
}
#endif
