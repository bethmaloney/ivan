#!/bin/sh
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
IVAN_CONF='ShowTurn = 1;' IVAN_ARGS='--message-trace surfaces.jsonl' \
  "$HERE/../run-corpus.sh" "$HERE/log.rec" "$1"
grep -F '"surface":"message-log"' "$1/surfaces.jsonl" > "$1/messages.jsonl"
grep -F '"surface":"message-history"' "$1/surfaces.jsonl" > "$1/history.jsonl"
