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
#include <cstdlib>
#include <ctime>
#include <ratio>
#include <chrono>

#include "bitmap.h"
#include "error.h"
#include "graphics.h"
#include "festring.h"
#include "harness.h"
#include "rawbit.h"
#include "save.h"
#include "whandler.h"

#include "dbgmsgproj.h"

#ifdef IVAN_WASM_BROWSER

#include <emscripten.h>
#include <emscripten/html5.h>

/* Pull synchronously: a DOM listener must not call into suspended wasm (§11). */

#define PAGE_KEY_CTRL 0x10000
#define PAGE_KEY_FN 0x20000

#define PAGE_FOCUS 1
#define PAGE_ESCAPE_HELD 2
#define PAGE_LAST_WAS_KEY_UP 4
#define PAGE_KEY_DOWN_SEEN 8

EM_JS(int, IvanInputNext, (), {
  var Input = globalThis.ivanInput;

  if(!Input)
    return 0;

  return Input.next();
});

EM_JS(int, IvanInputState, (), {
  var Input = globalThis.ivanInput;

  if(!Input)
    return 0;

  return Input.state();
});

EM_JS(int, IvanPointerNext, (int* Out, int Width, int Height), {
  var Input = globalThis.ivanInput;
  var Event = Input ? Input.nextPointer() : undefined;

  if(!Event)
    return 0;

  var At = Out >> 2;
  HEAP32[At] = Math.floor(Event[0] * Width);
  HEAP32[At + 1] = Math.floor(Event[1] * Height);
  HEAP32[At + 2] = Event[2];
  HEAP32[At + 3] = Event[3];
  return 1;
});

EM_JS(unsigned, IvanPointerState, (int* Out, int Width, int Height), {
  var Input = globalThis.ivanInput;
  var State = Input ? Input.pointerState() : undefined;
  var At = Out >> 2;
  HEAP32[At] = State && State[0] >= 0 ? Math.floor(State[0] * Width) : -1;
  HEAP32[At + 1] = State && State[1] >= 0 ? Math.floor(State[1] * Height) : -1;
  return State ? State[2] : 0;
});

EM_JS(void, IvanPointerDiscard, (), {
  var Input = globalThis.ivanInput;

  if(Input)
    Input.discardPointer();
});

#endif

static truth WindowHasFocus()
{
#ifdef IVAN_WASM_BROWSER
  return IvanInputState() & PAGE_FOCUS;
#else
  return SDL_GetWindowFlags(graphics::GetWindow()) & (SDL_WINDOW_MOUSE_FOCUS | SDL_WINDOW_INPUT_FOCUS);
#endif
}

truth (*globalwindowhandler::ControlLoop[MAX_CONTROLS])();
int globalwindowhandler::Controls = 0;
ulong globalwindowhandler::Tick;
truth globalwindowhandler::ControlLoopsEnabled = true;
truth globalwindowhandler::playInBackground=false;
festring globalwindowhandler::ScrshotDirectoryName = "";
truth bLastSDLkeyEventIsKeyUp=false;

std::vector<SDL_GameController*> globalwindowhandler::controllers;
v2 globalwindowhandler::controller_direction;

std::queue<mouseclick> globalwindowhandler::MouseBuffer;
mouseclick globalwindowhandler::LastMouseEvent;

void globalwindowhandler::InstallControlLoop(truth (*What)())
{
  if(Controls == MAX_CONTROLS)
    ABORT("Animation control frenzy!");

  ControlLoop[Controls++] = What;
}

void globalwindowhandler::DeInstallControlLoop(truth (*What)())
{
  int c;

  for(c = 0; c < Controls; ++c)
    if(ControlLoop[c] == What)
      break;

  if(c != Controls)
  {
    --Controls;

    for(; c < Controls; ++c)
      ControlLoop[c] = ControlLoop[c + 1];
  }
}

bool globalwindowhandler::IsKeyPressed(int iSDLScanCode)
{
  /* Reads the hardware directly, bypassing GetKey, and reaches game state
     through the wizard mode auto play stop, so it must not see the real
     keyboard while a recording is being replayed. */

  if(harness::IsReplaying())
    return false;

#ifdef IVAN_WASM_BROWSER
  return iSDLScanCode == SDL_SCANCODE_ESCAPE && (IvanInputState() & PAGE_ESCAPE_HELD);
#else
  return SDL_GetKeyboardState(NULL)[iSDLScanCode];
#endif
}

/* Serves the replay short circuits in GetKey and ReadKey. When the recording
   runs out there is nothing left to drive the game, so the run ends here:
   quitrequest is caught in game::Run but not in main's menu loop, which is
   exactly where a replay begins and where exhaustion is likeliest.
   exit(0) from inside GetKey already happens on SDL_QUIT below. */

static int ReplayKey(mouseclick& Mouse)
{
  int Key = 0;

  if(!harness::NextReplayKey(Key, Mouse))
  {
    harness::Shutdown();
    FlushUserDataBeforeExit();
    exit(0);
  }

  /* So that --record --replay round trips. */

  harness::RecordKey(Key, Key == KEY_MOUSE_EVENT ? &Mouse : nullptr);
  return Key;
}

#include <algorithm>

std::vector<int> globalwindowhandler::KeyBuffer;
truth (*globalwindowhandler::QuitMessageHandler)() = 0;
bool (*globalwindowhandler::FunctionKeyHandler)(SDL_Keycode) = 0;
bool (*globalwindowhandler::ControlKeyHandler)(SDL_Keycode) = 0;

void globalwindowhandler::Init()
{
  /* graphics::SetMode creates no window when headless, and SDL_ShowWindow of
     a null one is an error rather than a no-op. */

  if(!harness::IsHeadless())
    SDL_ShowWindow(graphics::GetWindow());

#ifdef IVAN_WASM_BROWSER
  /* Ignored rather than merely unread: SDL's listeners are on window, and an
     ignored type is also one it stops calling preventDefault for (§11.2). */

  SDL_EventState(SDL_KEYDOWN, SDL_IGNORE);
  SDL_EventState(SDL_KEYUP, SDL_IGNORE);
  SDL_EventState(SDL_TEXTINPUT, SDL_IGNORE);

  if(!harness::IsHeadless())
  {
    /* SDL's Emscripten backend still calls into wasm for ignored mouse events,
       and cancels touchend unconditionally. Remove only its pointer callbacks. */
    emscripten_set_mousedown_callback("#canvas", nullptr, false, nullptr);
    emscripten_set_mouseup_callback(EMSCRIPTEN_EVENT_TARGET_DOCUMENT, nullptr, false, nullptr);
    emscripten_set_mousemove_callback("#canvas", nullptr, false, nullptr);
    emscripten_set_mouseenter_callback("#canvas", nullptr, false, nullptr);
    emscripten_set_mouseleave_callback("#canvas", nullptr, false, nullptr);
    emscripten_set_wheel_callback("#canvas", nullptr, false, nullptr);
    emscripten_set_touchstart_callback("#canvas", nullptr, false, nullptr);
    emscripten_set_touchmove_callback("#canvas", nullptr, false, nullptr);
    emscripten_set_touchend_callback("#canvas", nullptr, false, nullptr);
    emscripten_set_touchcancel_callback("#canvas", nullptr, false, nullptr);
  }
#endif
}

int iCountFPS=0;
int iLastSecondFPS=0;
std::chrono::high_resolution_clock::time_point tpLastSecondFPS;
int MeasureLastSecondRealFPS(){ //call this every new frame request
  iCountFPS++;

  using namespace std::chrono;
  high_resolution_clock::time_point tpNow = high_resolution_clock::now();
  duration<double, std::milli> delay = tpNow - tpLastSecondFPS;
  if(delay.count() > 1000){ //1s
    iLastSecondFPS=iCountFPS;
    iCountFPS=0; //reset
    tpLastSecondFPS = tpNow; //reset
  }

  return iLastSecondFPS;
}

std::chrono::high_resolution_clock::time_point tpPreviousFrameTime;
double InstaCalcFPS(){ //call this every new frame request
  using namespace std::chrono;
  high_resolution_clock::time_point tpNow = high_resolution_clock::now();
  duration<double, std::milli> delay = tpNow - tpPreviousFrameTime;
  tpPreviousFrameTime = tpNow;
  double d = delay.count();
  if(d==0)d=1; //TODO this may never happen?
  return 1000/d;
}

bool bAllowFrameSkip=true;
int iFrameSkip=0;
std::chrono::high_resolution_clock::time_point tpBefore;
std::chrono::duration<double, std::milli> delay;
int iLastSecCountFPS;
float fInstaFPS;
double dLastFrameTimeMS;
int iDefaultDelayMS=10;
int iAddFrameSkip=0;

void globalwindowhandler::SetAddFrameSkip(int i){
  iAddFrameSkip=i;
  bAllowFrameSkip = iAddFrameSkip!=0;
}

/**
 *  to let user input be more responsive as full dungeon xBRZ may be too heavy
 *  return SDL delay in ms
 */
int FrameSkipOrDraw(){ //TODO could this be simplified?
  bool bWaitAKeyPress=false;
  bool bDoAutoFrameSkip=false;
  bool bDrawFrame=false;
  bool bDelay1MS=false;

  if(iFrameSkip<0)ABORT("iFrameSkip is %d < 0",iFrameSkip);

  if(iAddFrameSkip==-2){
    if(dLastFrameTimeMS>142){ //if it is too slow <= 7 fps
      bWaitAKeyPress=true;
    }else{
      bDoAutoFrameSkip=true;
    }
  }else
  if(iAddFrameSkip==-1){
    bDoAutoFrameSkip=true;
  }

  if(!bWaitAKeyPress){ // if waiting a key press, there will have no stand-by animation at all...
    if(iFrameSkip==0){
      bDrawFrame=true;

      // setup next
      if(bDoAutoFrameSkip){ //TODO improve this automatic mode?
        if(dLastFrameTimeMS>250){ //4fps
          iFrameSkip=10;
        }else
        if(dLastFrameTimeMS>200){ //5fps
          iFrameSkip=5;
        }else
        if(dLastFrameTimeMS>150){
          iFrameSkip=3;
        }else
        if(dLastFrameTimeMS>100){ //10fps
          iFrameSkip=1;
        }

        bDelay1MS=true;
      }else{
        if(iAddFrameSkip==0){ //vanilla  (wont be reached tho cuz of bAllowFrameSkip=false), kept for completeness (in case it changes before calling this method)
          bDrawFrame=true;
        }else
        if(iAddFrameSkip>0){ //fixed
          iFrameSkip=iAddFrameSkip;

          bDelay1MS=true;
        }
      }
    }
  }

  if(bDrawFrame){
    tpBefore = std::chrono::high_resolution_clock::now();
    graphics::BlitDBToScreen();
    delay = std::chrono::high_resolution_clock::now() - tpBefore;
    dLastFrameTimeMS = delay.count();

    //call these ONLY when the frame is actually DRAWN!!! (despite not being actually used yet)
    iLastSecCountFPS = MeasureLastSecondRealFPS();
    fInstaFPS = InstaCalcFPS();
    //DBG5(DBGF(fInstaFPS),DBGI(iLastSecCountFPS),DBGF(dLastFrameTimeMS),DBGI(iAddFrameSkip),DBGI(iFrameSkip));
  }else{
    if(iFrameSkip>0)iFrameSkip--;
    //DBGSI(iFrameSkip);
  }

  if(bDelay1MS){
    return 1;
  }else{
    return iDefaultDelayMS;
  }
}

const int globalwindowhandler::iRestWaitKey = '.';

int iTimeoutDelay=0; // must init with 0
int iTimeoutDefaultKey = globalwindowhandler::iRestWaitKey;
long keyTimeoutRequestedAt;
/**
 * This is intended to remain active ONLY until the user hits any key.
 * iTimeoutMillis can be 0 or >=10
 */
void globalwindowhandler::SetKeyTimeout(int iTimeoutMillis,int iDefaultReturnedKey)//,int iIgnoreKeyWhenDisabling)
{
  if(iTimeoutMillis<0)ABORT("invalid negative timeout %d",iTimeoutMillis);

  iTimeoutDelay = iTimeoutMillis;
  if(iTimeoutDelay>0 && iTimeoutDelay<10)iTimeoutDelay=10; // we are unable to issue commands if it is too low TODO could be less than 10ms?

  iTimeoutDefaultKey=iDefaultReturnedKey;
}
truth globalwindowhandler::IsKeyTimeoutEnabled()
{
  return iTimeoutDelay>0;
}
void globalwindowhandler::CheckKeyTimeout()
{
  if(iTimeoutDelay>0){ // timeout mode is enalbed
    if(!KeyBuffer.empty()){ DBG2(KeyBuffer.size(),KeyBuffer[0]); // user pressed some key
      keyTimeoutRequestedAt=SDL_GetTicks(); // resets reference time to wait from
    }else{ DBG2(keyTimeoutRequestedAt,iTimeoutDelay);
      if( SDL_GetTicks() > (keyTimeoutRequestedAt+iTimeoutDelay) ) //wait for the timeout to...
        KeyBuffer.push_back(iTimeoutDefaultKey); //...simulate the keypress
    }
  }
}
int iTimeoutDelayBkp=0;
void globalwindowhandler::SuspendKeyTimeout()
{
  iTimeoutDelayBkp=iTimeoutDelay;
  iTimeoutDelay=0;
}
void globalwindowhandler::ResumeKeyTimeout()
{
  iTimeoutDelay=iTimeoutDelayBkp;
}

float globalwindowhandler::GetFPS(bool bInsta){
  if(bInsta)return fInstaFPS;
  return iLastSecCountFPS;
}

truth globalwindowhandler::HasKeysOnBuffer(){
  return KeyBuffer.size()>0;
}

void ShowFPS(){ //TODO still flickers sometimes cuz of silhouette?
  if(harness::IsReplaying())
    return;

  static bool bShowFPS = [](){const char* c=std::getenv("IVAN_SHOWFPS");return c!=NULL && strcmp(c,"true")==0;}();
  if(bShowFPS){
    static Uint64 LastTime = globalwindowhandler::GetAnimationTime();
    const auto Now = globalwindowhandler::GetAnimationTime();
    if(Now - LastTime >= 1000){
      static int iMargin=2;
      static v2 v2Margin(iMargin,iMargin);
      static char c[100];

      snprintf(c, sizeof(c), "FPS:ls=%.1f,insta=%.1f", globalwindowhandler::GetFPS(false), globalwindowhandler::GetFPS(true));
      int iDistX = strlen(c)*8 + 10 + 100; // +10 to look good, + 100 cuz of silhouette area
      v2 v2Pos = RES-v2(iDistX,RES.Y)+v2Margin;
      v2 v2Size(iDistX, 8+iMargin*2);

      DOUBLE_BUFFER->Fill(v2Pos,v2Size,BLACK);
      FONT->Printf(DOUBLE_BUFFER,v2Pos+v2Margin,WHITE,"%s",c);
      LastTime = Now;
    }
  }
}

#ifdef IVAN_WASM_BROWSER
void globalwindowhandler::DiscardBufferedInput()
{
  KeyBuffer.clear();
  MouseBuffer = {};
  LastMouseEvent = {};
}
#endif

int globalwindowhandler::GetKey(truth EmptyBuffer)
{
  SDL_Event Event;

  /* Deliberately above everything else in this function: the buffer drain, the
     key timeout reference time, the window focus test, SDL_Delay and
     SDL_WaitEvent. So a replay never blocks, never depends on focus and runs
     under SDL_VIDEODRIVER=dummy. It also means the stand-by animation below
     never runs, so BlitDBToScreen is called only from game code and the frame
     trace of two replays of the same recording can be compared. */

  if(harness::IsReplaying())
    return ReplayKey(LastMouseEvent);

  if(EmptyBuffer)
  {
    PollEvents(&Event);
    KeyBuffer.clear();
    MouseBuffer = {};
  }

  keyTimeoutRequestedAt=SDL_GetTicks();
  int iDelayMS=iDefaultDelayMS;
  for(;;){
    CheckKeyTimeout();

    if(!KeyBuffer.empty())
    {
      int Key = KeyBuffer[0];
      KeyBuffer.erase(KeyBuffer.begin());

      if(Key > 0xE000)
      {
        /* Recorded after the adjustment, which is what the caller receives. */

        Key -= 0xE000;
        harness::RecordKey(Key);
        return Key;
      }

      if(Key && Key < 0x81)
      {
        harness::RecordKey(Key);
        return Key;
      }
    }
    else if(!MouseBuffer.empty())
    {
      LastMouseEvent = MouseBuffer.front();
      MouseBuffer.pop();
      LastMouseEvent.pos /= graphics::GetScale();
      harness::RecordKey(KEY_MOUSE_EVENT, &LastMouseEvent);
      return KEY_MOUSE_EVENT;
    }
    else
    {
      bool bHasFocus = WindowHasFocus();

      bool bPlay=true;

      if(bPlay && !bHasFocus && !playInBackground)
        bPlay=false;

      if(bPlay && Controls==0)
        bPlay=false;

      if(bPlay && !ControlLoopsEnabled)
        bPlay=false;

      bool bHasEvents=PollEvents(&Event)>0;

      if(!bHasEvents)
      {
        if(bPlay)
        {
          static ulong LastTick = 0;
          UpdateTick();

          if(LastTick != Tick)
          {
            LastTick = Tick;
            truth Draw = false;

            for(int c = 0; c < Controls; ++c)
              if(ControlLoop[c]())
                Draw = true;

            /******************
             * the stand-by animation
             */
            ShowFPS();
            if(!bAllowFrameSkip){
              if(Draw)
                graphics::BlitDBToScreen();

              iDelayMS=iDefaultDelayMS;
            }else{
              iDelayMS = FrameSkipOrDraw();
            }

          }

          SDL_Delay(iDelayMS);
        }
        else
        {
          if(bHasFocus){
            iDelayMS=1000/30; //30 FPS on main menu just to not use too much CPU there. If one day it is animated, lower this properly.
            SDL_Delay(iDelayMS);
          }else{
#ifdef IVAN_WASM_BROWSER
            /* No key is an SDL event here, so SDL_WaitEvent would sleep through one. */
            SDL_Delay(1000/30);
#else
            SDL_WaitEvent(&Event);DBGLN;
            ProcessMessage(&Event);DBGLN;
#endif
          }
        }
      }
    }

  }
}

uint globalwindowhandler::PollEvents(SDL_Event* pEvent)
{
  if(pEvent==NULL)
    pEvent=new SDL_Event();

  uint i=0;
  while(SDL_PollEvent(pEvent)){
    ProcessMessage(pEvent);
    i++;
  }

#ifdef IVAN_WASM_BROWSER
  graphics::RefreshPresentation();
  for(int Code = IvanInputNext(); Code; Code = IvanInputNext())
  {
    ProcessPageKey(Code);
    i++;
  }

  /* Keep the existing pixel convention: consumers divide by graphics scale. */
  v2 Size = graphics::GetRes() * graphics::GetScale();
  int Data[4];
  while(IvanPointerNext(Data, Size.X, Size.Y))
  {
    mouseclick Event;
    Event.pos = v2(Data[0], Data[1]);
    Event.btn = Data[2];
    Event.wheelY = Data[3];
    Event.IsMotion = !Event.btn && !Event.wheelY;
    BufferMouseEvent(Event);
    i++;
  }
#endif

  return i;
}

v2 v2MousePos;
uint globalwindowhandler::UpdateMouse()
{
  /* The live pointer reaches the double buffer through the map note and the
     equipment highlights, so pin it while replaying or the frame hash follows
     the mouse around without any game state having changed. */

  if(harness::IsReplaying())
  {
    v2MousePos = ZERO_V2;
    return 0;
  }

#ifdef IVAN_WASM_BROWSER
  v2 Size = graphics::GetRes() * graphics::GetScale();
  int Position[2];
  uint Buttons = IvanPointerState(Position, Size.X, Size.Y);
  v2MousePos = v2(Position[0], Position[1]);
  return Buttons;
#else
  /**
   * global didnt fix the wrong mouse position relatively to the visible cursor...
  if(SDL_GetWindowFlags(graphics::GetWindow()) & SDL_WINDOW_FULLSCREEN_DESKTOP)
    return SDL_GetGlobalMouseState(&v2MousePos.X,&v2MousePos.Y);
  else
   */
    return SDL_GetMouseState(&v2MousePos.X,&v2MousePos.Y);
#endif
}

int globalwindowhandler::ReadKey()
{
  SDL_Event Event;

  /* Delegating reuses GetKey's single replay funnel, so exhaustion handling
     and recording are inherited. A live ReadKey usually answers 0 for nothing
     pending while this always answers the next key: the loops it feeds are
     driven by the wall clock, so their iteration count can never be
     reproduced, only the order in which the keys are consumed. */

  if(harness::IsReplaying())
    return GetKey(false);

#ifdef IVAN_WASM_BROWSER
  PollEvents(&Event);
#else
  if( playInBackground || WindowHasFocus() )
  {
    PollEvents(&Event);
  }
  else
  {
    SDL_WaitEvent(&Event);
    ProcessMessage(&Event);
  }
#endif

  return KeyBuffer.size() ? GetKey(false) : 0;
}

truth globalwindowhandler::WaitForKeyEvent(uint Key)
{
  SDL_Event Event;

  /* Required, not just tidy: character::Act calls WAIT_FOR_KEY_DOWN every tick
     of a voluntary multi turn action, and without focus the SDL_WaitEvent
     below never returns. False also stops a replay from interrupting such an
     action, which it could not do faithfully anyway.

     Beware if FELIST_WAITKEYUP is ever defined: felist.cpp and game.cpp then
     spin on WAIT_FOR_KEY_UP until it is true, which this would make endless. */

  if(harness::IsReplaying())
    return false;

#ifdef IVAN_WASM_BROWSER
  /* What the native loop below does: everything pending is thrown away, and the
     answer is whether one of them was the event asked for. */

  while(SDL_PollEvent(&Event)) {}

  int State = IvanInputState();

  while(IvanInputNext()) {}
  IvanPointerDiscard();

  return State & (Key == SDL_KEYDOWN ? PAGE_KEY_DOWN_SEEN : PAGE_LAST_WAS_KEY_UP);
#else
  if( playInBackground || WindowHasFocus() )
  {
    while(SDL_PollEvent(&Event))
      if(Event.type == Key)
        return true;
  }
  else
    SDL_WaitEvent(&Event);

  return false;
#endif
}

truth globalwindowhandler::IsLastSDLkeyEventWasKeyUp()
{
#ifdef IVAN_WASM_BROWSER
  return IvanInputState() & PAGE_LAST_WAS_KEY_UP;
#else
  return bLastSDLkeyEventIsKeyUp;
#endif
}

v2 globalwindowhandler::GetMouseLocation()
{
  UpdateMouse();
  return v2MousePos;
}

bool globalwindowhandler::IsMouseAtRect(v2 v2TopLeft, v2 v2BorderOrBottomRigh, bool b2ndParmIsBorder)
{
  return IsMouseAtRect(v2TopLeft, v2BorderOrBottomRigh, b2ndParmIsBorder, GetMouseLocation());
}

bool globalwindowhandler::IsMouseAtRect(v2 v2TopLeft, v2 v2BorderOrBottomRigh, bool b2ndParmIsBorder, v2 v2MP)
{
  v2 v2BottomRight = v2BorderOrBottomRigh;
  if(b2ndParmIsBorder)
    v2BottomRight += v2TopLeft;

  return
    v2MP.X > v2TopLeft.X     &&
    v2MP.Y > v2TopLeft.Y     &&
    v2MP.X < v2BottomRight.X &&
    v2MP.Y < v2BottomRight.Y    ;
}

int globalwindowhandler::ChkCtrlKey(SDL_Event* Event)
{
  if(Event->key.keysym.mod & KMOD_CTRL){ //if CTRL is pressed, user expects something else than the normal key, therefore not permissive
    if(ControlKeyHandler!=NULL)
      ControlKeyHandler(Event->key.keysym.sym);
    return iRestWaitKey; //gum TODO 0 should suffice one day...
  }DBGLN;

  return Event->key.keysym.sym;
}

void globalwindowhandler::ProcessKeyDownMessage(SDL_Event* Event)
{DBG4(Event->key.keysym.sym,Event->text.text[0],Event->key.keysym.mod & KMOD_ALT,Event->key.keysym.mod & KMOD_CTRL);

  bLastSDLkeyEventIsKeyUp=false;

  /**
   * Events are splitted between SDL_KEYDOWN and SDL_TEXTINPUT.
   *
   * All managed events must be explicited,
   * so, all keyDown events that will be modified must be handled here,
   * all other non modified keyDown events will be handled by SDL_TEXTINPUT event type outside here.
   *
   * More modifiers also means higher priority.
   *
   * if one or more modifiers are pressed,
   * user expects something else than the normal key,
   * therefore wont fill the key buffer
   *
   * Non handled ctrl+alt+... or ctrl+... or alt+... will be ignored.
   * Tho, they may be overriden by the OS and never reach here...
   */

  if((Event->key.keysym.mod & KMOD_CTRL) && (Event->key.keysym.mod & KMOD_ALT)){
    switch(Event->key.keysym.sym)
    {
    case SDLK_e:
      /**
       * TODO
       * exemplify where this is or can be ever used as tests provided no results on Linux,
       * is it the windows Explorer key? if so #ifdef WIN32 should be used...
       */
      AddKeyToBuffer('\177');
      break;
    }
    return;
  }

  if(Event->key.keysym.mod & KMOD_CTRL){ //TODO right control key is being ignored on lists for ctrl+f filter on the first try
    if(ControlKeyHandler!=NULL) //this one was completely externalized
      ControlKeyHandler(Event->key.keysym.sym);
    AddKeyToBuffer(KEY_SPECIAL + 0xE000);
    return;
  }else
  if(Event->key.keysym.mod & KMOD_ALT){
    switch(Event->key.keysym.sym)
    {
    case SDLK_RETURN:
    case SDLK_KP_ENTER:
      graphics::SwitchMode();
      break;
    }
    return;
  }else
  if(Event->key.keysym.mod & KMOD_SHIFT){
    switch(Event->key.keysym.sym)
    {
    case SDLK_LEFT:
      AddKeyToBuffer(KEY_HOME + 0xE000);
      break;
    case SDLK_RIGHT:
      AddKeyToBuffer(KEY_PAGE_UP + 0xE000);
      break;
    }
    return;
  }

  // other special non buffered keys
  switch(Event->key.keysym.sym)
  {
    case SDLK_F1:    case SDLK_F2:    case SDLK_F3:    case SDLK_F4:    case SDLK_F5:
    case SDLK_F6:    case SDLK_F7:    case SDLK_F8:    case SDLK_F9:    case SDLK_F10:
    case SDLK_F11:   case SDLK_F12:   case SDLK_F13:   case SDLK_F14:   case SDLK_F15:
    case SDLK_F16:   case SDLK_F17:   case SDLK_F18:   case SDLK_F19:   case SDLK_F20:
    case SDLK_F21:   case SDLK_F22:   case SDLK_F23:   case SDLK_F24:
      if(FunctionKeyHandler!=NULL)
        FunctionKeyHandler(Event->key.keysym.sym);
      AddKeyToBuffer(KEY_SPECIAL + 0xE000);
      return;

    case SDLK_SYSREQ:
    case SDLK_PRINTSCREEN:
      if(!ScrshotDirectoryName.IsEmpty())
        DOUBLE_BUFFER->Save(ScrshotNameHandler());
      return; //no buffer
  }

  /////////////////////////////////////////////////////////////////////////////////////////
  ///////////////////////// MODIFIED KEY BUFFER ///////////////////////////////////////////
  /////////////////////////////////////////////////////////////////////////////////////////
  int KeyPressed = 0;
  switch(Event->key.keysym.sym)
  {
    case SDLK_RETURN:
    case SDLK_KP_ENTER:
      // ex.: both SDL keys are mixed into KEY_ENTER
      KeyPressed = KEY_ENTER;
      break;

    case SDLK_DOWN:
    case SDLK_KP_2:
      KeyPressed = KEY_DOWN + 0xE000;
      break;

    case SDLK_UP:
    case SDLK_KP_8:
      KeyPressed = KEY_UP + 0xE000;
      break;

    case SDLK_RIGHT:
    case SDLK_KP_6:
      KeyPressed = KEY_RIGHT + 0xE000;
      break;

    case SDLK_LEFT:
    case SDLK_KP_4:
      KeyPressed = KEY_LEFT + 0xE000;
      break;

    case SDLK_HOME:
    case SDLK_KP_7:
      KeyPressed = KEY_HOME + 0xE000;
      break;

    case SDLK_END:
    case SDLK_KP_1:
      KeyPressed = KEY_END + 0xE000;
      break;
    case SDLK_PAGEUP:
    case SDLK_KP_9:
      KeyPressed = KEY_PAGE_UP + 0xE000;
      break;

    case SDLK_KP_3:
    case SDLK_PAGEDOWN:
      KeyPressed = KEY_PAGE_DOWN + 0xE000;
      break;

    case SDLK_DELETE:
      KeyPressed = KEY_DELETE + 0xE000;
      break;

    case SDLK_INSERT:
      KeyPressed = KEY_INSERT + 0xE000;
      break;

    case SDLK_KP_5:
    case SDLK_KP_PERIOD:
      KeyPressed = iRestWaitKey;
      break;
    
    default:
      KeyPressed = Event->key.keysym.sym;
      if(!KeyPressed)
        return;
  }
  AddKeyToBuffer(KeyPressed);
}

/**
 * buffer of yet non processed commands/textInput
 */
void globalwindowhandler::AddKeyToBuffer(int KeyPressed)
{ DBG1(KeyPressed);
  if(KeyPressed==0)return;

  if( std::find(KeyBuffer.begin(), KeyBuffer.end(), KeyPressed) == KeyBuffer.end() ) //prevent dups TODO because of fast key-repeat OS feature? should be the last key on buffer only then
    KeyBuffer.push_back(KeyPressed);
}

#ifdef IVAN_WASM_BROWSER

/* The page already applied modifiers; only the handler calls still need SDL keycodes. */

void globalwindowhandler::ProcessPageKey(int Code)
{
  int Base = Code & 0xFFFF;

  if(Code & PAGE_KEY_CTRL)
  {
    SDL_Keycode Sym = Base;

    switch(Base)
    {
     case KEY_DELETE: Sym = SDLK_DELETE; break;
     case KEY_LEFT: Sym = SDLK_LEFT; break;
     case KEY_RIGHT: Sym = SDLK_RIGHT; break;
    }

    if(ControlKeyHandler)
      ControlKeyHandler(Sym);

    AddKeyToBuffer(KEY_SPECIAL + 0xE000);
  }
  else if(Code & PAGE_KEY_FN)
  {
    if(FunctionKeyHandler && Base >= 1 && Base <= 12)
      FunctionKeyHandler(SDLK_F1 + Base - 1);

    AddKeyToBuffer(KEY_SPECIAL + 0xE000);
  }
  else if(Base >= 0x100)
    AddKeyToBuffer(Base + 0xE000);
  else
    AddKeyToBuffer(Base);
}

#endif

void globalwindowhandler::BufferMouseEvent(mouseclick mc)
{
  MouseBuffer.push(mc);
}

void globalwindowhandler::ProcessMessage(SDL_Event* Event)
{
  Uint32 type = Event->type;

  switch(type)
  {

   case SDL_WINDOWEVENT:
    switch(Event->window.event)
    {
     case SDL_WINDOWEVENT_SHOWN:
     case SDL_WINDOWEVENT_RESIZED:
     case SDL_WINDOWEVENT_RESTORED:
      graphics::BlitDBToScreen();
      break;
    }
    break;

   case SDL_QUIT:
    if(!QuitMessageHandler || QuitMessageHandler())
    {
#ifdef IVAN_WASM_BROWSER
      harness::Shutdown();
      FlushUserDataBeforeExit();
#endif
      exit(0);
    }
    return;

#ifndef IVAN_WASM_BROWSER
   case SDL_MOUSEBUTTONUP:
     if(Event->button.clicks>0){
       mouseclick mc;
       mc.btn = Event->button.button;
       mc.pos.X=Event->button.x;
       mc.pos.Y=Event->button.y;
       mc.wheelY = 0;
       BufferMouseEvent(mc);
     }
     break;

   case SDL_MOUSEWHEEL: {
     mouseclick mc;
     mc.wheelY = Event->wheel.y;
#if SDL_VERSION_ATLEAST(2, 26, 0)
     mc.pos.X = Event->wheel.mouseX;
     mc.pos.Y = Event->wheel.mouseY;
#else
     SDL_GetMouseState(&mc.pos.X,&mc.pos.Y);
#endif
     BufferMouseEvent(mc);
     break;
   }

   case SDL_MOUSEMOTION: {
     mouseclick mc;
     mc.IsMotion = true;
     mc.pos.X=Event->motion.x;
     mc.pos.Y=Event->motion.y;
     BufferMouseEvent(mc);
     break;
   }
#endif

   case SDL_TEXTINPUT: DBG2(Event->key.keysym.sym,Event->text.text[0]);
     AddKeyToBuffer(Event->text.text[0]);
     break;

   case SDL_CONTROLLERDEVICEADDED:
     controllers.push_back(SDL_GameControllerOpen(Event->cdevice.which));
     break;

   case SDL_CONTROLLERDEVICEREMOVED:
     for(auto& c: controllers) if(SDL_JoystickInstanceID(SDL_GameControllerGetJoystick(c)) == Event->cdevice.which){
       SDL_GameControllerClose(c);
       c = nullptr;
       std::swap(c, controllers.back());
     }
     if(controllers.size() && controllers.back() == nullptr)
       controllers.pop_back();
     break;

  case SDL_CONTROLLERAXISMOTION:
     controller_direction = v2(0, 0);
     for(auto c: controllers) {
       auto x = SDL_GameControllerGetAxis(c, SDL_CONTROLLER_AXIS_LEFTX);
       if(x < -10000) controller_direction.X = -1;
       if(x >  10000) controller_direction.X = +1;
       x = SDL_GameControllerGetAxis(c, SDL_CONTROLLER_AXIS_RIGHTX);
       if(x < -10000) controller_direction.X = -1;
       if(x >  10000) controller_direction.X = +1;
       auto y = SDL_GameControllerGetAxis(c, SDL_CONTROLLER_AXIS_LEFTY);
       if(y < -10000) controller_direction.Y = -1;
       if(y >  10000) controller_direction.Y = +1;
       y = SDL_GameControllerGetAxis(c, SDL_CONTROLLER_AXIS_RIGHTY);
       if(y < -10000) controller_direction.Y = -1;
       if(y >  10000) controller_direction.Y = +1;
       }
     break;

  case SDL_CONTROLLERBUTTONDOWN:
    if(Event->cbutton.button == SDL_CONTROLLER_BUTTON_DPAD_UP) AddKeyToBuffer(0xE000 + KEY_UP);
    if(Event->cbutton.button == SDL_CONTROLLER_BUTTON_DPAD_DOWN) AddKeyToBuffer(0xE000 + KEY_DOWN);
    if(Event->cbutton.button == SDL_CONTROLLER_BUTTON_DPAD_LEFT) AddKeyToBuffer(0xE000 + KEY_LEFT);
    if(Event->cbutton.button == SDL_CONTROLLER_BUTTON_DPAD_RIGHT) AddKeyToBuffer(0xE000 + KEY_RIGHT);
    if(Event->cbutton.button == SDL_CONTROLLER_BUTTON_A) AddKeyToBuffer(0xE000 + KEY_CONTROLLER_A + 3 * controller_direction.Y + controller_direction.X);
    if(Event->cbutton.button == SDL_CONTROLLER_BUTTON_B) AddKeyToBuffer(0xE000 + KEY_CONTROLLER_B);
    if(Event->cbutton.button == SDL_CONTROLLER_BUTTON_X) AddKeyToBuffer(0xE000 + KEY_CONTROLLER_X);
    if(Event->cbutton.button == SDL_CONTROLLER_BUTTON_Y) AddKeyToBuffer(0xE000 + KEY_CONTROLLER_Y);
    break;

   case SDL_KEYUP: DBGLN;
     bLastSDLkeyEventIsKeyUp=true;
     break;

   case SDL_KEYDOWN: DBGLN;
     ProcessKeyDownMessage(Event);
     break;
  }

}

// returns true if shift is being pressed
// else false
truth globalwindowhandler::ShiftIsDown()
{
  return false;
}

// returns filename to be used for screenshot
festring globalwindowhandler::ScrshotNameHandler()
{
  static int ScrshotCount = 0;

  festring ScrshotNum;
  if (ScrshotCount < 10) // prepend 0s so that files are properly sorted in browser (up to 999 at least).
    ScrshotNum << "00" << ScrshotCount;
  else if (ScrshotCount < 100)
    ScrshotNum << "0" << ScrshotCount;
  else
    ScrshotNum << ScrshotCount;

  festring ScrshotName;
  ScrshotName << ScrshotDirectoryName << "Scrshot" << ScrshotNum << ".bmp";

  FILE* Scrshot = fopen(ScrshotName.CStr(), "r");

  if (Scrshot)
  {
    // file exists; close file and increment ScrshotCount
    fclose(Scrshot);
    ++ScrshotCount;
    return ScrshotNameHandler();
  }

  // if file doesn't exist; we can use this filename
  return ScrshotName;
}

void globalwindowhandler::WaitUntil(ulong t)
{
  ulong current = GetClock();
  if(current < t) SDL_Delay(t - current);
}
