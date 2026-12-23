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

# The Claude Agent SDK would bring a Claude Code of its own, more than 300 MB. Keraia uses the one that you have installed.
bun install --frozen-lockfile --production --ignore-scripts --omit=optional
# It would put the environment where Keraia does not look for it.
unset UV_PROJECT_ENVIRONMENT
uv sync --frozen --no-dev --project py

packages/cli/bin/keraia --version
if [ "$(uname)" = Linux ] && ! bwrap --unshare-user --unshare-net --ro-bind / / true 2>/dev/null; then
  cat >&2 <<'TEXT'

install: bubblewrap is missing or may not start. Keraia works without it, but the agent gets no shell, and the text of
PDFs and web pages is read without a sandbox. On Debian and Ubuntu:

  sudo apt install bubblewrap

Ubuntu 24.04 also keeps it from starting until it has a profile:

  printf '%s\n' 'abi <abi/4.0>,' 'include <tunables/global>' 'profile bwrap /usr/bin/bwrap flags=(unconfined) {' '  userns,' '}' | sudo tee /etc/apparmor.d/bwrap
  sudo apparmor_parser -r /etc/apparmor.d/bwrap
TEXT
fi
cat <<TEXT

Keraia is installed. To call it by its name, add this line to your shell profile, for example ~/.zshrc or ~/.bashrc:

  export PATH="$PWD/packages/cli/bin:\$PATH"
TEXT
