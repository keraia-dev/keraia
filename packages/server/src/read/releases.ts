// SPDX-License-Identifier: AGPL-3.0-only

// A release as the person sees it before the signature, and as it was signed ever after. What stands in it comes from
// packages/host/src/release, where the gate and the signature take it from; here it only gets words and names.

import { type Present, type ReleaseRecord, type Standing, GATE_HOLDS_MS, auditSummary, basisOf, noticesOf, presentOf, releasesState, sampleOf, sensitivity, standingOfRelease, statementOf, relationOf } from "@keraia/host";
import { BlobStore, foldEvents } from "@keraia/kernel/core";
import { type ReadText, documentModel, documentState, readFrom } from "@keraia/kernel/document";
import { projectPaths } from "@keraia/kernel/project";
import { isAcceptable, unsandboxedSessions } from "@keraia/kernel/release";
import type { ClaimRef, LedgerEvent, ReleaseStatement as Recorded, Policy, Obligation as RecordedObligation, Sha256, Ulid } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { AuditSummary, ClaimSummary, Obligation, Release, ReleaseReport, ReleaseStatement, ReleaseSummary, SettledBy } from "../contract/index.ts";
import { type Core, type State, bundleView, obligationBasis } from "../ports/index.ts";
import { displayText, namesShown } from "../text.ts";
import { type Ask, documentIn } from "./ask.ts";
import { claimSummary, vectorOf } from "./claims.ts";
import { type DocumentLook, Look } from "./look.ts";
import { decisionView } from "./people.ts";
import type { Asking, answers } from "./routes.ts";
import { webAddress } from "./web.ts";
import { recordOf } from "./works.ts";

const presentIn = ({ core }: Asking): Present => presentOf(core.site.root, core.clock);
const isRunning = ({ core }: Asking) => (job: Ulid): boolean => ["queued", "running"].includes(core.jobs.view(job)?.state ?? "");

const standingIn = (ask: Asking, record: ReleaseRecord): Standing => standingOfRelease(ask.state, record, presentIn(ask), isRunning(ask));

function summaryOf(ask: Asking, { id, gate, signed }: ReleaseRecord, documentHash: Sha256, { state }: Standing): ReleaseSummary {
  const gatedAt = gate?.gated.ts;
  return {
    release: id, state, documentHash: gate?.gated.data.ir ?? documentHash, ...(gatedAt !== undefined && { gatedAt }),
    ...(gatedAt !== undefined && state === "ready" && { validUntil: new Date(Date.parse(gatedAt) + GATE_HOLDS_MS).toISOString() }),
    ...(signed && { signedAt: signed.ts, ...ask.received(signed.seq) }),
  };
}

/** The last release of a document, or `undefined` if no gate was ever started. */
export function releaseSummary(ask: Asking, doc: DocumentLook): ReleaseSummary | undefined {
  const { releases, last } = ask.state.of(releasesState);
  const record = releases.get(last.get(doc.slug) ?? "");
  return record && summaryOf(ask, record, doc.hash, standingIn(ask, record));
}

// ---- the whole answer

/** How a person gets rid of an obligation. Whether one can be accepted, the kernel says, for the verifier as well. */
function resolveOf(obligation: RecordedObligation, policy: Policy): Obligation["resolve"] {
  if (isAcceptable(obligation, policy)) return "acknowledge";
  switch (obligation.code) {
    case "pending_check": case "audit_missing": case "retraction_unchecked": case "build_not_deterministic": return "rerun";
    // A draw that is missing comes with the next run. One that is there waits for a person.
    case "sample_unreviewed": return obligation.claim ? "decide" : "rerun";
    case "sandbox_missing": case "same_family_auditor": return "configure";
    // Without a plan there is nothing that a person could confirm.
    case "unsigned_plan": return obligation.plan === undefined ? "write" : "decide";
    case "document_empty": return "write";
    default: return "decide";
  }
}

function obligationsOf({ state }: Ask, { id, gate }: ReleaseRecord, doc: DocumentLook): Obligation[] {
  return (gate?.gated.data.obligations ?? []).flatMap((obligation): Obligation[] => {
    const resolve = resolveOf(obligation, doc.view.policy);
    const view = { ...obligation, resolve, ...(resolve === "acknowledge" && { basis: obligationBasis(obligation) }) } as Obligation;
    // One about a text names its source. One about sessions has only their number, and a person wants to know which.
    if (obligation.code !== "sandbox_missing" || obligation.source) return [view];
    const sessions = unsandboxedSessions({ of: (projection) => state.of(projection), read: () => undefined, branch: doc.view.session, release: id, at: gate!.gated.ts });
    return sessions.map((session) => ({ ...view, session }));
  });
}

function statementView(ask: Asking, doc: DocumentLook, statement: Recorded): ReleaseStatement {
  const { state, look, draft } = ask;
  const statusOf = ({ claim }: Pick<ClaimRef, "claim">) => doc.statuses.get(claim)!;
  const summaries = (refs: readonly Pick<ClaimRef, "claim">[]): ClaimSummary[] => refs.map((ref) => claimSummary(ask, doc, statusOf(ref)));
  const decisions = new Map([...state.of(documentState).decisions.values()].flat().map((event) => [event.hash, event]));
  const { settled } = state.of(releasesState);
  return {
    signedAgainstAuditor: statement.signedAgainstAuditor.map((ref) => ({ ...claimSummary(ask, doc, statusOf(ref)), auditor: vectorOf(ask, doc, statusOf(ref)).auditor! })),
    acceptedUnverified: summaries(statement.acceptedUnverified), rejected: summaries(statement.rejected), retracted: summaries(statement.retracted), authorial: summaries(statement.authorial), signed: summaries(statement.signed),
    overrides: statement.overrides.map((hash) => {
      const event = decisions.get(hash)!;
      const { claim, version } = event.data as ClaimRef;
      return { claim, version, decision: decisionView(ask, event) };
    }),
    acknowledged: statement.acknowledged.map(({ obligation, decision }) => ({ obligation: obligation as ReleaseStatement["acknowledged"][number]["obligation"], decision: settledBy(ask, settled.get(decision)!) })),
    glossaryTerms: statement.glossaryTerms.map(({ term, claims }) => ({ term: displayText(term), claims })),
    webSources: statement.webSources.map(({ source, url, fetchedAt }) => {
      const record = look.facts.sources.get(source)?.data.csl;
      // An address that could lie about where it leads is shown as text, without a host.
      return { source, title: record ? draft.fill([record], (csl) => recordOf(source, csl).title, () => displayText(source)) : displayText(source), ...(webAddress(url) ?? { url: displayText(url), host: "" }), fetchedAt };
    }),
    ...(statement.signedPlan && { signedPlan: planView(ask, settled.get(statement.signedPlan)!) }),
  };
}

function planView(ask: Ask, event: LedgerEvent<"human.decided">): NonNullable<ReleaseStatement["signedPlan"]> {
  if (event.data.decision !== "sign_plan") throw new Error("no signature under a plan");
  return { plan: event.data.plan, decision: settledBy(ask, event) };
}

function settledBy({ received }: Ask, { id, ts, seq, actor, data }: LedgerEvent<"human.decided">): SettledBy {
  if (actor.kind !== "human") throw new Error("no decision of a person");
  return {
    event: id, at: ts, by: { username: displayText(actor.username), ...(actor.display !== undefined && { display: displayText(actor.display) }) },
    ...("reason" in data && { reason: displayText(data.reason) }), ...received(seq),
  };
}

function reportOf({ state, look }: Ask, record: ReleaseRecord, doc: DocumentLook): ReleaseReport {
  const { view } = doc;
  const audits = view.state.audits.filter((event) => view.has(event) && event.data.document === doc.slug).flatMap(({ data }): AuditSummary[] => {
    const summary = auditSummary(state, data.audit);
    return summary ? [{ ...summary, auditor: namesShown(summary.auditor) }] : [];
  });
  const { weak: _, ...probes } = sensitivity(state, view);
  // Whoever wrote a version that somebody corrected since has left traces in it. A colleague may have written the words of the writer.
  const writers = new Set([...view.claims.values()].flatMap(({ versions }) => versions.flatMap(({ author }) => (author.kind === "model" ? [author.family] : []))));
  for (const family of view.colleagues()) writers.add(family);
  const auditors = new Set(audits.flatMap(({ auditor }) => (auditor.family === undefined ? [] : [auditor.family])));
  const relations = [...auditors].map((family) => relationOf(family, writers, look.facts.declared));
  const relation = auditors.size === 0 ? "none" : (["same", "unknown", "different"] as const).find((one) => relations.includes(one))!;
  const { reviewed, errors, bound } = sampleOf(record, view)?.residual ?? { reviewed: 0, errors: 0, bound: null };
  return { audits, probes, residual: { reviewed, errors, bound }, generatorFamilies: [...writers].sort().map(displayText), auditorFamilies: [...auditors].sort().map(displayText), relation };
}

function releaseView(ask: Asking, now: State, record: ReleaseRecord, read: ReadText): Omit<Release, "cursor"> {
  const { state } = ask;
  const doc = documentIn(ask, record.document);
  const standing = standingOfRelease(now, record, presentIn(ask), isRunning(ask));
  const statement = record.signed?.data.statement ?? statementOf(state, record, read);
  const built = record.gate?.built?.data;
  const sample = sampleOf(record, doc.view);
  return {
    ...summaryOf(ask, record, doc.hash, standing), document: record.document, ...(built && { title: displayText(documentModel(doc.view).title) }),
    ...(standing.state === "ready" && { basis: basisOf(state, record, read, statement) }), ...(standing.staleReason && { staleReason: standing.staleReason }),
    obligations: obligationsOf(ask, record, doc), statement: statementView(ask, doc, statement), report: reportOf(ask, record, doc),
    sample: sample && { population: sample.population, claims: sample.claims, reviewed: sample.residual.reviewed, errors: sample.residual.errors },
    files: built ? [...built.files, { path: "build-report.json", content: built.report }].map(({ path, content }) => ({ path: `out/${record.document}/${path}`, sha256: content.sha256 })) : [],
    ...(record.bundle && { bundle: bundleView(record.bundle) }), notices: noticesOf(now, record),
  };
}

/** Claims whose labels a look keeps. One release is one document. */
const ONE_DOCUMENT = 1;

export function releaseRoutes(answer: ReturnType<typeof answers>, core: Core) {
  const stored = readFrom(new BlobStore(projectPaths(core.site.root).blobs));
  /** The last one that was asked for. What was signed stays, so its place in the ledger is folded only once. */
  let past: { readonly signed: Ulid; readonly state: State; readonly look: Look } | undefined;

  /** The ledger as it was when a release was signed: whatever came later is not what the signature says (RELEASE-12). */
  function asSigned({ id, seq }: LedgerEvent<"release.signed">): { state: State; look: Look } {
    if (past?.signed !== id) {
      const events = core.history.after(-1, Infinity).filter((event) => event.seq < seq);
      const folded = new Map<object, unknown>();
      const state: State = {
        head: events.at(-1)!,
        of(projection) {
          if (!folded.has(projection)) folded.set(projection, foldEvents(events, projection));
          return folded.get(projection) as ReturnType<typeof projection.init>;
        },
      };
      past = { signed: id, state, look: new Look(state, core.queries.projection, ONE_DOCUMENT) };
    }
    return past;
  }

  return {
    getRelease: answer<"getRelease">((ask, { release }) => {
      const record = ask.state.of(releasesState).releases.get(release);
      if (!record) throw refuse("not_found");
      const then = record.signed ? { ...ask, ...asSigned(record.signed) } : ask;
      // Passages are only needed to find the terms that spared a number. Most projects have none.
      const read: ReadText = documentIn(then, record.document).view.glossary.length > 0 ? stored : () => undefined;
      return releaseView(then, ask.state, record, read);
    }),
  };
}
