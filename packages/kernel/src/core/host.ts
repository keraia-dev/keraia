// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync, readlinkSync } from "node:fs";
import { hostname } from "node:os";
import { sha256 } from "./hash.ts";

/** What tells the owner of a lock from every other process, whatever the clocks say. */
export interface Host {
  /** The computer or the container. Elsewhere the same PID is another process. */
  readonly id: string;
  /** Its name and the name of this program, for a person. */
  readonly name: string;
  readonly program: string;
  /** Another one after each restart of the machine, or "" if nobody can tell. */
  readonly boot: string;
  /** Something that no other process with this PID has, or "" if nobody can tell. `undefined`: there is no such process, or only its zombie. */
  startOf(pid: number): string | undefined;
}

/**
 * What Node can find out by itself: everything on Linux. On macOS it is only whether a PID is in use, so a lock may
 * seem alive that is not; a program that can ask the system passes a better `Host`.
 */
export function systemHost(program = "keraia-kernel"): Host {
  const name = hostname();
  const boot = readText("/proc/sys/kernel/random/boot_id");
  if (boot === undefined) return { id: name, name, program, boot: "", startOf: (pid) => (isInUse(pid) ? "" : undefined) };
  // Containers of one machine have its ID, but number their processes themselves.
  const id = `${readText("/etc/machine-id") || name} ${readlinkSync("/proc/self/ns/pid")}`;
  return { id: sha256(`keraia:host:${id}`), name, program, boot, startOf: (pid) => startIn(readText(`/proc/${pid}/stat`)) };
}

/** The second field of `/proc/<pid>/stat` is the program name in parentheses and may contain spaces. State is field 3, start time field 22. */
export function startIn(stat: string | undefined): string | undefined {
  const fields = stat?.slice(stat.lastIndexOf(")") + 2).split(" ");
  return fields?.[0] === "Z" || fields?.[0] === "X" ? undefined : fields?.[19];
}

function isInUse(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "latin1").trim();
  } catch {
    return undefined;
  }
}
