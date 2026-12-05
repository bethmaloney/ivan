/* Menu or playing, inferred from the music playlist and the save files the game
   opens, since the C++ announces neither. The argument is in web/README.md. */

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
