// SPDX-License-Identifier: AGPL-3.0-only

import type { ExtractionOutcome, TextExtractor } from "@keraia/kernel/core";
import type { Extractor } from "@keraia/schema";

/** What the server adds to the port of the kernel. A plain `TextExtractor` will do: everything here may be missing. */
export interface SourceExtractor extends TextExtractor {
  extract(input: Parameters<TextExtractor["extract"]>[0] & {
    /** For an import: it waits while a session wants to read (SRC-08). */
    background?: boolean;
    signal?: AbortSignal;
  }): Promise<ExtractionOutcome>;
  /** Who would extract now, or nothing if nobody can. A failure is recorded with this name, and the same one is not asked again. */
  identity?(): Promise<Extractor | undefined>;
  /** Whether files are read in a sandbox now. Then a text that was read without one is read again. */
  isSandboxed?(): Promise<boolean>;
}
