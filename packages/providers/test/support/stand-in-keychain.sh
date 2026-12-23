#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
#
# Stands in for /usr/bin/security, first on the PATH of a client with an invented login. It never touches a keychain. Its
# entries are files in the home of the test, under the name the login keychain has there: a client that may not write its
# keychain cannot store anything here either. What was stored and removed stands in the log beside them.
D="$HOME/Library/Keychains/login.keychain"
name() { printf '%s' "$1" | tr -c 'A-Za-z0-9' _; }
put() { f="$D-$(name "$1")"; printf '%s' "$2" | xxd -r -p > "$f.$$" && mv "$f.$$" "$f" && echo "stored" >> "$D-log"; }
drop() { rm "$D-$(name "$1")" && echo "removed" >> "$D-log"; }
# With `-i` the commands come on the input, one on each line.
line() {
  s=$(printf '%s' "$1" | sed -n 's/.*-s "\([^"]*\)".*/\1/p')
  case "$1" in
    *add-generic-password*) put "$s" "$(printf '%s' "$1" | sed -n 's/.*-X "\([^"]*\)".*/\1/p')";;
    *delete-generic-password*) drop "$s";;
  esac
}
if [ "$1" = "-i" ]; then
  while IFS= read -r l || [ -n "$l" ]; do line "$l" || exit 1; done
  exit 0
fi
verb=$1; s=; x=
while [ $# -gt 0 ]; do
  case "$1" in -s) s=$2; shift;; -X) x=$2; shift;; esac
  shift
done
case "$verb" in
  find-generic-password)
    if [ -f "$D-$(name "$s")" ]; then cat "$D-$(name "$s")"; echo; else echo "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." >&2; exit 44; fi;;
  add-generic-password) put "$s" "$x";;
  delete-generic-password) drop "$s";;
  *) exit 1;;
esac
