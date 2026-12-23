// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `decide` sees the state from before the wait; a promise returned by `decide` counts as a value; the checks
// of a section are computed before the commit (that one is planted in the last test).

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { BlobStore } from "@keraia/kernel/core";
import { readFrom, replay, retractClaim, reviseClaim, writeSection } from "@keraia/kernel/document";
import { projectPaths } from "@keraia/kernel/project";
import { openProject } from "../../../kernel/test/support/project.ts";
import type { NewEvent } from "@keraia/schema";
import { KERNEL, MODEL } from "../../../kernel/test/document/support/desk.ts";
import { HumanContext, type Core, type Transaction } from "../../src/ports/index.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import type { TestServer } from "../support/server.ts";
import { within } from "../support/wait.ts";
import { type ManyClaims, bytesOf, copyOf, projectWithClaims, withCore } from "./support.ts";

type Act = (server: TestServer & { core: Core }, project: ManyClaims) => Promise<string>;
const decide = (decision: "sign" | "reject"): Act => async ({ client }, { claims: [claim] }) => {
  const answer = await client.call("recordDecisions", { body: { decisions: [{ decision, claim: claim!.id, version: 1, ...(decision === "sign" && { basis: `sha256:${"0".repeat(64)}` }) }] } as never });
  return answer.status === 200 ? "ok" : answer.refused("decision_conflict").code;
};
const own = (act: (tx: Transaction, project: ManyClaims) => void): Act => async ({ core }, project) =>
  core.journal.record((tx) => act(tx, project)).then(() => "ok", (error: Error) => error.name);

const DECISIONS: Record<string, Act> = { "sign version 1": decide("sign"), "reject version 1": decide("reject") };
/** Everything that changes the first claim. Decisions wait at a step of the server; the others happen in one go. */
const ACTS: Record<string, Act> = {
  ...DECISIONS,
  "revise it": own((tx, { session, evidence, claims }) => { reviseClaim(tx.kernel, { session, actor: MODEL, claim: claims[0]!.handle, body: `Dense retrieval is better [[${evidence}]].` }); }),
  "retract it": own((tx, { session, claims }) => { retractClaim(tx.kernel, { session, actor: MODEL, claim: claims[0]!.handle }); }),
};
const project = projectWithClaims(2);

describe("WRITER-14 a check made before an await, or against older state", () => {
  for (const waiting of Object.keys(DECISIONS)) {
    for (const [name, act] of Object.entries(ACTS)) {
      test(`WRITER-14 "${waiting}" was validated, then somebody else does "${name}": the result is that of one after the other`, async () => {
        const history = (root: string) => ledgerOf(root).map(({ type, data }) => [type, "decision" in data ? data.decision : undefined]);
        // Of two decisions the one that arrived first counts (HTTP-16). Nobody else waits for a decision.
        const keepsOrder = name in DECISIONS;
        const inOrder = { ...project, root: copyOf(project.root) };
        const serial = await withCore({ root: inOrder.root });
        const expected: string[] = [];
        for (const one of keepsOrder ? [waiting, name] : [name, waiting]) expected.push(await ACTS[one]!(serial, inOrder));

        const overlapping = { ...project, root: copyOf(project.root) };
        const server = await withCore({ root: overlapping.root });
        const held = server.seams.steps.hold("command.validated");
        const first = ACTS[waiting]!(server, overlapping);
        await held.reached;
        const second = act(server, overlapping);
        const { clock, steps } = server.seams;
        if (keepsOrder) await within((async () => { while (steps.passed.filter((step) => step === "command.validated").length < 2) await clock.turn(); })(), () => "the second decision did not arrive");
        else await second;
        held.release();
        assert.deepEqual(await Promise.all(keepsOrder ? [first, second] : [second, first]), expected);
        assert.deepEqual(history(overlapping.root), history(inOrder.root));
        if (name !== "retract it") assert.equal(expected[1], "decision_conflict", "a decision about a version that is not there any more, or is decided");
      });
    }
  }

  test("WRITER-14 decide has to be synchronous: whatever has a `then` is refused, and nothing is recorded", async () => {
    const root = newProject();
    const { records } = await withCore({ root });
    const bytes = bytesOf(root);
    const term: NewEvent = { type: "glossary.updated", actor: KERNEL, data: { added: ["A"], removed: [] } };
    for (const later of [async () => {}, async () => { throw new Error("nobody waits for this"); }, () => ({ then() {} })]) {
      assert.throws(() => records.writer.commit((tx) => { tx.append(term); return later(); }), /has to be synchronous/);
    }
    assert.deepEqual(bytesOf(root), bytes);
    const recorded: unknown = records.writer.commit((tx) => tx.append(term));
    assert.equal((recorded as { then?: unknown }).then, undefined);
  });

  const human = HumanContext.of({ username: "reader" });
  const glossary = (added: string[], removed: string[]): NewEvent => ({ type: "glossary.updated", actor: human.actor, data: { added, removed } });
  /** What happens between the check of a section and its commit. */
  const meanwhile: Record<string, { readonly change: (server: TestServer & { core: Core }, project: ManyClaims) => unknown; readonly expected: readonly [recorded: boolean, problems: string[]] }> = {
    "the glossary loses its term": {
      change: ({ records }) => records.writer.commit((tx) => tx.append(glossary([], ["GPT-4"])), { human }),
      expected: [true, ["D-NUM number_missing"]],
    },
    "a premise is retracted": {
      change: ({ core }, { session, claims }) => core.journal.record((tx) => { retractClaim(tx.kernel, { session, actor: MODEL, claim: claims[0]!.handle }); }),
      expected: [false, ["D-KIND inactive_premise"]],
    },
    "the same section gets another line": {
      change: ({ core }, { session, evidence }) => core.journal.record((tx) => { writeSection(tx.kernel, { session, actor: MODEL, section: "more", title: "More", body: `GPT-4 finds more [[${evidence}]].`, mode: "append" }); }),
      expected: [true, []],
    },
  };
  const section = ({ session, evidence, claims: [premise] }: ManyClaims) => ({
    session, actor: MODEL, section: "more", title: "More", mode: "append" as const,
    body: `GPT-4 is better [[${evidence}]].\n{i ${premise!.handle}} So GPT-4 is worth it.`,
  });
  /** What `verify` finds when it computes every recorded check again from the events before it. */
  const wrongChecks = (root: string) => [...replay(ledgerOf(root), readFrom(new BlobStore(projectPaths(root).blobs)))].filter(({ result }) => result === "different");
  /** A project whose glossary has a term with a number in it. */
  async function withTerm() {
    const root = copyOf(project.root);
    const server = await withCore({ root });
    server.records.writer.commit((tx) => tx.append(glossary(["GPT-4"], [])), { human });
    return { server, project: { ...project, root } };
  }

  for (const [name, { change, expected }] of Object.entries(meanwhile)) {
    test(`WRITER-14 a section waits and ${name}: the recorded checks are those that verify computes in ledger order`, async () => {
      const { server, project } = await withTerm();
      const ready = Promise.withResolvers<void>();
      const written = ready.promise.then(() => server.core.journal.record((tx) => writeSection(tx.kernel, section(project))));
      await change(server, project);
      ready.resolve();
      const { events, value } = await written;
      const problems = value.lines.flatMap(({ problems }) => problems.map(({ code, reason }) => `${code} ${reason}`));
      assert.deepEqual([value.recorded, [...new Set(problems)]], expected);
      assert.equal(events.some(({ type }) => type === "check.recorded"), value.recorded);
      assert.deepEqual(wrongChecks(project.root), []);
    });
  }

  test("WRITER-14 checks that were computed before the glossary changed are what this comparison finds", async () => {
    const { server, project } = await withTerm();
    // The generator's process has a copy of the state, checks there, and hands over what it found.
    const early = openProject(copyOf(project.root), { config: { project: { name: "desk" } }, policy: { schema: "keraia/policy@1" } });
    const from = early.ledger.head.seq + 1;
    writeSection(early, section(project));
    const stale = early.ledger.events.slice(from).map(({ type, actor, data, session, doc }) => ({ type, actor, data, session, doc }) as NewEvent);
    early.close();
    await meanwhile["the glossary loses its term"]!.change(server, project);
    // The blobs of the copy are not needed: the texts of the claims are in the events.
    await server.core.journal.record((tx) => tx.append(...stale.filter(({ type }) => type !== "config.recorded" && type !== "policy.recorded")));
    assert.notDeepEqual(wrongChecks(project.root), []);
  });
});
