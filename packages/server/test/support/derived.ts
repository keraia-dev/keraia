// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import type { LedgerEvent } from "@keraia/schema";
import { Pace } from "../../../audit/src/bundle/limits.ts";
import type { Texts } from "../../../audit/src/verify/texts.ts";
import type { Findings } from "../../../audit/src/verify/findings.ts";
import { checkRegistries } from "../../../audit/src/verify/registries.ts";
import type { Core } from "../../src/ports/index.ts";

/**
 * Every result about a source follows from the record and the answers that are in the ledger with it. The verifiers derive
 * them again, so one that was made from anything else makes a bundle that nobody accepts, and it can never be taken back.
 */
export async function assertDerived(events: readonly LedgerEvent[], blobs: Core["blobs"]): Promise<void> {
  const [bytes, found] = [new Map<string, Uint8Array>(), [] as string[]];
  const load = async (value: unknown): Promise<void> => {
    if (typeof value !== "object" || value === null) return;
    const ref = value as { sha256?: unknown; class?: unknown };
    if (typeof ref.sha256 === "string" && typeof ref.class === "string" && !bytes.has(ref.sha256)) bytes.set(ref.sha256, await blobs.read(value as Parameters<Core["blobs"]["read"]>[0]));
    for (const part of Object.values(value)) await load(part);
  };
  for (const { type, data } of events) if (/^(source|snapshot|check)\./.test(type)) await load(data);
  const text = ({ sha256 }: { sha256: string }) => (bytes.has(sha256) ? new TextDecoder().decode(bytes.get(sha256)) : undefined);
  const texts = { bytes: ({ sha256 }: { sha256: string }) => bytes.get(sha256), text, json: (ref: { sha256: string }) => { const said = text(ref); return said === undefined ? undefined : JSON.parse(said) as unknown; }, contentHash: () => undefined };
  const findings = { add: (_: string, code: string, { seq, detail }: { seq?: number; detail?: string }) => { found.push(`${seq} ${code}: ${detail}`); } };
  await checkRegistries(events, texts as unknown as Texts, false, findings as unknown as Findings, new Pace(), () => {});
  assert.deepEqual(found, []);
}
