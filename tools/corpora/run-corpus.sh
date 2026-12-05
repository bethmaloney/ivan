#!/bin/sh
# Replay one corpus into an isolated directory and capture its trace.
#
# The harness options are pinned here on purpose. docs/port-log.md §6.6 records that
# changing them changes the process's allocation history, which used to change
# the run with it; that sensitivity is closed, but a golden trace is only a
# golden trace if the command line that produced it is fixed. Change the options
# and you must regenerate every golden file. An optional sibling .conf file
# pins display options for just that recording.
#
# --headless is one of those pinned options and is what makes this script work
# on both targets: it drops the window, the renderer and the audio device while
# leaving the software rendering that TraceFrame() hashes untouched. Native runs
# produce byte-identical traces, text logs and screenshots with it and without
# it; the WASM build cannot run at all without it, because Emscripten's SDL2
# port binds to the DOM at video init (docs/port-log.md §9.3).
#
# Usage: run-corpus.sh <corpus.rec> <outdir>
# Env:   IVAN_BIN   path to the ivan binary (default build/Main/ivan). A path
#                   ending in .js is run under node, which is how the same
#                   script replays the Emscripten build.
#        IVAN_DATA  directory holding Graphics/ Script/ Music/ Sound/ (default .)
#        IVAN_CONF  newline-separated `Name = value;` lines overriding the corpus
#                   config. With neither source set, no config file is written.
#        IVAN_ARGS  extra arguments appended to the pinned command line. Empty by
#                   default. This is how fuzz-visual.sh varies --visual-seed; it is
#                   not a general escape hatch, and anything set here that moves the
#                   game trace invalidates the goldens for that run.

set -eu

if [ $# -ne 2 ]; then
  echo "usage: $0 <corpus.rec> <outdir>" >&2
  exit 2
fi

CORPUS=$1
OUTDIR=$2
REPO=$(cd "$(dirname "$0")/../.." && pwd)
IVAN_BIN=${IVAN_BIN:-$REPO/build/Main/ivan}
IVAN_DATA=${IVAN_DATA:-$REPO}

[ -f "$CORPUS" ] || { echo "no such corpus: $CORPUS" >&2; exit 2; }

# The Emscripten build is ivan.js plus ivan.wasm and is launched through node;
# a native build is executed directly. Nothing else differs between the two.
case $IVAN_BIN in
  *.js)
    IVAN_RUNNER=node
    [ -f "$IVAN_BIN" ] || { echo "no ivan.js: $IVAN_BIN" >&2; exit 2; }
    command -v node > /dev/null || { echo "node not on PATH" >&2; exit 2; }
    ;;
  *)
    IVAN_RUNNER=
    [ -x "$IVAN_BIN" ] || { echo "no ivan binary: $IVAN_BIN" >&2; exit 2; }
    ;;
esac

IVAN_BIN=$(cd "$(dirname "$IVAN_BIN")" && pwd)/$(basename "$IVAN_BIN")

CORPUS=$(cd "$(dirname "$CORPUS")" && pwd)/$(basename "$CORPUS")

# Every run gets its own directory. A portable build writes Save/, SndDebug.txt
# and .QuestionHistory_*.txt into the directory it is launched from, so runs
# sharing one contaminate each other -- docs/port-log.md §6.5a, where that artifact
# alone produced a spurious outcome cluster.
rm -rf "$OUTDIR"
mkdir -p "$OUTDIR"
OUTDIR=$(cd "$OUTDIR" && pwd)

for d in Graphics Script Music Sound; do
  ln -sfn "$IVAN_DATA/$d" "$OUTDIR/$d"
done

# A config file is the only way to pin an option for one run: ivanconfig::Initialize
# snapshots the window size and the zoom once, right after configsystem::Load(), and
# nothing reassigns them afterwards. It is ivan.conf, not ivan.cfg -- the .cfg name is
# inside #ifdef WIN32 (iconf.cpp:1315) and no target here takes that branch -- and it
# goes in the run directory, which is GetUserDataDir() under PORTABLE_BUILD.
CONF=${CORPUS%.rec}.conf
if [ -f "$CONF" ] || [ -n "${IVAN_CONF:-}" ]; then
  {
    if [ -f "$CONF" ]; then
      cat "$CONF"
    fi
    printf '\n%s\n' "${IVAN_CONF:-}"
  } > "$OUTDIR/ivan.conf"
fi

# The two SDL_*DRIVER variables are redundant now that --headless never asks SDL
# for a device, and are kept only so that dropping --headless by hand still runs
# on a machine with no display. Note Emscripten does not forward the process
# environment into the module, so under node they reach nothing at all -- which
# is the second reason the no-device decision had to move into the program.
cd "$OUTDIR"
SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy ${IVAN_RUNNER} "$IVAN_BIN" \
  --replay "$CORPUS" \
  --trace game.jsonl \
  --frame-trace frames.jsonl \
  --draw-trace draws.jsonl \
  --state-trace state.jsonl \
  --text text.log \
  --shot screen.png \
  --headless \
  ${IVAN_ARGS:-} \
  > run.log 2>&1

# Each trace's own header line carries what pinned it -- the seed for the game
# trace, the visual seed and the resolution for the frame trace -- so a truncated
# run is visible without reading the game's stdout.
[ -s game.jsonl ] || { echo "empty game trace from $CORPUS" >&2; exit 1; }
[ -s frames.jsonl ] || { echo "empty frame trace from $CORPUS" >&2; exit 1; }
[ -s draws.jsonl ] || { echo "empty draw trace from $CORPUS" >&2; exit 1; }
[ -s state.jsonl ] || { echo "empty state digest from $CORPUS" >&2; exit 1; }
