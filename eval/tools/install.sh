#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Installs the measured programs into <folder>, each in its own environment, in the versions of the protocol.
# usage: install.sh <folder outside the repository>   Needs uv, curl and shasum; hallucinator is the build for macOS on ARM.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1" && cd "$1"
for tool in paper-preflight citegate academic-refchecker; do
  uv venv --python 3.12 "$tool/env"
  uv pip install --python "$tool/env/bin/python" --requirement "$here/$tool.txt"
done
mkdir -p hallucinator-cli && cd hallucinator-cli
name=hallucinator-cli-aarch64-apple-darwin.tar.xz
curl -fsSL -o "$name" "https://github.com/gianlucasb/hallucinator/releases/download/v0.2.6/$name"
echo "5af1ccb90607775bd3057dbc6562b697c73955febcceed1f80ef3dd567af5464  $name" | shasum -a 256 -c -
tar xf "$name" --strip-components 1
