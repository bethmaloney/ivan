#!/bin/sh
# Does the presentation stream reach game state?
#
# The fourth question, beside verify-corpora.sh's "did this build change?",
# compare-targets.sh's "do these two builds agree?" and compare-configs.sh's
# "does one build agree with itself when the player configured it differently?"
#
# Replay every corpus N times varying only --visual-seed, and compare the game
# trace. The effective seed, RNG progress and named image checkpoints prove
# that the replay exercised different presentation outcomes.
#
# This and compare-configs.sh answer different questions and neither contains the
# other. That one varies the camera, so it sees a draw on the *game* generator
# whose call count is camera-gated -- §6.10's bug. This one varies the visual
# seed, so it sees a value from the *presentation* generator reaching game state.
# It does NOT see bodypart::DrawScars (docs/port-log.md §6.10a): that is a game
# generator draw, and no visual seed touches it. Nothing here covers that row.
#
# What a pass establishes, exactly: over the draws these recordings reach,
# nothing visualrand produced (femath.h) reaches the game trace or the message
# stream. It says nothing about a site no corpus reaches, which is why
# effects/beams.rec is in the sweep -- the same reason compare-configs.sh needs
# it (§6.10b).
#
# Usage: fuzz-visual.sh [-n RUNS]
# Env:   IVAN_BIN  path to the ivan binary (default build/Main/ivan)

set -eu

RUNS=6
while [ $# -gt 0 ]; do
  case $1 in
    -n) RUNS=$2; shift 2 ;;
    *) echo "usage: $0 [-n RUNS]" >&2; exit 2 ;;
  esac
done
case $RUNS in
  ''|*[!0-9]*) echo "$0: runs must be an integer of at least 2" >&2; exit 2 ;;
esac
[ "$RUNS" -ge 2 ] || { echo "$0: at least two seeds are required" >&2; exit 2; }

HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
WORK=${WORK:-$REPO/build/corpus-fuzz}
IVAN_BIN=${IVAN_BIN:-$REPO/build/Main/ivan}
FAILED=0

rm -rf "$WORK"
printf 'build:  %s\nruns:   %d per corpus\n\n' "$IVAN_BIN" "$RUNS"

for rec in "$HERE"/*.rec "$HERE"/effects/*.rec; do
  name=$(basename "$rec" .rec)
  printf '%s:' "$name"

  pids=
  i=1
  while [ "$i" -le "$RUNS" ]; do
    # Seeds are fixed rather than drawn from $RANDOM: a failing run has to be
    # reproducible from the script's output alone, and "it disagreed at some
    # seed I no longer have" is not a bug report.
    IVAN_BIN=$IVAN_BIN IVAN_ARGS="--visual-seed $((1000 + i)) --visual-checkpoints ." \
      "$HERE/run-corpus.sh" "$rec" "$WORK/$name/$i" &
    pids="$pids $!"
    i=$((i + 1))
  done
  replay_failed=0
  for pid in $pids; do
    wait "$pid" || replay_failed=1
  done
  if [ "$replay_failed" -ne 0 ]; then
    printf '\n  FAIL replay; see %s/*/run.log\n' "$WORK/$name"
    FAILED=1
    continue
  fi

  # The game must not follow the visual seed. text.log is in here too: it is the
  # message stream, so it moves on any trajectory change the trace could sample
  # past.
  bad=0
  for artifact in game.jsonl state.jsonl text.log; do
    distinct=$(md5sum "$WORK/$name"/*/"$artifact" | awk '{print $1}' | sort -u | wc -l)
    if [ "$distinct" -ne 1 ]; then
      printf '\n  FAIL %s: %d distinct outcomes across %d visual seeds\n' \
             "$artifact" "$distinct" "$RUNS"
      diff "$WORK/$name/1/$artifact" "$WORK/$name/2/$artifact" | head -4 | sed 's/^/    /'
      FAILED=1; bad=1
    fi
  done

  # Legacy liveness also counts the requested seed in the header (§10.12).
  live=$(md5sum "$WORK/$name"/*/frames.jsonl | awk '{print $1}' | sort -u | wc -l)
  if [ "$live" -eq 1 ]; then
    printf '\n  FAIL --visual-seed produced identical frames.jsonl files in %s\n' "$name"
    FAILED=1; bad=1
  fi

  checkpoints=dungeon
  case $rec in
    "$HERE"/effects/beams.rec) checkpoints="$checkpoints rain-map" ;;
  esac
  if ! result=$(python3 "$HERE/check-visual.py" seeds "$WORK/$name" "$RUNS" $checkpoints); then
    [ "$bad" -eq 0 ] && printf '\n'
    FAILED=1; bad=1
    printf '%s\n' "$result"
  fi

  [ "$bad" -eq 0 ] && printf ' game trace held over %d seeds, %d distinct frame traces; pixels changed at %s\n' \
                             "$RUNS" "$live" "$checkpoints"
done

if [ "$FAILED" -ne 0 ]; then
  echo "visual fuzz FAILED -- artifacts left in $WORK" >&2
  exit 1
fi

echo "presentation is isolated"
