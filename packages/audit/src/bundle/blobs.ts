// SPDX-License-Identifier: AGPL-3.0-only

// Which blobs a bundle carries (docs/bundle-format.md, 7.2 and 7.3).

import { type BlobRef, type ExcludedBlob, type Included, type LedgerEvent, SALTED_CLASSES, type Sha256, type SourceId } from "@keraia/schema";
import { type ChainItem, blobRefs, fullEvents } from "./refs.ts";

/** Stored bytes by their hash, salts included. */
export interface BlobReader {
  /** `undefined`: it is not there. */
  size(hash: Sha256): number | undefined;
  /** The stored bytes. Throws for a blob that is not there or has another hash. */
  read(hash: Sha256): Uint8Array;
}

export const isPrivate = ({ class: kind }: Pick<BlobRef, "class">): boolean => (SALTED_CLASSES as readonly string[]).includes(kind);

/** Every blob that a full event names, with all references to it, and the snapshot whose text it is. */
export function namedBlobs(items: readonly ChainItem[]): Map<Sha256, { ref: BlobRef; snapshot?: Sha256 }[]> {
  const named = new Map<Sha256, { ref: BlobRef; snapshot?: Sha256 }[]>();
  for (const { type, data } of fullEvents(items)) {
    const snapshot = type === "snapshot.stored" ? data.content.sha256 : type === "snapshot.extracted" || type === "fragments.segmented" ? data.snapshot : undefined;
    for (const ref of blobRefs(data)) {
      const uses = named.get(ref.sha256);
      const use = { ref, ...(snapshot && { snapshot }) };
      if (uses) uses.push(use);
      else named.set(ref.sha256, [use]);
    }
  }
  return named;
}

/** Whether texts may be passed on, by what the last `snapshot.stored` of each snapshot says. */
export function sharing(items: readonly ChainItem[]): { snapshot(hash: Sha256): boolean; source(id: SourceId): boolean } {
  const last = new Map<Sha256, LedgerEvent<"snapshot.stored">["data"]>();
  for (const { type, data } of fullEvents(items)) if (type === "snapshot.stored") last.set(data.content.sha256, data);
  const sources = new Map<SourceId, boolean>();
  for (const { source, redistributable } of last.values()) sources.set(source, redistributable && (sources.get(source) ?? true));
  return { snapshot: (hash) => last.get(hash)?.redistributable ?? false, source: (id) => sources.get(id) ?? false };
}

const ASKED = { chat: "chat", work: "work", model_traffic: "modelTraffic" } as const;

/** Which blobs belong in and which are left out, sorted by hash. */
export function blobsOf(items: readonly ChainItem[], included: Included): { readonly included: readonly Sha256[]; readonly excluded: readonly ExcludedBlob[] } {
  const share = sharing(items);
  const reasonAgainst = ({ ref, snapshot }: { ref: BlobRef; snapshot?: Sha256 }): ExcludedBlob["reason"] | null => {
    if (ref.class === "public") return null;
    if (ref.class !== "source_text" && !included[ASKED[ref.class]]) return "not_selected";
    const mayPass = ref.class === "source_text" && snapshot !== undefined ? share.snapshot(snapshot) : !("sources" in ref) || ref.sources.every(share.source);
    return mayPass ? null : "not_redistributable";
  };
  const [carried, excluded]: [Sha256[], ExcludedBlob[]] = [[], []];
  for (const [hash, uses] of [...namedBlobs(items)].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const [reason] = uses.map(reasonAgainst).filter((one) => one !== null);
    if (reason) excluded.push({ blob: uses[0]!.ref, reason });
    else carried.push(hash);
  }
  return { included: carried, excluded };
}

/** Blobs whose content a verifier has to read, with what it is. All others are only hashed, and may be as large as they like. */
export function readBlobs(items: readonly ChainItem[]): Map<Sha256, "json" | "answer" | "text"> {
  const kinds = new Map<Sha256, "json" | "answer" | "text">();
  const add = (kind: "json" | "answer" | "text", ...refs: (BlobRef | undefined)[]) => { for (const ref of refs) if (ref && kinds.get(ref.sha256) !== "json") kinds.set(ref.sha256, kind); };
  for (const { type, data } of fullEvents(items)) {
    switch (type) {
      case "source.registered": add("json", data.csl); break;
      case "snapshot.extracted": if (data.outcome === "ok") { add("text", data.text); add("json", data.structure); } break;
      case "check.recorded": for (const response of data.responses ?? []) if ("body" in response.fetch) add("answer", response.fetch.body); break;
      case "document.built": add("json", data.ir, data.report); break;
      case "bibliography.recorded": add("json", data.entries); break;
    }
  }
  return kinds;
}
