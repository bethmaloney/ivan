/*
 * What the wasm side calls on the page, declared once.
 *
 * These are not types the compiler can check across the boundary: EM_JS and
 * EM_ASYNC_JS paste JavaScript into ivan.js, so `Music.setVolume(Level)`
 * resolving to nothing is a silent no-op at runtime rather than any kind of
 * error -- and the corpora cannot see it, because a headless replay makes no
 * sound. contract.test.ts parses the bridge blocks out of the C++ and checks
 * them against this in both directions, so a call that is not declared fails and a
 * declaration nothing calls any more fails too.
 *
 * The C++ side is the authority on the names. When it changes, this changes.
 */

export interface Bridge {
  /* Where the EM_JS block lives, so a failure names the file to open. */
  source: string;
  methods: readonly string[];
}

export const Bridges: Record<string, Bridge> = {
  ivanSfx: {
    source: 'FeLib/Source/sfx.cpp',
    methods: ['play']
  },

  ivanMusic: {
    source: 'audio/audio.cpp',
    methods: ['setPlaylist', 'setPlaying', 'setVolume', 'setIntensity', 'currentIndex']
  },

  ivanSaves: {
    source: 'FeLib/Source/save.cpp',
    methods: ['stats', 'flush']
  },

  /* The one bridge the game reads from rather than talks to. Still wasm calling
     the page: the page never calls in. */

  ivanInput: {
    source: 'FeLib/Source/whandler.cpp',
    methods: ['next', 'state', 'nextPointer', 'pointerState', 'discardPointer']
  },

  ivanMapCompare: {
    source: 'FeLib/Source/mapcompare.cpp',
    methods: ['firstRender', 'begin', 'flush', 'draw', 'cut', 'end', 'effect', 'finish']
  },

  ivanPlayerHUD: {
    source: 'Main/Source/playerhud.cpp',
    methods: ['show', 'hide']
  },

  ivanMessageLog: {
    source: 'Main/Source/message.cpp',
    methods: ['show', 'hide']
  },

  ivanMapView: {
    source: 'FeLib/Source/mapcompare.cpp',
    methods: ['tracking', 'visible', 'profile', 'present']
  },

  ivanFrame: {
    source: 'FeLib/Source/graphics.cpp',
    methods: ['present', 'configure', 'scale', 'isFullscreen', 'toggleFullscreen']
  },
  ivanModal: {
    source: 'FeLib/Source/browsermodal.cpp',
    methods: ['open', 'takeResult']
  }
};

/* A bridge added in any of these directories is part of the contract. */

export const SourceDirs: readonly string[] = ['FeLib/Source', 'audio', 'Main/Source'];
