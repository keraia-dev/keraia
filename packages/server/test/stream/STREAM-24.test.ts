// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { EVENT_TYPES, type EventType, LINES, check } from "@keraia/schema";
import { SAMPLES } from "../../../schema/test/samples.ts";
import { textOf as blobOf } from "../../src/stream/event-views.ts";
import { type Draft, SESSION, ScriptedLedger, bench, draft, settle, ulid } from "./bench.ts";
import { everySample, recordSamples } from "./samples.ts";

/** No identifier has this form, so what accepts it is free text. */
const CANARY = "Canary 7f3a";

/** All that a stream says about these events, as it goes over the wire. */
async function wire(record: (made: ReturnType<typeof bench>) => void): Promise<string> {
  const made = bench({ ledger: new ScriptedLedger() });
  const body = made.respond("start").body!.getReader();
  record(made);
  let text = "";
  while (!text.includes("event: status")) text += new TextDecoder().decode((await body.read()).value);
  await body.cancel();
  return text;
}

/** A copy for each string in it that is free text for the ledger, with the canary in that place. */
function* planted(type: EventType, data: unknown): Generator<{ path: string; data: unknown }> {
  function* places(value: unknown, path: (string | number)[]): Generator<(string | number)[]> {
    if (typeof value === "string") yield path;
    else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) yield* places(item, [...path, Array.isArray(value) ? Number(key) : key]);
  }
  for (const path of places(data, [])) {
    const copy = structuredClone(data) as Record<string | number, unknown>;
    const parent = path.slice(0, -1).reduce<Record<string | number, unknown>>((at, key) => at[key] as never, copy);
    parent[path.at(-1)!] = CANARY;
    const line = (doc: string | null) => ({ v: 1, seq: 1, prev: `sha256:${"0".repeat(64)}`, doc, hash: `sha256:${"0".repeat(64)}`, id: ulid(1), ts: "2026-12-03T10:00:00.000Z", type, session: SESSION, actor: { kind: "kernel", version: "0" }, data: copy });
    if ([null, "0".repeat(32)].some((doc) => check(LINES[type], line(doc)).ok)) yield { path: path.map((key) => (typeof key === "number" ? "[]" : key)).join("."), data: copy };
  }
}

test("STREAM-24 no other free text of the ledger leaves than that which a client needs", async () => {
  const leaving = new Set<string>();
  let tried = 0;
  for (const type of EVENT_TYPES) {
    for (const sample of SAMPLES[type]) {
      for (const { path, data } of planted(type, sample)) {
        tried++;
        const text = await wire(({ ledger, blobs }) => {
          recordSamples(ledger, everySample(blobs).slice(0, 8));
          ledger.write(draft(type, data as never));
        });
        if (text.includes(CANARY)) leaving.add(`${type} ${path}`);
      }
    }
  }
  assert.ok(tried > 80, `${tried} places`);
  // Names of models, tools, programs and files, and what the person asked for. No text of a source, a claim or a model.
  assert.deepEqual([...leaving].sort(), [
    "bundle.exported file",
    "document.created language", "document.created title",
    "exec.completed changed.[].path", "exec.completed signal",
    "exec.started dir",
    "glossary.updated added.[]",
    "human.decided destinations.[].entry", "human.decided destinations.[].service",
    "model.responded family", "model.responded model",
    "plan.recorded question",
    "project.initialized name",
    "search.performed query",
    "session.started roles.checker.model", "session.started roles.checker.revision",
    "session.started roles.colleague.family", "session.started roles.colleague.model", "session.started roles.colleague.provider",
    "session.started roles.extractor.family", "session.started roles.extractor.model", "session.started roles.extractor.provider",
    "session.started roles.generator.family", "session.started roles.generator.model", "session.started roles.generator.provider",
    "session.started sandbox.version", "session.started tools.names.[]",
    "tool.called tool",
    "workspace.observed changes.[].path",
    "workspace.written path",
  ].sort());
});

test("STREAM-24 a blob whose text a view shows is one of five, and a text that is not shown is not even read", () => {
  const shown = EVENT_TYPES.filter((type) => SAMPLES[type].some((data) => blobOf({ type, data } as never) !== undefined));
  assert.deepEqual(shown, ["input.received", "assistant.visible", "tool.called", "exec.started", "source.registered", "escalation.raised"].sort((a, b) => EVENT_TYPES.indexOf(a as EventType) - EVENT_TYPES.indexOf(b as EventType)));
});

test("STREAM-24 a field that a later version of the ledger adds stays inside until somebody shows it", async () => {
  const add = (value: unknown): unknown => (Array.isArray(value) ? value.map(add) : value && typeof value === "object" ? { ...Object.fromEntries(Object.entries(value).map(([key, item]) => [key, add(item)])), later: CANARY } : value);
  const text = await wire(({ ledger, blobs }) => {
    recordSamples(ledger, everySample(blobs).map((one) => ({ ...one, data: add(one.data), actor: add({ kind: "model", role: "generator", provider: "p", model: "m", family: "f" }) }) as Draft));
  });
  assert.ok(text.includes("release.signed"));
  assert.ok(!text.includes(CANARY));
});

test("STREAM-24 a running audit does not tell how many probes it has, and a probe is only an event", async () => {
  const text = await wire(({ ledger, blobs }) => { recordSamples(ledger, everySample(blobs)); });
  const events = text.split("\n").flatMap((line) => (line.startsWith("data: {\"seq\"") ? [JSON.parse(line.slice(6)) as { type: string; data: object; withheld?: boolean }] : []));
  const { claims, probes } = SAMPLES["audit.started"][0]!;
  assert.deepEqual(events.find(({ type }) => type === "audit.started")!.data, { audit: ulid(71), document: "related-work", trigger: "submit", total: claims.length + probes });
  assert.deepEqual((({ data, withheld }) => ({ data, withheld }))(events.find(({ type }) => type === "probe.recorded")!), { data: {}, withheld: true });
  assert.ok(!text.includes(SAMPLES["probe.recorded"][0]!.statement));
});

test("STREAM-24 what other modules hand over beyond the contract does not leave", async () => {
  const { feed, open } = bench();
  const reader = open();
  await reader.until("status");
  const secret = { baseUrl: `https://example.org/${CANARY}`, result: { text: CANARY }, verdict: "fail" };
  feed.session({ session: SESSION, state: "running", turn: ulid(8), waiting: { on: "provider", name: "gen", attempt: 2, ...secret }, steps: { used: 1, limit: 2, ...secret }, unreadInputs: 0, pendingChecks: 0, ...secret } as never);
  feed.progress({ session: SESSION, phase: "thinking", ...secret } as never);
  feed.job({ job: ulid(5), revision: 1, kind: "audit", state: "running", createdAt: "2026-12-03T10:00:00.000Z", cancelRequested: false, progress: { phase: "audit", done: 1, total: 3, ...secret }, ...secret } as never);
  await reader.until("job");
  await settle();
  const later = open();
  await later.until("job");
  assert.deepEqual(reader.frames.filter(({ event }) => ["session", "progress", "job"].includes(event)).length, 3);
  for (const { frames } of [reader, later]) assert.ok(!JSON.stringify(frames).includes(CANARY) && !JSON.stringify(frames).includes("verdict"));
});
