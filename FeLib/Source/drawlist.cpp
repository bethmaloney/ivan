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

#include <cstdio>
#ifdef IVAN_WASM_BROWSER
#include <memory>
#endif

#include "drawlist.h"
#include "harness.h"
#include "mapcompare.h"

bitmap* drawlist::Target = 0;
std::vector<drawlist::command> drawlist::Commands;
bitmap* drawlist::Scratch = 0;
truth drawlist::Taking = false;
ulong drawlist::Barriers = 0;
ulong drawlist::Aliases = 0;
ulong drawlist::Recorded = 0;
ulong drawlist::Renders = 0;
ulong drawlist::Peak = 0;
ulong drawlist::Composites = 0;
ulong drawlist::InPlaceComposites = 0;
ulong drawlist::Taken = 0;
ulong drawlist::Sublists = 0;
const bitmap* (*drawlist::Stabilise)(const bitmap*) = 0;
truth drawlist::Digesting = false;
int (*drawlist::Name)(const bitmap*, char*, int) = 0;
truth (*drawlist::Locate)(v2, v2&) = 0;

namespace drawlist
{
  void Record(op, const bitmap*, cblitdata&);
  truth Reaches(const bitmap*, bitmap*);
}

namespace
{
#ifdef IVAN_WASM_BROWSER
  const bitmap* LookMap;
  const bitmap* LookComposite;
  v2 LookOrigin, LookSize;
  std::unique_ptr<bitmap> LookPixels, LookScratch;
  bool LookDefined, LookScratchDefined, LookPriorityDefined;

  bool Contains(v2 Outer, v2 Size, v2 Inner, v2 Extent)
  {
    const v2 End = Inner + Extent, Limit = Outer + Size;
    return Inner.X >= Outer.X && Inner.Y >= Outer.Y && End.X <= Limit.X && End.Y <= Limit.Y;
  }

  bool Overlap(v2 A, v2 AS, v2 B, v2 BS)
  {
    return A.X < B.X + BS.X && B.X < A.X + AS.X && A.Y < B.Y + BS.Y && B.Y < A.Y + AS.Y;
  }

  void ReplayLook(const drawlist::command& Original)
  {
    using namespace drawlist;
    command C = Original;
    auto& D = C.Data;
    if(D.Bitmap == LookComposite)
    {
      if(C.Source == LookMap)
      {
        LookScratchDefined = LookDefined && C.Op == OP_NORMAL_BLIT && D.Flags == 0
          && D.Dest.Is0() && D.Border == LookScratch->GetSize()
          && Contains(LookOrigin, LookSize, D.Src, D.Border);
        if(!LookScratchDefined)
          return;
        LookPriorityDefined = !D.Bitmap->GetPriorityMap();
        C.Source = LookPixels.get();
        D.Src -= LookOrigin;
      }
      else if(!LookScratchDefined || C.Source == LookComposite)
      {
        LookScratchDefined = false;
        return;
      }
      if(C.Op == OP_FILL_PRIORITY)
        LookPriorityDefined = true;
      if((C.Op == OP_MASKED_PRIORITY_BLIT || C.Op == OP_ALPHA_PRIORITY_BLIT) && !LookPriorityDefined)
      {
        LookScratchDefined = false;
        return;
      }
      D.Bitmap = LookScratch.get();
      Replay(C);
      return;
    }
    if(D.Bitmap != LookMap)
      return;

    v2 From = D.Dest, Size = D.Border;
    switch(C.Op)
    {
      case OP_FAST_BLIT: case OP_CLEAR_TO_COLOR:
        From = v2(0, 0);
        Size = LookMap->GetSize();
        break;
      case OP_FAST_BLIT_POS: Size = C.Source->GetSize(); break;
      case OP_RECTANGLE:
        From -= v2(1, 1);
        Size = D.Border - From + v2(2, 2);
        break;
      case OP_ALPHA_PUT_PIXEL: Size = v2(1, 1); break;
      case OP_FILL_PRIORITY: return;
      case OP_NORMAL_BLIT: case OP_NORMAL_MASKED_BLIT:
        if(D.Flags & ROTATE)
          Size = v2(Size.Y, Size.X);
        break;
    }
    if(!Overlap(From, Size, LookOrigin, LookSize))
      return;
    if(C.Op == OP_CLEAR_TO_COLOR || (C.Op == OP_FILL && Contains(From, Size, LookOrigin, LookSize)))
    {
      LookPixels->ClearToColor(D.MaskColor);
      LookDefined = true;
      return;
    }

    const bool Blit = C.Op <= OP_ALPHA_PRIORITY_BLIT;
    const bool Opaque = (C.Op == OP_LUMINANCE_BLIT || C.Op == OP_NORMAL_BLIT)
      && D.Dest == LookOrigin && D.Border == LookSize;
    if(!Contains(LookOrigin, LookSize, From, Size) || C.Source == LookMap
       || C.Op == OP_RECTANGLE || C.Op == OP_FAST_BLIT
       || ((C.Op == OP_NORMAL_BLIT || C.Op == OP_NORMAL_MASKED_BLIT) && D.Flags)
       || (Blit && !Contains(v2(0, 0), C.Source->GetSize(), D.Src, D.Border)))
    {
      LookDefined = false;
      return;
    }
    if(C.Source == LookComposite)
    {
      if(!LookScratchDefined || C.Op != OP_FAST_BLIT_POS)
      {
        LookDefined = false;
        return;
      }
      C.Source = LookScratch.get();
    }
    if(!LookDefined && !Opaque)
      return;
    LookDefined = true;
    D.Dest -= LookOrigin;
    D.Bitmap = LookPixels.get();
    Replay(C);
  }
#endif

  /* The buffer a taken list grows into, kept between takes. A sublist is a
     local of lsquare::UpdateMemorized, so holding it in the object would start
     every square from capacity 0: 47,019 reallocations over autoplay-2000's
     15,317 takes, against 12 for the frame list, which Commands already keeps
     across windows by being a static itself. */

  std::vector<drawlist::command> TakeBuffer;

  /* FNV-1a, 64 bits, as harness.cpp hashes a frame and for its reason. */

  typedef unsigned long long hash64;
  const hash64 FNVOffsetBasis = 14695981039346656037ULL;
  const hash64 FNVPrime = 1099511628211ULL;

  inline void HashByte(hash64& Hash, uchar Byte)
  {
    Hash ^= Byte;
    Hash *= FNVPrime;
  }

  /* One capture window's digest, carried across the flushes a barrier forces
     inside it. LastTile is the composite tile most recently written to. */

  hash64 WindowHash = FNVOffsetBasis;
  ulong WindowCommands = 0;
  ulong WindowCuts = 0;
  const bitmap* LastTile = 0;

  enum { SOURCE = 1, SRC = 2, DEST = 4, BORDER = 8, LUMINANCE = 16, MASK = 32,
         CUSTOM = 64, BLIT = SOURCE|SRC|DEST|BORDER };

  /* The fields each op reads and no others (§10.7), indexed by drawlist::op.
     LUMINANCE on the two Normal blits is Flags, which shares its storage. */

  const struct { cchar* Name; int Fields; } Op[drawlist::OP_COUNT] =
  {
    { "blit", BLIT|LUMINANCE },
    { "lum", BLIT|LUMINANCE },
    { "mask", BLIT|LUMINANCE|MASK },
    { "lummask", BLIT|LUMINANCE|MASK },
    { "alphamask", BLIT|MASK },
    { "alphalum", BLIT|LUMINANCE|MASK },
    { "pri", BLIT|LUMINANCE|MASK },
    { "alphapri", BLIT|LUMINANCE|MASK },
    { "fast", SOURCE },
    { "fastpos", SOURCE|DEST },
    { "fill", DEST|BORDER|MASK },
    { "rect", DEST|BORDER|MASK|CUSTOM },
    { "clear", MASK },
    { "pixel", DEST|MASK|LUMINANCE|CUSTOM },
    { "fillpri", CUSTOM }
  };

  /* A source nothing names is its content (§10.7). Reading it at flush time is
     sound because the alias barrier flushes before a pending source is written. */

  int NamePixels(const bitmap* Source, char* Buffer, int Size)
  {
    cv2 S = Source->GetSize();
    hash64 Hash = FNVOffsetBasis;

    for(int y = 0; y < S.Y; ++y)
      for(int x = 0; x < S.X; ++x)
      {
        HashByte(Hash, uchar(Source->GetImage()[y][x]));
        HashByte(Hash, uchar(Source->GetImage()[y][x] >> 8));
      }

    cchar* Planes = "";

    if(Source->GetAlphaMap())
    {
      Planes = "a";

      for(int y = 0; y < S.Y; ++y)
        for(int x = 0; x < S.X; ++x)
          HashByte(Hash, Source->GetAlphaMap()[y][x]);
    }

    if(Source->GetPriorityMap())
    {
      Planes = *Planes ? "ap" : "p";

      for(int y = 0; y < S.Y; ++y)
        for(int x = 0; x < S.X; ++x)
          HashByte(Hash, Source->GetPriorityMap()[y][x]);
    }

    return snprintf(Buffer, Size, "pixels:%dx%d%s:%016llx", S.X, S.Y, Planes, Hash);
  }

  int Describe(const drawlist::command& C, char* Line, int Size)
  {
    cblitdata& D = C.Data;
    cint Fields = Op[C.Op].Fields;
    ctruth ToTarget = D.Bitmap == drawlist::Target;

    if(!ToTarget)
      LastTile = D.Bitmap;

    int n = snprintf(Line, Size, "%s %s", Op[C.Op].Name, ToTarget ? "target" : "scratch");

    if(Fields & SOURCE)
    {
      n += snprintf(Line + n, Size - n, " src=");
      int Named = 0;

      /* The two sources the list itself writes are named by role: their
         pixels are whatever the commands before this one made them. */

      if(C.Source == drawlist::Target)
        Named = snprintf(Line + n, Size - n, "target");
      else if(C.Source == LastTile || C.Source == drawlist::Scratch)
        Named = snprintf(Line + n, Size - n, "scratch");
      else if(drawlist::Name)
        Named = drawlist::Name(C.Source, Line + n, Size - n);

      if(!Named)
        Named = NamePixels(C.Source, Line + n, Size - n);

      n += Named;
    }

    if(Fields & SRC)
      n += snprintf(Line + n, Size - n, " s=%d,%d", D.Src.X, D.Src.Y);

    if(Fields & DEST)
      n += snprintf(Line + n, Size - n, " d=%d,%d", D.Dest.X, D.Dest.Y);

    if(Fields & BORDER)
      n += snprintf(Line + n, Size - n, " b=%d,%d", D.Border.X, D.Border.Y);

    /* 32 bits of it: col24 is 64 wide natively and shares a union with an
       int, so a caller that set Flags never wrote the upper half. */

    if(Fields & LUMINANCE)
      n += snprintf(Line + n, Size - n, " l=%06x", uint(D.Luminance));

    if(Fields & MASK)
      n += snprintf(Line + n, Size - n, " m=%04x", uint(D.MaskColor) & 0xFFFF);

    if(Fields & CUSTOM)
      n += snprintf(Line + n, Size - n, " c=%u", uint(D.CustomData));

    return n;
  }

  void HashLine(cchar* Line, int Length)
  {
    for(int c = 0; c < Length; ++c)
      HashByte(WindowHash, uchar(Line[c]));

    HashByte(WindowHash, '\n');
  }

  /* A flush that is not the window's first is a cut a barrier forced, and
     where the list is cut is part of what it draws. */

  void Digest()
  {
    char Line[384];
    ctruth Listing = harness::IsListingDraws();

    if(WindowCommands)
    {
      ++WindowCuts;
      HashLine("cut", 3);

      if(Listing)
        harness::ListDraw("cut");
    }

    for(size_t c = 0; c < drawlist::Commands.size(); ++c)
    {
      const drawlist::command& C = drawlist::Commands[c];
      int n = Describe(C, Line, sizeof(Line));
      HashLine(Line, n);

      if(Listing)
      {
        v2 Square;

        if(Op[C.Op].Fields & DEST && C.Data.Bitmap == drawlist::Target
           && drawlist::Locate && drawlist::Locate(C.Data.Dest, Square))
          snprintf(Line + n, sizeof(Line) - n, " # square %d,%d", Square.X, Square.Y);

        harness::ListDraw(Line);
      }
    }

    WindowCommands += drawlist::Commands.size();
  }
}

#ifdef IVAN_WASM_BROWSER
void drawlist::WatchLookTile(const bitmap* Map, const bitmap* Scratch, v2 Origin, v2 Size)
{
  LookMap = Map;
  LookDefined = LookScratchDefined = false;
  if(!Map)
    return;
  LookComposite = Scratch;
  LookOrigin = Origin;
  LookSize = Size;
  if(!LookPixels || LookPixels->GetSize() != Size)
  {
    LookPixels.reset(new bitmap(Size));
    LookPixels->ActivateFastFlag();
  }
  if(!LookScratch || LookScratch->GetSize() != Scratch->GetSize())
  {
    LookScratch.reset(new bitmap(Scratch->GetSize()));
    LookScratch->ActivateFastFlag();
    if(Scratch->GetPriorityMap())
      LookScratch->InitPriorityMap(0);
  }
}

bitmap* drawlist::LookTile()
{
  return LookMap && LookDefined ? LookPixels.get() : nullptr;
}
#endif

void drawlist::Open(bitmap* Bitmap)
{
  /* Belt and braces: Close() always empties the list, and ~capture reaches it
     while unwinding too, so a map render that leaves through an exception
     replays the partial list into the target rather than discarding it. */

  Commands.clear();
  Target = Bitmap;
}

void drawlist::Close()
{
  Flush();
  harness::FinishMapCheckpoint();

#ifdef IVAN_WASM_BROWSER
  if(mapcompare::Active)
    mapcompare::End();
#endif

  if(Digesting)
  {
    harness::TraceRender(Renders, WindowCommands, WindowCuts, WindowHash);
    WindowHash = FNVOffsetBasis;
    WindowCommands = WindowCuts = 0;
    LastTile = 0;
  }

  Target = 0;
  ++Renders;
}

void drawlist::Flush()
{
  if(Commands.empty())
    return;

  if(Digesting)
    Digest();

#ifdef IVAN_WASM_BROWSER
  if(mapcompare::Active)
  {
    mapcompare::Flush();
    for(const auto& C : Commands)
    {
      const auto& D = C.Data;
      const auto& Spec = Op[C.Op];
      const int F = Spec.Fields;
      const v2 Zero(0, 0);
      mapcompare::Draw(Spec.Name, C.Source, D.Bitmap,
                       F & SRC ? D.Src : Zero, F & DEST ? D.Dest : Zero,
                       F & BORDER ? D.Border : Zero, F & LUMINANCE ? D.Luminance : 0,
                       F & MASK ? D.MaskColor : 0, F & CUSTOM ? D.CustomData : 0);
      if(!mapcompare::Active)
        break;
    }
  }
#endif

  /* Suspending capture is what stops the replay recording itself, and it is
     needed for more than the blits: DrawRectangle delegates to four line
     calls, each of which is a write method in its own right. */

  bitmap* Suspended = Target;
  Target = 0;

#ifdef IVAN_WASM_BROWSER
  if(LookMap && mapcompare::Active)
    // Replay at the same alias boundary, before any source can change. Never use Map as a source.
    for(const auto& C : Commands)
      ReplayLook(C);
#endif

  for(size_t c = 0; c < Commands.size(); ++c)
  {
    if(Commands[c].CompositeSeed)
      if(const size_t Stamp = composite::ReplayInPlace(c, Suspended))
      {
        c = Stamp;
        continue;
      }

    Replay(Commands[c]);
  }

  Target = Suspended;
  Commands.clear();
}

void drawlist::Replay(const command& C)
{
  switch(C.Op)
  {
   case OP_NORMAL_BLIT: C.Source->NormalBlit(C.Data); break;
   case OP_LUMINANCE_BLIT: C.Source->LuminanceBlit(C.Data); break;
   case OP_NORMAL_MASKED_BLIT: C.Source->NormalMaskedBlit(C.Data); break;
   case OP_LUMINANCE_MASKED_BLIT: C.Source->LuminanceMaskedBlit(C.Data); break;
   case OP_ALPHA_MASKED_BLIT: C.Source->AlphaMaskedBlit(C.Data); break;
   case OP_ALPHA_LUMINANCE_BLIT: C.Source->AlphaLuminanceBlit(C.Data); break;
   case OP_MASKED_PRIORITY_BLIT: C.Source->MaskedPriorityBlit(C.Data); break;
   case OP_ALPHA_PRIORITY_BLIT: C.Source->AlphaPriorityBlit(C.Data); break;
   case OP_FAST_BLIT: C.Source->FastBlit(C.Data.Bitmap); break;
   case OP_FAST_BLIT_POS: C.Source->FastBlit(C.Data.Bitmap, C.Data.Dest); break;
   case OP_FILL:
    C.Data.Bitmap->Fill(C.Data.Dest, C.Data.Border, C.Data.MaskColor);
    break;
   case OP_RECTANGLE:
    C.Data.Bitmap->DrawRectangle(C.Data.Dest, C.Data.Border, C.Data.MaskColor,
                                 C.Data.CustomData != 0);
    break;
   case OP_CLEAR_TO_COLOR: C.Data.Bitmap->ClearToColor(C.Data.MaskColor); break;
   case OP_ALPHA_PUT_PIXEL:
    C.Data.Bitmap->AlphaPutPixel(C.Data.Dest.X, C.Data.Dest.Y, C.Data.MaskColor,
                                 C.Data.Luminance,
                                 static_cast<alpha>(C.Data.CustomData));
    break;
   case OP_FILL_PRIORITY:
    C.Data.Bitmap->FillPriority(static_cast<priority>(C.Data.CustomData));
    break;
  }
}

void drawlist::Record(op Op, const bitmap* Source, cblitdata& Data)
{
  command C;
  C.Source = Taking ? Stabilise(Source) : Source;
  C.Data = Data;
  C.Op = Op;
  C.CompositeSeed = !Taking && Scratch && Source == Target && Data.Bitmap == Scratch
    && Op == OP_NORMAL_BLIT;
  Commands.push_back(C);

  if(Taking)
  {
    ++Taken;
    return;
  }

  ++Recorded;

  if(Commands.size() > Peak)
    Peak = Commands.size();
}

/* The alias barrier. Linear because the list is short -- 65 commands per map
   render on autoplay-2000, 1,783 at its peak -- and because a hit empties it,
   so the scan that found one is the last long one. Every hit the corpora
   produce is fluid::Draw blitting into igraph::FlagBuffer, 983 of them, and
   without this the frame trace moves at line 2,143 (§10.1). Deferring the
   character composite raised that count from 679: a fluid drawn on a body part
   now leaves a command naming FlagBuffer where it used to run at once, and the
   list it waits in is no longer emptied by a read barrier. */

void drawlist::Barrier(const bitmap* Written)
{
  if(Taking)
    return;

#ifdef IVAN_WASM_BROWSER
  if(mapcompare::Active && (Written == Target || mapcompare::IsTile(Written)))
    mapcompare::Cut("off-list target write");
#endif

  if(Written == Target)
  {
    /* A write into the target the list cannot carry. Replaying first is what
       keeps it in order; it then runs immediately, as it always did. */

    ++Aliases;
    Flush();
    return;
  }

  for(size_t c = 0; c < Commands.size(); ++c)
    if(Commands[c].Source == Written)
    {
      ++Aliases;
      Flush();
#ifdef IVAN_WASM_BROWSER
      if(mapcompare::Active)
        mapcompare::Cut("source alias");
#endif
      return;
    }
}

/* Whether a write is one the list carries, and the two barriers on the way.
   The destination is tested first, and that ordering is what removed the read
   barrier: humanoid::DrawBodyParts reads the target into the open composite's
   tile, and a write the list carries needs no barrier whatever it reads,
   because the read happens during the replay with everything before it already
   replayed. Only a write that has to run now can be out of order.

   A taken list replays into no target and holds no order to protect, so
   neither barrier fires inside one. */

truth drawlist::Reaches(const bitmap* Source, bitmap* Dest)
{
  if(Taking)
    return Dest == Target;

  if(Dest == Target || Dest == Scratch)
    return true;

#ifdef IVAN_WASM_BROWSER
  if(mapcompare::Active && (Source == Target || mapcompare::IsTile(Source)))
    mapcompare::Cut("off-list target read");
#endif

  if(Source == Target || (Scratch && Source == Scratch))
  {
    ++Barriers;
    Flush();
  }

  Barrier(Dest);
  return false;
}

truth drawlist::Intercept(op Op, const bitmap* Source, cblitdata& Data)
{
  if(!Reaches(Source, Data.Bitmap))
    return false;

  Record(Op, Source, Data);
  return true;
}

truth drawlist::InterceptFastBlit(const bitmap* Source, bitmap* Dest)
{
  if(!Reaches(Source, Dest))
    return false;

  blitdata B = DEFAULT_BLITDATA;
  B.Bitmap = Dest;
  Record(OP_FAST_BLIT, Source, B);
  return true;
}

truth drawlist::InterceptFastBlitPos(const bitmap* Source, bitmap* Dest, v2 Pos)
{
  if(!Reaches(Source, Dest))
    return false;

  blitdata B = DEFAULT_BLITDATA;
  B.Bitmap = Dest;
  B.Dest = Pos;
  Record(OP_FAST_BLIT_POS, Source, B);
  return true;
}

truth drawlist::InterceptFill(bitmap* Dest, int X, int Y, int Width, int Height,
                              col16 Color)
{
  if(!Reaches(0, Dest))
    return false;

  blitdata B = DEFAULT_BLITDATA;
  B.Bitmap = Dest;
  B.Dest = v2(X, Y);
  B.Border = v2(Width, Height);
  B.MaskColor = Color;
  Record(OP_FILL, 0, B);
  return true;
}

truth drawlist::InterceptRectangle(bitmap* Dest, int Left, int Top, int Right,
                                   int Bottom, col16 Color, truth Wide)
{
  if(!Reaches(0, Dest))
    return false;

  blitdata B = DEFAULT_BLITDATA;
  B.Bitmap = Dest;
  B.Dest = v2(Left, Top);
  B.Border = v2(Right, Bottom);
  B.MaskColor = Color;
  B.CustomData = Wide;
  Record(OP_RECTANGLE, 0, B);
  return true;
}

truth drawlist::InterceptClearToColor(bitmap* Dest, col16 Color)
{
  if(!Reaches(0, Dest))
    return false;

  blitdata B = DEFAULT_BLITDATA;
  B.Bitmap = Dest;
  B.MaskColor = Color;
  Record(OP_CLEAR_TO_COLOR, 0, B);
  return true;
}

truth drawlist::InterceptFillPriority(bitmap* Dest, priority Priority)
{
  if(!Reaches(0, Dest))
    return false;

  blitdata B = DEFAULT_BLITDATA;
  B.Bitmap = Dest;
  B.CustomData = Priority;
  Record(OP_FILL_PRIORITY, 0, B);
  return true;
}

truth drawlist::InterceptAlphaPutPixel(bitmap* Dest, int X, int Y, col16 Color,
                                       col24 Luminance, alpha Alpha)
{
  if(!Reaches(0, Dest))
    return false;

  blitdata B = DEFAULT_BLITDATA;
  B.Bitmap = Dest;
  B.Dest = v2(X, Y);
  B.Luminance = Luminance;
  B.MaskColor = Color;
  B.CustomData = Alpha;
  Record(OP_ALPHA_PUT_PIXEL, 0, B);
  return true;
}

/* Never while Taking: a taken list resolves every source to an identity that
   outlives the frame, and a shared scratch tile has none. Never when the stamp
   would not itself be recorded either -- game::CharacterEntryDrawer composites
   into a felist page, and its parts have to be in the tile before it copies
   them out. */

drawlist::composite::composite(bitmap* Buffer, const bitmap* Into)
: Outer(Scratch)
{
  if(Active() && !Taking && Into == Target)
  {
    Scratch = Buffer;
    ++Composites;
  }
}

size_t drawlist::composite::ReplayInPlace(size_t First, bitmap* Dest)
{
  const auto Fits = [](v2 Pos, v2 Size, v2 Outer)
  {
    return Size.X > 0 && Size.Y > 0 && Pos.X >= 0 && Pos.Y >= 0
      && Pos.X <= Outer.X - Size.X && Pos.Y <= Outer.Y - Size.Y;
  };
  const blitdata& Seed = Commands[First].Data;
  bitmap* Tile = Seed.Bitmap;
  const v2 Zero(0, 0), Size = Tile->GetSize(), Pos = Seed.Src;
  if(Tile == Dest || !Tile->GetPriorityMap() || Seed.Dest != Zero || Seed.Border != Size
     || Seed.Flags != 0 || !Fits(Pos, Size, Dest->GetSize()))
    return 0;

  size_t Stamp = First + 1;
  for(; Stamp < Commands.size(); ++Stamp)
  {
    const command& C = Commands[Stamp];
    if(C.Op == OP_FAST_BLIT_POS && C.Source == Tile && C.Data.Bitmap == Dest && C.Data.Dest == Pos)
      break;

    if(C.Data.Bitmap != Tile || C.Source == Dest || C.Source == Tile)
      return 0;

    // Only row-based RGB operations and the tile's separate priority plane.
    switch(C.Op)
    {
     case OP_FILL_PRIORITY:
      break;
     case OP_MASKED_PRIORITY_BLIT:
     case OP_ALPHA_PRIORITY_BLIT:
     case OP_ALPHA_LUMINANCE_BLIT:
      if(!Fits(C.Data.Dest, C.Data.Border, Size))
        return 0;
      break;
     case OP_ALPHA_PUT_PIXEL:
      if(!Tile->IsValidPos(C.Data.Dest))
        return 0;
      break;
     default:
      return 0;
    }
  }

  // A barrier can leave the seed and stamp in different flushes.
  if(Stamp == Commands.size())
    return 0;

  static std::vector<packcol16*> Rows;
  Rows.resize(Size.Y);
  for(int y = 0; y < Size.Y; ++y)
    Rows[y] = Dest->Image[Pos.Y + y] + Pos.X;

  struct restoreimage
  {
    packcol16**& Image;
    packcol16** Original;
    ~restoreimage() { Image = Original; }
  } Restore{Tile->Image, Tile->Image};
  Tile->Image = Rows.data();

  for(size_t c = First + 1; c < Stamp; ++c)
    Replay(Commands[c]);

  mapview::Cover(Dest, Pos.X, Pos.Y, Size.X, Size.Y);
  ++InPlaceComposites;
  return Stamp;
}

drawlist::sublist::sublist(bitmap* Bitmap, const bitmap* (*Stabiliser)(const bitmap*))
: Outer(Target)
{
  Commands.swap(Held);
  Commands.swap(TakeBuffer);
  Target = Bitmap;
  Stabilise = Stabiliser;
  Taking = true;
  ++Sublists;
}

const std::vector<drawlist::command>& drawlist::sublist::Take() const
{
  return Commands;
}

drawlist::sublist::~sublist()
{
  Commands.clear();
  Commands.swap(TakeBuffer);
  Commands.swap(Held);
  Target = Outer;
  Stabilise = 0;
  Taking = false;
}
