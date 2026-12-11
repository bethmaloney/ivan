#ifndef IVAN_BROWSER_MODAL_H
#define IVAN_BROWSER_MODAL_H

#ifdef IVAN_WASM_BROWSER
#include <vector>
#include "festring.h"
#include "felistresult.h"

namespace browsermodal
{
  enum class Confirmation { DefaultNo, DefaultYes, Required, Recovery, Menu };
  enum class Answer { Unavailable, No, Yes };
  bool Available();
  bool Open(const char* Screen, const char* Snapshot);
  felistresult Wait(void (*OnFocus)(int) = nullptr);
  Answer Confirm(cfestring& Question, Confirmation Mode, const std::vector<festring>& Problems = {});
}
#endif

#endif
