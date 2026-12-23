// SPDX-License-Identifier: AGPL-3.0-only

// The builder (spec 6.7): the only way text gets into a LaTeX file. `render` is a pure function of the ledger and the
// blobs, so the same history gives the same bytes; `buildDocument` records and writes what it returns.

import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { AlgorithmId, BlobLabel, BlobRef, CheckCode, ClaimRef, EventData, LabelledClaim, NewEvent, Profile, Sha256, Slug, SourceId, Ulid } from "@keraia/schema";
import { type CommandId, KERNEL_ACTOR, hashJson, newUlid, sha256, systemRuntime, writeFileDurably, ensureDirectory } from "../core/index.ts";
import { bibEntry, bibKey } from "./bibtex.ts";
import { CLAIM_CHECKS, checkAlgorithm } from "./checks.ts";
import { CM_VERSION } from "./cm.ts";
import { type Kernel, checkEvent, recheckClaims, viewOf } from "./commands.ts";
import { LABEL_VERSION, premiseOutcome } from "./label.ts";
import { UNICODE_LATEX_VERSION, escapeLatex } from "./latex.ts";
import { type ClaimModel, type DocumentModel, type EvidenceEntry, type Run, documentModel, searchAccount } from "./model.ts";
import { SEGMENTER } from "./segment.ts";
import { claimObligations, failuresOf, labelledClaim, ownNumbers } from "./status.ts";
import { reviewStyle, unicodeStyle } from "./styles.ts";
import type { DocumentView } from "./view.ts";

/** Changes with every change of the bytes that the same history gives. */
export const BUILDER_VERSION = "builder@1";

/** Every algorithm of the document kernel; recorded with a session, and compared before a result is computed again. */
export const ALGORITHMS: Readonly<Record<string, AlgorithmId>> = {
  ...Object.fromEntries([...CLAIM_CHECKS, "D-PREMISES" as const].map((code) => [code, checkAlgorithm(code)])),
  label: LABEL_VERSION, segment: SEGMENTER, cm: CM_VERSION, units: "units@1", "unicode-latex": UNICODE_LATEX_VERSION, builder: BUILDER_VERSION,
};

export interface OutputFile { path: string; text: string; /** Works whose text beyond short quotations is in the file. */ sources: SourceId[] }
export interface Rendered { ir: DocumentModel["ir"]; files: OutputFile[]; report: Record<string, unknown> }
export type Target = "review" | "clean";
const TARGETS: readonly Target[] = ["review", "clean"];

const tex = (text: string): string => escapeLatex(text).tex;
const quoted = (text: string): string => `\\textquotedblleft{}${tex(text)}\\textquotedblright{}`;
/** Labels and flags are written with hyphens, because `_` is a special character. */
const word = (name: string): string => name.replaceAll("_", "-");

const COLOURS: Partial<Record<LabelledClaim["label"], string>> = { authorial: "authorial", unverified: "unverified", accepted_unverified: "accepted", pending: "pending" };

/**
 * All files of a document, or those of some targets. Without the text of every fragment there is no full review, and without the text of
 * those that may be passed on there is no redacted one either; the other files need only the ledger.
 */
export function render(model: DocumentModel, targets: readonly Target[] = TARGETS): Rendered {
  const { view, ir, sections } = model;
  const keyOf = (source: SourceId): string => {
    const key = view.state.bibkeys.get(source);
    if (key === undefined) throw new RangeError(`${source} has no citation key`);
    return key;
  };
  const files: OutputFile[] = [];
  const wants = (target: Target) => targets.includes(target);
  const review = reviewOf(model, keyOf);
  if (wants("review")) for (const [path, redacted] of [["review.tex", false], ["review-redacted.tex", true]] as const) {
    const evidence = evidenceOf(model, keyOf, redacted);
    if (evidence !== null) files.push({ path, text: `${review}${evidence}\\end{document}\n`, sources: redacted ? [] : [...new Set(model.evidence.map(({ facts }) => facts.source))].sort() });
  }
  if (wants("clean")) for (const [i, section] of sections.entries()) files.push({ path: `sections/${section.slug}.tex`, text: cleanOf(section, i + 1, keyOf), sources: [] });
  const entries = model.sources.map((source) => {
    const read = model.evidence.filter((entry) => entry.source === source && entry.facts.origin === "web").map(({ facts }) => facts.fetchedAt.slice(0, 10)).sort().at(-1);
    return { source, ...bibEntry(source, keyOf(source), view.source(source).csl, read) };
  });
  // A list of references is read as what the text rests on, so that of the manuscript has nothing that only the review cites.
  const cited = new Set(sections.flatMap(({ paragraphs }) => paragraphs.flat()).filter(({ clean }) => clean).flatMap(({ runs }) => runs.flatMap((run) => (run.t === "cite" ? run.sources : []))));
  const bibliography = (path: string, of: typeof entries) => files.push({ path, text: of.map(({ tex }) => tex).join("\n"), sources: [] });
  if (wants("review")) bibliography("review.bib", entries);
  if (wants("clean")) bibliography("refs.bib", entries.filter(({ source }) => cited.has(source)));
  if (wants("review")) files.push({ path: "keraia-review.sty", text: reviewStyle(), sources: [] });
  files.push({ path: "keraia-unicode.sty", text: unicodeStyle(), sources: [] });
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { ir, files, report: reportOf(model, entries, files) };
}

// ---- text ----

/** `reference` adds what only the review shows after a citation, `typed` how it shows words of the author inside a sentence of the kernel. */
function runsTex(runs: readonly Run[], keyOf: (source: SourceId) => string, reference: (evidence: readonly Ulid[]) => string, typed = (text: string) => text): string {
  let out = "";
  for (const run of runs) {
    if (run.t === "cite") out = `${out.replace(/ $/, "")}~\\cite{${run.sources.map(keyOf).join(",")}}${reference(run.evidence)}`;
    else out += run.t === "quote" ? quoted(run.text) : run.t === "text" || run.t === "query" ? typed(tex(run.text)) : tex(run.text);
  }
  return out.trim();
}

function cleanOf({ slug, heading, paragraphs }: DocumentModel["sections"][number], n: number, keyOf: (source: SourceId) => string): string {
  const block = (claim: ClaimModel, text: (body: string) => string = (body) => body): string => {
    if (!claim.clean) return `% keraia omitted c=${claim.claim} label=${claim.label}\n`;
    const body = text(runsTex(claim.runs, keyOf, () => ""));
    return `% keraia c=${claim.claim} v=${claim.version} label=${claim.label} h=${blockHash(body)}\n${body}\n`;
  };
  // Without a heading of its own the text would stand under the title of another section.
  const title = `${block(heading, (title) => `\\section{${title}}`)}${heading.clean ? "" : `\\section{Section ${n}}\n`}`;
  const body = [title, ...paragraphs.map((claims) => claims.map((claim) => block(claim)).join(""))].join("\n");
  return `% Section ${slug}, written by Keraia (${BUILDER_VERSION}). Edits here are not checked.\n${body.includes("\\keraiaU{") ? "% Needs \\usepackage{keraia-unicode} in the preamble.\n" : ""}${body}`;
}

/** Line breaks do not count: an editor may wrap the lines of a manuscript. */
const blockHash = (body: string): Sha256 => sha256(body.replaceAll(/\s+/g, " ").trim());

/** Blocks of a section file that somebody changed after the build, and lines that no claim stands behind. Neither is bound to any evidence. */
export function changedBlocks(section: string): { changed: (ClaimRef & { label: string })[]; added: string[] } {
  const block = /^% keraia c=(\w+) v=(\d+) label=(\w+) h=(sha256:[0-9a-f]{64})\n([^]*?)(?=^% keraia |^[ \t]*$|(?![^]))/gm;
  return {
    changed: [...section.matchAll(block)].filter(([, , , , hash, body]) => blockHash(body!) !== hash).map(([, claim, version, label]) => ({ claim: claim!, version: Number(version), label: label! })),
    added: section.replaceAll(block, "").split("\n").filter((line) => !/^\s*(?:%|$)|^\\section\{Section \d+\}$/.test(line)),
  };
}

function reviewOf(model: DocumentModel, keyOf: (source: SourceId) => string): string {
  const { view, title, sections, summary, removed, withdrawn, context: { disputed, unjudged } } = model;
  const own = sections.flatMap(({ heading, paragraphs }) => [heading, ...paragraphs.flat()]).filter((claim) => claim.review && ownNumbers(claim).length > 0);
  const numbers = new Map(model.evidence.flatMap(({ n, uses }) => uses.map(({ evidence }) => [evidence, n] as const)));
  const reference = (evidence: readonly Ulid[]) => [...new Set(evidence.map((id) => numbers.get(id)!))].map((n) => `\\keraiaref{${n}}`).join("");
  const mark = ({ label, by, handle, flags, premises }: ClaimModel): string =>
    `${premises.length > 0 ? `\\ from ${premises.map((premise) => `\\keraiaclaim{${premise}}`).join(", ")}` : ""}\\keraiamark${by ? `[${by}]` : ""}{${word(label)}}{${handle}}${flags.length > 0 ? `\\keraiaflags{${flags.map(word).join(", ")}}` : ""}`;
  const statement = (claim: ClaimModel): string => {
    const body = runsTex(claim.runs, keyOf, reference, claim.kind === "absence" ? (text) => `\\keraiaauthorial{${text}}` : undefined);
    const colour = COLOURS[claim.label];
    return `${colour ? `\\keraia${colour}{${body}}` : body}${mark(claim)}\n`;
  };
  const counts = Object.entries(summary).filter(([label, count]) => count > 0 && label !== "rejected").map(([label, count]) => `${count} ${word(label)}`).join(", ");
  return `% Written by Keraia (${BUILDER_VERSION}). Every citation, quotation and mark comes from recorded data.
\\documentclass{article}
\\usepackage{keraia-review}
\\usepackage{keraia-unicode}
\\title{${tex(title)}}
\\author{}
\\date{}
\\begin{document}
\\maketitle
\\begin{keraiasummary}
Statements in this document: ${counts || "none"}. ${removed.length === 1 ? "One statement was" : `${removed.length} statements were`} removed after a failed check or by a person${withdrawn.length === 0 ? "" : `, and ${withdrawn.length} more had failed a check before ${withdrawn.length === 1 ? "it was" : "they were"} withdrawn or reworded`}; the build report lists them with the reasons.${disputed.length === 0 ? "" : ` Quotations that the auditor sees taken out of their context: ${disputed.length}.`}${unjudged.length === 0 ? "" : ` Quotations whose context nobody has judged: ${unjudged.length}.`}${own.length === 0 ? "" : ` Statements with numbers that the agent had typed, or computed from data of its own: ${own.length}.`}

A verified statement has a class. D: the kernel compared a quotation with the stored text, or the statement describes a recorded search. M: ${view.auditor.method === "none" ? "a model audited it; this session has no auditing model, so no statement is of this class" : "the auditing model of this session judged that the evidence supports it"}. H: a person signed it. Authorial statements make no claim about a source. Everything else is not verified. The numbers E1, E2 lead to the evidence at the end.
\\end{keraiasummary}
${sections.map(({ heading, paragraphs }, i) => `
\\section{${heading.review ? runsTex(heading.runs, keyOf, () => "") : `Section ${i + 1}`}}
${heading.review ? `\\noindent${mark(heading)}\n` : ""}
${paragraphs.map((claims) => claims.filter(({ review }) => review).map(statement).join("")).filter((text) => text !== "").join("\n")}`).join("")}
\\bibliographystyle{plain}
\\bibliography{review}

`;
}

const VERSIONS = { published: "the published version", accepted: "the accepted manuscript", preprint: "a preprint", unknown: "a version of unknown status" } as const;
const ACCESS = { full_text: "full text", abstract: "abstract only", metadata: "registry record only" } as const;
const RELATIONS = { quotes: "quotation", value: "number", supportedBy: "support" } as const;

/** Null if a text that belongs here is not at hand. */
function evidenceOf({ evidence }: DocumentModel, keyOf: (source: SourceId) => string, redacted: boolean): string | null {
  const entry = ({ n, source, facts, record, text, uses }: EvidenceEntry): string => {
    const hidden = redacted && !facts.redistributable;
    const place = [record.section && `section ${quoted(record.section.label)}`, record.page !== undefined && `page ${record.page}`].filter((part) => part).join(", ");
    const url = facts.finalUrl ?? facts.url;
    const read = `Read: ${VERSIONS[facts.readVersion]} (${ACCESS[facts.access]}), ${tex(facts.readAs)}, ${facts.origin === "web" && url !== undefined ? `${tex(url)}, ` : ""}from ${tex(facts.origin)} on ${facts.fetchedAt.slice(0, facts.origin === "web" ? 19 : 10).replace("T", " at ")}.`;
    const body = hidden ? `This text may not be passed on. Characters ${record.start} to ${record.end} of the extracted text, SHA-256 \\texttt{${record.exactHash.slice(7)}}.` : tex(text!);
    return `\\keraiaevidence{${n}}\\cite{${keyOf(source)}}${place === "" ? "" : `, ${place}`}. ${read}
\\begin{keraiafragment}
${body}
\\end{keraiafragment}
\\noindent Used by ${uses.map(({ claim, relation, words }) => `\\keraiaclaim{${claim}} (${RELATIONS[relation]}${words === undefined ? "" : ` ${quoted(words)}`})`).join(", ")}.
`;
  };
  if (evidence.some(({ text, facts }) => text === undefined && !(redacted && !facts.redistributable))) return null;
  return `\\section*{Evidence}\n${evidence.length === 0 ? "No statement of this document points at a source.\n" : evidence.map(entry).join("\n")}`;
}

// ---- report ----

function reportOf(model: DocumentModel, entries: { source: SourceId; missing: string[] }[], files: OutputFile[]): Record<string, unknown> {
  const { view, ir, sections, statuses, removed, withdrawn, context, titleProblem } = model;
  const all = sections.flatMap(({ slug, heading, paragraphs }) => [heading, ...paragraphs.flat()].map((claim) => ({ slug, claim })));
  const nameOf = ({ claim, version, handle, label, by, reason }: ClaimModel) => ({ claim, version, handle, label, ...(by && { by }), ...(reason && { reason }) });
  const checksOf = (claim: ClaimModel) => {
    const last = new Map<CheckCode, EventData<"check.recorded">>();
    for (const { data } of view.checksOf(claim)) last.set(data.code, data);
    return [...last.values()].map((data) => ({ code: data.code, verdict: data.verdict, ...("reason" in data && { reason: data.reason }), algorithm: data.algorithm, ...(data.flags.length > 0 && { flags: data.flags }) }));
  };
  const glyphs = new Map<string, { handles: Set<string>; sources: Set<SourceId> }>();
  const note = (code: string) => { const found = glyphs.get(code) ?? { handles: new Set<string>(), sources: new Set<SourceId>() }; glyphs.set(code, found); return found; };
  for (const { claim } of all) for (const code of claim.review ? escapeLatex(claim.runs.map((run) => ("text" in run ? run.text : " ")).join("")).missing : []) note(code).handles.add(claim.handle);
  for (const { source, missing } of entries) for (const code of missing) note(code).sources.add(source);
  return {
    format: "keraia/build-report@1", builder: BUILDER_VERSION, algorithms: ALGORITHMS, document: view.document, title: { text: view.title, ...(titleProblem && { reason: titleProblem }) }, branch: view.session, ir: hashJson(ir), policy: view.policyHash,
    claims: all.map(({ slug, claim }) => ({ ...nameOf(claim), section: slug, kind: claim.kind, flags: claim.flags, review: claim.review, clean: claim.clean, missing: statuses.get(claim.claim)!.result.missing ?? [], checks: checksOf(claim) })),
    removed: removed.map((claim) => ({ ...nameOf(claim), text: statuses.get(claim.claim)!.version.content.cm })),
    withdrawn: withdrawn.map((version) => ({ claim: version.claim, version: version.version, handle: view.claims.get(version.claim)!.handle, text: version.content.cm, failed: failuresOf(view, version) })),
    context: { disputed: context.disputed.map(nameOf), unjudged: context.unjudged.map(nameOf) },
    omitted: all.filter(({ claim }) => claim.review && !claim.clean).map(({ claim }) => nameOf(claim)),
    glyphs: [...glyphs].sort(([a], [b]) => (a < b ? -1 : 1)).map(([code, { handles, sources }]) => ({ code, ...(handles.size > 0 && { handles: [...handles] }), ...(sources.size > 0 && { sources: [...sources] }) })),
    obligations: claimObligations(view, statuses.values()),
    search: searchAccount(model),
    files: files.map(({ path, text }) => ({ path, sha256: sha256(text), bytes: text.length })),
  };
}

// ---- command ----

export interface BuildInput {
  /** The session at the head of the branch to build. */
  session: Ulid;
  /** Folder `out/` of the project; the files go into a folder with the name of the document. */
  out: string;
  profile?: Profile;
  command?: CommandId;
}
export interface BuildResult { build: Ulid; ir: Sha256; report: BlobRef; files: { path: string; content: BlobRef }[]; labels: LabelledClaim[]; /** Copies of files that somebody had edited in `out/`. */ kept: string[] }

/** Runs the checks again, assigns missing citation keys, records the results about premises, builds all files, records the build and writes the files. */
export function buildDocument(kernel: Kernel, { session, out, profile = "draft", command }: BuildInput): BuildResult {
  const runtime = kernel.runtime ?? systemRuntime;
  // What holds now decides, not what held when a line was written: the glossary may be shorter, and a source may have been merged into another.
  recheckClaims(kernel, { session });
  recordFacts(kernel, session);
  const draft = draftBuild(kernel, session);
  const folder = join(out, draft.document);
  refuseLinks(folder, [...draft.files.map(({ path }) => path), join("edited", "file")]);
  const stored = {
    files: draft.files.map(({ path, text, label }) => ({ path, content: kernel.blobs.put(text, label) })),
    ir: kernel.blobs.putJson(draft.ir, { class: "public" }), report: kernel.blobs.putJson(draft.report, { class: "public" }),
  };
  const known = viewOf(kernel, session).state.outputs.get(draft.document) ?? new Map<string, ReadonlySet<Sha256>>();
  const event = builtEvent(draft, stored, { build: newUlid(runtime), profile });
  const texts = [...draft.files.map(({ path, text }, i) => ({ path, text, content: stored.files[i]!.content })), { path: "build-report.json", text: kernel.blobs.getText(stored.report), content: stored.report }];
  kernel.ledger.append([event], command);
  return { build: event.data.build, files: stored.files, labels: draft.labels, report: stored.report, ir: stored.ir.sha256, kept: writeFiles(folder, texts, known, runtime.sync) };
}

/**
 * Records the facts that files of a build rest on. They come first, so that a reader of the ledger can build the same
 * files from what stands before the build. Returns whether there were any.
 */
export function recordFacts(kernel: Kernel, session: Ulid): boolean {
  const facts = missingFacts(viewOf(kernel, session), session, kernel.runtime ?? systemRuntime);
  kernel.ledger.append(facts);
  return facts.length > 0;
}

/** What a build at the head of the ledger records and writes. Nothing is stored yet, and the ledger alone decides what is in it. */
export interface BuildDraft {
  document: Slug;
  session: Ulid;
  targets: readonly Target[];
  policy: Sha256;
  ir: DocumentModel["ir"];
  labels: LabelledClaim[];
  files: { path: string; text: string; label: BlobLabel }[];
  report: Record<string, unknown>;
}

export function draftBuild(kernel: Pick<Kernel, "ledger" | "blobs">, session: Ulid, targets: readonly Target[] = TARGETS): BuildDraft {
  const model = documentModel(viewOf(kernel, session));
  const { ir, files, report } = render(model, targets);
  return {
    document: model.view.document, session, targets, policy: model.view.policyHash, ir, report,
    labels: labelsOf(ir, model.statuses),
    files: files.map(({ path, text, sources }) => ({ path, text, label: sources.length > 0 ? { class: "source_text", sources } : { class: "public" } })),
  };
}

/** Every claim of the document with its label, as a build records it. */
export const labelsOf = (ir: DocumentModel["ir"], statuses: DocumentModel["statuses"]): LabelledClaim[] =>
  ir.sections.flatMap(({ heading, paragraphs }) => [heading, ...paragraphs.flatMap(({ claims }) => claims)]).map(({ claim }) => labelledClaim(statuses.get(claim)!));

/** The record of a build whose contents are stored. */
export function builtEvent({ document, session, targets, policy, labels }: BuildDraft, stored: Pick<EventData<"document.built">, "files" | "ir" | "report">, { build, profile }: { build: Ulid; profile: Profile }): NewEvent<"document.built"> {
  return { type: "document.built", actor: KERNEL_ACTOR, session, data: { build, ...stored, labels, document, branch: session, profile, targets: [...targets], policy, algorithms: ALGORITHMS } };
}

function missingFacts(view: DocumentView, session: Ulid, runtime: NonNullable<Kernel["runtime"]>): NewEvent[] {
  const { sources, statuses } = documentModel(view);
  const taken = new Set(view.state.bibkeys.values());
  const keys = sources.filter((source) => !view.state.bibkeys.has(source)).map((source): NewEvent => {
    const key = bibKey(view.source(source).csl, taken);
    taken.add(key);
    return { type: "bibkey.assigned", actor: KERNEL_ACTOR, session, data: { source, key } };
  });
  const premises = [...statuses.values()].flatMap(({ claim, version, premises }): NewEvent[] => {
    if (claim.state === "retracted" || version.content.kind !== "inference") return [];
    const outcome = premiseOutcome(premises);
    const last = view.checksOf(version, "D-PREMISES").at(-1)?.data;
    if (last?.verdict === outcome.verdict && ("reason" in last ? last.reason : undefined) === outcome.reason) return [];
    return [checkEvent(session, version, { ...outcome, code: "D-PREMISES", flags: [], inputs: [] }, runtime)];
  });
  return [...keys, ...premises];
}

/** The paths a build writes. An event may name any other: a ledger can come from somebody else. */
const OWN_PATH = /^(?:sections\/)?[a-z0-9-]+\.(?:tex|bib|sty)$/;

/** A link would lead the builder into a folder that is not its own. */
function refuseLinks(folder: string, paths: readonly string[]): void {
  const places = paths.flatMap((path) => [join(folder, dirname(path)), join(folder, path)]);
  const link = places.find((place) => lstatSync(place, { throwIfNoEntry: false })?.isSymbolicLink());
  if (link) throw new RangeError(`${link} is a link, and a build does not follow links. Remove it and build again.`);
}

/** Writes the files. What somebody changed moves to `edited/` first, because the builder owns these paths; `known` is what earlier builds wrote there. */
function writeFiles(dir: string, files: readonly { path: string; text: string; content: BlobRef }[], known: ReadonlyMap<string, ReadonlySet<Sha256>>, sync: NonNullable<Kernel["runtime"]>["sync"]): string[] {
  const kept: string[] = [];
  const present = new Map(files.map(({ path, content }) => [path, content.sha256]));
  for (const path of new Set([...present.keys(), ...[...known.keys()].filter((path) => OWN_PATH.test(path))])) {
    const target = join(dir, path);
    if (!existsSync(target)) continue;
    const found = sha256(readFileSync(target));
    if (found === present.get(path) || known.get(path)?.has(found) || path === "build-report.json") {
      if (!present.has(path)) rmSync(target);
      continue;
    }
    const copy = join(dir, "edited", `${found.slice(7, 15)}-${basename(path)}`);
    mkdirSync(dirname(copy), { recursive: true });
    renameSync(target, copy);
    kept.push(copy);
  }
  for (const { path, text } of files) {
    ensureDirectory(dirname(join(dir, path)), sync);
    writeFileDurably(join(dir, path), text, sync);
  }
  return kept;
}
