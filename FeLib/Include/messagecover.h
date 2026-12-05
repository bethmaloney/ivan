#ifndef __MESSAGECOVER_H__
#define __MESSAGECOVER_H__

class messagecover
{
 public:
  messagecover() { ++Depth; ++Revision; }
  ~messagecover() { --Depth; }
  messagecover(const messagecover&) = delete;
  messagecover& operator=(const messagecover&) = delete;

  static bool Active() { return Depth != 0; }
  static unsigned Generation() { return Revision; }

 private:
  static unsigned Depth;
  static unsigned Revision;
};

#endif
