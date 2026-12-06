#ifndef IVAN_BROWSER_MODAL_H
#define IVAN_BROWSER_MODAL_H

#ifdef IVAN_WASM_BROWSER
#include "felistresult.h"

namespace browsermodal
{
  bool Available();
  bool Open(const char* Screen, const char* Snapshot);
  felistresult Wait(void (*OnFocus)(int) = nullptr);
}
#endif

#endif
