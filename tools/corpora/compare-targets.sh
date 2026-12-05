#!/bin/sh
# Replay every committed corpus on two builds and compare what came out.
#
# This is seam 1 of PORTING.md: while C++ still renders, a native build and
# a WASM build must produce the same frames. The frame trace is the verdict --
# a per-frame hash of the double buffer plus the cumulative RNG count -- and the
# text layer and the end-of-run screenshot come with it, so a failure arrives
# with something you can look at rather than a hash that differs.
#
# The two builds are compared against *each other*, not against the committed
# goldens. verify-corpora.sh does the golden check and answers a different
# question ("did this build change?"); this one answers "do these two builds
# agree?", and compare-configs.sh asks the third, "does one build agree with
# itself when the player configured it differently?" (docs/port-log.md §6.10a).
# All three are needed.
#
# Like verify-corpora.sh this covers the keyboard and pointer goldens, not
# recordings under effects/ -- §6.10b says what that costs.
#
# Usage: compare-targets.sh
# Env:   IVAN_BIN_A  first build   (default build/Main/ivan)
#        IVAN_BIN_B  second build  (default build-wasm/Main/ivan.js, run under
#                    node -- run-corpus.sh picks the runner from the extension)
#        SAVEDIFF    savediff binary, if built. When present the save set is
#                    compared too and reported, but it does not decide the exit
#                    status: PORTING.md records one legitimate divergence
#                    (game::Save's GetTimeSpent, a wall-clock second boundary)
#                    that no amount of determinism work will remove.
#
# Two oracles are compared and then compared with each other: frames.jsonl
# hashes the pixels and draws.jsonl hashes the draw list that made them
# (docs/port-log.md §10.7). While C++ paints both targets they must give the
# same verdict on every corpus, and a corpus where one matches and the other
# does not is reported as its own failure -- it means one of the two oracles is
# wrong, which is a different finding from the builds disagreeing.
#
# When the draw trace differs, both builds are replayed again with --draw-list
# and the first differing command is printed: the op, the tile it names and the
# map square it lands on, where a frame hash could only have said which frame.
#
# Exit: 0 if every trace, text log and screenshot matches, 1 otherwise.

set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
A=${IVAN_BIN_A:-$REPO/build/Main/ivan}
B=${IVAN_BIN_B:-$REPO/build-wasm/Main/ivan.js}
SAVEDIFF=${SAVEDIFF:-$REPO/build/tools/savediff/savediff}
WORK=${WORK:-$REPO/build/corpus-compare}
FAILED=0
SPLIT=0

rm -rf "$WORK"

echo "A: $A"
echo "B: $B"
echo

for rec in "$HERE"/*.rec "$HERE"/pointer/*.rec; do
  name=$(basename "$rec" .rec)
  printf '%s:' "$name"

  IVAN_BIN=$A "$HERE/run-corpus.sh" "$rec" "$WORK/$name/a" &
  IVAN_BIN=$B "$HERE/run-corpus.sh" "$rec" "$WORK/$name/b" &
  wait

  bad=0
  for artifact in game.jsonl frames.jsonl draws.jsonl state.jsonl text.log screen.png screen.txt; do
    if ! cmp -s "$WORK/$name/a/$artifact" "$WORK/$name/b/$artifact"; then
      [ "$bad" -eq 0 ] && printf '\n'
      bad=1; FAILED=1
      printf '  FAIL %s differs\n' "$artifact"

      # The first differing trace record is the useful part: its rng field says
      # whether the *game* diverged or only the animation did (docs/port-log.md §6.5a).
      if [ "$artifact" = game.jsonl ]; then
        diff "$WORK/$name/a/$artifact" "$WORK/$name/b/$artifact" \
          | head -3 | sed 's/^/    /'
      fi
    fi
  done

  [ "$bad" -eq 0 ] && printf ' frames, draw list, text and screen all match\n'

  frames=match; draws=match
  cmp -s "$WORK/$name/a/frames.jsonl" "$WORK/$name/b/frames.jsonl" || frames=differ
  cmp -s "$WORK/$name/a/draws.jsonl" "$WORK/$name/b/draws.jsonl" || draws=differ
  if [ "$frames" = "$draws" ]; then
    printf '  oracles agree: frame hash %s, list hash %s\n' "$frames" "$draws"
  else
    printf '  ORACLES DISAGREE: frame hash %s, list hash %s\n' "$frames" "$draws"
    FAILED=1; SPLIT=$((SPLIT + 1))
  fi

  if [ "$draws" = differ ]; then
    IVAN_ARGS="${IVAN_ARGS:-} --draw-list draws.txt" IVAN_BIN=$A \
      "$HERE/run-corpus.sh" "$rec" "$WORK/$name/a-list" &
    IVAN_ARGS="${IVAN_ARGS:-} --draw-list draws.txt" IVAN_BIN=$B \
      "$HERE/run-corpus.sh" "$rec" "$WORK/$name/b-list" &
    wait
    line=$(cmp "$WORK/$name/a-list/draws.txt" "$WORK/$name/b-list/draws.txt" \
           | sed -n 's/.* line \([0-9]*\)$/\1/p')
    if [ -n "$line" ]; then
      render=$(tail -n "+$line" "$WORK/$name/a-list/draws.txt" \
               | sed -n 's/^= render \([0-9]*\) .*/\1/p' | head -1)
      printf '  first differing draw command, render %s (draws.txt line %s):\n' \
             "${render:-?}" "$line"
      printf '    A: %s\n' "$(sed -n "${line}p" "$WORK/$name/a-list/draws.txt")"
      printf '    B: %s\n' "$(sed -n "${line}p" "$WORK/$name/b-list/draws.txt")"
    fi
  fi

  # Reported, never fatal -- see the SAVEDIFF note above.
  if [ -x "$SAVEDIFF" ]; then
    "$SAVEDIFF" --summary --ignore-timespent "$WORK/$name/a/Save" "$WORK/$name/b/Save" \
      | sed -n '/^ROLE/,$p' | sed 's/^/  /' || true
  fi
done

if IVAN_BIN=$A sh "$HERE/messages/replay.sh" "$WORK/messages/a" && \
   IVAN_BIN=$B sh "$HERE/messages/replay.sh" "$WORK/messages/b" && \
   diff -u "$WORK/messages/a/surfaces.jsonl" "$WORK/messages/b/surfaces.jsonl"; then
  echo "message log and history: semantic traces agree"
else
  FAILED=1
fi

if IVAN_BIN=$A sh "$HERE/hud/replay.sh" "$WORK/hud/a" && \
   IVAN_BIN=$B sh "$HERE/hud/replay.sh" "$WORK/hud/b" && \
   diff -u "$WORK/hud/a/hud.jsonl" "$WORK/hud/b/hud.jsonl"; then
  echo "player HUD: semantic traces agree"
else
  FAILED=1
fi

if [ "$SPLIT" -ne 0 ]; then
  echo "the frame hash and the list hash disagree on $SPLIT corpora" >&2
fi

if [ "$FAILED" -ne 0 ]; then
  echo "targets DISAGREE -- artifacts left in $WORK" >&2
  exit 1
fi

echo "targets agree"
