// SPDX-License-Identifier: AGPL-3.0-only
import type { EventData, Handle, LedgerEvent, NewEvent, Sha256 } from "@keraia/schema";

export const KERNEL = { kind: "kernel", version: "0.1.0" } as const;
export const hash = (digit: string): Sha256 => `sha256:${digit.repeat(64)}`;
export const ulid = (n: number): string => `01JE${String(n).padStart(22, "0")}`;

export const handleData = (handle: Handle, fragment = 1): EventData<"handle.issued"> => ({ handle, document: "doc", target: { kind: "fragment", fragment: ulid(fragment), snapshot: hash("d") } });

/** An event as it comes out of the ledger, for projections that do not look at the chain. */
export const handleEvent = (seq: number, handle: Handle, fragment = 1): LedgerEvent<"handle.issued"> => ({
  v: 1, seq, id: ulid(1000 + seq), ts: "2026-12-03T10:00:00.000Z", type: "handle.issued", session: ulid(9), actor: KERNEL, data: handleData(handle, fragment), prev: hash("0"), hash: hash("1"),
});

export const glossary = (term: string): NewEvent<"glossary.updated"> => ({ type: "glossary.updated", actor: KERNEL, data: { added: [term], removed: [] } });
