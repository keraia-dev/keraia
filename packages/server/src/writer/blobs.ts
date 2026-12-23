// SPDX-License-Identifier: AGPL-3.0-only

import { statSync } from "node:fs";
import { BlobError, BlobStore } from "@keraia/kernel/core";
import { type BlobLabel, type BlobRef, SALTED_CLASSES } from "@keraia/schema";
import { NoDescriptor } from "../fault.ts";
import type { BlobFiles, Steps } from "../ports/index.ts";
import { type LedgerWriter, StoreError } from "./writer.ts";

/** Random bytes in front of private contents, as packages/schema/EVENTS.md fixes them. */
const SALT_BYTES = 16;

/** These end when clients go. Whatever else the system says about writing will not get better by itself. */
const PASSING: readonly unknown[] = ["EMFILE", "ENFILE"];

/** The store of the kernel, also for the commands that store their blobs themselves. What the system refuses to write comes out as a `StoreError`. */
export class WriterStore extends BlobStore {
  override put(content: string | Uint8Array, label: BlobLabel): BlobRef {
    try {
      return super.put(content, label);
    } catch (cause) {
      const { syscall, code } = cause as NodeJS.ErrnoException;
      if (syscall === undefined) throw cause;
      throw PASSING.includes(code) ? new NoDescriptor("no descriptor is free for a blob", { cause }) : new StoreError("a blob could not be stored", { cause });
    }
  }
}

/** The store of the kernel for everybody else. Writing is synchronous there, so a large blob holds up the process (LIFE-12). */
export const blobFiles = (store: BlobStore, { steps, writer }: { steps: Steps; writer: Pick<LedgerWriter, "assertWritable" | "guard"> }): BlobFiles => ({
  async store(content, label) {
    writer.assertWritable();
    const ref = writer.guard(() => store.put(content, label));
    await steps.reach("blob.written");
    return ref;
  },
  read: async (blob) => store.get(blob),
  async open(blob) {
    const path = store.path(blob.sha256);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile()) throw new BlobError("missing", `blob ${blob.sha256} is not in the store`);
    const start = (SALTED_CLASSES as readonly string[]).includes(blob.class) ? SALT_BYTES : 0;
    if (stat.size < start) throw new BlobError("corrupt", `blob ${blob.sha256} is shorter than the salt of its class`);
    const file = Bun.file(path);
    return { size: stat.size - start, slice: (from, to) => file.slice(start + from, start + to) };
  },
});
