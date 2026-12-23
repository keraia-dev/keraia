// SPDX-License-Identifier: AGPL-3.0-only

// A client is a program with a shell of its own that runs as the user, and what it reads was written by strangers. Its
// tools are switched off, but that is its own promise. So the system confines it as well: it may talk to the world, and
// neither to a program on this machine nor to the project. Where the system cannot do that, no client is used.
//
// macOS only: `sandbox-exec` with a profile that allows and takes back, the last rule that fits wins. A client needs too
// many services of the system to list them, so this says what is out of reach.

import { realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join } from "node:path";

/** What on this machine a client may use. */
export interface Reach {
  /** Folders it may write to. One of them may contain a protected folder, and that stays closed. */
  write: readonly string[];
  /** Beginnings of paths it may write to. While a program replaces a file, that file has other names beside its own. */
  begin?: readonly string[];
  /** Ports it may connect to. */
  ports: readonly number[];
}

export interface Confinement {
  /** Folders of ours that a client may neither read nor change: the project, the one with our socket, what we remember. */
  protect?: readonly string[];
  /** Only for tests, which have a server or a record here: what every start may use besides. */
  open?: Partial<Reach>;
  /**
   * For a client with an invented login, in a rehearsal or a test: no keychain of this computer, neither for reading nor for
   * writing. It would otherwise find the login of the person, send it to our server, and store the invented one in its place.
   */
  keychain?: false;
}

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
/**
 * What opens a keychain for a program: `SecurityServer` the files, `securityd.xpc` the entries of newer programs, the
 * others their parts and helpers (macOS 27). `authd` asks the person: a program that finds no keychain would otherwise put
 * a dialog of the system on the screen that offers to reset theirs, and wait for it. `trustd` checks certificates and stays.
 */
const KEYCHAIN_SERVICES = String.raw`^com\.apple\.(SecurityServer|securityd|systemkeychain|keychain|authd|security\.(agent|XPCKeychain|Keychain|cloudkeychain|octagon|kcsharing))`;
/** The files themselves, by the name of the account: the client may have been told another home. */
const keychains = (): string[] => [join(userInfo().homedir, "Library/Keychains"), "/Library/Keychains"];

/** The text never contains a path: a folder named `x")) (allow default` would otherwise write its own rules. */
export function profileText({ write, begin, protect, above, ports, keychain = true }: { write: number; begin: number; protect: number; above: number; ports: readonly number[]; keychain?: boolean }): string {
  const list = (filter: string, name: string, count: number) => Array.from({ length: count }, (_, i) => `(${filter} (param "${name}${i}"))`).join(" ");
  return `${[
    "(version 1)", "(allow default)",
    // Without a filter `allow` would mean every file.
    `(deny file-write*)${write + begin > 0 ? ` (allow file-write* ${list("subpath", "WRITE", write)} ${list("prefix", "BEGIN", begin)})` : ""}`,
    `(allow file-write-data (literal "/dev/null") (literal "/dev/dtracehelper") (subpath "/dev/fd"))`,
    // Name lookups go through a socket of the system. Ours, that of an SSH agent and that of Docker are of the same kind.
    `(deny network-outbound (remote unix-socket)) (allow network-outbound (literal "/private/var/run/mDNSResponder"))`,
    `(deny network* (remote ip "localhost:*"))`,
    ...ports.map((port) => `(allow network-outbound (remote ip "localhost:${port}"))`),
    // What another program does for it is not confined.
    "(deny job-creation) (deny lsopen) (deny appleevent-send)",
    ...(keychain ? [] : [`(deny mach-lookup (global-name-regex #"${KEYCHAIN_SERVICES}") (xpc-service-name-regex #"${KEYCHAIN_SERVICES}"))`]),
    // The arguments and the environment of other programs hold keys.
    "(deny signal) (allow signal (target same-sandbox)) (deny process-info*) (allow process-info* (target same-sandbox))",
    // `file-write*` by its name: what was allowed under that name above is not taken back by `file*`.
    // Every rule goes by the path. So a folder above must keep its name, and nobody may copy it with all it holds in one
    // step (`clonefile`): under another path the project could be read. All of them up to `/`, writable or not: the system
    // looks only at the path of the folder that is cloned, and the copy can go to the workspace. Files beside are not concerned.
    ...(protect > 0 ? [`(deny file* file-write* process-exec* ${list("subpath", "PROTECT", protect)})`, `(deny file-write* file-clone ${list("literal", "ABOVE", above)})`] : []),
  ].join("\n")}\n`;
}

const real = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    // There is nothing yet, but the folder it will be in may have been reached through a link.
    return dirname(path) === path ? path : join(real(dirname(path)), basename(path));
  }
};

const foldersAbove = (path: string): string[] => (dirname(path) === path ? [] : [dirname(path), ...foldersAbove(dirname(path))]);

/** The command that runs `command` confined. */
export function confined({ protect = [], open = {}, keychain }: Confinement, reach: Reach, command: readonly string[]): [program: string, ...args: string[]] {
  const write = [...reach.write, ...(open.write ?? [])];
  const ports = [...reach.ports, ...(open.ports ?? [])];
  const [begin, closed] = [[...(reach.begin ?? []), ...(open.begin ?? [])].map(real), [...protect, ...(keychain === false ? keychains() : [])].map(real)];
  const above = [...new Set(closed.flatMap(foldersAbove))];
  const named = { WRITE: write.map(real), BEGIN: begin, PROTECT: closed, ABOVE: above };
  const defines = Object.entries(named).flatMap(([name, paths]) => paths.flatMap((path, i) => ["-D", `${name}${i}=${path}`]));
  return [SANDBOX_EXEC, ...defines, "-p", profileText({ write: write.length, begin: begin.length, protect: closed.length, above: above.length, ports, keychain: keychain !== false }), "--", ...command];
}
