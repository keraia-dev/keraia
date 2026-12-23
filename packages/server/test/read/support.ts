// SPDX-License-Identifier: AGPL-3.0-only

import { setDefaultTimeout } from "bun:test";
import assert from "node:assert/strict";
import { type WriteReport, reviseClaim, writeSection } from "@keraia/kernel/document";
import type { Actor, Handle, LedgerEvent, NewEvent, Ulid } from "@keraia/schema";
import { Desk, MODEL } from "../../../kernel/test/document/support/desk.ts";
import type { Parts } from "../../src/app.ts";
import type { ClaimSummary, QueryOperation } from "../../src/contract/index.ts";
import { type Core, type CreateModule, HumanContext, type Projected } from "../../src/ports/index.ts";
import { createProjections } from "../../src/read/projections.ts";
import { ledgerOf } from "../support/project.ts";
import { type TestServer, startTestServer } from "../support/server.ts";
import { type OracleLabel, oracle } from "./oracle.ts";

// The machine is shared: a server that starts late is not a broken one.
setDefaultTimeout(60_000);

export { Desk, MODEL };
export const TEXT = "The dense retriever outperforms a strong Lucene-BM25 system largely by 9%-19% absolute in terms of top-20 passage retrieval accuracy.";
export const DENSE = "doi:10.1000/dense";
/** The whole sentence: nothing less can be quoted. */
export const ANCHOR = TEXT;

export interface Reading extends TestServer {
  readonly core: Core;
  /** What the server records by itself. */
  record(...events: NewEvent[]): Promise<readonly LedgerEvent[]>;
  /** What a person has decided. REVIEW has the route for it; here only the event matters. */
  decide(...events: NewEvent[]): readonly LedgerEvent[];
  revise(session: Ulid, claim: Handle, body: string, actor?: Actor): Promise<WriteReport>;
  write(session: Ulid, section: string, body: string): Promise<WriteReport>;
  /** Labels as the second computation has them, at the position of an answer. */
  oracle(cursor: string, document?: string): Map<Ulid, OracleLabel>;
}

/** Closes the project of `desk` and serves it. `routes` lets a test put itself between the queries and an answer. */
export async function serve(desk: Desk | string, { routes = (own) => own, ...options }: Omit<Parameters<typeof startTestServer>[0] & object, "root" | "parts"> & { parts?: Omit<Partial<Parts>, "modules"> & { modules?: Partial<Parts["modules"]> }; routes?: (own: Record<string, Projected<QueryOperation>>) => object } = {}): Promise<Reading> {
  const root = typeof desk === "string" ? desk : desk.project.paths.root;
  if (typeof desk !== "string") desk.project.close();
  let core: Core | undefined;
  const server = await startTestServer({ ...options, root, parts: { ...options.parts, modules: { ...OTHERS, ...options.parts?.modules, read: (given) => { const own = createProjections(core = given); return { ...own, routes: routes(own.routes as never) as never }; } } } });
  const { journal } = core!;
  return {
    ...server, core: core!,
    record: async (...events) => (await journal.record((tx) => tx.append(...events))).events,
    decide: (...events) => server.records.writer.commit((tx) => tx.append(...events), { human: HumanContext.of({ username: "reader" }) }).events,
    revise: async (session, claim, body, actor = MODEL) => (await journal.record((tx) => reviseClaim(tx.kernel, { session, actor, claim, body }))).value,
    write: async (session, section, body) => (await journal.record((tx) => writeSection(tx.kernel, { session, actor: MODEL, section, title: "Added", mode: "append", body }))).value,
    oracle: (cursor, document = "review") => oracle(ledgerOf(root).slice(0, Number(cursor.split(".")[0]) + 1), document),
  };
}

/** The modules beside this one are not needed here, and some of them would start work of their own. */
const nothing: CreateModule = () => ({});
const OTHERS = { http: nothing, sessions: nothing, sources: nothing, workspace: nothing, review: nothing, audit: nothing, build: nothing, release: nothing, bundle: nothing, settings: nothing };

type Row = Pick<ClaimSummary, "claim" | "handle" | "version" | "label" | "by" | "reason">;

/** Every row says what the oracle says at the same position, and with `whole` no claim is missing. */
export function agrees(rows: readonly Row[], labels: ReadonlyMap<Ulid, OracleLabel>, whole = true): void {
  for (const { claim, handle, version, label, by, reason } of rows) {
    const own = labels.get(claim);
    assert.deepEqual([version, label, by], [own?.version, own?.label, own?.by], `claim ${handle}`);
    if (label === "rejected") assert.ok(own!.reasons.includes(reason!), `claim ${handle}: ${reason} is not among ${own!.reasons.join(", ")}`);
  }
  if (whole) assert.deepEqual(new Set(rows.map(({ claim }) => claim)), new Set([...labels].filter(([, { label }]) => label !== undefined).map(([id]) => id)));
}

/** A document with a claim of every kind and of nearly every label. */
export function mixedDocument(options: ConstructorParameters<typeof Desk>[0] = {}) {
  const desk = new Desk({ auditor: true, ...options });
  const [evidence] = desk.paper({ text: TEXT, section: "results" });
  const search = desk.search("retrieval for chemistry");
  const { lines } = desk.write([
    `{q} [[${evidence} "${ANCHOR}"]]`, `It is better [[${evidence}]].`, `{n ${search}} retrieval for chemistry exams`, "We looked at 12 systems.", `It wins elsewhere, too [[${evidence}]].`,
  ].join("\n"));
  const [quote, paraphrase, absence, digits, open] = lines.slice(-5).map(({ handle }) => handle!) as [Handle, Handle, Handle, Handle, Handle];
  desk.verdict(paraphrase, "M-SUPPORT-AUDIT", "pass");
  const inference = desk.line(`{i ${paraphrase}} So it is worth a try.`, { section: "limits", title: "Limits" }).handle!;
  const idOf = (handle: Handle): Ulid => desk.view.claim(handle)!.id;
  return { desk, evidence: evidence!, quote, paraphrase, absence, digits, open, inference, session: desk.session, idOf, fragment: desk.view.claim(quote)!.current.content.evidence[0]!.fragment };
}
