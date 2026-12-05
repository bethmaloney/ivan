#!/bin/sh
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
IVAN_ARGS='--hud-trace hud.jsonl' "$HERE/../run-corpus.sh" "$HERE/panel.rec" "$1"
test -s "$1/hud.jsonl"
