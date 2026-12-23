// SPDX-License-Identifier: AGPL-3.0-only

// What this machine remembers of its projects, outside of them: what a person has allowed, and how far each ledger went
// when it was last open here. Whoever sends a folder cannot bring this along. It holds positions and the values of
// settings that reach out, no names and no content.

import { chmodSync, existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { ensureDirectory, sha256, writeFileDurably } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import type { Ulid } from "@keraia/schema";
import type { Received } from "../ports/index.ts";
import { identityOf } from "./identity.ts";
import type { Reach } from "./settings.ts";
import { LedgerTail, type Mark } from "./tail.ts";

export interface Entry {
  readonly root: string;
  /** Every setting that could reach out, as it was when the person allowed it or when it was harmless. */
  readonly settings?: Reach;
  readonly ledger?: {
    readonly project: Ulid;
    readonly last: Mark;
    /** Earlier ends, newest last. They tell a restored backup from another history. */
    readonly earlier: readonly Mark[];
    /** A server or a tool has the ledger open, or died with it. Only then the ledger may be longer than `last`. */
    readonly open: boolean;
    readonly received?: Received;
  };
}
export type Origin = "elsewhere" | "rewritten" | "restored";

/** Marks of earlier ends that are kept, the older ones ever further apart. */
const EARLIER = 200;

/** Below `$XDG_STATE_HOME` or `~/.local/state`, on every system. */
export function registerFolder(environment: NodeJS.ProcessEnv = process.env): string {
  const state = environment["XDG_STATE_HOME"];
  return join(state !== undefined && isAbsolute(state) ? state : join(homedir(), ".local/state"), "keraia/projects");
}

export class Register {
  readonly #folder: string;
  readonly #sync: (fd: number) => void;

  constructor(folder: string, sync: (fd: number) => void) {
    this.#folder = folder;
    this.#sync = sync;
  }

  /**
   * What is known about the project at `root`. A project that was moved keeps its ledger, unless it is also still at the
   * old place, because then this is a copy; what its settings reach may be something else from here, so these are asked
   * about again.
   */
  of(root: string, project: Ulid | undefined): Entry {
    const own = this.#read(this.#path(root));
    if (project === undefined || own?.ledger?.project === project) return own ?? { root };
    const known = this.#all().filter(({ ledger }) => ledger?.project === project);
    // Another spelling of the same folder is no other place: on many volumes the old name still leads to a folder whose name changed only in letter case.
    if (known.some((entry) => identityOf(entry.root) !== identityOf(root) && projectAt(entry.root) === project)) return own ?? { root };
    const { ledger } = known.toSorted((a, b) => b.ledger!.last.seq - a.ledger!.last.seq)[0] ?? own ?? {};
    return { ...(own ?? { root }), ...(ledger && { ledger }) };
  }

  save(entry: Entry): void {
    ensureDirectory(this.#folder, this.#sync);
    chmodSync(this.#folder, 0o700);
    const before = this.#read(this.#path(entry.root));
    // Another project lies here now. The one before may have been moved, and then it is still ours.
    if (before?.ledger && entry.ledger && before.ledger.project !== entry.ledger.project) this.#write(this.#path(entry.root, before.ledger.project), { root: before.root, ledger: before.ledger });
    this.#write(this.#path(entry.root), entry);
  }

  #write(path: string, entry: Entry): void { writeFileDurably(path, JSON.stringify(entry), this.#sync); }

  /** With `project` the place for what is known about a project that was at `root` before another one. */
  #path(root: string, project = ""): string { return join(this.#folder, `${sha256(`${root}${project}`).slice(7, 39)}.json`); }

  #all(): Entry[] {
    if (!this.#isPrivate()) return [];
    return readdirSync(this.#folder).filter((name) => /^[0-9a-f]{32}\.json$/.test(name)).flatMap((name) => this.#read(join(this.#folder, name)) ?? []);
  }

  /** What others could have written is worth nothing, and neither is half a file: then the person is asked again. */
  #read(path: string): Entry | undefined {
    if (!this.#isPrivate() || !existsSync(path)) return undefined;
    try {
      const entry = JSON.parse(readFileSync(path, "utf8")) as Entry;
      return typeof entry.root === "string" && [this.#path(entry.root), this.#path(entry.root, entry.ledger?.project)].includes(path) ? entry : undefined;
    } catch {
      return undefined;
    }
  }

  #isPrivate(): boolean {
    const folder = lstatSync(this.#folder, { throwIfNoEntry: false });
    return folder !== undefined && folder.isDirectory() && folder.uid === process.getuid?.() && (folder.mode & 0o022) === 0;
  }
}

function projectAt(root: string): Ulid | undefined {
  try {
    return LedgerTail.read(join(projectPaths(root).ledger, "events.jsonl"), ({ project }) => project);
  } catch {
    return undefined;
  }
}

/** Where a ledger comes from that is not the one this machine remembers. `undefined`: it is. */
export function originOf(ledger: Entry["ledger"], tail: LedgerTail, now: Mark): Origin | undefined {
  if (!ledger || ledger.project !== tail.project) return "elsewhere";
  const { last, earlier, open } = ledger;
  if (now.seq >= last.seq) return tail.has(last) && (open || now.seq === last.seq) ? undefined : "rewritten";
  const before = earlier.findLast(({ seq }) => seq <= now.seq);
  return before && !tail.has(before) ? "rewritten" : "restored";
}

/** The same entry with a new end. */
export function advanced(ledger: NonNullable<Entry["ledger"]>, last: Mark, open: boolean): NonNullable<Entry["ledger"]> {
  const marks = last.seq > ledger.last.seq ? [...ledger.earlier, ledger.last] : ledger.earlier;
  return { ...ledger, last, earlier: marks.length > EARLIER ? marks.filter((_, i) => i % 2 === 0 || i > EARLIER / 2) : marks, open };
}
