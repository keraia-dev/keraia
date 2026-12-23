// SPDX-License-Identifier: AGPL-3.0-only

// `report.html` of a bundle (docs/bundle-format.md, section 10): one file for people, without scripts and without a
// request to anybody. What it says of the document comes from the chain and the blobs of the bundle and nothing else.

import type { AlgorithmId, BundleHead, ExcludedBlob, LedgerEvent, RedactedEvent, Sha256 } from "@keraia/schema";
import type { ReadText } from "@keraia/kernel/document";
import { BibliographyReport } from "./bibliography.ts";
import { openDocument } from "./document.ts";
import { page } from "./frame.ts";


/** Changes with every change of a byte that the same input gives. */
export const REPORT_VERSION: AlgorithmId = "report@1";

export interface ReportInput {
  readonly head: BundleHead;
  readonly events: readonly (LedgerEvent | RedactedEvent)[];
  readonly excluded: readonly ExcludedBlob[];
  /** The text of a public or `source_text` blob; `undefined` if the bundle does not carry it. The report never shows private blobs. */
  readonly text: (hash: Sha256) => string | undefined;
}

/**
 * `report.html` in parts; together, as UTF-8, they are the file. A part may be empty: it gives the caller a moment for
 * other work. Pure: the same input gives the same bytes on every machine.
 *
 * Throws if the chain lacks what the head names, or a blob has nonsense in place of a record. No correct bundle does,
 * so a verifier that catches it knows that the report in the bundle cannot be the right one.
 */
export function* renderReport({ head, events, excluded, text }: ReportInput): Generator<string, void> {
  const full = events.filter((event): event is LedgerEvent => !("redacted" in event));
  // A reader that has more than the bundle, as the exporter does, must not make another report, and no private text gets in.
  const left = new Set(excluded.map(({ blob }) => blob.sha256));
  const read: ReadText = (blob) => ((blob.class === "public" || blob.class === "source_text") && !left.has(blob.sha256) ? text(blob.sha256) : undefined);
  let subject;
  if (head.profile === "check-bib") subject = new BibliographyReport(head, full, read);
  else {
    const opening = openDocument(head, full, read);
    let step = opening.next();
    for (; !step.done; step = opening.next()) yield step.value.text;
    subject = step.value;
  }
  for (const part of page(subject, head, events, excluded)) yield part.text;
}
