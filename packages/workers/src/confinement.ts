// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExecRun, Sha256 } from "@keraia/schema";
import { LayoutError, canonical, contains, linksOn } from "./paths.ts";

/**
 * What a confined process may touch besides the operating system's own programs. It is a list of
 * permissions: what is not named does not exist (Linux) or is refused (macOS). The network, Unix
 * sockets and other processes cannot be asked for, because no profile has them.
 */
export interface Confinement {
  /** Folders and files it may read. */
  read: readonly string[];
  /** Folders inside which it may write. The folder itself can be neither renamed nor replaced. */
  write: readonly string[];
  /** Never reachable: a folder above that contains one of these is refused. */
  protect: readonly string[];
  /** Folders whose programs it may start; `"any"` allows everything it can read, which only a shell needs. */
  programs: "any" | readonly string[];
  cwd: string;
}

export type SandboxFacts = ExecRun["sandbox"];

export interface Confined {
  command: string[];
  /** Identifies the rules and not the paths, so the same version of Keraia has one profile everywhere. */
  profile: Sha256;
}

/** Whatever happens to a project layout, these stay closed. `out/` is one of them, because its labels come from verdicts that the generator must not see (AUDIT-02). */
export function protectedPaths(project: string): string[] {
  const names = [".keraia/ledger", ".keraia/blobs", ".keraia/index", ".keraia/run", ".keraia", "keraia.toml", "policy.toml", "INSTRUCTIONS.md", "bundles", "out"];
  return [homedir(), project, ...names.map((name) => join(project, name))].filter((path) => existsSync(path)).map(canonical);
}

/** All paths are canonical. */
export interface Settled extends Confinement {
  /** The links by which `read` and `write` were named; without them those names lead nowhere in a mount namespace. */
  links: [link: string, target: string][];
}

/** Canonical paths, or a refusal. Both platforms build their rules from this form only. */
export function settled(confinement: Confinement): Settled {
  const [read, write, protect] = [confinement.read, confinement.write, confinement.protect].map((paths) => [...new Set(paths.map(canonical))].sort()) as [string[], string[], string[]];
  for (const root of [...read, ...write]) {
    const exposed = protect.find((path) => contains(root, path));
    if (exposed !== undefined) throw new LayoutError(root, `would open ${exposed} to a confined process`);
  }
  const named = new Map([...confinement.read, ...confinement.write].flatMap(linksOn));
  const links = [...named].filter(([link]) => ![...read, ...write].some((path) => contains(path, link)));
  return { read, write, protect, programs: confinement.programs === "any" ? "any" : [...new Set(confinement.programs.map(canonical))].sort(), cwd: canonical(confinement.cwd), links };
}
