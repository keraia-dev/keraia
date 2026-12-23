// SPDX-License-Identifier: AGPL-3.0-only

// What the tests of RELEASE share: a document that is handed in, the real server with the modules a release passes
// through (AUDIT, BUILD, READ, REVIEW), registries of a small world, and a person who does what the obligations ask for.
// Two days lie between the work on the document and the release, so what the registries said then is too old.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { GATE_HOLDS_MS } from "@keraia/host";
import { BlobStore, hashJson } from "@keraia/kernel/core";
import { readFrom } from "@keraia/kernel/document";
import { parsePolicy, projectPaths } from "@keraia/kernel/project";
import type { EventType, LedgerEvent, NewEvent, Policy, Slug, Ulid } from "@keraia/schema";
import { checkRelease } from "../../../audit/src/verify/signature.ts";
import { FakeRegistries } from "../../../kernel/test/support/registry.ts";
import type { Parts } from "../../src/app.ts";
import type { Body, Job, Ok, Release } from "../../src/contract/index.ts";
import { createServerNet } from "../../src/outside/net.ts";
import { type Bundles, type Core, type CreateModule, HumanContext } from "../../src/ports/index.ts";
import { createProjections } from "../../src/read/projections.ts";
import { createRelease } from "../../src/release/index.ts";
import { createReview } from "../../src/review/index.ts";
import { type AuditServer, type Review, type ReviewOptions, type ServeOptions, newReview, serve } from "../audit/support.ts";
import { answerTo } from "../review/support.ts";
import { type FakeNet, type Site, fakeNet, registries } from "../sources/support.ts";
import { ManualClock, testSeams } from "../support/seams.ts";
import { within } from "../support/wait.ts";

export { copyOf, copyWhen } from "../audit/support.ts";
export { ledgerOf } from "../support/project.ts";
export { GATE_HOLDS_MS };

/** Whole releases with audits and builds. The machine may be busy. */
export const LONG = { timeout: 240_000 };
export const DOCUMENT = "review" as Slug;
export const DAY = 24 * 3_600_000;
export const LATER = Date.UTC(2026, 11, 5, 10, 0, 0);

// ---- the project

/** policy.toml with these values, and otherwise those of the kernel, all of them written down. */
export function policyText(changes: ReviewOptions["policy"] = {}): string {
  const policy = parsePolicy({ schema: "keraia/policy@1", ...changes });
  const value = (given: unknown): string => (Array.isArray(given) ? `[${given.map(value).join(", ")}]` : typeof given === "object" ? `{ ${Object.entries(given as object).map(([key, inner]) => `${key} = ${value(inner)}`).join(", ")} }` : JSON.stringify(given));
  const { schema, ...tables } = policy;
  return [`schema = ${value(schema)}\n`, ...Object.entries(tables).map(([key, given]) => `[${key}]\n${Object.entries(given).map(([name, inner]) => `${name} = ${value(inner)}`).join("\n")}\n`)].join("\n");
}
export const writePolicy = (root: string, text: string): void => { writeFileSync(projectPaths(root).policy, text); };
export const hashOfPolicy = (changes: ReviewOptions["policy"] = {}): string => hashJson(parsePolicy({ schema: "keraia/policy@1", ...changes }) satisfies Policy);

/** A document that is handed in: paraphrases of one paper for every four, and the title of their section. */
export function newDocument({ policy, ...options }: ReviewOptions = {}): Review {
  const review = newReview({ submitted: true, ...options, ...(policy && { policy }) });
  writePolicy(review.root, policyText(policy));
  return review;
}

// ---- the registries

/** The papers of `newReview` as every registry knows them. */
export const papers = (count = 1): FakeRegistries =>
  new FakeRegistries(...Array.from({ length: count }, (_, paper) => ({ title: `Paper number ${paper}`, authors: ["Jane Doe"], year: 2020, doi: `10.1000/p${paper}` })));

// ---- the server

export type Decision = Body<"recordDecisions">["decisions"][number];
export interface Room extends AuditServer {
  readonly world: FakeRegistries;
  readonly net: FakeNet;
  startGate(): Promise<Ok<"startRelease">>;
  /** Until the job is over, and time passes meanwhile. Resolves with its last state. */
  ended(job: Ulid): Promise<Job["state"]>;
  /** Starts the gate and waits for what it says. */
  gate(): Promise<Release>;
  show(release: Ulid): Promise<Release>;
  sign(shown: Pick<Release, "release" | "documentHash" | "basis">, options?: { key?: string }): ReturnType<AuditServer["client"]["call"]>;
  decide(claim: Ulid, decision: "sign" | "reject" | "accept_unverified" | "retract" | "request_revision" | "override"): Promise<void>;
  /** Does what every obligation asks a person for. Returns how many decisions that took. */
  settle(shown: Release): Promise<number>;
  /** Gate and decisions until it is ready. */
  ready(rounds?: number): Promise<Release>;
  /** Types and order of what was recorded after this event. */
  after(seq: number): EventType[];
  readonly last: LedgerEvent;
  /** What a person does through a module that is not here. */
  act(...events: NewEvent[]): void;
  /** What the verifier says of the signature, step `release`. Empty means that all of it is right. */
  verified(release: Ulid): Promise<string[]>;
}

export interface RoomOptions extends Omit<ServeOptions, "modules" | "outside" | "seams"> {
  modules?: Partial<Parts["modules"]>;
  world?: FakeRegistries;
  /** Answers in place of the registries. `undefined` leaves it to them. */
  site?: Site;
  bundles?: (core: Core) => Bundles;
  /** What the wall clock says at the start. */
  at?: number;
  extra?: ServeOptions["outside"];
}

/** Starts on a copy must not make the IDs of the server whose folder was copied. */
let starts = 0;
/** Two acts must not have one key. */
let acts = 0;
const human = HumanContext.of({ username: "reader" });

export async function open(review: Pick<Review, "root">, { modules = {}, world = papers(4), site = () => undefined, bundles, at = LATER, extra = () => ({}), ...options }: RoomOptions = {}): Promise<Room> {
  const all = registries(world);
  const net = fakeNet(async (url) => (await site(url)) ?? all(url));
  const bundle: CreateModule = (core) => (bundles ? { bundles: bundles(core) } : {});
  const server = await serve(review, {
    ...options, seams: { ...testSeams(`release ${starts++}`), clock: new ManualClock(at) },
    modules: { read: createProjections, review: createReview, release: createRelease, bundle, ...modules },
    outside: (around) => ({ net: createServerNet(around, { resolve: async () => ["93.184.215.14"], transport: net.transport }), ...extra(around) }),
  });
  const { client, core, records } = server;
  const everything = () => records.history.after(-1, Number.POSITIVE_INFINITY);
  const isOver = (state: Job["state"] | undefined) => state !== "queued" && state !== "running";
  const room: Room = {
    ...server, world, net,
    get last() { return everything().at(-1)!; },
    act: (...events) => { records.writer.commit((tx) => { tx.append(...events); }, { human, command: { key: `act-${String(acts++).padStart(20, "0")}`, fingerprint: `hmac-sha256:${"0".repeat(64)}` } }); },
    async verified(release) {
      const problems: string[] = [];
      const events = everything();
      const { branch } = events.findLast((event): event is LedgerEvent<"document.built"> => event.type === "document.built" && event.data.profile === "release")!.data;
      const blobs = new BlobStore(projectPaths(review.root).blobs);
      const findings = { add: (_: string, code: string, { detail }: { detail?: string }) => { problems.push(`${code}: ${detail}`); } };
      await checkRelease(events, { profile: "release", release: { id: release }, document: { branch } } as never, { text: readFrom(blobs) } as never, findings as never, { step: async () => {} } as never);
      return problems;
    },
    after: (seq) => everything().filter((event) => event.seq > seq).map(({ type }) => type),
    startGate: async () => (await client.call("startRelease", { body: { document: DOCUMENT } })).ok(),
    async ended(job) {
      const over = (async () => {
        while (!isOver(core.jobs.view(job)?.state)) await new Promise((resolve) => { setTimeout(resolve, 2); });
      })();
      await server.pass(within(over, () => `the job goes on; ledger: ${everything().slice(-20).map(({ type }) => type).join(" ")}; log: ${JSON.stringify(server.seams.log.entries)}; view: ${JSON.stringify(core.jobs.view(job))}`));
      return core.jobs.view(job)!.state;
    },
    async gate() {
      const { release, job } = await room.startGate();
      const state = await room.ended(job.job);
      assert.equal(state, "succeeded", `the gate: ${JSON.stringify([core.jobs.view(job.job), server.seams.log.entries])}`);
      return room.show(release);
    },
    show: async (release) => (await client.call("getRelease", { params: { release } })).ok(),
    sign: ({ release, documentHash, basis }, more = {}) => client.call("signRelease", { params: { release }, body: { documentHash, basis: basis ?? hashJson("none was shown") }, ...more }),
    async decide(claim, decision) {
      const shown = (await client.call("getClaim", { params: { claim } })).ok();
      // A signature may have lapsed since. Whoever decides again names it, like any other decision that is there.
      (await client.call("recordDecisions", { body: { decisions: [answerTo(shown, decision, { ...(shown.decision && { replaces: shown.decision.event }) })] } })).ok();
    },
    async settle({ release, obligations }) {
      const claims = new Set(obligations.flatMap(({ resolve, claim }) => (resolve === "decide" && claim ? [claim.claim] : [])));
      for (const claim of claims) {
        const { allowedActions } = (await client.call("getClaim", { params: { claim } })).ok();
        await room.decide(claim, allowedActions.some(({ decision, against }) => decision === "sign" && against === undefined) ? "sign" : "accept_unverified");
      }
      const accepted = obligations.flatMap(({ basis }) => (basis === undefined ? [] : [{ decision: "acknowledge" as const, release, basis, reason: "I have read all of it." }]));
      for (const decision of accepted) (await client.call("recordDecisions", { body: { decisions: [decision] } })).ok();
      return claims.size + accepted.length;
    },
    async ready(rounds = 3) {
      let shown = await room.gate();
      for (let round = 1; shown.state !== "ready"; round++) {
        assert.ok(round < rounds, `not ready after ${round} runs: ${JSON.stringify([shown.state, shown.staleReason, shown.obligations])}`);
        assert.ok(await room.settle(shown) > 0, `nothing that a person could do: ${JSON.stringify([shown.state, shown.staleReason, shown.obligations])}`);
        shown = await room.gate();
      }
      return shown;
    },
  };
  return room;
}
