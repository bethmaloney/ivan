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

#ifndef __HARNESS_H__
#define __HARNESS_H__

#include "typedef.h"

struct mouseclick;
struct felistresult;
class bitmap;

/*
 * Differential test harness: deterministic input record/replay, per frame
 * hashing of the double buffer, RNG call counting and screen capture.
 *
 * Everything here is inert until harness::ParseArgs() sees one of --record,
 * --replay, --trace, --frame-trace, --draw-trace, --draw-list, --message-trace, --seed, --shot,
 * --shot-dir, --text, --visual-checkpoints or --headless. This
 * header is included from femath.cpp, whandler.cpp, graphics.cpp, sfx.cpp and
 * rawbit.cpp, all of which are compiled in every #ifdef branch, so it must not
 * pull in SDL, graphics.h or anything from Main.
 */

namespace harness
{
  /* Implementation detail; use the queries below. These are extern so that
     the queries can be inline reads and Rand() pays nothing when disabled. */

  extern truth Recording;
  extern truth Replaying;
  extern truth Tracing;
  extern truth CapturingText;
  extern truth Headless;
  extern ulong RandCount;

  /* Diagnostic attribution of RNG draws. RandCount counts every MT draw;
     GameRandCount counts only those made outside a femath::SaveSeed/LoadSeed
     bracket, which are the ones that actually advance the game stream. Draws
     inside a bracket are discarded by LoadSeed and cannot affect game state -
     unless the brackets nest, which the single mtb backup slot cannot express.
     NestedBrackets counts every SaveSeed entered at depth > 0. */

  extern ulong GameRandCount;
  extern int SeedDepth;
  extern ulong NestedBrackets;

  /* The presentation generator's draws (visualrand, femath.h). Counted apart
     because they are not evidence of anything the game did: two runs that
     differ here and agree on GameRandCount are two runs of the same game. */

  extern ulong VisualRandCount;

  void ParseArgs(int, char**);
  void Shutdown();

  inline truth IsRecording() { return Recording; }
  inline truth IsReplaying() { return Replaying; }
  inline truth IsTracing() { return Tracing; }
  inline truth IsCapturingText() { return CapturingText; }

  truth IsTracingMessages();
  void TraceMessages(cchar*);
  truth IsTracingHUD();
  void TraceHUD(cchar*);

  /*
   * --headless: run with no display and no audio device. Every SDL call that
   * needs one is skipped - the window, the renderer, the streaming texture,
   * the final blit and Mix_OpenAudio - and nothing else is. The game still
   * renders in full, because rendering is software into the bitmap double
   * buffer and only the last blit ever reaches the GPU, so TraceFrame() still
   * hashes exactly what it hashes with a window open.
   *
   * This is what lets the WASM build run under bare node: Emscripten's SDL2
   * port binds to the DOM at video init (emscripten_get_screen_size wants
   * `screen`) and its audio backend wants an AudioContext, neither of which
   * exists outside a browser. Native and WASM then run the same path, which
   * is the point - a frame comparison across two platforms is only evidence
   * if both took the same route to the frame.
   */

  inline truth IsHeadless() { return Headless; }

  void RecordKey(int, const mouseclick* = nullptr);
  truth NextReplayKey(int&, mouseclick&);
  void RecordFelistResult(const felistresult&);
  truth ReplayFelistResult(felistresult&);

  /*
   * Two traces, because they die at different times.
   *
   * TraceGameStep is the game's, sampled from game::Run's loop -- one call is
   * one step of the game, and no part of that depends on anything being drawn.
   * It survives graphics leaving C++ for web/, which is the whole reason the
   * two were separated: until then rng and grng shared a file with a hash of
   * the C++ double buffer, and would have died with it (docs/port-log.md
   * §6.10d).
   *
   * TraceFrame is the presentation's, sampled from BlitDBToScreen, and hashes
   * that double buffer. When the renderer moves it is replaced rather than
   * ported: whatever draws the game then owns the question "do these pixels
   * match", and the game trace is unaffected by the answer.
   *
   * Both emit a record only when their own content changed, so a game that is
   * waiting for a key and a screen that is not moving both cost one line.
   */

  void TraceGameStep();
  void TraceFrame();

  /* A third trace, the draw list's: presentation, but it outlives the frame
     trace (docs/port-log.md §10.7). Both are called by drawlist.cpp only. */

  extern truth ListingDraws;

  inline truth IsListingDraws() { return ListingDraws; }
  void TraceRender(ulong Render, ulong Commands, ulong Cuts, unsigned long long Hash);
  void ListDraw(cchar* Line);

  /*
   * What a game-trace record carries. This header cannot include anything from
   * Main (see the note at the top), so game.cpp registers a reader and the
   * harness calls it; with none registered the game trace still runs and
   * carries the draw counts alone.
   *
   * These fields are chosen to move when the game moves and to cost nothing to
   * read. The two ID counters are the cheap half of a state digest: they say
   * how many characters and items have ever been created, which no rng count
   * can tell you and which diverges early when two runs part company.
   */

  struct gamestate
  {
    long Turn;
    ulong Tick;
    int Dungeon;
    int Level;
    int PlayerX;
    int PlayerY;
    int PlayerHP;
    ulong NextCharacterID;
    ulong NextItemID;
  };

  typedef truth (*gamestatereader)(gamestate&);

  void SetGameStateReader(gamestatereader);

  /* The state digest, docs/port-log.md §7.5a. statehash takes explicit values,
     never memory, so no pointer, padding or host-sized long can reach it. */

  class statehash
  {
   public:
    void Add(long long Value)
    {
      unsigned long long Bits = Value;

      for(int c = 0; c < 8; ++c, Bits >>= 8)
        Hash = (Hash ^ (Bits & 0xFF)) * 1099511628211ULL;
    }
    /* By bit pattern: IEEE-754 doubles are the same eight bytes on both targets. */
    void AddDouble(double);
    void AddString(cchar*);
    unsigned long long Get() const { return Hash; }
   private:
    unsigned long long Hash = 14695981039346656037ULL;
  };

  cint StateDigestAttributes = 16;

  struct statedigest
  {
    int HP, MaxHP, Stamina;
    long long NP, AP, Money, States;
    int Attributes; /* how many of Attribute[] the reader filled */
    int Attribute[StateDigestAttributes];
    int Items;      /* in the player's inventory */
    int AreaX, AreaY;
    int FloorItems, Characters;
    statehash Experience, Body, Inventory, Equipment;
    statehash Terrain, Floor, Population;
  };

  typedef truth (*statedigestreader)(statedigest&);

  void SetStateDigestReader(statedigestreader);
  void TraceStateDigest();

  /*
   * Screen capture. The point of these is that a headless replay is otherwise
   * unreviewable: a frame hash proves two runs agree but says nothing about
   * what is on the screen, so there is no way to decide what to press next.
   *
   * RecordText is the text layer. Every glyph IVAN draws goes through
   * rawbitmap::Printf/PrintfUnshaded, so logging the strings there recovers
   * the message log, the side panel, menus and prompts as real text rather
   * than as 8x8 pixel blocks in a screenshot. Target is the bitmap* being
   * drawn into, kept opaque here so this header stays free of bitmap.h; the
   * implementation compares it against DOUBLE_BUFFER to tell text drawn
   * straight to the screen from text drawn into an offscreen buffer.
   */

  void RecordText(const void* Target, int X, int Y, int Color, cchar* Text);

  /* Writes the double buffer as a PNG, plus a sidecar .txt holding the text
     layer of the same frame. Reason is stamped into the sidecar. */

  void WriteShot(cchar* FileName, cchar* Reason);

  truth WantsMapCheckpoint();
  void ObserveMap(cv2& Tiles, cv2& Origin, cv2& Extent);
  void FinishMapCheckpoint();
  void MarkRainDraw(const bitmap*);
  truth WantsMapStretch();
  void ObserveMapStretch(cv2& Src, cv2& Dest, cv2& Extent, int Scale, truth Xbrz);
  void ObserveComposition(bitmap*);

  /* Rand() is called millions of times per level generation, so this counts
     unconditionally rather than branching. It counts every MT draw, including
     the ones made inside femath::SaveSeed/LoadSeed brackets that are later
     discarded - see the comment in harness.cpp. It does not see the
     presentation generator at all; CountVisualRand does. */

  inline void CountRand() { ++RandCount; if(!SeedDepth) ++GameRandCount; }
  inline void CountVisualRand() { ++VisualRandCount; }
  inline ulong GetRandCount() { return RandCount; }
  inline ulong GetGameRandCount() { return GameRandCount; }
  inline ulong GetVisualRandCount() { return VisualRandCount; }

  /* Called from femath::SaveSeed/LoadSeed only. */

  inline void EnterSeedBracket() { if(SeedDepth++) ++NestedBrackets; }
  inline void LeaveSeedBracket() { if(SeedDepth > 0) --SeedDepth; }

  truth HasSeedOverride();
  ulong GetSeedOverride();

  /* --visual-seed. Unlike the game seed this always has a value, because a run
     that pins nothing else still has to reproduce its own frames. */

  ulong GetVisualSeed();
}

#endif
