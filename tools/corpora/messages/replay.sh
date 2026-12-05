#!/bin/sh
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
IVAN_CONF='ShowTurn = 1;' IVAN_ARGS='--message-trace messages.jsonl' \
  "$HERE/../run-corpus.sh" "$HERE/log.rec" "$1"
test -s "$1/messages.jsonl"
