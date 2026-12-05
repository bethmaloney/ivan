/*
    audio.cpp : MIDI Audio Implementation for IVAN
    Copyright (c) 2004-2016 Adrian M. Gin

    This program is free software; you can redistribute it and/or modify
    it under the terms of the GNU General Public License v2 as published by
    the Free Software Foundation;

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License along
    with this program; if not, write to the Free Software Foundation, Inc.,
    51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.

    The above copyright notice and this permission notice shall be
    included in all copies or substantial portions of the Software.

*/


#include "audio.h"

#ifdef __EMSCRIPTEN__
#include <cstdlib>
#include <emscripten.h>

static int TargetIntensity;
static bool IsInitialized;
static int CurrentMIDIOutPort;
static std::vector<festring> Tracks;
static festring CurrentTrack;

/* The browser plays the music; this decides what it should be (docs/port-log.md
   §9.8). The split is the one sfx.cpp already makes for effects, and the same
   reasoning puts the cut in the same place: the playlist is built from the
   level scripts by dungeon::PrepareMusic and belongs to the game, while
   fetching, decoding, looping and mixing belong to the page.

   Fire and forget in both directions but one. Nothing here waits on the page,
   so asyncify has nothing to unwind and a slow fetch cannot stall a turn, and
   everything that can fail -- a missing render, a decode error, a context the
   autoplay policy still holds suspended -- fails on the JS side and stays
   quiet.

   The exception is IvanMusicCurrentIndex, which has to answer *now* because
   dungeon::PrepareMusic branches on it. It is a plain synchronous EM_JS
   returning an int: no promise, no callback into wasm, nothing for asyncify.
   An index into the playlist rather than a string keeps the ownership of that
   memory on this side, where it already is. */

EM_JS(void, IvanMusicPlaylist, (const char* Names), {
  var Music = globalThis.ivanMusic;

  if(!Music)
    return;

  Music.setPlaylist(UTF8ToString(Names));
});

EM_JS(void, IvanMusicPlaying, (int State), {
  var Music = globalThis.ivanMusic;

  if(!Music)
    return;

  Music.setPlaying(!!State);
});

EM_JS(void, IvanMusicVolume, (int Level), {
  var Music = globalThis.ivanMusic;

  if(!Music)
    return;

  Music.setVolume(Level);
});

EM_JS(void, IvanMusicIntensity, (int Level), {
  var Music = globalThis.ivanMusic;

  if(!Music)
    return;

  Music.setIntensity(Level);
});

EM_JS(int, IvanMusicCurrentIndex, (), {
  var Music = globalThis.ivanMusic;

  if(!Music)
    return -1;

  return Music.currentIndex();
});

/* Pushed whole on every change rather than as add/remove deltas, because the
   list is at most a handful of names and a single authoritative copy cannot
   fall out of step with this one. dungeon::PrepareMusic mutates it several
   times per level change; the page compares against what it already has and
   does nothing when they match, so the repeats cost nothing and the music does
   not restart. */

static void PushPlaylist()
{
   festring Names;

   for(uint c = 0; c < Tracks.size(); ++c)
   {
      if(c)
         Names << ',';

      Names << Tracks[c];
   }

   IvanMusicPlaylist(Names.CStr());
}


static void DeInit()
{
   audio::SetPlaybackStatus(audio::STOPPED);
   IsInitialized = false;
   Tracks.clear();
   PushPlaylist();
}

void audio::Init(cfestring&)
{
   CurrentMIDIOutPort = -1;
   TargetIntensity = 0;
   CurrentTrack.Empty();
   IsInitialized = true; // EXIT_RUNTIME runs DeInit to stop the page's music.
   PushPlaylist();
   std::atexit(DeInit);
}

cfestring& audio::GetCurrentlyPlayedFile()
{
   /* The page chose the track, so this is a readback rather than a field.
      dungeon::PrepareMusic calls it on every level change to decide whether
      the new area shares the track already playing, and keeps it running if so
      (dungeon.cpp:174) -- so an answer that is merely plausible would restart
      the music at every staircase.

      Resolved through the playlist by index: the page holds the name it picked
      and looks it up in the list this side last pushed, which stays right
      across the reorder ClearMIDIPlaylist performs. Out of range means nothing
      is playing, and an empty string is what PrepareMusic already handles. */

   int Index = IvanMusicCurrentIndex();

   if(Index >= 0 && Index < int(Tracks.size()))
      CurrentTrack = Tracks[Index];
   else
      CurrentTrack.Empty();

   return CurrentTrack;
}

int audio::ChangeMIDIOutputDevice(int newPort)
{
   if(!IsInitialized)
      return 0;

   if(newPort != CurrentMIDIOutPort)
   {
      CurrentMIDIOutPort = newPort;
      SetPlaybackStatus(newPort ? PLAYING : STOPPED);
   }

   return 0;
}

int audio::GetMIDIOutputDevices(std::vector<std::string>& deviceNames)
{
   if(!IsInitialized)
      return 0;

   // One pseudo-device enables the soundtrack by default in ivanconfig.
   deviceNames.push_back("Web Audio");
   return int(deviceNames.size());
}

void audio::SetVolumeLevel(int vol)
{
   IvanMusicVolume(vol);
}

void audio::IntensityLevel(int intensity)
{
   if(intensity != TargetIntensity)
   {
      TargetIntensity = intensity;
      IvanMusicIntensity(intensity);
   }
}

void audio::SetPlaybackStatus(uint8_t newStateBitmap)
{
   IvanMusicPlaying(newStateBitmap & PLAYING);
}

void audio::ClearMIDIPlaylist(cfestring& exceptFilename)
{
   for(auto it = Tracks.begin(); it != Tracks.end();)
   {
      if(!exceptFilename.IsEmpty() && *it == exceptFilename)
         ++it;
      else
         it = Tracks.erase(it);
   }

   PushPlaylist();
}

void audio::LoadMIDIFile(cfestring& filename, int, int)
{
   Tracks.push_back(filename);
   PushPlaylist();
}

#else

void audio::Init(cfestring&) {}
int audio::GetMIDIOutputDevices(std::vector<std::string>&) { return 0; }
int audio::ChangeMIDIOutputDevice(int) { return 0; }
cfestring& audio::GetCurrentlyPlayedFile()
{
   static const festring NoTrack;
   return NoTrack;
}
void audio::SetVolumeLevel(int) {}
void audio::IntensityLevel(int) {}
void audio::LoadMIDIFile(cfestring&, int, int) {}
void audio::ClearMIDIPlaylist(cfestring&) {}
void audio::SetPlaybackStatus(uint8_t) {}

#endif
