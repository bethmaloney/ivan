#!/usr/bin/env bash
set -eo pipefail

sdk=$(sed -n 's/^ *EMSDK_VERSION: *//p' .github/workflows/deploy.yml)
test -n "$sdk"
stamp=web/node_modules/.capy-toolchain
inputs=$(sha256sum .nvmrc web/package{,-lock}.json .capy/toolchain.sh .claude/hooks/{session-start.sh,seed-emscripten-ports.py})
if [[ $(cat "$stamp" 2>/dev/null) == "$sdk $inputs" ]]; then
  exit 0
fi

export NVM_DIR=${NVM_DIR:-/usr/local/share/nvm}
CLAUDE_CODE_REMOTE=true bash .claude/hooks/session-start.sh
source "$HOME/emsdk/emsdk_env.sh"
source "$NVM_DIR/nvm.sh"
nvm use
test "$(emcc -dumpversion)" = "$sdk"
embuilder build sdl2 libpng
(cd web && npx --no-install playwright install --with-deps chromium)

# Emscripten's launchers resolve "$0.py"; symlinking the individual binaries breaks them.
printf 'export PATH="$PATH:$HOME/emsdk/upstream/emscripten"\n' | sudo tee /etc/profile.d/ivan-emsdk.sh >/dev/null
bash -lc 'emcc -dumpversion && command -v emcmake'
printf '%s\n' "$sdk $inputs" > "$stamp"
