// SPDX-License-Identifier: AGPL-3.0-only

// One folder out/<document>. A path is followed one name at a time and never through a link, because what lies behind a
// link is not ours. `node:fs` cannot hold on to a folder, so somebody may exchange one between a look and a write. That
// is why new contents get a random name first: the second name is given in the same place, or not at all.

import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { sha256, syncDirectory } from "@keraia/kernel/core";
import type { Sha256, Slug } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { ProjectPath } from "../contract/index.ts";
import type { RandomBytes, Steps } from "../ports/index.ts";

export type Found =
  | { readonly is: "absent" }
  | { readonly is: "file"; readonly sha256: Sha256 }
  /** Something that no build writes: too large, unreadable, or no file at all. */
  | { readonly is: "strange" }
  /** A link, or no folder where one belongs. Nobody but the person moves it away. */
  | { readonly is: "blocked"; readonly at: ProjectPath };

/** No build comes near it. A larger file is not hashed, because that would hold up the server. */
const LARGEST = 64 * 1024 * 1024;
const TEMPORARY = ".tmp-keraia-";
const { O_CREAT, O_EXCL, O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_WRONLY } = constants;

export interface FolderDeps {
  readonly root: string;
  readonly random: RandomBytes;
  readonly steps: Steps;
  readonly sync: (fd: number) => void;
}

export class OutputFolder {
  readonly #deps: FolderDeps;
  readonly #document: Slug;

  constructor(document: Slug, deps: FolderDeps) {
    this.#document = document;
    this.#deps = deps;
  }

  /** As clients see it. */
  name(path: string): ProjectPath { return `out/${this.#document}/${path}`; }
  #at(name: ProjectPath): string { return join(this.#deps.root, name); }
  /** The folders on the way to a file, the outermost first. */
  #way(path: string): ProjectPath[] {
    const folder = dirname(this.name(path)).split("/");
    return folder.map((_, i) => folder.slice(0, i + 1).join("/"));
  }

  find(path: string): Found {
    const place = this.#at(this.name(path));
    try {
      for (const folder of this.#way(path)) if (!lstatSync(this.#at(folder)).isDirectory()) return { is: "blocked", at: folder };
      const stat = lstatSync(place);
      if (stat.isSymbolicLink()) return { is: "blocked", at: this.name(path) };
      if (!stat.isFile() || stat.size > LARGEST) return { is: "strange" };
      // A pipe that takes the place of the file by now would never end.
      const fd = openSync(place, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
      try {
        return fstatSync(fd).isFile() ? { is: "file", sha256: sha256(readFileSync(fd)) } : { is: "strange" };
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? { is: "absent" } : { is: "strange" };
    }
  }

  /** Puts a file in the place of what `seen` describes. Returns false and changes nothing if something else is there by now. */
  replace(path: string, content: Uint8Array, seen: Found): boolean {
    const { steps, sync, random } = this.#deps;
    const way = this.#way(path);
    way.forEach((folder) => this.#ensure(folder));
    const folder = this.#at(way.at(-1)!);
    const temporary = join(folder, `${TEMPORARY}${Buffer.from(random(12)).toString("hex")}`);
    steps.pass("output.open");
    const fd = openSync(temporary, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
    try {
      try {
        // Not one byte before it is certain where the new file lies.
        const [ours, there] = [fstatSync(fd), lstatSync(temporary, { throwIfNoEntry: false })];
        way.forEach((folder) => this.#refuseOther(folder));
        if (there?.ino !== ours.ino || there.dev !== ours.dev) throw refuse("output_blocked", { files: [way.at(-1)!] });
        writeFileSync(fd, content);
        sync(fd);
      } finally {
        closeSync(fd);
      }
      steps.pass("output.rename");
      if (!isSame(this.find(path), seen)) return false;
      renameSync(temporary, this.#at(this.name(path)));
      syncDirectory(folder, sync);
      return true;
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  remove(path: string): void {
    const place = this.#at(this.name(path));
    rmSync(place);
    syncDirectory(dirname(place), this.#deps.sync);
  }

  /** Moves what somebody made to `edited/`, under a name that nothing has yet. */
  moveAside(path: string, found: Found): void {
    const folder = `out/${this.#document}/edited`;
    this.#ensure(folder);
    const mark = found.is === "file" ? found.sha256.slice(7, 15) : "other";
    const free = (n: number): string => {
      const copy = join(this.#at(folder), `${mark}${n === 1 ? "" : `-${n}`}-${basename(path)}`);
      return lstatSync(copy, { throwIfNoEntry: false }) ? free(n + 1) : copy;
    };
    const place = this.#at(this.name(path));
    renameSync(place, free(1));
    for (const changed of [this.#at(folder), dirname(place)]) syncDirectory(changed, this.#deps.sync);
  }

  /** New files of a server that died before it could name them. */
  clearTemporary(): void {
    for (const way of [this.#way("*"), this.#way("sections/*")]) {
      if (!way.every((folder) => lstatSync(this.#at(folder), { throwIfNoEntry: false })?.isDirectory())) continue;
      const folder = this.#at(way.at(-1)!);
      for (const name of readdirSync(folder)) if (name.startsWith(TEMPORARY)) rmSync(join(folder, name), { force: true });
    }
  }

  #ensure(folder: ProjectPath): void {
    if (this.#refuseOther(folder)) return;
    // Not recursive: a project that was moved away must not come back in part.
    mkdirSync(this.#at(folder), { mode: 0o700 });
    syncDirectory(dirname(this.#at(folder)), this.#deps.sync);
  }

  /** Whether the folder is there. Throws if something else is. */
  #refuseOther(folder: ProjectPath): boolean {
    const stat = lstatSync(this.#at(folder), { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw refuse("output_blocked", { files: [folder] });
    return stat !== undefined;
  }
}

const isSame = (a: Found, b: Found): boolean => a.is === b.is && (a.is !== "file" || (b.is === "file" && a.sha256 === b.sha256));
