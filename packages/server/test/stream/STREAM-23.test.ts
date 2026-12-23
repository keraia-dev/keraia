// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { EventType } from "@keraia/schema";
import type { StreamFrame } from "../../src/contract/index.ts";
import { LIMITS } from "../../src/limits.ts";
import { type Draft, ScriptedLedger, bench, draft, hashOf, ulid, upTo } from "./bench.ts";
import { everySample, recordSamples } from "./samples.ts";

type Line = Extract<StreamFrame, { event: "ledger" }>["data"];

/** Six bytes in a frame for each character, and characters that may not be cut. */
const LONG = `${"漢🔎\u0085\u2028\"\\ é".repeat(20_000)}`;
/** Fields of the ledger that have no limit of length or number. What limits identifiers and enumerations lies elsewhere. */
const TEXTS = new Set(["name", "title", "question", "query", "display", "username", "version", "model", "family", "provider", "revision", "signal", "tool", "language", "topic", "cm", "message", "note"]);
const LISTS: Readonly<Record<string, (index: number) => unknown>> = {
  changed: (index) => ({ path: `out/${index}/${"d".repeat(900)}.json`, before: null, after: { sha256: hashOf("x"), class: "work" } }),
  changes: (index) => ({ path: `out/${index}/${"d".repeat(900)}.json`, before: null, after: { sha256: hashOf("x"), class: "work" } }),
  added: (index) => `${LONG.slice(0, 200)}${index}`,
  removed: (index) => `${LONG.slice(0, 200)}${index}`,
  names: (index) => `mcp__server__tool_${index}_${"x".repeat(40)}`,
  claims: (index) => ({ claim: ulid(index), version: 1 }),
  population: (index) => ({ claim: ulid(index), version: 1 }),
  obligations: (index) => ({ code: "unverified_claim", claim: { claim: ulid(index), version: 1 } }),
  fragments: (index) => ({ id: ulid(index), start: 0, end: 1, exactHash: hashOf("x"), numbers: [] }),
};
function grow(value: unknown, name = ""): unknown {
  if (typeof value === "string") return TEXTS.has(name) ? LONG : value;
  if (Array.isArray(value)) return LISTS[name] ? upTo(1_999).map(LISTS[name]!) : value.map((item) => grow(item, name));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, grow(item, key)]));
  return value;
}

test("STREAM-23 the largest event of every type is one frame with all that decides something", async () => {
  const { ledger, blobs, open, seams } = bench({ ledger: new ScriptedLedger() });
  const big = { "tool.called": JSON.stringify({ query: LONG }), "source.registered": JSON.stringify({ title: LONG }) } as Partial<Record<EventType, string>>;
  const drafts = everySample(blobs, (type) => big[type] ?? LONG);
  recordSamples(ledger, drafts.map((one) => ({ ...one, data: (one.type === "config.recorded" || one.type === "policy.recorded" ? one.data : grow(one.data)) as never, actor: { kind: "human", username: LONG, display: LONG } }) as Draft));
  const reader = open();
  await reader.until("caught_up");
  // The reader has measured every frame. The samples are no document that the kernel could label.
  assert.deepEqual(seams.log.entries.filter(({ code }) => code !== "labels_failed"), []);
  assert.equal(reader.ledger.length, ledger.events.length);

  const cut: string[] = [];
  for (const [index, { data }] of reader.ledger.entries()) {
    const event = ledger.events[index]!;
    assert.deepEqual([data.seq, data.id, data.type], [event.seq, event.id, event.type]);
    if (data.withheld) continue;
    const shown = data.data as Record<string, unknown>;
    // No verdict, reason, outcome or reference is missing or changed.
    for (const [name, value] of Object.entries(event.data)) {
      if (!(name in shown) || typeof value === "object" || TEXTS.has(name) || name === "changesOmitted") continue;
      assert.deepEqual(shown[name], value, `${event.type}: ${name}`);
    }
    assert.ok(JSON.stringify(data).isWellFormed() && !JSON.stringify(data).includes("\\ud8"), "a cut inside a character");
    if (/…|"truncated":true|"changesOmitted"/.test(JSON.stringify(shown))) cut.push(event.type);
  }
  const view = <T extends EventType>(type: T) => reader.ledger.find(({ data }) => data.type === type)!.data as Extract<Line, { type: T }>;
  // Missing parts are named with their number.
  const run = view("exec.completed").data;
  assert.ok(run.changed.length > 40 && run.changed.length + run.changesOmitted! === 2_000);
  assert.match(view("glossary.updated").data.added.at(-1)!, /^… and \d+ more$/);
  assert.match(view("session.started").data.tools.at(-1)!, /^… and \d+ more$/);
  assert.equal(view("glossary.updated").data.added.length - 1 + Number(/\d+/.exec(view("glossary.updated").data.added.at(-1)!)![0]), 2_000);
  assert.equal(view("fragments.segmented").data.count, 2_000);
  assert.equal(view("release.sampled").data.population, 2_000);
  assert.equal(view("release.gated").data.obligations, 2_000);
  assert.equal(view("audit.started").data.total, 2_010);
  const { content } = view("assistant.visible").data;
  assert.deepEqual([content.truncated, typeof content.blob], [true, "string"]);
  assert.ok(content.text.length > 5_000);
  assert.equal(view("input.received").data.truncated, true);
  assert.deepEqual(new Set(cut).size >= 12, true, [...new Set(cut)].join(" "));
});

test("STREAM-23 a view that is too large although nothing in it may be cut is withheld, not shortened", async () => {
  const { ledger, open, seams } = bench();
  const registries = upTo(4_000).map((n) => `registry-${n}-${"x".repeat(20)}`);
  ledger.write(draft("search.performed", { trace: ulid(1), query: "q", registries: registries as never, filters: {}, results: [], responses: [] }));
  const reader = open();
  const { data } = await reader.until("ledger", ({ data: line }) => line.seq === 2);
  assert.deepEqual([data.type as string, data.withheld, data.data], ["withheld.event", true, {}]);
  assert.deepEqual(seams.log.entries.map(({ code }) => code), ["view_failed"]);
});

test("STREAM-23 the claims of `affected` get the room that the view leaves", async () => {
  const { encodeFrame } = await import("../../src/stream/encode.ts");
  const claim = { claim: ulid(1), version: 999_999_999, document: "d".repeat(64), label: "accepted_unverified", by: "H" } as const;
  assert.ok(encodeFrame({ event: "x", data: claim } as never).length - 20 <= 256, "the room reckoned for one claim");
  assert.ok(LIMITS.affectedClaims * 256 < LIMITS.published.frameBytes);
});
