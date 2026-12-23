// SPDX-License-Identifier: AGPL-3.0-only
import type { EventData, Handle, LedgerEvent, NewEvent, Sha256 } from "@keraia/schema";
import { hashJson } from "../../src/core/index.ts";

export const KERNEL = { kind: "kernel", version: "0.1.0" } as const;
export const hash = (digit: string): Sha256 => `sha256:${digit.repeat(64)}`;
export const ulid = (n: number): string => `01JE${String(n).padStart(22, "0")}`;

export const handleData = (handle: Handle, fragment = 1): EventData<"handle.issued"> => ({ handle, document: "doc", target: { kind: "fragment", fragment: ulid(fragment), snapshot: hash("d") } });

/** An event as it comes out of the ledger, for projections that do not look at the chain. */
export const handleEvent = (seq: number, handle: Handle, fragment = 1): LedgerEvent<"handle.issued"> => ({
  v: 1, seq, id: ulid(1000 + seq), ts: "2026-12-03T10:00:00.000Z", type: "handle.issued", doc: "0".repeat(32), session: ulid(9), actor: KERNEL, data: handleData(handle, fragment), prev: hash("0"), hash: hash("1"),
});

export const glossary = (term: string): NewEvent<"glossary.updated"> => ({ type: "glossary.updated", actor: KERNEL, data: { added: [term], removed: [] } });

/** The first event of a session as far as the ledger cares: it ties the session to a document. */
export const start = (session: string, document: string, n = 0): NewEvent<"handle.issued"> =>
  ({ type: "handle.issued", actor: KERNEL, session, data: { handle: `e:${String(n).padStart(5, "0")}`, document, target: { kind: "fragment", fragment: ulid(n), snapshot: hash("d") } } });

type Header = Pick<LedgerEvent, "v" | "seq" | "prev" | "type" | "doc"> & { body: Sha256 };
/** The hashes of the format, written from EVENTS.md and independent of the code under test. */
export const bodyOf = ({ v, seq, prev, type, doc, hash: _, ...body }: LedgerEvent): Sha256 => hashJson(body);
export const linkOf = ({ v, seq, prev, type, doc, body }: Header): Sha256 => hashJson({ v, seq, prev, type, doc, body });
export const hashOf = (event: LedgerEvent): Sha256 => linkOf({ ...event, body: bodyOf(event) });
