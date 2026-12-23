// SPDX-License-Identifier: AGPL-3.0-only

// What the tests of REVIEW share: a document that the kernel wrote, the real server with READ and REVIEW, and a person who
// reads a claim and answers with exactly what was read. The other modules only leave events behind, and here a test does.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { missingItems } from "@keraia/host";
import { BlobStore, KERNEL_ACTOR } from "@keraia/kernel/core";
import { documentState, writeSection } from "@keraia/kernel/document";
import { projectPaths } from "@keraia/kernel/project";
import type { CheckReason, EventData, EventType, Handle, LedgerEvent, NewEvent, Slug, SourceId, Ulid } from "@keraia/schema";
import { ANCHOR, DENSE, Desk, MODEL, TEXT, type Reading as Served, agrees, serve } from "../read/support.ts";
import type { AllowedAction, Body, Claim, ErrorDetails, Ok } from "../../src/contract/index.ts";
import { createReview } from "../../src/review/index.ts";
import { lapsed, viewOf } from "../../src/review/rechecks.ts";
import type { Answer } from "../support/client.ts";
import { testSeams } from "../support/seams.ts";
import { ledgerOf } from "../support/project.ts";
import { copyOf } from "../writer/support.ts";

export { ANCHOR, DENSE, Desk, TEXT, copyOf, ledgerOf };

/** For tests that start many servers. The machine may be busy. */
export const LONG = { timeout: 120_000 };

export type Decision = Body<"recordDecisions">["decisions"][number];
type Kind = AllowedAction["decision"];

export interface Room extends Omit<Served, "decide"> {
  /** A claim as a person sees it now. */
  read(claim: Ulid): Promise<Claim>;
  decide(...decisions: Decision[]): Promise<Answer<"recordDecisions">>;
  /** The kinds of the open items about a claim, in the order of the queue. */
  queueOf(claim: Ulid): Promise<string[]>;
  queue(): Promise<Ok<"listQueue">["items"]>;
  submit(session: Ulid): Promise<void>;
  /** What the queue has to add after the last event is there. */
  settled(): Promise<void>;
  events<T extends EventType>(type: T): LedgerEvent<T>[];
  /** SIGKILL and an ordinary start: another server on what the disk has now. */
  crash(): Promise<Room>;
}

let starts = 0;
export async function open(desk: Desk | string, options: Omit<NonNullable<Parameters<typeof serve>[1]>, "parts"> = {}): Promise<Room> {
  // Each process has random numbers of its own. With those of the one before, a start would repeat keys that are in the ledger.
  const server = await serve(desk, { seams: testSeams(`review ${starts++}`), ...options, parts: { modules: { review: createReview } } });
  const { client, root } = server;
  const queue = async () => (await client.call("listQueue", { params: {} })).ok().items;
  const room: Room = {
    ...server, queue,
    read: async (claim) => (await client.call("getClaim", { params: { claim } })).ok(),
    decide: (...decisions) => client.call("recordDecisions", { body: { decisions } }),
    queueOf: async (claim) => (await queue()).filter((item) => item.claim?.claim === claim).map(({ kind }) => kind),
    async submit(session) {
      const { core } = server;
      const ir = await core.blobs.store("{}", { class: "public" });
      await server.record({ type: "document.submitted", actor: KERNEL_ACTOR, session, data: { document: "review", branch: session, ir } });
      await room.settled();
    },
    async settled() {
      // The work of the module follows an event in turns of the loop. It is over when nothing is left to do and nothing was
      // written for a while: the first does not depend on how fast the disk is, the second is for what should not come.
      const { journal, clock } = server.core;
      const isIdle = () => journal.read((state) => [...state.of(documentState).documents.keys()].every((document) => {
        const view = viewOf(state, document);
        return (!view || lapsed(view).length === 0) && missingItems(state, document, { clock, random: randomBytes }).length === 0;
      }));
      const end = performance.now() + 5_000;
      for (let [quiet, seq] = [0, -1]; quiet < 25; quiet += 1) {
        await new Promise((resolve) => { setTimeout(resolve, 2); });
        const { seq: now } = server.records.history.head;
        if (now !== seq || (!isIdle() && performance.now() < end)) [quiet, seq] = [0, now];
      }
    },
    events: <T extends EventType>(type: T) => ledgerOf(root).filter((event) => event.type === type) as LedgerEvent<T>[],
    crash: () => open(copyOf(root), options),
  };
  return room;
}

/** The details of a refusal, of which each code has its own. */
export function refusal(answer: { refused(code: string): { details?: object | undefined } }, code: string): ErrorDetails {
  const { details } = answer.refused(code);
  assert.ok(details, `${code} comes without details`);
  return details;
}

/** What a client sends for an action that the server has offered. */
export function answerTo(claim: Claim, decision: Kind, more: Partial<Record<"reason" | "comment" | "replaces" | "item", string>> = {}, choose: (action: AllowedAction) => boolean = () => true): Decision {
  const action = claim.allowedActions.find((action) => action.decision === decision && choose(action));
  assert.ok(action, `${decision} is not offered for ${claim.handle}, which is ${claim.label}: ${JSON.stringify(claim.allowedActions)}`);
  return asked(claim, decision, { ...(action.against !== undefined && { against: action.against }), ...(action.origins && { origins: action.origins }), ...(action.check !== undefined && { check: action.check, source: action.source }), ...(action.reasonRequired && { reason: "It says so in the table." }), ...more });
}
/** The same without asking whether it is offered. */
export const asked = ({ claim, version, basis }: Pick<Claim, "claim" | "version" | "basis">, decision: Kind, more: object = {}): Decision =>
  ({ decision, claim, version, ...(["sign", "accept_unverified", "override"].includes(decision) && { basis }), ...more }) as Decision;

export const labelOf = ({ label, by, reason }: Pick<Claim, "label" | "by" | "reason">): string => [label, by, reason].filter((part) => part !== undefined).join(" ");

/** Everything that is shown at one position agrees with the labels as the second computation has them. */
export async function agree(room: Room): Promise<void> {
  const list = (await room.client.call("listClaims", { params: { document: "review" } })).ok();
  const labels = room.oracle(list.cursor);
  const shown = list.items.filter(({ state }) => state !== "retracted");
  // A person needs no reason to reject, so only the label is compared there.
  const [refused, others] = [shown.filter(({ label, by }) => label === "rejected" && by === "H"), shown.filter(({ label, by }) => label !== "rejected" || by !== "H")];
  agrees(others, labels, false);
  for (const { claim, version } of refused) assert.deepEqual([labels.get(claim)?.version, labels.get(claim)?.label, labels.get(claim)?.by], [version, "rejected", "H"]);
  assert.deepEqual(new Set(shown.map(({ claim }) => claim)), new Set([...labels].filter(([, { label }]) => label !== undefined).map(([id]) => id)));
}

export const checkOf = (source: SourceId, code: "D-RETRACT" | "D-ID", verdict: "pass" | CheckReason, check: Ulid, session: Ulid): NewEvent => {
  const common = { check, target: { source }, code, algorithm: `${code}@1`, inputs: [], flags: [] };
  const failing: readonly string[] = ["retracted", "withdrawn", "not_found", "title_mismatch"];
  return { type: "check.recorded", actor: KERNEL_ACTOR, session, data: (verdict === "pass" ? { ...common, verdict } : { ...common, verdict: failing.includes(verdict) ? "fail" : "inconclusive", reason: verdict }) as EventData<"check.recorded"> };
};

/** An audit from its beginning to its end with these verdicts about present versions. */
export async function audit(room: Room, session: Ulid, verdicts: readonly { claim: Ulid; version: number; verdict: "pass" | "fail" | "inconclusive"; reason?: CheckReason }[]): Promise<Ulid[]> {
  const { data: started } = room.events("session.started").findLast((event) => event.session === session)!;
  const { auditor } = started.roles;
  if (auditor.method !== "llm") throw new Error("nobody audits in this session");
  const [id, ...checks] = [newId(), ...verdicts.map(newId)] as [Ulid, ...Ulid[]];
  const none = { pass: 0, fail: 0, inconclusive: 0 };
  await room.record(
    { type: "audit.started", actor: KERNEL_ACTOR, session, data: { audit: id, document: "review", trigger: "submit", seed: `sha256:${"0".repeat(64)}`, auditor, claims: [], probes: 10 } },
    ...verdicts.map(({ claim, version, verdict, reason = verdict === "fail" ? "not_supported" : "cannot_determine" }, i): NewEvent => {
      const common = { check: checks[i]!, target: { claim, version }, code: "M-SUPPORT-AUDIT" as const, algorithm: "support@1", inputs: [], flags: [] };
      return { type: "check.recorded", actor: { kind: "model", role: "auditor", provider: auditor.provider, model: auditor.model, family: auditor.family }, session, data: verdict === "pass" ? { ...common, verdict } : { ...common, verdict, reason } };
    }),
    { type: "audit.completed", actor: KERNEL_ACTOR, session, data: { audit: id, outcome: "completed", verdicts: none, probes: { total: 10, caught: 10, low: "0.6915", high: "1" }, gap: { checkerPassed: 0, auditorFailed: 0 } } },
  );
  await room.settled();
  return checks;
}

/** Another document of the project with one claim, which cites a passage that the first one has read. */
export function secondDocument(desk: Desk, evidence: Handle, line: string): Ulid {
  const begun = desk.ledger.events.find((event): event is LedgerEvent<"session.started"> => event.type === "session.started")!;
  const [session, plan] = [desk.id(), desk.id()];
  const planned = desk.ledger.events.find((event): event is LedgerEvent<"plan.recorded"> => event.type === "plan.recorded")!;
  const document = "second" as Slug;
  desk.record(
    { type: "session.started", actor: KERNEL_ACTOR, session, data: { ...begun.data, document } },
    { type: "plan.recorded", actor: MODEL, session, data: { ...planned.data, plan, document } },
    { type: "plan.confirmed", actor: { kind: "human", username: "reader" }, session, data: { plan, auto: false } },
    { type: "document.created", actor: KERNEL_ACTOR, session, data: { document, title: "Another one", language: "en", plan } },
    { type: "handle.issued", actor: KERNEL_ACTOR, session, data: { handle: evidence, document, target: desk.view.state.handles.get(evidence)!.target } },
  );
  const { recorded, lines } = writeSection(desk, { session, actor: MODEL, section: "results" as Slug, title: "Results", body: line, mode: "append" });
  assert.ok(recorded, JSON.stringify(lines));
  return lines.at(-1)!.claim!.claim;
}

let made = 0;
/** An ID that nobody else in this process makes. */
export const newId = (): Ulid => `01KDZZZZZZ${String(made += 1).padStart(16, "0")}` as Ulid;

export const chat = (room: Room, blob: { sha256: string }): string => new BlobStore(projectPaths(room.root).blobs).getText(blob as never);
