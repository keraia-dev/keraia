// SPDX-License-Identifier: AGPL-3.0-only

// D-ORIGIN for the import of a file: the rules of the kernel, with the lists and files that the ledger names.

import type { Sha256 } from "@keraia/schema";
import { type OfferedFile, type OriginFinding, OriginIndex, workTraces } from "@keraia/kernel/workspace";
import type { HostPorts } from "../../ports.ts";

/** Clocks of file systems are coarse, and a wall clock that somebody has set says nothing about what came first. */
const COARSE_MS = 2_000;

export type OriginPorts = Pick<HostPorts, "clock" | "journal" | "blobs" | "shell">;

/** One for the whole server: it reads each stored list once. Ask right before the import is recorded, with a file from `readOffered`. */
export function createOriginCheck({ clock, journal, blobs, shell }: OriginPorts): (files: readonly OfferedFile[]) => Promise<OriginFinding[]> {
  const index = new OriginIndex((blob) => blobs.read(blob));
  let last: Promise<unknown> = Promise.resolve();
  let seen: { at: number; monotonic: number; contents: ReadonlySet<Sha256> } | undefined;

  /**
   * What is in `work/` without any event that says so. A file that was last changed before a look cannot be a copy of
   * something that came into `work/` after it, so an import of many files takes one look and not one for each.
   */
  const contentsFor = async (files: readonly OfferedFile[]): Promise<ReadonlySet<Sha256> | undefined> => {
    const [at, monotonic] = [clock.now(), clock.monotonic()];
    const isSteady = seen && Math.abs(at - seen.at - (monotonic - seen.monotonic)) < COARSE_MS;
    if (seen && isSteady && files.every(({ changedAt }) => changedAt < seen!.at - COARSE_MS)) return seen.contents;
    const manifest = await shell.files?.().catch(() => undefined);
    seen = manifest && { at, monotonic, contents: new Set(manifest.map(({ sha256 }) => sha256)) };
    return seen?.contents;
  };

  const judge = async (files: readonly OfferedFile[]): Promise<OriginFinding[]> => {
    const present = await contentsFor(files);
    for (let known = -1; ;) {
      const traces = journal.read((state) => [...state.of(workTraces).traces]);
      if (traces.length === known) break;
      await index.learn(traces);
      known = traces.length;
    }
    return journal.read((state) => files.map((file) => index.judge(file, state.of(workTraces), { present, now: clock.now() })));
  };
  // One after the other, because the index learns in order.
  return (files) => {
    const result = last.then(() => judge(files));
    last = result.catch(() => {});
    return result;
  };
}
