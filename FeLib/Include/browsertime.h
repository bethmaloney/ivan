#ifndef IVAN_BROWSERTIME_H
#define IVAN_BROWSERTIME_H

#include <cstdint>

#ifdef IVAN_WASM_BROWSER
#include <emscripten.h>
#endif

namespace browsertime
{
using Stamp = std::uint32_t;

constexpr Stamp Elapsed(Stamp Now, Stamp Start)
{
  return Now - Start;
}

// A deadline less than half the clock's range away is unambiguous across wrap.
constexpr Stamp Remaining(Stamp Now, Stamp Deadline)
{
  return Elapsed(Deadline, Now) < (Stamp{1} << 31) ? Elapsed(Deadline, Now) : 0;
}

#ifdef IVAN_WASM_BROWSER
inline std::uint64_t Now()
{
  const double Sample = emscripten_get_now();
  static const double Origin = Sample;
  return static_cast<std::uint64_t>(Sample - Origin);
}
#endif
}

#endif
