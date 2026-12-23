// SPDX-License-Identifier: AGPL-3.0-only

import type { ExtractionFailure, ExtractionResult } from "@keraia/schema";

/**
 * Port for turning snapshot bytes into text. `workers` implements it in a sandboxed process and
 * `cli` plugs it in; where there is none, whoever needs it reports `worker_unavailable`.
 * The result is untrusted: the kernel validates its shape, offsets and normalization.
 */
export interface TextExtractor {
  extract(input: { format: "pdf" | "arxiv_html" | "html"; bytes: Uint8Array; deadlineMs: number }): Promise<ExtractionOutcome>;
}

export type ExtractionOutcome = { ok: true; result: ExtractionResult } | { ok: false; reason: ExtractionFailure };
