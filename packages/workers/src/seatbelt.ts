// SPDX-License-Identifier: AGPL-3.0-only

// macOS: `sandbox-exec` with a profile that allows and never takes back, so the order of rules
// matters in one place only: what is protected is denied before the folders inside it are allowed.

import { sha256 } from "@keraia/kernel/core";
import type { Confined, Settled } from "./confinement.ts";
import { contains } from "./paths.ts";

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** Where Homebrew keeps programs. Its `var` and `etc` hold databases and passwords and stay out. */
const HOMEBREW = ["/opt/homebrew", "/usr/local"].flatMap((prefix) => ["bin", "sbin", "Cellar", "opt", "lib", "share", "include", "Frameworks"].map((name) => `${prefix}/${name}`));
/** Not `/usr` and `/System`: `/usr/local` belongs to the user, and `/System/Volumes/Data` is another name of the whole disk. */
const SYSTEM = [
  "/bin", "/sbin", "/usr/bin", "/usr/sbin", "/usr/lib", "/usr/libexec", "/usr/share", "/System/Library", "/System/Cryptexes", "/System/Volumes/Preboot/Cryptexes",
  "/Library/Frameworks", ...HOMEBREW,
];
const FILES = ["/", "/private/var/select/sh", "/dev/null", "/dev/zero", "/dev/random", "/dev/urandom", "/dev/stdin", "/dev/stdout", "/dev/stderr"];

/** `sysctl` also lists the processes of the user, so only facts about the machine are readable. */
const SYSCTL_PREFIXES = ["hw.", "machdep.cpu.", "sysctl.", "kern.wq_", "vm.page"];
const SYSCTLS = [
  "kern.argmax", "kern.hostname", "kern.maxfilesperproc", "kern.ngroups", "kern.osproductversion", "kern.osrelease", "kern.ostype", "kern.osvariant_status",
  "kern.osversion", "kern.secure_kernel", "kern.usrstack64", "kern.version", "vm.loadavg", "vm.overcommit_memory",
];

const quoted = (values: readonly string[], filter: string) => values.map((value) => `(${filter} ${JSON.stringify(value)})`).join(" ");
const params = (name: string, count: number, filter: string) => Array.from({ length: count }, (_, i) => `(${filter} (param "${name}${i}"))`);

/**
 * The text depends on the number of folders and never contains a path: a project folder named
 * `x")) (allow default` would otherwise write its own rules. Paths are passed as parameters.
 */
export function profileText(counts: { read: number; write: number; protect: number; links: number; programs: number | "any" }): string {
  const readable = [...params("READ", counts.read, "subpath"), ...params("WRITE", counts.write, "subpath")];
  const system = quoted(SYSTEM, "subpath");
  const lines = [
    "(version 1)",
    "(deny default)",
    // Said explicitly: without it KERN_PROCARGS2 returns the environment of any process of the user, API keys included.
    "(deny process-info*)",
    "(allow process-info* (target self))",
    "(allow process-fork)",
    "(allow signal (target same-sandbox))",
    `(allow sysctl-read ${quoted(SYSCTL_PREFIXES, "sysctl-name-prefix")} ${quoted(SYSCTLS, "sysctl-name")})`,
    `(allow file-read* ${system} ${quoted(FILES, "literal")} (subpath "/dev/fd") (regex #"^(/opt/homebrew|/usr/local)/etc/openssl@"))`,
    `(allow file-write-data (literal "/dev/null") (subpath "/dev/fd"))`,
    `(allow file-read-metadata (literal "/etc") (literal "/tmp") (literal "/var") (path-ancestors "/opt/homebrew/bin") (path-ancestors "/usr/local/bin"))`,
    `(deny file* ${params("PROTECT", counts.protect, "subpath").join(" ")})`,
    `(allow file-read* ${readable.join(" ")})`,
    `(allow file-read-metadata ${[...params("READ", counts.read, "path-ancestors"), ...params("WRITE", counts.write, "path-ancestors")].join(" ")})`,
    // Whoever follows a link asks about the link itself. uv puts one beside the folder of its Python.
    ...(counts.links === 0 ? [] : [`(allow file-read-metadata ${[...params("LINK", counts.links, "literal"), ...params("LINK", counts.links, "path-ancestors")].join(" ")})`]),
    // The tag of the run. Nothing answers to this name; the kernel is only asked who may look it up (see guard.py).
    `(allow mach-lookup (global-name (param "TAG")))`,
    counts.programs === "any"
      // Python's multiprocessing and joblib need named semaphores; other names stay closed.
      ? `(allow process-exec ${system} ${readable.join(" ")}) (allow ipc-posix-sem (ipc-posix-name-prefix "/mp-") (ipc-posix-name-prefix "/loky-"))`
      : `(allow process-exec ${params("PROGRAMS", counts.programs, "subpath").join(" ")})`,
  ];
  // Without the folder itself: a command could otherwise replace `work` by a link to anywhere.
  for (let i = 0; i < counts.write; i++) lines.push(`(allow file-write* (require-all (subpath (param "WRITE${i}")) (require-not (literal (param "WRITE${i}")))))`);
  return `${lines.join("\n")}\n`;
}

export function seatbelt({ read, write, programs, links, ...rest }: Settled, tag: string, command: readonly string[]): Confined {
  const protect = rest.protect.filter((path) => !rest.protect.some((other) => other !== path && contains(other, path)));
  const text = profileText({ read: read.length, write: write.length, protect: protect.length, links: links.length, programs: programs === "any" ? "any" : programs.length });
  const named = { READ: read, WRITE: write, PROTECT: protect, LINK: links.map(([link]) => link), PROGRAMS: programs === "any" ? [] : programs };
  const defines = Object.entries(named).flatMap(([name, paths]) => paths.flatMap((path, i) => ["-D", `${name}${i}=${path}`]));
  return { command: [SANDBOX_EXEC, "-D", `TAG=${tag}`, ...defines, "-p", text, "--", ...command], profile: sha256(text) };
}
