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

#include <iostream>
#include <memory>
#include <utility>

#include <cstdarg>
#include <cctype>
#include <cstring>

#ifdef IVAN_WASM_BROWSER
#include <emscripten.h>
#endif

#include "iconf.h"
#include "message.h"
#include "messagecover.h"
#include "uisnapshot.h"
#include "festring.h"
#include "felist.h"
#include "game.h"
#include "graphics.h"
#include "harness.h"
#include "save.h"
#include "bitmap.h"
#include "browsermodal.h"
#include "igraph.h"
#include "sfx.h"
#include "dbgmsgproj.h"

felist msgsystem::MessageHistory(CONST_S("Message history"), WHITE, 128);
festring msgsystem::LastMessage;
festring msgsystem::BigMessage;
int msgsystem::Times;
v2 msgsystem::Begin, msgsystem::End;
truth msgsystem::Enabled = true;
truth msgsystem::BigMessageMode = false;
truth msgsystem::MessagesChanged = true;
bitmap* msgsystem::QuickDrawCache = 0;
int msgsystem::LastMessageLines;

namespace
{
  using uisnapshot::AppendJSONString;
  constexpr int LogX = 13;
  constexpr uint LogRows = 8;
  bool PublishLog = false;
  bool LogDrawn = false;
  unsigned DrawGeneration;
  const std::string EmptySnapshot;
  std::string Snapshot, ShownSnapshot;
  v2 LogSize, ShownLogSize, ShownScreenSize;

#ifdef IVAN_WASM_BROWSER
  EM_JS(void, ShowBrowserLog, (const char* Rows, int X, int Y, int Width,
                              int Height, int ScreenWidth, int ScreenHeight), {
    var Log = globalThis.ivanMessageLog;
    if(Log) Log.show(UTF8ToString(Rows), X, Y, Width, Height, ScreenWidth, ScreenHeight);
  });

  EM_JS(void, HideBrowserLog, (), {
    var Log = globalThis.ivanMessageLog;
    if(Log) Log.hide();
  });
#endif

  // Continuation rows are indented; only message heads start with a clock.
  size_t TimePrefix(const char* Text)
  {
    const char* First = Text + std::strspn(Text, "0123456789");
    if(First == Text)
      return 0;

    const auto ClockEnd = [](const char* Start) -> const char*
    {
      size_t Hours = std::strspn(Start, "0123456789");
      if(!Hours || Start[Hours] != ':' || std::strspn(Start + Hours + 1, "0123456789") != 2)
        return nullptr;
      return Start + Hours + 3;
    };

    const char* End = ClockEnd(*First == ' ' ? First + 1 : Text);
    if(End && *End == '-')
      End = ClockEnd(End + 1);
    return End && (*End == ' ' || *End == '\0') ? End - Text : 0;
  }

  void AppendMessageRow(std::string& Log, const festring& Row, col16 Color)
  {
    const char* Text = Row.CStr();
    const size_t Prefix = TimePrefix(Text);
    Log += "\"time\":";
    AppendJSONString(Log, Text, Prefix);
    Log += ",\"text\":";
    AppendJSONString(Log, Text + Prefix, std::strlen(Text + Prefix));
    Log += ",\"color\":" + std::to_string(Color) + '}';
  }

  std::string MakeSnapshot(const std::vector<felist::quickrow>& Rows, uint Anchor)
  {
    std::string Log = "{\"anchor\":" + std::to_string(Anchor) + ",\"rows\":[";
    for(auto Row = Rows.rbegin(); Row != Rows.rend(); ++Row)
    {
      if(Row != Rows.rbegin())
        Log += ',';
      Log += '{';
      AppendMessageRow(Log, Row->Text, Row->Color);
    }
    return Log + "]}";
  }

  std::string MakeHistorySnapshot(const felist& History)
  {
    std::string Log = "{\"rows\":[";
    for(uint I = 0; I < History.GetLength(); ++I)
    {
      if(I)
        Log += ',';
      Log += "{\"id\":" + std::to_string(I) + ',';
      AppendMessageRow(Log, History.GetEntry(I), History.GetColor(I));
    }
    return Log + "]}";
  }

  void TraceHistory(const char* Op, const std::string* History = nullptr)
  {
    if(!harness::IsTracingMessages())
      return;

    std::string Event = "{\"v\":1,\"surface\":\"message-history\",\"turn\":"
                        + std::to_string(game::GetTurn()) + ",\"op\":\"" + Op + '"';
    if(History)
      Event += ",\"snapshot\":" + *History;
    Event += '}';
    harness::TraceMessages(Event.c_str());
  }

  void PresentLog(bitmap*)
  {
    // A legacy screen invalidates the old draw even if it has already closed.
    const bool Visible = LogDrawn && uisnapshot::CanPresent(DrawGeneration);
    if(!Visible)
      LogDrawn = false;
    const auto& Next = Visible ? Snapshot : EmptySnapshot;
    const bool Changed = Next != ShownSnapshot;
    const bool Resized = Visible && (LogSize != ShownLogSize || RES != ShownScreenSize);
    if(!Changed && !Resized)
      return;

    if(Changed && harness::IsTracingMessages())
    {
      const char* Op = !Visible ? "hide" : ShownSnapshot.empty() ? "show" : "replace";
      std::string Event = "{\"v\":1,\"surface\":\"message-log\",\"turn\":"
                          + std::to_string(game::GetTurn()) + ",\"op\":\"" + Op + '"';
      if(Visible)
        Event += ",\"snapshot\":" + Next;
      Event += '}';
      harness::TraceMessages(Event.c_str());
    }

#ifdef IVAN_WASM_BROWSER
    if(Visible)
      ShowBrowserLog(Next.c_str(), LogX, RES.Y - 122, LogSize.X, LogSize.Y, RES.X, RES.Y);
    else
      HideBrowserLog();
#endif
    ShownSnapshot = Next;
    ShownLogSize = LogSize;
    ShownScreenSize = RES;
  }
}

void msgsystem::AddMessage(cchar* Format, ...)
{
  if(!Enabled)
    return;

  if(BigMessageMode && BigMessage.GetSize() >= 512)
    LeaveBigMessageMode();

  char Message[1024];

  va_list AP;
  va_start(AP, Format);
  vsnprintf(Message, sizeof(Message), Format, AP);
  va_end(AP);

  festring Buffer(Message);

  if(!Buffer.GetSize())
    ABORT("Empty message request!");

#ifndef NOSOUND
  soundeffects::playSound(Buffer);
#endif

  Buffer.Capitalize();

  /* Comment the first line and uncomment the second before the release! */

  if(isalpha(Buffer[Buffer.GetSize() - 1]))
    //Buffer << " (this sentence isn't terminated correctly because Hex doesn't know grammar rules)";
    Buffer << '.';

  if(BigMessageMode)
  {
    if(BigMessage.GetSize())
      BigMessage << ' ';

    BigMessage << Buffer; DBG1(Buffer.CStr());
    return;
  }

  ivantime Time;
  game::GetTime(Time);

  if(Buffer == LastMessage)
  {
    for(int c = 0; c < LastMessageLines; ++c)
      MessageHistory.Pop();

    ++Times;
    End = v2(Time.Hour, Time.Min);
  }
  else
  {
    Times = 1;
    Begin = End = v2(Time.Hour, Time.Min);
    LastMessage = Buffer;
    LastMessage.EnsureOwnsData();
  }

  festring Temp;

  if(ivanconfig::IsShowTurn())
  {
    Temp << game::GetTurn() << " ";
  }

  Temp << Begin.X << ':';

  if(Begin.Y < 10)
    Temp << '0';

  Temp << Begin.Y;

  if(Begin != End)
  {
    Temp << '-' << End.X << ':';

    if(End.Y < 10)
      Temp << '0';

    Temp << End.Y;
  }

  if(Times != 1)
    Temp << " (" << Times << "x)";

  Temp << ' ';
  int Marginal = Temp.GetSize();
  Temp << Buffer; DBG1(Temp.CStr());

  std::vector<festring> Chapter;
  festring::SplitString(Temp, Chapter, 78, Marginal);

  for(uint c = 0; c < Chapter.size(); ++c)
    MessageHistory.AddEntry(Chapter[c], WHITE);

  MessageHistory.SetSelected(MessageHistory.GetLastEntryIndex());
  LastMessageLines = Chapter.size();
  MessagesChanged = true;
}

void msgsystem::Draw()
{
  truth WasInBigMessageMode = BigMessageMode;
  LeaveBigMessageMode();

  if(MessagesChanged)
  {
    std::vector<felist::quickrow> Rows;
    MessageHistory.QuickDraw(QuickDrawCache, LogRows, PublishLog ? &Rows : nullptr);
    if(PublishLog)
      Snapshot = MakeSnapshot(Rows, MessageHistory.GetSelected());
    MessagesChanged = false;
  }

  v2 Size = QuickDrawCache->GetSize();
  int Y = RES.Y - 122;
  if(PublishLog && !messagecover::Active())
  {
    LogDrawn = true;
    DrawGeneration = messagecover::Generation();
    LogSize = Size;
  }
  blitdata B = { DOUBLE_BUFFER,
                 { 0, 0 },
                 { LogX, Y },
                 { Size.X, Size.Y },
                 { 0 },
                 0,
                 0 };

  QuickDrawCache->NormalBlit(B);
  igraph::BlitBackGround(v2(13, Y), v2(1, 1));
  igraph::BlitBackGround(v2(12 + Size.X, Y), v2(1, 1));
  igraph::BlitBackGround(v2(13, Y + Size.Y - 1), v2(1, 1));
  igraph::BlitBackGround(v2(12 + Size.X, Y + Size.Y - 1), v2(1, 1));

  if(WasInBigMessageMode)
    EnterBigMessageMode();
}

void msgsystem::DrawMessageHistory()
{
  game::RegionListItemEnable(false); //this fix the problem that happens on death
  game::RegionSilhouetteEnable(false);

  std::string History;
  if(MessageHistory.GetLength())
  {
#ifdef IVAN_WASM_BROWSER
    if(!harness::IsReplaying() || harness::IsTracingMessages())
#else
    if(harness::IsTracingMessages())
#endif
      History = MakeHistorySnapshot(MessageHistory);
  }

#ifdef IVAN_WASM_BROWSER
  if(!History.empty() && browsermodal::Open("message-history", History.c_str()))
  {
    messagecover Cover;
    PresentLog(nullptr);
    TraceHistory("open", &History);
    browsermodal::Wait();
    TraceHistory("close");
    // The raster history needs one dismissal, not the page's navigation.
    harness::RecordKey(KEY_ESC);
    return;
  }
#endif

  MessageHistory.SetPageLength(ivanconfig::GetStackListPageLength());
  if(!History.empty())
    TraceHistory("open", &History);
  MessageHistory.Draw();
  if(!History.empty())
    TraceHistory("close");
}

void msgsystem::Format()
{
  LogDrawn = false;
  MessageHistory.Empty();
  LastMessage.Empty();
  MessagesChanged = true;
  BigMessageMode = false;
}

void msgsystem::Save(outputfile& SaveFile)
{
  MessageHistory.Save(SaveFile);
  SaveFile << LastMessage << Times << Begin << End;
}

void msgsystem::Load(inputfile& SaveFile)
{
  MessageHistory.Load(SaveFile);
  SaveFile >> LastMessage >> Times >> Begin >> End;
  MessagesChanged = true;
}

void msgsystem::ScrollDown()
{
  if(MessageHistory.GetSelected() < MessageHistory.GetLastEntryIndex())
  {
    MessageHistory.EditSelected(1);
    MessagesChanged = true;
  }
}

void msgsystem::ScrollUp()
{
  if(MessageHistory.GetSelected())
  {
    MessageHistory.EditSelected(-1);
    MessagesChanged = true;
  }
}

void msgsystem::LeaveBigMessageMode()
{
  BigMessageMode = false;

  if(BigMessage.GetSize())
  {
    AddMessage("%s", BigMessage.CStr());
    BigMessage.Empty();
  }
}

void msgsystem::Init()
{
#ifdef IVAN_WASM_BROWSER
  PublishLog = true;
#else
  PublishLog = harness::IsTracingMessages();
#endif
  // Publish during presentation, after legacy overlays have had a chance to cover the log.
  if(PublishLog)
    graphics::AddDrawAboveAll(&PresentLog, 110000, "MessageLog");

  QuickDrawCache = new bitmap(v2((game::GetMaxScreenXSize() << 4) + 6, 106));
  QuickDrawCache->ActivateFastFlag();
  game::SetStandardListAttributes(MessageHistory);
  MessageHistory.AddFlags(INVERSE_MODE);
}

void msgsystem::DeInit()
{
  LogDrawn = false;
  if(PublishLog)
    PresentLog(nullptr);

  delete QuickDrawCache;

#ifndef NOSOUND
  soundeffects::deInitSound();
#endif
}

void msgsystem::ThyMessagesAreNowOld()
{
  if(MessageHistory.GetColor(MessageHistory.GetLastEntryIndex()) == WHITE)
    MessagesChanged = true;

  for(uint c = 0; c < MessageHistory.GetLength(); ++c)
    MessageHistory.SetColor(c, LIGHT_GRAY);
}
