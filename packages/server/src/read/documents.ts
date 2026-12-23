// SPDX-License-Identifier: AGPL-3.0-only

import { auditSummary, isReleased } from "@keraia/host";
import { type ClaimStatus, isIncluded } from "@keraia/kernel/document";
import { unsandboxedSources } from "@keraia/kernel/release";
import type { Slug, Ulid } from "@keraia/schema";
import type { AuditSummary, Document, DocumentSummary, LabelCounts, Render, RenderedClaim, VerifierIdentity } from "../contract/index.ts";
import { refuse } from "../codes.ts";
import { bundleView } from "../ports/index.ts";
import { displayText, namesShown } from "../text.ts";
import { type Ask, documentIn } from "./ask.ts";
import { attemptsOf, citesOf, claimState, claimSummary, evidenceViews, numbersIn, runMatches, segmentsOf, vectorOf, versionsOf, writersOf } from "./claims.ts";
import type { DocumentLook } from "./look.ts";
import { type Place, pageOf } from "./page.ts";
import { configured, verifierOf } from "./people.ts";
import { openItems } from "./queue.ts";
import { releaseSummary } from "./releases.ts";
import type { Asking, answers } from "./routes.ts";
import { searchesBehind } from "./searches.ts";

const isGone = ({ result }: ClaimStatus) => result.label === "none";

function countsOf(doc: DocumentLook): LabelCounts {
  const counts = { verified: 0, rejected: 0, unverified: 0, accepted_unverified: 0, authorial: 0, pending: 0 };
  for (const { result } of doc.statuses.values()) if (result.label !== "none") counts[result.label]++;
  return counts;
}

function summaryOf(ask: Ask, doc: DocumentLook): DocumentSummary {
  const { facts } = ask.look;
  const { created, submitted } = facts.documents.get(doc.slug)!;
  return {
    document: doc.slug, title: displayText(created.data.title), language: created.data.language, branch: doc.view.session,
    // What was submitted is a hash. Every later change of the text gives another one, also on another branch.
    state: isReleased(ask.state, doc.view, doc.statuses) ? "released" : submitted?.data.ir.sha256 === doc.hash ? "submitted" : "draft",
    labels: countsOf(doc), openQueue: openItems(ask, doc).length, updatedAt: facts.touched.get(doc.slug) ?? created.ts,
  };
}

/** The last session of each branch. Every other one has a session that goes on with it. A conversation with a colleague is no branch. */
function branchesOf({ look }: Ask, doc: DocumentLook): Document["branches"] {
  const { sessions } = look.facts;
  const headOf = (id: Ulid): Ulid => {
    const seen = new Set<Ulid>();
    for (let next: Ulid | undefined = id; next !== undefined && !seen.has(next); next = sessions.get(next)?.next) seen.add(id = next);
    return id;
  };
  return [...sessions.values()].filter(({ document, next, started, asker }) => document === doc.slug && next === undefined && started && !asker).map((head) => {
    let root = head;
    for (const seen = new Set<Ulid>(); root.first.type === "session.started" && root.first.data.continues && !seen.has(root.id);) {
      seen.add(root.id);
      root = sessions.get(root.first.data.continues.session) ?? root;
    }
    const split = root.first.type === "session.branched" ? root.first.data : undefined;
    return { branch: head.id, active: head.id === doc.view.session, ...(split && { parent: headOf(split.parent), from: split.from }) };
  });
}

/** Whoever audits now. Until it has answered in an audit of this branch, the family is only a claim of the configuration. */
export function auditorOf(ask: Ask, doc: DocumentLook): VerifierIdentity | null {
  const binding = doc.view.auditor;
  if (binding.method === "none") return null;
  const last = [...doc.statuses.values()].flatMap(({ version }) => doc.rules.verdict(version) ?? []).toSorted((a, b) => a.seq - b.seq).at(-1);
  return last ? verifierOf(ask, last, writersOf(doc)) : configured(binding);
}

/** The last audit as AUDIT counts it. */
function lastAudit({ state }: Ask, id: Ulid): AuditSummary | undefined {
  const summary = auditSummary(state, id);
  return summary && { ...summary, auditor: namesShown(summary.auditor) };
}

function documentView(ask: Asking, doc: DocumentLook): Omit<Document, "cursor"> {
  const { look, core, state } = ask;
  const fact = look.facts.documents.get(doc.slug)!;
  const audit = fact.audit === undefined ? undefined : lastAudit(ask, fact.audit);
  const release = releaseSummary(ask, doc);
  const sections = Map.groupBy(doc.ordered.filter((status) => !isGone(status)), ({ claim }) => claim.section);
  const plan = planInForce(doc);
  return {
    ...summaryOf(ask, doc), documentHash: doc.hash, plan: plan ?? fact.created.data.plan,
    sections: [...sections].map(([section, claims], at) => ({ section, title: titleOf(claims, at + 1), claims: claims.map((status) => claimState(doc, status)) })),
    branches: branchesOf(ask, doc), auditor: auditorOf(ask, doc), releaseBlockers: blockersOf(ask, doc), output: core.outputs.view(state, doc.slug),
    ...(audit && { lastAudit: audit }),
    ...(release && { release }),
    ...(fact.bundle && { bundle: bundleView(fact.bundle) }),
  };
}

/** A title that nobody may show as one is left to its claim, where its label stands next to it. The PDF numbers such a section, too. */
const titleOf = (claims: readonly ClaimStatus[], n: number) => {
  const heading = claims.find(({ claim }) => claim.slot === "heading");
  if (!heading) throw new Error("a section without a title");
  if (!isIncluded(heading, "review")) return displayText(`Section ${n}`);
  return displayText(heading.version.content.ir.map((node) => (node.t === "text" ? node.s : "")).join(""));
};

/** The plan the kernel works by: the last one that a person confirmed in this history, or the kernel for a person who chose that. */
function planInForce({ view }: DocumentLook): Ulid | undefined {
  return view.state.confirmations.findLast((event) => view.has(event) && (event.actor.kind === "human" || (event.actor.kind === "kernel" && event.data.auto)) && view.state.plans.get(event.data.plan)?.document === view.document)?.data.plan;
}

/** What no decision can mend: a command or a reading without a sandbox may have made up anything. Only a text can be read again. */
function blockersOf({ look, state }: Ask, doc: DocumentLook): Document["releaseBlockers"] {
  const sessions = [...look.facts.sessions.values()].flatMap(({ id, started }) => (started && doc.view.has(started) && !started.data.sandbox.active ? [{ code: "sandbox_missing" as const, session: id, resolve: "configure" as const }] : []));
  return [...sessions, ...unsandboxedSources(doc.view, doc.statuses.values(), (projection) => state.of(projection)).map((source) => ({ code: "sandbox_missing" as const, source, resolve: "configure" as const }))];
}

function renderView(doc: DocumentLook, only?: Slug): Omit<Render, "cursor"> {
  const rendered = (status: ClaimStatus): RenderedClaim => {
    const state = claimState(doc, status);
    return { ...state, segments: segmentsOf(doc, status, state) };
  };
  const isShown = (status: ClaimStatus): boolean => !isGone(status) && isIncluded(status, "review");
  // What the agent took back itself is part of its work and no gap in the text.
  const isGap = (status: ClaimStatus): boolean => (isGone(status) ? doc.rules.tookOut(status) : !isShown(status));
  const sections = [...Map.groupBy(doc.ordered, ({ claim }) => claim.section)].filter(([, claims]) => claims.some((status) => !isGone(status))).map(([section, claims]) => {
    // The ledger numbers paragraphs and never closes a hole. Here the number is the place in the answer.
    const paragraphs = [...Map.groupBy(claims.filter((status) => status.claim.slot === "body" && (isShown(status) || isGap(status))), ({ claim }) => claim.paragraph).values()];
    return { section, claims, paragraphs };
  });
  const asked = only === undefined ? sections : sections.filter(({ section }) => section === only);
  if (only !== undefined && asked.length === 0) throw refuse("not_found");
  return {
    document: doc.slug, branch: doc.view.session, documentHash: doc.hash,
    omittedTotal: sections.reduce((sum, { paragraphs }) => sum + paragraphs.flat().filter(isGap).length, 0),
    sections: asked.map(({ section, claims, paragraphs }) => {
      const heading = claims.find((status) => status.claim.slot === "heading" && !isGone(status));
      if (!heading) throw new Error("a section without a title");
      return {
        section, heading: rendered(heading),
        omitted: paragraphs.flatMap((claims, paragraph) => claims.flatMap((status, at) => (isGap(status) ? [{ ...claimState(doc, status), paragraph, before: claims.slice(0, at).filter(isShown).length }] : []))),
        paragraphs: paragraphs.map((claims) => ({ claims: claims.filter(isShown).map(rendered) })),
      };
    }),
  };
}

export const documentRoutes = (answer: ReturnType<typeof answers>) => ({
  listDocuments: answer<"listDocuments">((ask, params) => {
    const place = (slug: Slug): Place => [ask.look.indexOf(slug)];
    const { items, nextPage } = pageOf([...ask.look.facts.documents.keys()], place, [0], params);
    return { items: items.map((slug) => summaryOf(ask, documentIn(ask, slug))), nextPage };
  }),
  getDocument: answer<"getDocument">((ask, { document }) => documentView(ask, documentIn(ask, document))),
  renderDocument: answer<"renderDocument">((ask, { document, section }) => renderView(documentIn(ask, document), section)),

  listClaims: answer<"listClaims">((ask, { document, label, source, ...paging }) => {
    if (document !== undefined) documentIn(ask, document);
    const cited = source === undefined ? undefined : ask.look.canonical(source);
    const all: { doc: DocumentLook; status: ClaimStatus }[] = [];
    for (const doc of ask.look.documents(document)) {
      for (const status of doc.ordered) {
        if (label !== undefined && (isGone(status) ? "rejected" : status.result.label) !== label) continue;
        if (cited !== undefined && !citesOf(doc, status.version).has(cited)) continue;
        all.push({ doc, status });
      }
    }
    const { items, nextPage } = pageOf(all, ({ doc, status }) => doc.placeOf(status), [0, 0, 0, 0, 0, ""], paging);
    return { items: items.map(({ doc, status }) => claimSummary(ask, doc, status)), nextPage, total: all.length };
  }),

  getClaim: answer<"getClaim">((ask, { claim: id }) => {
    const slug = ask.look.kernel.claimDocuments.get(id);
    const doc = slug === undefined ? undefined : ask.look.document(slug);
    const status = doc?.statuses.get(id);
    // A claim of another branch is not part of the document. It comes back when a person selects that branch.
    if (!doc || !status) throw refuse("not_found");
    const { version } = status;
    return {
      ...claimSummary(ask, doc, status), branch: doc.view.session, cm: version.content.cm, evidence: evidenceViews(ask, doc, version),
      premises: (version.content.premises ?? []).flatMap((premise, i) => {
        const other = doc.statuses.get(premise);
        if (!other) return [];
        const state = claimState(doc, other);
        const change = status.premises[i];
        return [{
          claim: premise, version: other.version.version, handle: state.handle, label: state.label, ...(state.by && { by: state.by }),
          ...((change === "revised" || change === "retracted") && { changed: change }), segments: segmentsOf(doc, other, state),
        }];
      }),
      traces: searchesBehind(ask, status),
      vector: vectorOf(ask, doc, status), versions: versionsOf(ask, doc, status), allowedActions: doc.rules.actions(status),
      attempts: attemptsOf(doc, version), runs: runMatches(ask, doc, version), numbers: numbersIn(doc, version),
    };
  }),
});
