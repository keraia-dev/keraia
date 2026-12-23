// SPDX-License-Identifier: AGPL-3.0-only

// What macOS tells only through its C library. Layouts are those of <sys/sysctl.h>, <sys/proc.h> and <sys/mount.h>, the
// same on both architectures once the right `statfs` is asked. None of these functions takes a variable number of arguments, which `bun:ffi` cannot pass.

import { dlopen } from "bun:ffi";

/** On Intel the plain name still means the layout of before 10.5. */
const STATFS = (process.arch === "x64" ? "statfs$INODE64" : "statfs") as "statfs";

const library = () => dlopen("libSystem.B.dylib", {
  sysctl: { args: ["ptr", "u32", "ptr", "ptr", "ptr", "usize"], returns: "int" },
  sysctlbyname: { args: ["ptr", "ptr", "ptr", "ptr", "usize"], returns: "int" },
  confstr: { args: ["int", "ptr", "usize"], returns: "u64" },
  [STATFS]: { args: ["ptr", "ptr"], returns: "int" },
}).symbols;
let loaded: ReturnType<typeof library> | undefined;
const c = () => loaded ??= library();

const zeroEnded = (text: string) => new TextEncoder().encode(`${text}\0`);
const textIn = (bytes: Uint8Array): string => new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0)));

/** A system value that is a text, for example `kern.bootsessionuuid`. */
export function systemText(name: string): string {
  const value = new Uint8Array(256);
  if (c().sysctlbyname(zeroEnded(name), value, new BigUint64Array([255n]), null, 0) !== 0) throw new Error(`the system does not tell ${name}`);
  return textIn(value);
}

const [CTL_KERN, KERN_PROC, KERN_PROC_PID, ZOMBIE] = [1, 14, 1, 5];
/** Seconds and microseconds at which a process was started, as recorded then: setting the clock does not change them. */
export function startOf(pid: number): string | undefined {
  const process = new Uint8Array(648);
  const size = new BigUint64Array([BigInt(process.length)]);
  if (c().sysctl(new Int32Array([CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]), 4, process, size, null, 0) !== 0) return "";
  const view = new DataView(process.buffer);
  if (Number(size[0]) < process.length || view.getUint8(36) === ZOMBIE) return undefined;
  return `${view.getBigInt64(0, true)}.${view.getInt32(8, true)}`;
}

const [NO_OWNERS, LOCAL] = [0x0020_0000, 0x1000];
/** The volume of an existing path: its kind, whether its owners mean anything, and whether it belongs to this machine. */
export function mountOf(path: string): { type: string; owners: boolean; local: boolean } {
  const mount = new Uint8Array(2168);
  if (c()[STATFS](zeroEnded(path), mount) !== 0) throw new Error("the system does not tell the volume");
  const flags = new DataView(mount.buffer).getUint32(64, true);
  return { type: textIn(mount.subarray(72, 88)), owners: (flags & NO_OWNERS) === 0, local: (flags & LOCAL) !== 0 };
}

const DARWIN_USER_TEMP_DIR = 65_537;
/** What `getconf DARWIN_USER_TEMP_DIR` prints. `$TMPDIR` is only what somebody has set it to. */
export function userTempDir(): string {
  const path = new Uint8Array(1024);
  c().confstr(DARWIN_USER_TEMP_DIR, path, path.length);
  return textIn(path);
}
