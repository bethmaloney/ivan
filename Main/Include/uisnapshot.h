#ifndef __UISNAPSHOT_H__
#define __UISNAPSHOT_H__

#include <string>

namespace uisnapshot
{
  bool CanPresent(unsigned Generation);
  void AppendJSONString(std::string&, const char*, size_t);
}

#endif
