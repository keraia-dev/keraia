// SPDX-License-Identifier: AGPL-3.0-only

import { writeSync } from "node:fs";
import type { LedgerIo } from "@keraia/kernel/core";
import type { Steps } from "../../src/ports/index.ts";

/** Writes the lines of a command in two halves, with the step `append.partial` between them. */
export const partialWrites = (steps: Pick<Steps, "pass">): LedgerIo => ({
  write(fd, bytes, position) {
    const half = bytes.length >> 1;
    const upTo = (end: number, from: number) => { for (let done = from; done < end;) done += writeSync(fd, bytes, done, end - done, position + done); };
    upTo(half, 0);
    steps.pass("append.partial");
    upTo(bytes.length, half);
  },
});
