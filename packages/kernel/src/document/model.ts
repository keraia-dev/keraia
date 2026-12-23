// SPDX-License-Identifier: AGPL-3.0-only

// The document as data, before any format: what LaTeX, the HTML report and the interface all draw. Every piece of text
// says whose it is, so no renderer has to guess, and none can show words of the model as words of the kernel.

import type {
  CheckReason, ClaimKind, ClaimRef, DocumentIR, Evidence, FragmentRecord, Handle, LabelledClaim, SectionIR, Slug, SourceId, Ulid,
} from "@keraia/schema";
import { jcs } from "../core/index.ts";
import { lintCitations, lintGlyphs, lintQuotes } from "./lint.ts";
import { type Search, searchesOf } from "./searches.ts";
import type { ClaimRecord, ClaimVersion, SnapshotFacts } from "./state.ts";
import { type ClaimStatus, failuresOf, isIncluded, isRetracted, labelClaims, labelledClaim } from "./status.ts";
import { tidy } from "./text.ts";
import type { DocumentView } from "./view.ts";

export type Run =
  /** Typed by the author of the claim; `query` is a search query the agent typed. */
  | { t: "text" | "query"; text: string }
  /** Words of the kernel. */
  | { t: "kernel"; text: string }
  /** Cut out of a source by the kernel. */
  | { t: "quote" | "value"; text: string; evidence: Ulid }
  | { t: "cite"; sources: SourceId[]; evidence: Ulid[] };

export interface ClaimModel extends LabelledClaim {
  handle: Handle;
  kind: ClaimKind;
  /** Whether a person wrote the current version. */
  human: boolean;
  review: boolean;
  clean: boolean;
  runs: Run[];
  premises: Handle[];
}

export interface SectionModel { slug: Slug; heading: ClaimModel; paragraphs: ClaimModel[][] }

/** A fragment that claims of the document point at, with everything a reader needs to look at the original. */
export interface EvidenceEntry {
  n: number;
  /** The work that is cited, and the one whose text was read. */
  source: SourceId;
  facts: SnapshotFacts;
  record: FragmentRecord;
  /** The whole fragment; absent if its text is not at hand. */
  text?: string;
  /** `words` is one stretch of the source. Between two parts of it a "not" may stand. */
  uses: { evidence: Ulid; claim: Handle; relation: Evidence["relation"]; words?: string }[];
}

export interface DocumentModel {
  view: DocumentView;
  /** What to print. A title comes from a plan that a model proposed, so one that cites, quotes or bears a mark is replaced by the name of the document. */
  title: string;
  titleProblem?: CheckReason;
  ir: DocumentIR;
  statuses: ReadonlyMap<Ulid, ClaimStatus>;
  sections: SectionModel[];
  /** In the order of their first use by claims that are shown. */
  evidence: EvidenceEntry[];
  /** Cited works in the order of their first citation. */
  sources: SourceId[];
  /** Claims whose label keeps them out of every text. */
  removed: ClaimModel[];
  /** Versions that had failed a check before they were withdrawn or reworded: a document without failures does not say how it came to be one. */
  withdrawn: ClaimVersion[];
  /** Quotations that are shown, by what is known of the text around them in their source: the auditor says that it takes them back, or nobody has judged it. */
  context: { disputed: ClaimModel[]; unjudged: ClaimModel[] };
  summary: Record<LabelledClaim["label"], number>;
}

/** Every claim that is not retracted, in the order of the plan and then of appearance. Its hash is what a person signs. */
export function documentIr(view: DocumentView): DocumentIR {
  const sections = new Map<Slug, ClaimRecord[]>(view.outline.map((slug) => [slug, []]));
  for (const claim of view.claims.values()) if (!isRetracted(view, claim)) sections.set(claim.section, [...(sections.get(claim.section) ?? []), claim]);
  const refOf = ({ id, current }: ClaimRecord): ClaimRef => ({ claim: id, version: current.version });
  return {
    slug: view.document, title: view.title, language: view.language, branch: view.session,
    sections: [...sections].filter(([, claims]) => claims.length > 0).map(([slug, claims]): SectionIR => {
      const heading = claims.find((claim) => claim.slot === "heading");
      if (!heading) throw new RangeError(`section ${slug} has claims but no title`);
      const paragraphs = new Map<number, ClaimRecord[]>();
      for (const claim of claims.filter(({ slot }) => slot === "body").sort((a, b) => a.paragraph - b.paragraph || a.ord - b.ord)) paragraphs.set(claim.paragraph, [...(paragraphs.get(claim.paragraph) ?? []), claim]);
      return { slug, title: heading.current.content.ir.map((node) => (node.t === "text" ? node.s : "")).join(""), heading: refOf(heading), paragraphs: [...paragraphs.values()].map((claims) => ({ claims: claims.map(refOf) })) };
    }),
  };
}

export function documentModel(view: DocumentView): DocumentModel {
  const ir = documentIr(view);
  const letters = [...view.title];
  const [problem] = [...lintCitations(letters, []), ...lintQuotes(letters, view.language), ...lintGlyphs(letters, view.language)];
  const statuses = labelClaims(view);
  const handleOf = (id: Ulid): Handle => view.claims.get(id)?.handle ?? `c:${"0".repeat(5)}`;
  const claimOf = ({ claim }: ClaimRef): ClaimModel => {
    const status = statuses.get(claim)!;
    const { content, author } = status.version;
    return {
      ...labelledClaim(status), handle: handleOf(claim), kind: content.kind, human: author.kind === "human",
      review: isIncluded(status, "review"), clean: isIncluded(status, "clean"), runs: runsOf(view, status), premises: (content.premises ?? []).map(handleOf),
    };
  };
  const sections = ir.sections.map(({ slug, heading, paragraphs }): SectionModel => ({ slug, heading: claimOf(heading), paragraphs: paragraphs.map(({ claims }) => claims.map(claimOf)) }));
  const all = sections.flatMap(({ heading, paragraphs }) => [heading, ...paragraphs.flat()]);

  const evidence = new Map<Ulid, EvidenceEntry>();
  for (const claim of all.filter(({ review }) => review)) {
    for (const { id, fragment, relation, quote, within } of statuses.get(claim.claim)!.version.content.evidence) {
      const found = view.fragment(fragment);
      if (!found) continue;
      const entry = evidence.get(fragment) ?? { n: evidence.size + 1, source: found.source, facts: found.facts, record: found.record, ...(found.chars && { text: found.chars.join("") }), uses: [] };
      const words = within && "exact" in within ? within.exact : quote;
      entry.uses.push({ evidence: id, claim: claim.handle, relation, ...(words !== undefined && { words }) });
      evidence.set(fragment, entry);
    }
  }
  const summary = { verified: 0, authorial: 0, accepted_unverified: 0, unverified: 0, pending: 0, rejected: 0 };
  for (const { label } of all) summary[label]++;
  const withdrawn = [...view.claims.values()].flatMap((claim) => (isRetracted(view, claim) ? claim.versions : claim.versions.slice(0, -1))).filter((version) => failuresOf(view, version).length > 0);
  const quotations = Map.groupBy(all.filter(({ kind, review }) => kind === "quote" && review), ({ claim }) => statuses.get(claim)!.verdict?.data.verdict ?? "inconclusive");
  const context = { disputed: quotations.get("fail") ?? [], unjudged: quotations.get("inconclusive") ?? [] };
  return { view, title: problem ? view.document : view.title, ...(problem && { titleProblem: problem.reason }), ir, statuses, sections, evidence: [...evidence.values()], sources: [...new Set([...evidence.values()].map(({ source }) => source))], removed: all.filter(({ review }) => !review), withdrawn, context, summary };
}

function runsOf(view: DocumentView, { version: { content } }: ClaimStatus): Run[] {
  const evidence = new Map(content.evidence.map((item) => [item.id, item]));
  const sourceOf = (id: Ulid): SourceId | undefined => { const item = evidence.get(id); return item && view.fragment(item.fragment)?.source; };
  const runs: Run[] = [];
  const cite = (id: Ulid) => {
    const source = sourceOf(id);
    if (source === undefined) return;
    // Markers with only a space between them become one citation.
    const [before, last] = runs.slice(-2);
    const group = last?.t === "cite" ? last : last?.t === "text" && last.text.trim() === "" && before?.t === "cite" ? before : undefined;
    if (group !== last && group) runs.pop();
    if (!group) runs.push({ t: "cite", sources: [source], evidence: [id] });
    else group.evidence.push(id), group.sources.includes(source) || group.sources.push(source);
  };
  for (const [i, node] of content.ir.entries()) {
    if (node.t === "text") runs.push({ t: "text", text: node.s });
    else if (node.t === "absence") runs.push(...absence(searchesOf(view, node.traces), node.topic));
    else if (node.t === "cite") cite(node.evidence);
    else {
      runs.push({ t: node.t, text: evidence.get(node.evidence)?.quote ?? "", evidence: node.evidence });
      // A number needs no citation of its own if the sentence cites the same work further on.
      const later = content.ir.slice(i + 1).some((next) => "evidence" in next && sourceOf(next.evidence) === sourceOf(node.evidence));
      if (!later) cite(node.evidence);
    }
  }
  return runs;
}

const REGISTRY_NAMES: Readonly<Record<string, string>> = {
  openalex: "OpenAlex", arxiv: "arXiv", dblp: "DBLP", crossref: "Crossref", datacite: "DataCite", semantic_scholar: "Semantic Scholar", chemrxiv: "ChemRxiv", europepmc: "Europe PMC", pubmed: "PubMed",
};
const registryName = (name: string): string => REGISTRY_NAMES[name] ?? name;
const listOf = (items: readonly string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

/**
 * What searches did and did not find, in words that are true whatever the registries hold (spec 6.7): who answered, when,
 * what was asked, how many records came back, and that it was the agent who judged them.
 */
function absence(searches: readonly Search[], topic: string): Run[] {
  const queries = [...Map.groupBy(searches, ({ query, filters }) => jcs([tidy(query), filters])).values()];
  return [...queries.flatMap(askedFor), { t: "kernel", text: "None of the returned records was judged by the agent to match: " }, { t: "text", text: topic }, { t: "kernel", text: "." }];
}

/** One query, and who was asked for it. In one sentence for all queries it would read as if everybody had been asked for everything. */
function askedFor(searches: readonly Search[]): Run[] {
  const kernel = (text: string): Run => ({ t: "kernel", text });
  // Whoever is asked for the same twice has the same records. The answer with the most of them counts.
  const answers = new Map<string, Search["answers"][number]>();
  for (const answer of searches.flatMap(({ answers }) => answers)) if (answer.ids.length >= (answers.get(answer.registry)?.ids.length ?? 0)) answers.set(answer.registry, answer);
  const silent = new Set(searches.flatMap(({ silent }) => silent).filter((name) => !answers.has(name)));
  const days = [...new Set(searches.map(({ at }) => at.slice(0, 10)))].sort();
  const reported = [...answers.values()].reduce((sum, { count }) => sum + count, 0);
  const returned = new Set([...answers.values()].flatMap(({ ids }) => ids)).size;
  const { query, filters } = searches[0]!;
  const limits = Object.entries(filters).map(([name, value]) => `${name}: ${value}`).join(", ");
  return [
    kernel(`A search of ${listOf([...answers.keys()].map(registryName))} ${days.length > 1 ? `between ${days[0]} and ${days.at(-1)}` : `on ${days[0]}`} with the query \u201c`), { t: "query", text: query },
    ...(limits === "" ? [kernel("\u201d")] : [kernel("\u201d (limited to "), { t: "query" as const, text: limits }, kernel(")")]),
    kernel(` reported ${plural(reported, "record")} and returned ${returned} of them${silent.size > 0 ? `; ${listOf([...silent].map(registryName))} did not answer` : ""}. `),
  ];
}

export interface SearchAccount {
  registries: { registry: string; searches: number; reported: number; returned: number }[];
  unanswered: string[];
  /** Works shown to the agents after records of the same work were merged. */
  candidates: number;
  read: Record<"full_text" | "abstract" | "metadata", number>;
  cited: number;
  /**
   * Works that were read in full and that no shown claim points at. First those that say the opposite of what the document
   * once said, as far as a verdict has found it, and these also if only their abstract was read.
   */
  uncited: { source: SourceId; opposes?: true }[];
}

/** The numbers of a PRISMA flow, from the ledger alone (spec 8.2). A colleague that was asked has searched and read for this document, too. */
export function searchAccount({ view, sources }: Pick<DocumentModel, "view" | "sources">): SearchAccount {
  const traces = [...view.state.traces.values()].filter((event) => view.covers(event));
  const registries = [...new Set(traces.flatMap(({ data }) => data.results.map(({ registry }) => registry)))].sort();
  const issued = [...view.state.handles.values()].filter((entry) => entry.issued.some((issue) => view.covers(issue))).map(({ target }) => target);
  const read = new Map<SourceId, keyof SearchAccount["read"]>();
  const rank = ["metadata", "abstract", "full_text"];
  for (const target of issued) {
    const facts = target.kind === "fragment" ? view.state.fragments.get(target.fragment)?.facts : undefined;
    const source = facts && view.canonical(facts.source);
    if (source !== undefined && rank.indexOf(facts!.access) > rank.indexOf(read.get(source) ?? "")) read.set(source, facts!.access);
  }
  const opposing = new Set([...view.claims.values()].flatMap(({ versions }) => versions).filter((version) => view.checksOf(version).some(({ data }) => data.verdict === "fail" && data.issue === "direction"))
    .flatMap(({ content }) => content.evidence.map(({ fragment }) => view.fragment(fragment)?.source)));
  const readAt = (access: string) => [...read.values()].filter((best) => best === access).length;
  return {
    registries: registries.map((registry) => {
      const results = traces.flatMap(({ data }) => data.results.filter((result) => result.registry === registry));
      return { registry, searches: results.length, reported: results.reduce((sum, { count }) => sum + count, 0), returned: new Set(results.flatMap(({ ids }) => ids)).size };
    }),
    unanswered: [...new Set(traces.flatMap(({ data }) => data.registries.filter((name) => !data.results.some(({ registry }) => registry === name))))].sort(),
    candidates: new Set(issued.flatMap((target) => (target.kind === "work" ? [view.canonical(target.id)] : []))).size,
    read: { full_text: readAt("full_text"), abstract: readAt("abstract"), metadata: readAt("metadata") },
    cited: sources.length,
    uncited: [true, false].flatMap((opposes) => [...read].filter(([source, access]) => !sources.includes(source) && opposing.has(source) === opposes && (opposes || access === "full_text"))
      .map(([source]) => source).sort().map((source) => ({ source, ...(opposes && { opposes }) }))),
  };
}
