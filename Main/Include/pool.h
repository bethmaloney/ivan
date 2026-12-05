/*
 *
 *  Iter Vehemens ad Necem (IVAN)
 *  Copyright (C) Timo Kiviluoto
 *  Released under the GNU General
 *  Public License
 *
 *  See LICENSING which should be included
 *  along with this file for more details
 *
 */

#ifndef __POOL_H__
#define __POOL_H__

#include <cstdint>

class entity;

class pool
{
 public:
  static void Add(entity*);
  static void Remove(entity*);
  static void AddToHell(entity*);
  static void BurnHell();
  static void Be();
 private:
  struct iteration;
  static entity* FirstEntity;
  static entity* LastEntity;
  static entity* FirstDoomed;
  static entity* LastDoomed;
  static iteration* ActiveIteration;
  static std::uint64_t BePass;
};

#endif
