#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
#
# Fetches what Keraia needs, in the versions and with the hashes of the two lock files, into this folder. It changes
# nothing outside of it, except the caches of Bun and uv and a Python that uv may have to fetch. Running it again is
# harmless, and needed after this folder was moved.
set -eu
cd "$(dirname "$0")"
fail() { echo "install: $1" >&2; exit 1; }

command -v bun >/dev/null || fail "Bun 1.4 or later is needed, see https://bun.sh/docs/installation"
command -v uv >/dev/null || fail "uv is needed, see https://docs.astral.sh/uv/getting-started/installation/"
case $(bun --version) in
  0.* | 1.[0-3].*) fail "Bun 1.4 or later is needed, this one is $(bun --version). To update it: bun upgrade" ;;
esac

# The Claude Agent SDK would bring a Claude Code of its own, 200 MB. Keraia uses the one that you have installed.
bun install --frozen-lockfile --production --ignore-scripts --omit=optional
# It would put the environment where Keraia does not look for it.
unset UV_PROJECT_ENVIRONMENT
uv sync --frozen --no-dev --project py

packages/cli/bin/keraia --version
if [ "$(uname)" = Linux ] && ! bwrap --unshare-user --unshare-net --ro-bind / / true 2>/dev/null; then
  cat >&2 <<'TEXT'

install: bubblewrap is missing or may not start. Without it Keraia does not run the programs of the agent.
  Install it with the package manager of your system, for example: sudo apt install bubblewrap
  Ubuntu 24.04 also needs a rule for AppArmor, see "bwrap" in the README.
TEXT
fi
cat <<TEXT

Keraia is installed. To call it by its name, add this line to your shell profile, for example ~/.zshrc or ~/.bashrc:

  export PATH="$PWD/packages/cli/bin:\$PATH"
TEXT
