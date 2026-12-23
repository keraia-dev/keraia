// SPDX-License-Identifier: AGPL-3.0-only

// Which stored bytes `getBlob` gives out. The ledger decides, not the folder: a hash that no event names does not exist,
// and one that is named only in a place that is not listed here is never served (raw model traffic, raw answers of
// registries, prompts, manifests).

import { type BlobRef, EVENT_TYPES, type LedgerEvent, type Sha256 } from "@keraia/schema";
import type { Projection } from "@keraia/kernel/core";

export interface Served {
  readonly blob: BlobRef;
  /** What the bytes are. Metadata for the client; the answer itself is always `application/octet-stream`. */
  readonly mediaType: string;
  /** Size of the content, where the ledger has it. */
  readonly bytes?: number;
}

export interface BlobNames {
  readonly served: Map<Sha256, Served>;
  /** Every hash an event names, served or not. */
  readonly known: Set<Sha256>;
}

const TEXT = "text/plain; charset=utf-8";
const BYTES = "application/octet-stream";

/** A foreign server chose the type of a source. What cannot stand in a header is no type. */
const typeOf = (contentType: string): string => (/^[!-~][ -~]{0,199}$/.test(contentType) ? contentType : BYTES);

const as = (mediaType: string, ...blobs: (BlobRef | null | undefined)[]): Served[] => blobs.flatMap((blob) => (blob ? [{ blob, mediaType }] : []));

/** Files under `work/`, whole texts of the conversation, output of commands, originals and texts of sources, built files. */
function servedIn(event: LedgerEvent): Served[] {
  switch (event.type) {
    case "input.received":
    case "assistant.visible": return as(TEXT, event.data.text);
    case "escalation.raised": return as(TEXT, event.data.message, ...event.data.options);
    case "escalation.answered": return as(TEXT, event.data.answer);
    case "exec.completed": return as(BYTES, event.data.stdout, event.data.stderr, ...event.data.changed.flatMap(({ before, after }) => [before, after]));
    case "workspace.observed": return as(BYTES, ...event.data.changes.flatMap(({ before, after }) => [before, after]));
    case "workspace.written": return as(BYTES, event.data.before, event.data.blob);
    case "snapshot.stored": {
      const { content, contentType, bytes, origin } = event.data;
      return origin === "registry:abstract" || origin === "registry:metadata" ? [] : [{ blob: content, mediaType: typeOf(contentType), bytes }];
    }
    case "snapshot.extracted": return event.data.outcome === "ok" ? as(TEXT, event.data.text) : [];
    case "document.built": return as(BYTES, ...event.data.files.map(({ content }) => content));
    default: return [];
  }
}

/** Every reference to a blob, at whatever depth. A new event type or field is found without a change here. */
function* namedIn(value: unknown): Generator<Sha256> {
  if (typeof value !== "object" || value === null) return;
  if ("sha256" in value && "class" in value) yield value.sha256 as Sha256;
  for (const member of Object.values(value)) yield* namedIn(member);
}

const collect = ({ served, known }: BlobNames, event: LedgerEvent): void => {
  for (const hash of namedIn(event.data)) known.add(hash);
  for (const entry of servedIn(event)) served.set(entry.blob.sha256, entry);
};

export const blobNames: Projection<BlobNames> = {
  init: () => ({ served: new Map(), known: new Set() }),
  on: Object.fromEntries(EVENT_TYPES.map((type) => [type, collect])),
};
