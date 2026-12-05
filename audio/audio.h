/*
    audio.h : MIDI Audio Implementation for IVAN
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
#ifndef __AUDIO_H__
#define __AUDIO_H__


#include <cstdint>
#include <string>
#include <vector>

#include "festring.h"

class audio
{
public:
   enum
   {
      STOPPED = 0,
      PLAYING = 1,
      MAX_INTENSITY_VOLUME = 127
   };

   static void Init(cfestring&);
   static int GetMIDIOutputDevices(std::vector<std::string>& deviceNames);
   static int ChangeMIDIOutputDevice(int newPort);
   static cfestring& GetCurrentlyPlayedFile();
   static void SetVolumeLevel(int vol);
   static void IntensityLevel(int intensity);
   static void LoadMIDIFile(cfestring& filename, int, int);
   static void ClearMIDIPlaylist(cfestring& exceptFilename = CONST_S(""));
   static void SetPlaybackStatus(uint8_t newStateBitmap);
};

#endif
