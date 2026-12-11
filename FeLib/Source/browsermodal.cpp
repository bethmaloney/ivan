#ifdef IVAN_WASM_BROWSER
#include <emscripten.h>

#include "browsermodal.h"
#include "harness.h"
#include "jsonstring.h"
#include "messagecover.h"
#include "v2.h"
#include "whandler.h"
#include "specialkeys.h"

namespace
{
  EM_JS(bool, HasBrowserModal, (), {
    return !!globalThis.ivanModal;
  });

  EM_JS(bool, OpenBrowserModal, (const char* Screen, const char* Snapshot), {
    var Modal = globalThis.ivanModal;
    return !!Modal && Modal.open(UTF8ToString(Screen), UTF8ToString(Snapshot));
  });

  EM_JS(int, TakeBrowserModalResult, (int* Entry, int* Focus, char* Filter, int FilterSize), {
    var Modal = globalThis.ivanModal;
    var Result = Modal.takeResult();
    if(!Result) return 0;
    if(Result === 'dismissed') return 1;
    if(Result.kind === 'confirmed') return Result.answer === true ? 4 : 5;
    if(Result.kind === 'focused') {
      HEAP32[Focus >> 2] = Result.focus;
      return -1;
    }
    HEAP32[Entry >> 2] = Result.entry ?? -1;
    HEAP32[Focus >> 2] = Result.focus;
    stringToUTF8(Result.filter, Filter, FilterSize);
    return Result.kind === 'selected' ? 3 : Result.kind === 'finished' ? 2 : 1;
  });

  int WaitForAction(felistresult& Value, void (*OnFocus)(int) = nullptr)
  {
    // Do not present or pump the game window while a DOM screen owns input.
    int Action;
    do
    {
      emscripten_sleep(0);
      Action = TakeBrowserModalResult(&Value.Entry, &Value.Focus, Value.Filter, sizeof Value.Filter);
      if(Action == -1 && OnFocus)
        OnFocus(Value.Focus);
    }
    while(Action <= 0);
    return Action;
  }
}

bool browsermodal::Available()
{
  return !harness::IsReplaying() && !harness::IsHeadless() && HasBrowserModal();
}

bool browsermodal::Open(const char* Screen, const char* Snapshot)
{
  if(harness::IsReplaying() || harness::IsHeadless() || !OpenBrowserModal(Screen, Snapshot))
    return false;

  globalwindowhandler::DiscardBufferedInput();
  specialkeys::ClearRequest();
  return true;
}

felistresult browsermodal::Wait(void (*OnFocus)(int))
{
  felistresult Value;
  Value.Action = static_cast<felistoutcome>(WaitForAction(Value, OnFocus));
  return Value;
}

browsermodal::Answer browsermodal::Confirm(cfestring& Question, Confirmation Mode, const std::vector<festring>& Problems)
{
  if(!Available())
    return Answer::Unavailable;

  static const char* const Modes[] = {"default-no", "default-yes", "required", "recovery", "menu"};
  std::string Snapshot = "{\"mode\":\"";
  Snapshot += Modes[static_cast<int>(Mode)];
  Snapshot += "\",\"question\":";
  AppendJSONString(Snapshot, Question.CStr(), Question.GetSize());
  Snapshot += ",\"problems\":[";
  for(size_t I = 0; I < Problems.size(); ++I)
  {
    if(I)
      Snapshot += ',';
    const auto& Problem = Problems[I];
    AppendJSONString(Snapshot, Problem.CStr(), Problem.GetSize());
  }
  Snapshot += "]}";
  if(!Open("confirmation", Snapshot.c_str()))
    return Answer::Unavailable;

  messagecover Cover;
  felistresult Value;
  const bool Accepted = WaitForAction(Value) == 4;
  harness::RecordKey(Mode == Confirmation::Menu ? (Accepted ? '1' : '2') : (Accepted ? 'y' : 'n'));
  return Accepted ? Answer::Yes : Answer::No;
}
#endif
