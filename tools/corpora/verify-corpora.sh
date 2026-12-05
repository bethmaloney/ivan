#!/bin/sh
# Replay every committed corpus and check it against its golden trace and text log.
#
# Four checks, and they answer different questions:
#
#   self-consistency  N isolated runs of this build agree with each other.
#                     Catches nondeterminism introduced by a change.
#   golden            run 1 agrees with the committed artifact.
#                     Catches behaviour changes -- intended or not.
#
#   message log       the dedicated replay matches its semantic golden.
#
#   combat options    all four combinations agree on the game and state traces.
#                     Catches presentation changing which entities get a tick.
#
# N defaults to 8 because the divergences this harness was built to find are
# flaky: docs/port-log.md §6.5a records two confidently wrong diagnoses drawn from
# two-run comparisons, both of which evaporated at 6-8 samples. Pairs agree by
# chance often enough to fool you. Use 1 only for a quick smoke test.
#
# Recordings under effects/ are deliberately outside this script's *.rec glob:
# they have no golden and must not acquire one (docs/port-log.md §6.10b).
# compare-configs.sh is what replays them.
#
# Usage: verify-corpora.sh [-n RUNS] [--update]
#        --update  rewrite the golden files from this build instead of checking
#                  them. Self-consistency is still enforced first -- a build that
#                  cannot reproduce itself must not mint a golden.
# Env:   IVAN_BIN  path to the ivan binary (default build/Main/ivan)

set -eu

RUNS=8
UPDATE=0
while [ $# -gt 0 ]; do
  case $1 in
    -n) RUNS=$2; shift 2 ;;
    --update) UPDATE=1; shift ;;
    *) echo "usage: $0 [-n RUNS] [--update]" >&2; exit 2 ;;
  esac
done

HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
WORK=${WORK:-$REPO/build/corpus-verify}
FAILED=0

rm -rf "$WORK"

for rec in "$HERE"/*.rec "$HERE"/pointer/*.rec; do
  name=$(basename "$rec" .rec)
  printf '%s: %d runs' "$name" "$RUNS"

  i=1
  while [ "$i" -le "$RUNS" ]; do
    "$HERE/run-corpus.sh" "$rec" "$WORK/$name/$i" &
    i=$((i + 1))
  done
  wait

  # Self-consistency. Count distinct outcomes rather than comparing a pair --
  # docs/port-log.md §6.5a again: with a flaky divergence, "run 1 == run 2" is a
  # coin flip and reporting it as agreement is how this went wrong twice.
  consistent=0
  for artifact in game.jsonl frames.jsonl draws.jsonl state.jsonl text.log screen.png; do
    distinct=$(md5sum "$WORK/$name"/*/"$artifact" | awk '{print $1}' | sort -u | wc -l)
    if [ "$distinct" -ne 1 ]; then
      printf '\n  FAIL %s: %d distinct outcomes across %d runs\n' \
             "$artifact" "$distinct" "$RUNS"
      FAILED=1; consistent=1
    fi
  done
  [ "$consistent" -eq 0 ] && printf ' self-consistent'

  # Golden comparison.
  golden_bad=0
  for pair in "game.jsonl:$name.game.jsonl" "frames.jsonl:$name.frames.jsonl" \
              "draws.jsonl:$name.draws.jsonl" "state.jsonl:$name.state.jsonl" \
              "text.log:$name.text.log"; do
    produced=$WORK/$name/1/${pair%%:*}
    golden=$(dirname "$rec")/${pair##*:}
    if [ "$UPDATE" -eq 1 ]; then
      cp "$produced" "$golden"
    elif [ ! -f "$golden" ]; then
      printf '\n  FAIL no golden: %s (run with --update to create it)\n' "$golden"
      FAILED=1; golden_bad=1
    elif ! cmp -s "$produced" "$golden"; then
      printf '\n  FAIL %s differs from golden\n' "${pair%%:*}"
      diff "$golden" "$produced" | head -20 | sed 's/^/    /'
      FAILED=1; golden_bad=1
    fi
  done

  if [ "$UPDATE" -eq 1 ]; then
    printf ', golden updated\n'
  elif [ "$golden_bad" -eq 0 ] && [ "$consistent" -eq 0 ]; then
    printf ', matches golden\n'
  fi
done

if sh "$HERE/messages/replay.sh" "$WORK/messages"; then
  if [ "$UPDATE" -eq 1 ]; then
    cp "$WORK/messages/messages.jsonl" "$HERE/messages/log.messages.jsonl"
    echo "message log: golden updated"
  elif diff -u "$HERE/messages/log.messages.jsonl" "$WORK/messages/messages.jsonl"; then
    echo "message log: matches semantic golden"
  else
    FAILED=1
  fi
  if [ "$UPDATE" -eq 1 ]; then
    cp "$WORK/messages/history.jsonl" "$HERE/messages/log.history.jsonl"
  elif diff -u "$HERE/messages/log.history.jsonl" "$WORK/messages/history.jsonl"; then
    echo "message history: matches semantic golden"
  else
    FAILED=1
  fi
else
  echo "message log and history: replay failed" >&2
  FAILED=1
fi

if sh "$HERE/hud/replay.sh" "$WORK/hud"; then
  if [ "$UPDATE" -eq 1 ]; then
    cp "$WORK/hud/hud.jsonl" "$HERE/hud/panel.hud.jsonl"
    echo "player HUD: golden updated"
  elif diff -u "$HERE/hud/panel.hud.jsonl" "$WORK/hud/hud.jsonl"; then
    echo "player HUD: matches semantic golden"
  else
    FAILED=1
  fi
else
  echo "player HUD: replay failed" >&2
  FAILED=1
fi

combat=$WORK/combat-animation
reference=$combat/1
printf 'combat-animation options: comparing game and state traces\n'
for arm in 0-0 0-2 3-0; do
  if ! IVAN_CONF=$(printf 'HitIndicator = %s;\nRotateTimesPerSquare = %s;' "${arm%-*}" "${arm#*-}") \
       "$HERE/run-corpus.sh" "$HERE/combat-animation.rec" "$combat/options-$arm"; then
    printf '  FAIL options %s: replay failed\n' "$arm"
    FAILED=1
    continue
  fi
  for trace in game.jsonl state.jsonl; do
    if ! cmp -s "$reference/$trace" "$combat/options-$arm/$trace"; then
      printf '  FAIL options %s: %s differs from both effects enabled\n' "$arm" "$trace"
      diff "$reference/$trace" "$combat/options-$arm/$trace" | head -8 | cut -c1-400 | sed 's/^/    /'
      FAILED=1
    fi
  done
done

if [ "$FAILED" -eq 0 ]; then
  distinct=$(md5sum "$reference/frames.jsonl" "$combat"/options-*/frames.jsonl \
    | awk '{print $1}' | sort -u | wc -l)
  if [ "$distinct" -ne 4 ]; then
    echo '  FAIL combat options did not produce four distinct frame traces'
    FAILED=1
  fi
fi

if [ "$FAILED" -ne 0 ]; then
  echo "corpora FAILED -- artifacts left in $WORK" >&2
  exit 1
fi

echo "corpora OK"
