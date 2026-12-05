#ifndef IVAN_BROWSER_MODAL_H
#define IVAN_BROWSER_MODAL_H

#ifdef IVAN_WASM_BROWSER
namespace browsermodal
{
  enum class Result { Dismissed = 1 };

  bool Open(const char* Screen, const char* Snapshot);
  Result Wait();
}
#endif

#endif
