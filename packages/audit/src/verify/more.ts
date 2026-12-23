// SPDX-License-Identifier: AGPL-3.0-only

// What a reader can add to a bundle: the checked file, his own copies of the texts, and the registries as they are now
// (docs/bundle-format.md, section 11). Nothing of it happens without being asked for.

import { readFileSync, statSync } from "node:fs";
import type { AlgorithmId, BibliographyEntry, BundleHead, EventData, LedgerEvent, Sha256, SourceId, TextStructure } from "@keraia/schema";
import { LIMITS, type Pace } from "../bundle/limits.ts";
import { type TextExtractor, hashJson, jcs, sha256 } from "@keraia/kernel/core";
import { type Answer, Answers, type EntryStatus, type Notice, type Question, cslItem, deriveEntry, deriveSourceChecks, entryChecks, readAnswer } from "@keraia/kernel/registry";
import type { Findings } from "./findings.ts";
import { entriesOf, isFile } from "./registries.ts";
import type { Texts } from "./texts.ts";

// ---- 11.1: the checked file ----

/** Reads the file of a bibliography. `@keraia/sources` has it. */
export interface BibliographyPort {
  readonly parser: AlgorithmId;
  read(file: { readonly path: string; readonly content: Uint8Array }, open: (path: string) => Uint8Array | undefined): { readonly facts: Omit<EventData<"bibliography.recorded">, "bibliography" | "entries">; readonly entries: readonly BibliographyEntry[] };
}
export interface CheckedFile { readonly path: string; readonly content: Uint8Array; /** Gives the files that a `.tex` names. */ readonly open?: (path: string) => Uint8Array | undefined; readonly bibliography?: BibliographyPort }

export function checkInput(events: readonly LedgerEvent[], head: Extract<BundleHead, { profile: "check-bib" }>, { path, content, open = () => undefined, bibliography: port }: CheckedFile, texts: Texts, findings: Findings): void {
  if (sha256(content) !== head.bibliography.file) return findings.add("input", "other_file", { detail: `the bundle is about a file with the hash ${head.bibliography.file}` });
  const event = events.find(({ type }) => type === "bibliography.recorded") as LedgerEvent<"bibliography.recorded">;
  const { bibliography: _id, entries: _entries, ...facts } = event.data;
  if (port?.parser !== facts.parser) return findings.add("input", "parser_missing", { seq: event.seq, detail: `the file was read by ${facts.parser}` });
  const again = port.read({ path, content }, open);
  if (jcs(again.facts) !== jcs(facts) || jcs(again.entries) !== jcs(entriesOf(event, texts) ?? null)) findings.add("input", "entries_differ", { seq: event.seq, detail: "the file has other entries, citations or problems than the bundle says" });
}

// ---- 11.3: own copies ----

export interface OwnCopies { readonly files: readonly string[]; readonly extractor?: TextExtractor }

/** Takes what is missing in the bundle from files of the reader, by their hashes. Returns the paths of those that match nothing. */
export async function takeCopies(events: readonly LedgerEvent[], named: ReadonlySet<Sha256>, { files, extractor }: OwnCopies, texts: Texts, pace: Pace): Promise<string[]> {
  const ignored: string[] = [];
  const stored = new Map(events.flatMap(({ type, data }) => (type === "snapshot.stored" ? [[data.content.sha256, data] as const] : [])));
  for (const path of files) {
    const bytes = readWhole(path);
    const hash = bytes && sha256(bytes);
    if (!hash || !named.has(hash)) { ignored.push(path); continue; }
    texts.own.set(hash, bytes);
    // From the same file the same program takes the same text.
    const format = formatOf(stored.get(hash));
    const wanted = events.flatMap(({ type, data }) => (type === "snapshot.extracted" && data.outcome === "ok" && data.snapshot === hash && texts.size(data.text.sha256) === undefined ? [data] : []));
    if (!extractor || !format || wanted.length === 0) continue;
    const taken = await extractor.extract({ format, bytes, deadlineMs: 120_000 });
    if (!taken.ok) continue;
    const { text, pages, sections, references, citations, extractor: program } = taken.result;
    const structure = { pages, sections, references, citations } satisfies TextStructure;
    for (const data of wanted) {
      if (jcs(data.extractor) !== jcs(program) || sha256(text) !== data.text.sha256 || hashJson(structure) !== data.structure.sha256) continue;
      texts.own.set(data.text.sha256, Buffer.from(text));
      texts.own.set(data.structure.sha256, Buffer.from(jcs(structure)));
    }
    await pace.step();
  }
  return ignored;
}

/** A copy of a paper, and not whatever the name may lead to: a pipe would never end. */
function readWhole(path: string): Uint8Array | undefined {
  const stats = statSync(path);
  return stats.isFile() && stats.size <= 8 * LIMITS.parsed ? readFileSync(path) : undefined;
}

/** As the host chooses it. What is only text was not extracted by any program. */
function formatOf(snapshot: EventData<"snapshot.stored"> | undefined): "pdf" | "arxiv_html" | "html" | undefined {
  if (!snapshot || snapshot.origin.startsWith("registry:")) return undefined;
  return snapshot.contentType.split(";")[0]!.trim().toLowerCase() === "application/pdf" ? "pdf" : snapshot.origin === "oa:arxiv-html" ? "arxiv_html" : "html";
}

// ---- 11.2: the registries now ----

/** Asks a registry now. Silence is an answer with `silence`; it rejects only if it was aborted. */
export interface RegistryPort { ask(question: Question, signal?: AbortSignal): Promise<Answer> }

type CheckEvent = LedgerEvent<"check.recorded">;
type Status = Pick<EntryStatus, "identity" | "retraction" | "version">;

/** Everything that has recorded results, with a way to derive them from other answers. */
function subjectsOf(events: readonly LedgerEvent[], texts: Texts): { source?: SourceId; name: string; checks: CheckEvent[]; derive: (known: Answers) => Status }[] {
  const recorded = new Map<string, CheckEvent[]>();
  for (const event of events) if (event.type === "check.recorded" && event.actor.kind === "kernel" && ["D-ID", "D-RETRACT", "D-VERSION"].includes(event.data.code)) {
    const { target } = event.data;
    const key = "source" in target ? target.source : "bibliography" in target ? `${target.bibliography} ${target.entry}` : undefined;
    // The last result is the one that somebody may rely on.
    if (key) recorded.set(key, [...(recorded.get(key) ?? []).filter(({ data }) => data.code !== event.data.code), event]);
  }
  return events.flatMap((event): ReturnType<typeof subjectsOf> => {
    if (event.type === "source.registered") {
      const { source, aliases, csl } = event.data;
      const checks = recorded.get(source);
      const record = texts.json(csl);
      return checks && record && !isFile(source) ? [{ source, name: source, checks, derive: (known: Answers) => deriveSourceChecks({ id: source, aliases, csl: cslItem(record) }, known) }] : [];
    }
    if (event.type === "bibliography.recorded") return (entriesOf(event, texts) ?? []).flatMap(({ key, csl }, i) => {
      const checks = recorded.get(`${event.data.bibliography} ${i}`);
      // Nobody asked about entries that the paper does not cite.
      return checks?.some(({ data }) => (data.responses ?? []).length > 0) ? [{ name: `entry ${i + 1} (${key})`, checks, derive: (known: Answers) => deriveEntry(cslItem(csl), known) }] : [];
    });
    return [];
  });
}

/** More rounds than any derivation has steps, so that a registry that never comes to an end cannot hold the reader. */
const MOST_ROUNDS = 50;

export async function checkOnline(events: readonly LedgerEvent[], texts: Texts, port: RegistryPort, findings: Findings, { signal, onProgress }: { signal: AbortSignal | undefined; onProgress: (done: number, total: number) => void }): Promise<void> {
  const subjects = subjectsOf(events, texts);
  // Several works are often answered by one record, so the answers are kept for all.
  const now = new Answers();
  for (const [done, { source, name, checks, derive }] of subjects.entries()) {
    let status = derive(now);
    const openOf = ({ identity, retraction, version }: Status) => [...identity.open, ...retraction.open, ...version.open];
    for (let round = 0, open = openOf(status); open.length > 0 && round < MOST_ROUNDS; round++, open = openOf(status)) {
      for (const question of new Map(open.map((one) => [jcs(one), one])).values()) now.add(await port.ask(question, signal));
      status = derive(now);
    }
    signal?.throwIfAborted();
    const then = new Answers(checks.flatMap(({ data }) => (data.responses ?? []).flatMap((response) => readAnswer(response, "body" in response.fetch && response.fetch.body ? texts.bytes(response.fetch.body) : undefined) ?? [])));
    const earlier = derive(then);
    for (const event of checks) compareNow(event, status, earlier, { ...(source && { source }), name }, findings);
    onProgress(done + 1, subjects.length);
  }
}

const OVER: ReadonlySet<Notice["effect"]> = new Set<Notice["effect"]>(["retracted", "withdrawn"]);

/** Tells what cannot have been true then from what time explains. */
function compareNow({ seq, ts, data }: CheckEvent, status: Status, earlier: Status, { source, name }: { source?: SourceId; name: string }, findings: Findings): void {
  const all = entryChecks(status);
  const fresh = all.find(({ code }) => code === data.code)!;
  const [was, is] = [data, fresh].map((one) => ({ verdict: one.verdict, reason: ("reason" in one ? one.reason : undefined) ?? null }));
  const add = (code: "contradiction" | "new_information" | "no_answer", detail: string) => findings.add("online", code, { seq, ...(source && { source }), detail: `${name}, ${data.code}: ${detail}` });
  const answeredAt = (data.responses ?? []).map((response) => response.fetch.at).sort().at(-1) ?? ts;
  if (data.code === "D-RETRACT") {
    const known = new Set(earlier.retraction.notices.map(({ effect, doi }) => jcs([effect, doi ?? null])));
    for (const { effect, doi, date } of status.retraction.notices) {
      if (!OVER.has(effect) || known.has(jcs([effect, doi ?? null])) || earlier.retraction.notices.some((notice) => notice.effect === effect)) continue;
      // Without a day nobody can say whether the registry knew it then.
      return add(date !== undefined && date.length >= 10 && date < answeredAt.slice(0, date.length) ? "contradiction" : "new_information", `${effect}${date ? ` on ${date}` : ""}, and the bundle does not say so`);
    }
  }
  // Without an answer about the work itself nothing can be said about its notices and versions either.
  if (is!.verdict === "inconclusive") for (const one of [fresh, ...all]) if ("reason" in one && one.verdict === "inconclusive" && SILENCE.has(one.reason)) return add("no_answer", `no answer now (${one.reason})`);
  if (jcs(was) === jcs(is)) return;
  const said = `the bundle says ${was!.verdict}${was!.reason ? ` (${was!.reason})` : ""}, and the registries now give ${is!.verdict}${is!.reason ? ` (${is!.reason})` : ""}`;
  add(data.code === "D-ID" && was!.verdict === "pass" && is!.reason === "identifier_not_found" ? "contradiction" : "new_information", said);
}

const SILENCE: ReadonlySet<string> = new Set(["offline", "timeout", "registry_unavailable"]);
