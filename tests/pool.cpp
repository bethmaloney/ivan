#include <doctest/doctest.h>

#include <functional>
#include <memory>
#include <vector>

#include "entity.h"
#include "pool.h"

namespace
{
class actor final : public entity
{
 public:
  actor(std::vector<int>& Order, int Id, int Flags = HAS_BE)
    : entity(Flags), Order(Order), Id(Id) {}

  void Be() override
  {
    Order.push_back(Id);
    if(Act)
      Act();
  }

  square* GetSquareUnderEntity(int) const override { return nullptr; }
  truth IsOnGround() const override { return false; }

  std::function<void()> Act;

 private:
  std::vector<int>& Order;
  int Id;
};
}

TEST_CASE("pool ticks every remaining actor after the current actor disables itself")
{
  std::vector<int> Order;
  actor First(Order, 1);
  actor Second(Order, 2);
  actor Third(Order, 3);
  actor Fourth(Order, 4);
  First.Act = [&] { First.Disable(); };
  Third.Act = [&] { Third.Disable(); };

  pool::Be();
  CHECK(Order == std::vector<int>{1, 2, 3, 4});
  Order.clear();
  pool::Be();
  CHECK(Order == std::vector<int>{2, 4});
}

TEST_CASE("pool follows the live list when the current and next actors are removed")
{
  std::vector<int> Order;
  std::unique_ptr<actor> First(new actor(Order, 1));
  std::unique_ptr<actor> Second(new actor(Order, 2));
  actor Third(Order, 3);
  First->Act = [&] {
    First.release()->SendToHell();
    Second.reset();
  };

  pool::Be();
  pool::BurnHell();
  CHECK(Order == std::vector<int>{1, 3});
}

TEST_CASE("pool does not tick already visited actors when they are re-enabled")
{
  std::vector<int> Order;
  actor First(Order, 1);
  actor Second(Order, 2);
  actor Third(Order, 3);
  bool Reordered = false;
  Second.Act = [&] {
    if(!Reordered)
    {
      Reordered = true;
      First.Disable();
      First.Enable();
      Second.Disable();
      Second.Enable();
    }
  };

  pool::Be();
  CHECK(Order == std::vector<int>{1, 2, 3});
  Order.clear();
  pool::Be();
  CHECK(Order == std::vector<int>{3, 1, 2});
}

TEST_CASE("pool visits new actors appended by the last actor in the same pass")
{
  std::vector<int> Order;
  actor First(Order, 1);
  actor Second(Order, 2, 0);
  actor Third(Order, 3, 0);
  First.Act = [&] { Second.Enable(); };
  Second.Act = [&] {
    Second.Disable();
    Third.Enable();
  };

  pool::Be();
  CHECK(Order == std::vector<int>{1, 2, 3});
}

TEST_CASE("pool can start a new pass after an actor throws")
{
  std::vector<int> Order;
  actor First(Order, 1);
  actor Second(Order, 2);
  First.Act = [&] { First.Disable(); throw 1; };

  CHECK_THROWS_AS(pool::Be(), int);
  Second.Disable();
  Second.Enable();
  Order.clear();
  pool::Be();
  CHECK(Order == std::vector<int>{2});
}
