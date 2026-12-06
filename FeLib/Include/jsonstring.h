#ifndef IVAN_JSON_STRING_H
#define IVAN_JSON_STRING_H

#include <string>

inline void AppendJSONString(std::string& Out, const char* Text, std::size_t Size)
{
  Out += '"';
  for(std::size_t I = 0; I < Size; ++I)
  {
    const unsigned char C = Text[I];
    if(C == '"' || C == '\\')
      Out += '\\';
    if(C < 32)
    {
      constexpr char Hex[] = "0123456789abcdef";
      Out += "\\u00";
      Out += Hex[C >> 4];
      Out += Hex[C & 15];
    }
    else
      Out += static_cast<char>(C);
  }
  Out += '"';
}

#endif
