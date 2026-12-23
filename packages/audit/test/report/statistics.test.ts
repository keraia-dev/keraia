// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { Actor, EventData, Ulid } from "@keraia/schema";
import { MOST_PROBES, catchRate, clopperPearson, residualError } from "../../../kernel/src/release/index.ts";
import { Desk, KERNEL, auditor } from "../../../kernel/test/document/support/desk.ts";

const vectors = JSON.parse(readFileSync(join(import.meta.dirname, "../../../../conformance/vectors/statistics.json"), "utf8")) as { bounds: [number, number, string | null, string, string][] };

describe("bounds", () => {
  test("are those of the published vectors", () => {
    assert.ok(vectors.bounds.length > 10);
    for (const [seen, total, bound, low, high] of vectors.bounds) {
      assert.deepEqual(clopperPearson(seen, total), { low, high }, `${seen} of ${total}`);
      assert.deepEqual(residualError(seen, total), { reviewed: total, errors: seen, bound }, `${seen} of ${total}`);
    }
  });

  test("of more probes than anybody plants are refused before the work grows without limit", () => {
    assert.throws(() => clopperPearson(1, MOST_PROBES + 1), RangeError);
    assert.throws(() => residualError(1, MOST_PROBES + 1), RangeError);
    assert.throws(() => clopperPearson(3, 2), RangeError);
  });
});

type Verdict = "pass" | "fail" | "inconclusive";
/** An audit of nothing but probes; `f`, `p` and `i` are their verdicts. */
function audit(desk: Desk, verdicts: string, { by = auditor(), outcome = "completed", binding = desk.view.auditor, kind = "number_swap", call }: { by?: Actor; outcome?: "completed" | "aborted" | "running"; binding?: EventData<"audit.started">["auditor"]; kind?: "number_swap" | "opposite"; call?: Ulid } = {}): void {
  const [id, probes] = [desk.id(), [...verdicts].map((c): Verdict => (c === "f" ? "fail" : c === "p" ? "pass" : "inconclusive"))];
  desk.record({ type: "audit.started", actor: KERNEL, session: desk.session, data: { audit: id, document: "review", trigger: "manual", seed: `sha256:${"0".repeat(64)}`, auditor: binding, claims: [], probes: probes.length } });
  for (const verdict of probes) desk.record({ type: "probe.recorded", actor: by, session: desk.session, data: { probe: desk.id(), audit: id, kind, of: { claim: desk.id(), version: 1 }, statement: "It never helps.", fragments: [desk.id()], verdict, ...(call && { call }) } });
  if (outcome !== "running") desk.record({ type: "audit.completed", actor: KERNEL, session: desk.session, data: { audit: id, outcome, verdicts: { pass: 0, fail: 0, inconclusive: 0 }, probes: { total: probes.length, caught: probes.filter((verdict) => verdict === "fail").length, low: "0", high: "1" }, gap: { checkerPassed: 0, auditorFailed: 0 } } });
}
const rate = (desk: Desk) => catchRate(desk.ledger.events, desk.view);

describe("the catch rate of a document", () => {
  test("adds up the probes of every completed audit by the auditor in office, and of no other", () => {
    const desk = new Desk({ auditor: true });
    assert.deepEqual(rate(desk), { caught: 0, total: 0 });
    audit(desk, "ffpi");
    audit(desk, "ff");
    audit(desk, "pppp", { outcome: "aborted" });
    audit(desk, "pppp", { outcome: "running" });
    audit(desk, "ffff", { kind: "opposite" });
    audit(desk, "pppp", { binding: { method: "llm", provider: "faux", model: "judge-9", family: "faux/z", endpoint: "local" } });
    assert.deepEqual(rate(desk), { caught: 4, total: 6, by: auditor() });
    assert.deepEqual(clopperPearson(4, 6), { low: "0.2227", high: "0.9568" });
  });

  test("counts only the last model if several answered in the name of the auditor", () => {
    const desk = new Desk({ auditor: true });
    audit(desk, "pppp", { by: auditor("judge-1") });
    audit(desk, "ffi", { by: auditor("judge-1-new") });
    audit(desk, "iii", { by: auditor("judge-1") });
    assert.deepEqual(rate(desk), { caught: 2, total: 3, by: auditor("judge-1-new") });
  });

  test("says whether only the configuration vouches for the family", () => {
    const desk = new Desk({ auditor: true });
    const call = desk.id();
    const blob = desk.blobs.put("{}", { class: "model_traffic", sources: [] });
    desk.record(
      { type: "model.requested", actor: KERNEL, session: desk.session, data: { call, attempt: 1, role: "auditor", provider: "faux", model: "judge-1", family: "faux/b", params: blob } },
      { type: "model.responded", actor: KERNEL, session: desk.session, data: { call, attempt: 1, outcome: "ok", stop: "end", model: "judge-1", family: "faux/b", familyDeclared: true, raw: blob } },
    );
    audit(desk, "ff", { call });
    assert.deepEqual(rate(desk), { caught: 2, total: 2, by: auditor(), declared: true });
  });
});
