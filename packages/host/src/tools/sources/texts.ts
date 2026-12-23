// SPDX-License-Identifier: AGPL-3.0-only

// From bytes to fragments, in the steps in which the ledger keeps them: the bytes, then their text together with its
// fragments and with the check that it is the right work. Each step looks at the head first and leaves out what is
// there, so a read that was cut off goes on where it stopped (SRC-01).

import { type ExtractionOutcome, KERNEL_ACTOR, hashJson, jcs, newUlid, sha256 } from "@keraia/kernel/core";
import { extractionProblem, segmentSnapshot } from "@keraia/kernel/document";
import { SNAPSHOT_IDENTITY_ALGORITHM, cslItem, deriveSnapshotIdentity } from "@keraia/kernel/registry";
import type { AlgorithmId, BlobLabel, BlobRef, EventData, ExtractionFailure, Extractor, Sha256, SourceId, TextStructure } from "@keraia/schema";
import type { ReadText } from "@keraia/sources";
import type { HostPorts, Transaction } from "../../ports.ts";
import type { SourceExtractor } from "./extractor.ts";
import { type Copy, type ExtractedText, type FailedExtraction, type SourcesState, copiesOf, isReadable, ofProject, sourceOf, sourcesState } from "./state.ts";

type Stored = EventData<"snapshot.stored">;
export type TextPorts = Pick<HostPorts, "journal" | "blobs" | "steps"> & { readonly extractor: SourceExtractor };
export interface TextLimits { readonly fragmentsPerSnapshot: number }

export interface ExtractionOptions {
  readonly signal: AbortSignal;
  readonly background?: boolean;
  /** A person asks: a text that failed before is tried again. */
  readonly again?: boolean;
}

const WEB_IDENTITY: AlgorithmId = "D-WEB-ID@1";
/** An abstract or a line of metadata is its own text. */
const PLAIN: Extractor = { name: "text", version: "1", params: hashJson({}) };
const PDF_MS = 120_000;
const HTML_MS = 60_000;
/** A PDF with less text than this has none: a scan, or pictures of pages. */
const LEAST_CHARS = 200;

const isPlain = ({ contentType }: Pick<Stored, "contentType">): boolean => contentType.split(";")[0]!.trim().toLowerCase() === "text/plain";

/** Files bytes under a source. Resolves to the source that has them, which may have a new name since. */
export async function fileText(ports: TextPorts, source: SourceId, { bytes, facts, attempts, degraded }: ReadText): Promise<{ source: SourceId; content: Sha256 }> {
  // The network has stored what it fetched. Only what was put together here is new.
  const last = attempts.at(-1)?.fetch;
  const fetched = last?.outcome === "ok" && last.body?.class === "source_text" && last.bytes === bytes.length && last.sha256 === sha256(bytes) ? last.body : undefined;
  const content = fetched ?? await ports.blobs.store(bytes, { class: "source_text", sources: [source] });
  await ports.steps.reach("read.fetched");
  const { value } = await ports.journal.record((tx) => {
    const state = tx.of(sourcesState);
    const owner = sourceOf(state, source)?.id ?? source;
    if (!copiesOf(state, owner).some(({ facts: known }) => known.content.sha256 === content.sha256)) {
      tx.append(ofProject({ type: "snapshot.stored", actor: KERNEL_ACTOR, data: { content, ...facts, source: owner, attempts, ...(degraded && { degraded }) } }));
    }
    return { source: owner, content: content.sha256 };
  });
  await ports.steps.reach("read.stored");
  return value;
}

/** Makes the fragments of a stored copy, if it has none. Says why there are none, or nothing when it can be read. */
export async function openText(ports: TextPorts, limits: TextLimits, place: { source: SourceId; content: Sha256 }, options: ExtractionOptions): Promise<ExtractionFailure | "other_work" | undefined> {
  const { copy, text, failures } = ports.journal.read((state) => {
    const sources = state.of(sourcesState);
    const found = findCopy(sources, place);
    if (!found) throw new Error("the copy is not in the ledger");
    return { copy: { ...found }, text: sources.texts.get(place.content), failures: sources.failures.get(place.content) ?? [] };
  });
  const again = text?.unsandboxed === true && !triedBy(ports.extractor).has(place.content) && await ports.extractor.isSandboxed?.() === true;
  if (copy.fragments === undefined || again) {
    const extractor = await ports.extractor.identity?.();
    const failure = failures.find((one) => isSame(one.extractor, extractor));
    if (failure && !text && !options.again) return failure.reason;
    const outcome = text && !again ? undefined : isPlain(copy.facts) ? asWritten(await ports.blobs.read(copy.facts.content)) : await extract(ports, copy, options);
    // Not before it has answered: a read that somebody has cancelled is none.
    if (again) triedBy(ports.extractor).add(place.content);
    if (outcome && !outcome.ok && !text) {
      await ports.journal.record((tx) => { fail(tx, place.content, outcome.reason, outcome.reason === "worker_unavailable" ? undefined : extractor); });
      return outcome.reason;
    }
    // If it cannot be read again, the text stays what it was, with its mark.
    const fresh = outcome?.ok ? await storeText(ports, copy.source, outcome) : undefined;
    await ports.steps.reach("read.extracted");
    const { value } = await ports.journal.record((tx) => segment(tx, limits, place, fresh, extractor));
    if (value) return value;
    await ports.steps.reach("read.segmented");
  }
  return ports.journal.read((state) => {
    const sources = state.of(sourcesState);
    return isReadable(sources, findCopy(sources, place)!) ? undefined : "other_work";
  });
}

/** Copies that this extractor was asked to read again. One try is enough for the life of a server. */
const readAgain = new WeakMap<object, Set<Sha256>>();
function triedBy(extractor: SourceExtractor): Set<Sha256> {
  const tried = readAgain.get(extractor) ?? new Set();
  readAgain.set(extractor, tried);
  return tried;
}

const isSame = (a: Extractor | undefined, b: Extractor | undefined): boolean => a !== undefined && b !== undefined && a.name === b.name && a.version === b.version;

/** Kept, so that nobody tries this again without need. That there was no worker is said once. */
function fail(tx: Transaction, snapshot: Sha256, reason: ExtractionFailure, extractor: Extractor | undefined): void {
  const { texts, failures } = tx.of(sourcesState);
  const last: FailedExtraction | undefined = failures.get(snapshot)?.at(-1);
  if (texts.has(snapshot) || (extractor === undefined && last?.reason === reason)) return;
  tx.append(ofProject({ type: "snapshot.extracted", actor: KERNEL_ACTOR, data: { snapshot, outcome: "failed", reason, ...(extractor && { extractor }) } }));
}

const findCopy = (state: Readonly<SourcesState>, { source, content }: { source: SourceId; content: Sha256 }): Copy | undefined =>
  copiesOf(state, sourceOf(state, source)?.id ?? source).find(({ facts }) => facts.content.sha256 === content);

async function extract({ extractor, blobs }: TextPorts, { facts }: Copy, { signal, background }: ExtractionOptions): Promise<ExtractionOutcome> {
  const format = facts.contentType.split(";")[0]!.trim().toLowerCase() === "application/pdf" ? "pdf" : facts.origin === "oa:arxiv-html" ? "arxiv_html" : "html";
  const outcome = await extractor.extract({ format, bytes: await blobs.read(facts.content), deadlineMs: format === "pdf" ? PDF_MS : HTML_MS, signal, ...(background && { background }) });
  if (signal.aborted) throw signal.reason as Error;
  // The kernel divides nothing that fails this, and by then it would be a fault of the server.
  if (outcome.ok && extractionProblem(outcome.result) !== null) return { ok: false, reason: "invalid_output" };
  if (outcome.ok && outcome.result.text.trim().length < (format === "pdf" ? LEAST_CHARS : 1)) return { ok: false, reason: "unsupported" };
  return outcome;
}

/** The text of a record of a registry. Control characters would break offsets and screens, so a space stands for each. */
function asWritten(bytes: Uint8Array): ExtractionOutcome {
  const text = new TextDecoder().decode(bytes).normalize("NFC").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, " ");
  return { ok: true, result: { text, pages: [], sections: [], references: null, citations: [], extractor: PLAIN } };
}

type Text = Omit<ExtractedText, "snapshot" | "outcome">;

async function storeText({ blobs }: TextPorts, source: SourceId, { result: { text, extractor, hidden, pages, sections, references, citations }, unsandboxed }: ExtractionOutcome & { ok: true }): Promise<Text> {
  const label: BlobLabel = { class: "source_text", sources: [source] };
  return { text: await blobs.store(text, label), structure: await blobs.store(jcs({ pages, sections, references, citations } satisfies TextStructure), label), extractor, ...(hidden && { hidden }), ...(unsandboxed && { unsandboxed }) };
}

/** The text, its fragments and the check in one command: a text without its fragments would look finished. */
function segment(tx: Transaction, limits: TextLimits, place: { source: SourceId; content: Sha256 }, fresh: Text | undefined, extractor: Extractor | undefined): ExtractionFailure | undefined {
  const state = tx.of(sourcesState);
  const copy = findCopy(state, place)!;
  const known = state.texts.get(place.content);
  // The file was read again, in a sandbox this time.
  const safer = known?.unsandboxed && fresh && !fresh.unsandboxed ? fresh : undefined;
  if (copy.fragments && !safer) return undefined;
  const { facts, source } = copy;
  const found = safer ?? known ?? fresh!;
  // The same bytes may be filed under another work as well. What is cut out here is of this one.
  const own = (ref: BlobRef): BlobRef => ({ sha256: ref.sha256, class: "source_text", sources: [source] });
  const [text, structure] = [own(found.text), own(found.structure)];
  if (copy.fragments && found.text.sha256 === known!.text.sha256 && found.structure.sha256 === known!.structure.sha256) {
    tx.append(ofProject({ type: "snapshot.extracted", actor: KERNEL_ACTOR, data: { snapshot: place.content, outcome: "ok", ...found, text, structure } }));
    return undefined;
  }
  const table = segmentSnapshot(tx.kernel.blobs, { snapshot: place.content, text, structure, access: facts.access }, tx.kernel.runtime);
  if (table.data.fragments.length > limits.fragmentsPerSnapshot) {
    fail(tx, place.content, "too_large", extractor);
    return "too_large";
  }
  // A table of fragments belongs to whoever filed the bytes last.
  const isLast = state.filed.get(place.content) === copy;
  if (!isLast) tx.append(ofProject({ type: "snapshot.stored", actor: KERNEL_ACTOR, data: { ...facts, attempts: [] } }));
  if (!known || safer || (!isLast && known.hidden)) tx.append(ofProject({ type: "snapshot.extracted", actor: KERNEL_ACTOR, data: { snapshot: place.content, outcome: "ok", ...found, text, structure } }));
  tx.append(ofProject(table));
  if (facts.origin === "web") checkPage(tx, copy);
  else if (!facts.origin.startsWith("registry:")) checkWork(tx, state.sources.get(source)!.facts, source, place.content, { text, structure });
  return undefined;
}

/** D-WEB-ID: the kernel itself has fetched this from its address over TLS, and it is on record where the way led. */
function checkPage(tx: Transaction, { source, facts: { content, url, finalUrl }, record }: Copy): void {
  const isSecure = [url, ...(record?.redirects ?? []).map((redirect) => redirect.url), finalUrl].every((one) => one?.startsWith("https:"));
  const facts = { check: newUlid(tx.kernel.runtime), target: { source, snapshot: content.sha256 }, code: "D-WEB-ID" as const, algorithm: WEB_IDENTITY, inputs: [], responses: record ? [{ registry: "web", fetch: record }] : [], flags: [] };
  tx.append(ofProject({ type: "check.recorded", actor: KERNEL_ACTOR, data: record && isSecure ? { ...facts, verdict: "pass" } : { ...facts, verdict: "inconclusive", reason: record ? "no_tls" : "redirects_missing" } }));
}

type Work = Pick<EventData<"source.registered">, "source" | "aliases" | "csl">;

/** Whether a text is this work, by its title and the ID that is printed on it. */
export function compareText({ kernel: { blobs } }: Transaction, work: Work, { text, structure }: Pick<Text, "text" | "structure">): ReturnType<typeof deriveSnapshotIdentity> {
  const csl = cslItem(blobs.getJson(work.csl));
  return deriveSnapshotIdentity(
    // The name of a file stands where nobody knows the title. It says nothing about the text.
    { ids: [work.source, ...work.aliases], titles: csl.title === undefined || /\.pdf$/i.test(csl.title) ? [] : [csl.title], authors: csl.author ?? [] },
    { text: blobs.getText(text), pages: (blobs.getJson(structure) as TextStructure).pages },
  );
}

/** D-SNAPSHOT-ID: whether the file is the work it is filed under. */
export function checkWork(tx: Transaction, work: Work, source: SourceId, snapshot: Sha256, texts: Pick<Text, "text" | "structure">): void {
  const { verdict, reason = "title_not_in_text" } = compareText(tx, work, texts);
  const facts = { check: newUlid(tx.kernel.runtime), target: { source, snapshot }, code: "D-SNAPSHOT-ID" as const, algorithm: SNAPSHOT_IDENTITY_ALGORITHM, inputs: [texts.text], responses: [], flags: [] };
  tx.append(ofProject({ type: "check.recorded", actor: KERNEL_ACTOR, data: verdict === "pass" ? { ...facts, verdict } : { ...facts, verdict, reason } }));
}
