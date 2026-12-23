#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Run the terminal client against the recorded session in a disposable project.
set -eu
cd "$(dirname "$0")/.."
export KERAIA_DEMO="$PWD/docs/api/examples/mock.ts"
project=$(mktemp -d /tmp/keraia-demo.XXXXXXXX)

cleanup() {
  if [ -f "$project/.keraia/run/server.json" ]; then
    (cd "$project" && bun "$KERAIA_DEMO" stop)
  fi
  rm -rf "$project"
}
trap cleanup EXIT

touch "$project/keraia.toml"
printf '%s\n' '#!/bin/sh' 'exec bun "$KERAIA_DEMO" "$@" --speed=4 --smooth' > "$project/keraia"
chmod +x "$project/keraia"
PATH="$project:$PATH" bun packages/tui/src/index.ts "$project"
