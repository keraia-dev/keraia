// SPDX-License-Identifier: AGPL-3.0-only

import { CString, type Pointer, dlopen, read } from "bun:ffi";

/**
 * Name of the account this process runs under, from the account database of the system. `os.userInfo()` of Bun returns
 * `$USER`, so whoever can set a variable would choose the name under a signature.
 */
export function accountName(): string {
  const library = process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6";
  const { getpwuid } = dlopen(library, { getpwuid: { args: ["u32"], returns: "ptr" } }).symbols;
  const entry = getpwuid(process.getuid!());
  // `pw_name` is the first field of `struct passwd` on every system we run on.
  const name = entry && new CString(read.ptr(entry, 0) as Pointer).toString();
  if (!name) throw new Error("the system has no name for this account");
  return name;
}
