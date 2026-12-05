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

void uisnapshot::AppendJSONString(std::string& Out, const char* Text, size_t Size)
{
  Out += '"';
  for(size_t I = 0; I < Size; ++I)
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
