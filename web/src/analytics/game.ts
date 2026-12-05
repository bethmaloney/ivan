/*
 * Where the game is -- menu or playing -- worked out from the two things the
 * wasm side already lets the page see: the music playlist and the save files it
 * opens.
 *
 * Nothing in the C++ announces "a game started". But game.cpp pushes
 * newgame.mid at the top of NEW_GAME, mainmenu.mid whenever game::End returns
 * to the menu, and defeat.mid / victory.mid from the two endings, and
 * audio::PushPlaylist forwards every change whatever the volume is. So a new
 * game, a death, a win and a quit are all readable from here without a new
 * seam.
 *
 * A loaded game is not, quite: game::Load sets no music, so a save made on the
 * world map resumes with mainmenu.mid still on the list until the player walks
 * into somewhere. What a load does do is open a world or level file to read.
 * The Continue menu reads each .sav for its header and never touches those, so
 * a read-only open of anything else under Save/ is a game being loaded.
 *
 * It is inference, and web/README.md says what it cannot tell apart.
 */

export type Started = 'new' | 'loaded';
export type Ended = 'death' | 'victory' | 'quit';

export interface Watcher {
  playlist(Names: string): void;
  opened(Path: string, Flags: number): void;
  playing(): boolean;
}

const Saves = '/ivan/Save/';
const AccessMode = 3;            /* O_ACCMODE; 0 is O_RDONLY */

const Menu = 'mainmenu.mid';
const NewGame = 'newgame.mid';
const Defeat = 'defeat.mid';
const Victory = 'victory.mid';

export function Watch(OnStart: (How: Started) => void,
                      OnEnd: (How: Ended) => void): Watcher {
  let Playing = false;
  let Ending: Ended = 'quit';

  return {
    playing: () => Playing,

    opened(Path: string, Flags: number): void {
      if(Playing || (Flags & AccessMode) !== 0 || !Path.startsWith(Saves))
        return;

      if(Path.endsWith('.sav') || Path.endsWith('.tmp'))
        return;

      Playing = true;
      OnStart('loaded');
    },

    playlist(Names: string): void {
      const List = Names ? Names.split(',').filter(Boolean) : [];

      /* ClearMIDIPlaylist pushes an empty list on the way to every new one. */

      if(!List.length)
        return;

      if(List.includes(Menu)) {
        if(Playing) {
          Playing = false;
          OnEnd(Ending);
        }

        Ending = 'quit';
        return;
      }

      if(List.includes(Defeat))
        Ending = 'death';
      else if(List.includes(Victory))
        Ending = 'victory';

      if(!Playing) {
        Playing = true;
        OnStart(List.includes(NewGame) ? 'new' : 'loaded');
      }
    }
  };
}
