// SPDX-License-Identifier: AGPL-3.0-only

import type { BlobRef, EventType } from "@keraia/schema";
import { SAMPLES } from "../../../schema/test/samples.ts";
import { textOf } from "../../src/stream/event-views.ts";
import { type Draft, type ScriptedBlobs, type ScriptedLedger, draft } from "./bench.ts";

/** What has to come before others of the list, because their view names it. */
const FIRST: readonly EventType[] = ["project.initialized", "session.started", "input.received", "claim.asserted"];
/** In a form a tool or a registry would have written. */
const TEXT: { readonly [T in EventType]?: string } = {
  "tool.called": '{"query":"dense retrieval","registries":["openalex"]}',
  "source.registered": '{"id":"karpukhin2020","type":"paper-conference","title":"Dense Passage Retrieval for Open-Domain Question Answering"}',
};

/**
 * Every payload of the samples of packages/schema, in an order that a ledger could have, with its texts. Without the
 * check of an entry of a bibliography: that is recorded in a ledger of its own, which has no stream.
 */
export function everySample(blobs: ScriptedBlobs, text: (type: EventType) => string = (type) => TEXT[type] ?? `Text of ${type}.`): Draft[] {
  const types = [...FIRST, ...(Object.keys(SAMPLES) as EventType[]).filter((type) => !FIRST.includes(type))];
  return types.flatMap((type) => SAMPLES[type].filter((data) => !("target" in data && "bibliography" in data.target)).map((data) => {
    const { sha256, class: _ } = blobs.put(text(type));
    const copy = structuredClone(data);
    const blob = textOf({ type, data: copy } as never);
    if (blob) (blob as { sha256: BlobRef["sha256"] }).sha256 = sha256;
    return draft(type, copy as never);
  }));
}

/** Records them one by one. A request to a model names the inputs it delivers by the hash of their events. */
export function recordSamples(ledger: ScriptedLedger, drafts: readonly Draft[]): void {
  for (const one of drafts) {
    if (one.type === "model.requested" && "inputs" in one.data) one.data.inputs = [ledger.events.find(({ type }) => type === "input.received")!.hash];
    ledger.record(one);
  }
}
