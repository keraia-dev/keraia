// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { EVENT_TYPES, type EventData, type EventType, ExtractionResult, type NewEvent, RedactedEvent, SchemaError, assertEvent, check, isEventType } from "../src/index.ts";
import { SAMPLES, envelope, hash, ulid } from "./samples.ts";

/** The table of spec 6.5, plus the two types EVENTS.md adds. A missing or extra type is a contract change. */
const SPEC_TYPES = `
project.initialized config.recorded policy.recorded glossary.updated document.created document.branch_selected plan.recorded plan.confirmed
session.started session.branched session.paused session.resumed session.ended context.epoch_started
input.received model.requested model.responded assistant.visible
tool.called tool.completed tool.failed tool.denied
exec.started exec.completed workspace.written workspace.observed
search.performed source.registered source.merged snapshot.stored snapshot.extracted fragments.segmented handle.issued bibkey.assigned
claim.asserted claim.revised claim.retracted claim.parked claim.escalated
check.recorded probe.recorded audit.started audit.completed
document.submitted document.built release.started release.gated release.sampled release.signed bundle.exported
queue.item_created human.decided escalation.raised escalation.answered
ledger.lock_recovered ledger.recovered
bibliography.recorded
`.trim().split(/\s+/);

describe("event catalogue", () => {
  test("has exactly the types of spec 6.5 plus the two that EVENTS.md adds", () => {
    assert.deepEqual([...EVENT_TYPES].sort(), [...SPEC_TYPES].sort());
    assert.ok(isEventType("claim.asserted"));
    assert.ok(!isEventType("claim.verified"));
    assert.ok(!isEventType("toString"));
  });

  test("every type has a sample, and every sample is valid", () => {
    for (const type of EVENT_TYPES) {
      assert.ok(SAMPLES[type].length > 0, `no sample for ${type}`);
      for (const data of SAMPLES[type]) assertEvent(envelope(type, data));
    }
  });

  test("no object anywhere in a payload accepts an unknown property", () => {
    let objects = 0;
    for (const type of EVENT_TYPES) {
      for (const data of SAMPLES[type]) {
        for (const path of objectPaths(data)) {
          const copy = structuredClone(data);
          (at(copy, path) as Record<string, unknown>)["Unknown Key!"] = 1;
          assert.throws(() => assertEvent(envelope(type, copy)), SchemaError, `${type} at /${path.join("/")}`);
          objects++;
        }
      }
    }
    assert.ok(objects > 100);
  });

  test("the envelope itself is strict", () => {
    const good = envelope("session.resumed", { cause: "user" });
    assertEvent(good);
    for (const bad of [
      { ...good, extra: 1 },
      { ...good, v: 2 },
      { ...good, type: "nope" },
      { ...good, seq: -1 },
      { ...good, seq: 1.5 },
      { ...good, id: "not-a-ulid" },
      { ...good, ts: "2026-12-03 10:15:02" },
      { ...good, hash: "sha256:ABC" },
      { ...good, session: null },
      { ...good, actor: { kind: "kernel" } },
      { ...good, actor: { kind: "robot", version: "1" } },
      null, 1, "x", [],
    ]) assert.throws(() => assertEvent(bad), SchemaError);
  });
});

describe("rules the payload schemas carry", () => {
  const sample = SAMPLES["check.recorded"][0]!;

  test("a verdict other than pass always names a reason, and pass never does", () => {
    const { reason: _, ...bare } = { reason: "", ...sample } as Record<string, unknown>;
    assertEvent(envelope("check.recorded", { ...bare, verdict: "pass" }));
    assertEvent(envelope("check.recorded", { ...bare, verdict: "inconclusive", reason: "offline" }));
    assert.throws(() => assertEvent(envelope("check.recorded", { ...bare, verdict: "fail" })), SchemaError);
    assert.throws(() => assertEvent(envelope("check.recorded", { ...bare, verdict: "inconclusive" })), SchemaError);
    assert.throws(() => assertEvent(envelope("check.recorded", { ...bare, verdict: "pass", reason: "offline" })), SchemaError);
    assert.throws(() => assertEvent(envelope("check.recorded", { ...bare, verdict: "fail", reason: "because" })), SchemaError);
  });

  test("a blob holding source text must say whose text it is", () => {
    const sha256 = `sha256:${"a".repeat(64)}`;
    const input = (text: unknown) => envelope("assistant.visible", { ...SAMPLES["assistant.visible"][0], text });
    assertEvent(input({ sha256, class: "chat" }));
    assertEvent(input({ sha256, class: "source_text", sources: ["doi:10.1/x".replace("10.1/", "10.1000/")] }));
    assert.throws(() => assertEvent(input({ sha256, class: "source_text" })), SchemaError);
    assert.throws(() => assertEvent(input({ sha256, class: "source_text", sources: [] })), SchemaError);
    assert.throws(() => assertEvent(input({ sha256, class: "model_traffic" })), SchemaError);
    assert.throws(() => assertEvent(input({ sha256, class: "public", sources: ["acl:P19-1001"] })), SchemaError);
  });

  test("an override needs a reason and the observed result it lifts", () => {
    const override = SAMPLES["human.decided"].find((d) => d.decision === "override")!;
    assertEvent(envelope("human.decided", override));
    for (const key of ["reason", "observed", "check"]) {
      const copy: Record<string, unknown> = structuredClone(override);
      delete copy[key];
      assert.throws(() => assertEvent(envelope("human.decided", copy)), SchemaError, key);
    }
    assert.throws(() => assertEvent(envelope("human.decided", { ...override, check: "D-ANCHOR" })), SchemaError);
  });

  test("an undetermined fetch names a reason, a determined one carries a status", () => {
    const search = SAMPLES["search.performed"][0]!;
    const withFetch = (fetch: unknown) => envelope("search.performed", { ...search, responses: [{ registry: "openalex", fetch }] });
    const base = { method: "GET", url: "https://api.openalex.org/works", at: "2026-12-03T10:15:02.113Z", redirects: [], cached: false };
    assertEvent(withFetch({ ...base, outcome: "undetermined", reason: "rate_limited", status: 429 }));
    assert.throws(() => assertEvent(withFetch({ ...base, outcome: "undetermined" })), SchemaError);
    assert.throws(() => assertEvent(withFetch({ ...base, outcome: "not_found" })), SchemaError);
  });
});

describe("what a person accepted, and what a later reader has to find", () => {
  const sample = <T extends EventType>(type: T, n = 0) => structuredClone(SAMPLES[type][n]) as Record<string, unknown>;
  const refused = (type: EventType, data: unknown) => assert.throws(() => assertEvent(envelope(type, data)), SchemaError, JSON.stringify(data));

  test("a signature names the build whose files it covers", () => {
    const { build: _, ...signed } = sample("release.signed");
    refused("release.signed", signed);
  });

  test("an acknowledgement holds the obligation as it was seen, not only its code", () => {
    const seen = SAMPLES["human.decided"].find((data) => data.decision === "acknowledge")!;
    refused("human.decided", { ...seen, obligation: "weak_auditor" });
    assertEvent(envelope("human.decided", { ...seen, obligation: { code: "flag_unresolved", claim: { claim: ulid(40), version: 2 }, flag: "concern" } }));
  });

  test("a sample names what it was drawn from, so that the draw can be repeated", () => refused("release.sampled", { ...sample("release.sampled"), population: 12 }));

  test("only a pass can end a recorded retraction", () => {
    const [passed, failed] = (["pass", "fail"] as const).map((verdict) => SAMPLES["check.recorded"].find((data) => data.verdict === verdict)!);
    assertEvent(envelope("check.recorded", { ...passed, reinstated: true }));
    refused("check.recorded", { ...passed, reinstated: false });
    refused("check.recorded", { ...failed, reinstated: true });
  });

  test("a choice that was not made is absent, never false or empty", () => {
    assertEvent(envelope("session.started", { ...sample("session.started"), autoConfirmPlan: true }));
    refused("session.started", { ...sample("session.started"), autoConfirmPlan: false });
    refused("model.requested", { ...sample("model.requested"), inputs: [] });
    refused("model.requested", { ...sample("model.requested"), inputs: [hash("7"), hash("7")] });
  });

  test("a call that never ran says why", () => {
    for (const reason of ["interrupted", "awaiting_human", "document_submitted", "plan_changed", "claim_changed", "input_pending", "refused"]) assertEvent(envelope("tool.denied", { invocation: ulid(6), reason }));
    refused("tool.denied", { invocation: ulid(6), reason: "because" });
  });

  test("a stub shows that a release was tried, and for which document", () => {
    const stub = { v: 1, seq: 4, prev: hash("0"), type: "release.started", doc: "0".repeat(32), body: hash("1"), hash: hash("2"), redacted: true };
    assert.ok(check(RedactedEvent, stub).ok);
    assert.ok(!check(RedactedEvent, { ...stub, doc: null }).ok);
  });
});

test("the result of an extractor has one agreed shape", () => {
  const good = {
    text: "Abstract. We show 9%.", pages: [[0, 21]], sections: [{ start: 0, end: 21, label: "Abstract", kind: "abstract" }], references: null, citations: [[3, 5]],
    extractor: { name: "pdfium", version: "0.4.0", params: `sha256:${"0".repeat(64)}` },
  };
  assert.ok(check(ExtractionResult, good).ok);
  assert.ok(check(ExtractionResult, { ...good, references: [10, 21], hidden: { elements: 2, chars: 40 } }).ok);
  for (const bad of [{ ...good, pages: [[0]] }, { ...good, pages: [[0, 1.5]] }, { ...good, extra: 1 }, { ...good, references: undefined }]) assert.ok(!check(ExtractionResult, bad).ok);
});

// The inferred types are the contract parallel packages compile against, so losing one to `any` must break the build.
export const typed: NewEvent<"session.resumed"> = { type: "session.resumed", actor: { kind: "kernel", version: "1" }, data: { cause: "user" } };
// @ts-expect-error an unknown cause
export const wrongValue: NewEvent<"session.resumed"> = { type: "session.resumed", actor: { kind: "kernel", version: "1" }, data: { cause: "boredom" } };
// @ts-expect-error a failed check without a reason
export const noReason: EventData<"check.recorded"> = { check: "x", target: { file: "sha256:0" }, code: "D-ORIGIN", algorithm: "D-ORIGIN@1", inputs: [], flags: [], verdict: "fail" };

type Path = (string | number)[];

function* objectPaths(value: unknown, path: Path = []): Generator<Path> {
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) yield* objectPaths(item, [...path, i]);
  } else if (typeof value === "object" && value !== null) {
    yield path;
    for (const [key, item] of Object.entries(value)) yield* objectPaths(item, [...path, key]);
  }
}

function at(value: unknown, path: Path): unknown {
  return path.reduce<unknown>((v, key) => (v as Record<string | number, unknown>)[key], value);
}
