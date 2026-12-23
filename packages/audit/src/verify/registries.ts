// SPDX-License-Identifier: AGPL-3.0-only

// The checks of sources and bibliography entries, computed again from the recorded answers (annex B.15).

import { type AlgorithmId, BibliographyEntry, type CheckCode, type CheckRecord, type LedgerEvent, type RegistryResponse, type Sha256, type SourceId, type TextStructure, WorkManifest, check } from "@keraia/schema";
import type { Pace } from "../bundle/limits.ts";
import { hashJson, jcs } from "@keraia/kernel/core";
import {
  Answers, type CheckDraft, IDENTITY_ALGORITHM, type Question, RETRACTION_ALGORITHM, SNAPSHOT_IDENTITY_ALGORITHM, VERSION_ALGORITHM, cslItem, deriveEntry, deriveSnapshotIdentity, deriveSourceChecks, entryChecks, readAnswer,
} from "@keraia/kernel/registry";
import { type Findings, tryTo } from "./findings.ts";
import type { Texts } from "./texts.ts";

type CheckEvent = LedgerEvent<"check.recorded">;
type Registered = LedgerEvent<"source.registered">["data"];

const FROM_ANSWERS: Partial<Record<CheckCode, AlgorithmId>> = { "D-ID": IDENTITY_ALGORITHM, "D-RETRACT": RETRACTION_ALGORITHM, "D-VERSION": VERSION_ALGORITHM };
const KNOWN: Partial<Record<CheckCode, AlgorithmId>> = { ...FROM_ANSWERS, "D-SNAPSHOT-ID": SNAPSHOT_IDENTITY_ALGORITHM, "D-WEB-ID": "D-WEB-ID@1", "D-ORIGIN": "D-ORIGIN@1" };

/** The entries of a bibliography, as its event names them. */
export function entriesOf({ data }: LedgerEvent<"bibliography.recorded">, texts: Texts): BibliographyEntry[] | undefined {
  const value = texts.json(data.entries);
  return Array.isArray(value) && value.every((entry) => check(BibliographyEntry, entry).ok) ? value as BibliographyEntry[] : undefined;
}

export async function checkRegistries(events: readonly LedgerEvent[], texts: Texts, includesWork: boolean, findings: Findings, pace: Pace, onProgress: (done: number, total: number) => void): Promise<void> {
  const entries = new Map<string, BibliographyEntry[]>();
  const perEntry = new Map<string, CheckEvent[]>();
  const sources = new Map<SourceId, Registered>();
  const identity = new Map<SourceId, CheckEvent>();
  const extracted = new Map<Sha256, Extract<LedgerEvent<"snapshot.extracted">["data"], { outcome: "ok" }>>();
  const stored: LedgerEvent<"snapshot.stored">["data"][] = [];
  const written = new Set<Sha256>();
  const differs = (event: CheckEvent, detail: string) => findings.add("registries", "check_differs", { seq: event.seq, ...("source" in event.data.target && { source: event.data.target.source }), detail: `${event.data.code}: ${detail}` });

  /** Compares a recorded result with the one that its answers give. */
  const compare = (event: CheckEvent, answers: readonly CheckEvent[], derive: (known: Answers) => { draft: CheckDraft | undefined; open: readonly Question[] }) => {
    const responses = answers.flatMap(({ data }) => data.responses ?? []);
    const [known, foreign, absent] = read(responses, texts);
    if (foreign > 0) return differs(event, "an answer among its answers belongs to no question of a check");
    let result: ReturnType<typeof derive> | undefined;
    tryTo(() => { result = derive(known); }, (detail) => differs(event, detail));
    if (!result) return;
    const { draft, open } = result;
    // Nobody was asked about an entry that is not cited, and the result says so.
    const isUnasked = responses.length === 0 && event.data.verdict === "inconclusive";
    if (draft && isSame(event.data, draft) && (open.length === 0 || isUnasked)) return undefined;
    if (absent > 0) return findings.add("registries", "response_missing", { seq: event.seq, detail: `${event.data.code}: ${absent} answers are not in the bundle` });
    return differs(event, open.length > 0 ? "the answers leave a question open" : `the answers give ${draft?.verdict}${draft && "reason" in draft ? ` (${draft.reason})` : ""}`);
  };

  for (const [i, event] of events.entries()) {
    const { type, data } = event;
    if (type === "source.registered") sources.set(data.source, data);
    if (type === "snapshot.extracted" && data.outcome === "ok") extracted.set(data.snapshot, data);
    if (type === "snapshot.stored") stored.push(data);
    if (includesWork && type === "workspace.written") { const hash = texts.contentHash(data.blob); if (hash) written.add(hash); }
    if (includesWork && type === "workspace.observed") for (const hash of observed(data, texts)) written.add(hash);
    if (type === "bibliography.recorded") {
      const list = entriesOf(event, texts);
      if (list) entries.set(data.bibliography, list);
    }
    if (type !== "check.recorded" || event.actor.kind !== "kernel") continue;
    const { target, code, algorithm } = data;
    if (!KNOWN[code]) continue;
    // Its answers belong to other results as well, whatever rule read them.
    if (code === "D-ID" && "source" in target) identity.set(target.source, event);
    if ("bibliography" in target) { const key = `${target.bibliography} ${target.entry}`; perEntry.set(key, [...(perEntry.get(key) ?? []), event]); }
    if (algorithm !== KNOWN[code]) { findings.add("registries", "other_algorithm", { seq: event.seq, detail: algorithm }); continue; }
    if (FROM_ANSWERS[code] && "source" in target) {
      const source = sources.get(target.source);
      if (isFile(target.source)) {
        if (data.verdict !== "inconclusive") differs(event, "a file that is known as no work has nothing to pass or fail");
      } else if (!source) findings.add("registries", "response_missing", { seq: event.seq, source: target.source, detail: "the record of the work is not in the bundle" });
      else {
        const csl = texts.json(source.csl);
        if (csl === undefined) findings.add("registries", "response_missing", { seq: event.seq, source: target.source, detail: "the record of the work is not in the bundle" });
        // Whether there is a later version is asked of the work that D-ID found.
        else compare(event, code === "D-VERSION" ? [...(identity.has(target.source) ? [identity.get(target.source)!] : []), event] : [event], (known) => {
          const checks = deriveSourceChecks({ id: source.source, aliases: source.aliases, csl: cslItem(csl) }, known);
          return { draft: entryChecks(checks).find((draft) => draft.code === code), open: checks[code === "D-ID" ? "identity" : code === "D-RETRACT" ? "retraction" : "version"].open };
        });
      }
    }
    if (code === "D-SNAPSHOT-ID" && "source" in target && target.snapshot) compareText(event, sources.get(target.source), extracted.get(target.snapshot));
    if (code === "D-WEB-ID" && "source" in target) {
      const isRight = isFetched(data, target.snapshot, stored);
      if (isRight !== (data.verdict === "pass") || data.verdict === "fail") differs(event, isRight ? "the page was fetched over TLS" : "no fetch over TLS brought this page");
    }
    if (code === "D-ORIGIN" && "file" in target && data.verdict === "pass" && written.has(target.file)) differs(event, "the agent had written this file");
    if (i % 50 === 0) onProgress(i, events.length);
    await pace.step();
  }

  for (const [bibliography, list] of entries) for (const [entry, { csl }] of list.entries()) {
    const checks = perEntry.get(`${bibliography} ${entry}`) ?? [];
    for (const code of ["D-ID", "D-RETRACT", "D-VERSION"] as const) {
      const found = checks.filter(({ data }) => data.code === code);
      if (found.length !== 1) findings.add("registries", "check_missing", { ...(found[1] && { seq: found[1].seq }), detail: `entry ${entry} has ${found.length} results of ${code}` });
      // What was retracted or published is the work that D-ID found, so its answers belong to all three.
      for (const event of found) if (event.data.algorithm === KNOWN[code]) compare(event, code === "D-ID" ? [event] : [...checks.filter(({ data }) => data.code === "D-ID"), event], (known) => {
        const status = deriveEntry(cslItem(csl), known);
        return { draft: entryChecks(status).find((draft) => draft.code === code), open: status[code === "D-ID" ? "identity" : code === "D-RETRACT" ? "retraction" : "version"].open };
      });
    }
    await pace.step();
  }

  function compareText(event: CheckEvent, source: Registered | undefined, text: Pick<Extract<LedgerEvent<"snapshot.extracted">["data"], { outcome: "ok" }>, "text" | "structure"> | undefined): void {
    if (!source || !text) return differs(event, "the ledger has no text of this work");
    tryTo(() => {
      const [csl, content, structure] = [texts.json(source.csl), texts.text(text.text), texts.json(text.structure) as TextStructure | undefined];
      if (csl === undefined || content === undefined || structure === undefined) return findings.add("registries", "response_missing", { seq: event.seq, source: source.source, detail: "the text is not in the bundle, so nobody can look for the title in it" });
      const { title, author } = cslItem(csl);
      // The name of a file stands where nobody knows the title. It says nothing about the text.
      const { verdict, reason } = deriveSnapshotIdentity({ ids: [source.source, ...source.aliases], titles: title === undefined || /\.pdf$/i.test(title) ? [] : [title], authors: author ?? [] }, { text: content, pages: structure.pages });
      if (verdict !== event.data.verdict || reason !== ("reason" in event.data ? event.data.reason : undefined)) differs(event, `the text gives ${verdict}${reason ? ` (${reason})` : ""}`);
    }, (detail) => differs(event, detail));
  }
}

function read(responses: readonly RegistryResponse[], texts: Texts): [known: Answers, foreign: number, absent: number] {
  const known = new Answers();
  let [foreign, absent] = [0, 0];
  for (const response of responses) {
    const record = response.fetch;
    const body = record.outcome === "undetermined" || !record.body ? undefined : texts.bytes(record.body);
    if (record.outcome !== "undetermined" && !body) absent++;
    const answer = readAnswer(response, body);
    if (answer) known.add(answer);
    else foreign++;
  }
  return [known, foreign, absent];
}

/** A file that nobody could identify. Of the work in it no registry says anything, only of the entry or the title that somebody gave it. */
export const isFile = (source: SourceId): boolean => source.startsWith("file:");

/** `flags` are a set. Which algorithm and which answers there were is compared elsewhere. */
function isSame(recorded: CheckRecord, derived: CheckDraft): boolean {
  const what = (one: CheckRecord | CheckDraft) => jcs({ verdict: one.verdict, reason: ("reason" in one ? one.reason : undefined) ?? null, flags: [...one.flags].sort(), resolved: one.resolved ?? null, reinstated: "reinstated" in one && one.reinstated === true });
  return what(recorded) === what(derived);
}

/** Whether the kernel itself got this page from its address, over TLS all the way. */
function isFetched({ responses = [] }: CheckRecord, snapshot: Sha256 | undefined, stored: readonly LedgerEvent<"snapshot.stored">["data"][]): boolean {
  const [response, ...others] = responses;
  if (!response || others.length > 0 || snapshot === undefined || response.fetch.outcome !== "ok" || response.fetch.sha256 !== snapshot) return false;
  const record = response.fetch;
  const brought = stored.find(({ content, attempts }) => content.sha256 === snapshot && attempts.some((attempt) => hashJson(attempt.fetch) === hashJson(record)));
  return brought !== undefined && [brought.url, brought.finalUrl, record.url, ...record.redirects.map(({ url }) => url)].every((url) => url === undefined || url.startsWith("https:"));
}

function* observed({ manifest, changes }: LedgerEvent<"workspace.observed">["data"], texts: Texts): Generator<Sha256> {
  const files = texts.json(manifest);
  if (check(WorkManifest, files).ok) for (const file of files as WorkManifest) yield file.sha256;
  for (const { after } of changes) { const hash = after && texts.contentHash(after); if (hash) yield hash; }
}
