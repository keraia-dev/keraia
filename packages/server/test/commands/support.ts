// SPDX-License-Identifier: AGPL-3.0-only

// What the tests of CMD share: a server with small modules in place of the missing ones, one valid request for every
// command, and a project with a claim. The handlers follow the kernel, so what they record is a real history.

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { documentState, reviseClaim } from "@keraia/kernel/document";
import { openProject } from "../../../kernel/test/support/project.ts";
import type { Handle, LedgerEvent, Ulid } from "@keraia/schema";
import { Desk, MODEL } from "../../../kernel/test/document/support/desk.ts";
import { type CommandOperation, OPERATIONS, type OperationId } from "../../src/contract/index.ts";
import type { Parts } from "../../src/app.ts";
import { refuse } from "../../src/codes.ts";
import { decodeParams } from "../../src/http/decode.ts";
import { match } from "../../src/http/router.ts";
import { createJobs } from "../../src/jobs/index.ts";
import { OWNERS, type Owner } from "../../src/owners.ts";
import { type CommandHandler, type Core, type Module, type Routes, type State, cursorOf } from "../../src/ports/index.ts";
import { ledgerOf } from "../support/project.ts";
import { type TestServer, startTestServer } from "../support/server.ts";

export type CoreServer = TestServer & { core: Core };

/** A server that serves these operations and, apart from CMD, STREAM and the answers about itself, no others. */
export async function serve(routes: Routes | ((core: Core) => Routes), options: Omit<NonNullable<Parameters<typeof startTestServer>[0]>, "parts"> = {}): Promise<CoreServer> {
  let core: Core | undefined;
  const of = (owner: Owner): Routes => {
    const all = typeof routes === "function" ? routes(core!) : routes;
    return Object.fromEntries(Object.entries(all).filter(([id]) => OWNERS[id as OperationId] === owner)) as Routes;
  };
  const module = (owner: Owner) => (given: Core): Module => ({ routes: (core = given, of(owner)) });
  const modules: Parts["modules"] = {
    read: module("read"), http: module("http"), sessions: module("sessions"), sources: module("sources"), workspace: module("workspace"), settings: module("settings"), review: module("review"),
    audit: module("audit"), build: module("build"), release: module("release"), bundle: module("bundle"),
  };
  // The jobs exist before the core does, but nobody asks for routes until every module is there.
  const server = await startTestServer({ ...options, parts: { modules, createJobs: (deps) => ({ ...createJobs(deps), get routes() { return of("jobs"); } }) } });
  return { ...server, core: core! };
}

export interface Example<Op extends CommandOperation = CommandOperation> {
  readonly operation: Op;
  readonly method: string;
  readonly path: string;
  readonly params: Record<string, string>;
  readonly body: Record<string, unknown>;
  /** The recorded answer without what CMD adds. */
  readonly answer: Record<string, unknown>;
}

const recorded = ["session.http.jsonl", "more.http.jsonl"].flatMap((file) => readFileSync(join(import.meta.dirname, "../../../../docs/api/examples", file), "utf8").trim().split("\n").map((line) => JSON.parse(line)));

/** One request with a successful answer for each command, from the examples of the contract. */
export const EXAMPLES: readonly Example[] = [...OPERATIONS.values()].filter(({ body }) => body !== null).map(({ id }) => {
  for (const { request: { method, path, body }, response } of recorded) {
    const matched = match(method, path);
    if (!matched || "allow" in matched || matched.operation.id !== id || response.status >= 400) continue;
    const { changed: _, cursor: __, ...answer } = response.body;
    return { operation: id as CommandOperation, method, path, params: decodeParams(matched.operation, matched.segments, "") as Record<string, string>, body, answer };
  }
  return assert.fail(`the contract has no example for ${id}`);
});

/** The same handler for every command. */
export const everyCommand = (handler: (example: Example) => CommandHandler<any, any>): Routes =>
  Object.fromEntries(EXAMPLES.map((example) => [example.operation, { command: handler(example) }])) as Routes;

/** The position a client has that has seen everything. */
export const headOf = (root: string): string => cursorOf(ledgerOf(root).at(-1)!);

/** What of the ledger a command with this key wrote. */
export const eventsOf = (root: string, key: string): LedgerEvent[] => ledgerOf(root).filter(({ command }) => command?.key === key);

const TEXT = "The dense retriever outperforms a strong Lucene-BM25 system largely by 9%-19% absolute in terms of top-20 passage retrieval accuracy, whatever the length of the passages is.";

export interface ClaimProject { readonly root: string; readonly session: Ulid; readonly claim: Ulid; readonly handle: Handle; readonly evidence: Handle }

/** A project whose document has one paraphrase, at version 1. */
export function projectWithClaim(): ClaimProject {
  const desk = new Desk();
  const [evidence] = desk.paper({ text: TEXT, section: "results" });
  const { claim, handle } = desk.line(`Dense retrieval wins [[${evidence!}]].`);
  desk.project.close();
  return { root: desk.project.paths.root, session: desk.session, claim: claim!.claim, handle: handle!, evidence: evidence! };
}

/** The event that recorded the present version of a claim. */
export const currentOf = (state: State, claim: Ulid) =>
  state.of(documentState).claimEvents.get("review")?.filter((event) => event.type === "claim.asserted" || event.type === "claim.revised").findLast(({ data }) => data.claim === claim);

/** The decisions of a person as REVIEW will record them, without the rules of the basis: the version shown has to be the present one. */
const recordDecisions: CommandHandler<"recordDecisions"> = {
  decide(tx, { body: { decisions }, actor }) {
    const chosen = decisions.map((decision) => ({ decision, current: "claim" in decision ? currentOf(tx, decision.claim) : undefined }));
    const conflicts = chosen.flatMap(({ decision, current }, index) => ("version" in decision && current?.data.version === decision.version ? [] : [{ index, code: "version_conflict" as const }]));
    if (conflicts.length > 0) throw refuse("decision_conflict", { conflicts });
    tx.append(...chosen.map(({ decision: { decision }, current }) => ({
      type: "human.decided" as const, actor, session: current!.session!, data: { decision: decision as "sign" | "reject", claim: current!.data.claim, version: current!.data.version, on: current!.hash },
    })));
  },
  answer: (events) => ({
    results: (events as LedgerEvent<"human.decided">[]).map(({ id, data }) => ({ event: id, decision: data.decision, claim: "claim" in data ? data.claim : undefined, version: "version" in data ? data.version : undefined })) as never,
  }),
};

/** A message as RUN will record it: the text is stored before the decision. */
const sendInput = ({ blobs }: Core): CommandHandler<"sendInput", Awaited<ReturnType<Core["blobs"]["store"]>>> => ({
  prepare: ({ body }) => blobs.store(body.text, { class: "chat" }),
  decide: (tx, { params, body, actor }, text) => tx.append({ type: "input.received", actor, session: params.session, data: { text, mode: body.mode, origin: "user" } }),
  answer: ([event]) => ({ input: event!.id, blockedBy: null }),
});

export const claimRoutes = (core: Core): Routes => ({ recordDecisions: { command: recordDecisions }, sendInput: { command: sendInput(core) } });

/** The body of a request that decides one claim. */
export const decision = (kind: "sign" | "reject", { claim }: ClaimProject, version: number) =>
  ({ decisions: [{ decision: kind, claim, version, ...(kind === "sign" && { basis: `sha256:${"0".repeat(64)}` }) }] }) as never;

const revision = ({ session, handle, evidence }: ClaimProject, text: string) => ({ session, actor: MODEL, claim: handle, body: `${text} [[${evidence}]].` });

/** The generator corrects the claim: work of the server itself. */
export async function revise({ core: { journal } }: CoreServer, project: ClaimProject, text: string): Promise<void> {
  const { events } = await journal.record((tx) => { reviseClaim(tx.kernel, revision(project, text)); });
  assert.ok(events.some(({ type }) => type === "claim.revised"));
}

/** Goes on with a copy of the project, in which the claim gets another next version. Returns the last position of that history. */
export function otherHistory(project: ClaimProject, text: string): string {
  const folder = mkdtempSync(join(tmpdir(), "krf-"));
  after(() => rmSync(folder, { recursive: true, force: true }));
  cpSync(project.root, folder, { recursive: true });
  const copy = openProject(folder, { config: { project: { name: "desk" } }, policy: { schema: "keraia/policy@1" } });
  try {
    reviseClaim(copy, revision(project, text));
    return cursorOf(copy.ledger.head);
  } finally {
    copy.close();
  }
}
