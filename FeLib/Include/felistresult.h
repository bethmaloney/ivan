#ifndef IVAN_FELIST_RESULT_H
#define IVAN_FELIST_RESULT_H

enum class felistoutcome { Dismissed = 1, Finished, Selected };
inline constexpr int FelistFilterLength = 30;

struct felistresult
{
  felistoutcome Action = felistoutcome::Dismissed;
  int Entry = -1;
  int Focus = -1;
  char Filter[4 * FelistFilterLength + 1] = {};
};

#endif
