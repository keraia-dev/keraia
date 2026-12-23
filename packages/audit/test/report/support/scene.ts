// SPDX-License-Identifier: AGPL-3.0-only

// Projects whose reports the tests read: written with the commands of the kernel, and turned into what a bundle has.

import { type BibliographyEntry, type BundleHead, type CheckReason, type EventData, type ExcludedBlob, GUARANTEES, GUARANTEES_VERSION, type Handle, type LedgerEvent, type NewEvent, type RedactedEvent, type Sha256, type Ulid } from "@keraia/schema";
import { hashJson, redactEvent } from "../../../../kernel/src/core/index.ts";
import { buildDocument, readFrom } from "../../../../kernel/src/document/index.ts";
import type { ReportInput } from "../../../src/report/index.ts";
import { Desk, KERNEL, PERSON, auditor } from "../../../../kernel/test/document/support/desk.ts";
import { RESULTS, SECRET, WHOLE } from "../../../../kernel/test/document/support/example.ts";

const ZERO: Sha256 = `sha256:${"0".repeat(64)}`;
const guarantees = { id: GUARANTEES_VERSION, entries: [...GUARANTEES], sha256: hashJson(GUARANTEES) };
const included = { chat: false, modelTraffic: false, work: false };

/** What a bundle of the present state would give the report; `closed` are the sources whose texts it may not carry. */
export function draftInput(desk: Desk, { closed = [], release }: { closed?: string[]; release?: Ulid } = {}): ReportInput {
  const { events } = desk.ledger;
  const read = readFrom(desk.blobs);
  const classes = new Map<Sha256, ExcludedBlob["blob"]>();
  (function find(value: unknown): void {
    if (typeof value !== "object" || value === null) return;
    if ("sha256" in value && "class" in value) classes.set((value as ExcludedBlob["blob"]).sha256, value as ExcludedBlob["blob"]);
    Object.values(value).forEach(find);
  })(events.map(({ data }) => data));
  const excluded = [...classes.values()].flatMap((blob): ExcludedBlob[] =>
    (blob.class !== "public" && blob.class !== "source_text" ? [{ blob, reason: "not_selected" }] : blob.class === "source_text" && blob.sources.some((source) => closed.includes(source)) ? [{ blob, reason: "not_redistributable" }] : [])).sort((a, b) => (a.blob.sha256 < b.blob.sha256 ? -1 : 1));
  const built = events.findLast((event) => event.type === "document.built")!;
  const last = events.at(-1)!;
  const common = {
    format: "bundle@1.1", head: { seq: last.seq, hash: last.hash }, algorithms: ["D-ID@1", "D-NUM@1", "label@1"], report: "report@1", guarantees, sandbox: "active" as const, included,
    document: { slug: "review", id: built.doc!, hash: built.data.ir.sha256, build: built.data.build, branch: desk.session },
  };
  const signed = events.findLast((event) => event.type === "release.signed");
  const head: BundleHead = release === undefined ? { ...common, profile: "draft" } : { ...common, profile: "release", release: { id: release, signed: signed!.hash } };
  // As an exporter would do by mistake, it hands out every text it has, also those that the bundle leaves out. Private ones it must not even be asked for.
  return { head, events, excluded, text: (sha256) => {
    const blob = classes.get(sha256);
    if (blob && blob.class !== "public" && blob.class !== "source_text") throw new Error(`the report asked for a private file: ${blob.class}`);
    return read(blob ?? { sha256, class: "public" });
  } };
}

const WEB = "The page of the project says that its corpus was cleaned twice by hand, and that the second pass removed about one line in ninety, which the authors had not expected at that point. It gives no table and names no date for either pass, and it asks its readers to report what is still wrong with the lines that were kept.";
const RETRACTED = "In this trial the new method reduced the error by 40% on every data set, and the authors report that the effect was the same in all of the subgroups that they looked at after the end of the trial. They do not say how the subgroups were chosen, and the raw data are not available from them on request.";
const paper = (title: string, family: string, year: number, container?: string) => ({ type: "article-journal", title, author: [{ family, given: "A." }], issued: { "date-parts": [[year]] }, ...(container && { "container-title": container }) });

/** An audit as the host writes it: verdicts and ten planted errors, seven of them caught. */
function audit(desk: Desk, planned: readonly [Handle, "pass" | "fail" | "inconclusive", CheckReason?][]): Map<Handle, Ulid> {
  const id = desk.id();
  const { session } = desk;
  const claims = planned.map(([handle]) => { const { current } = desk.view.claim(handle)!; return { claim: current.claim, version: current.version }; });
  desk.record({ type: "audit.started", actor: KERNEL, session, data: { audit: id, document: "review", trigger: "submit", seed: ZERO, auditor: desk.view.auditor, claims, probes: 10 } });
  const given = new Map(planned.map(([handle, verdict, reason], i) => {
    const check = desk.id();
    const common = { check, target: claims[i]!, code: "M-SUPPORT-AUDIT" as const, algorithm: "support@1", inputs: [], flags: [] };
    desk.record({ type: "check.recorded", actor: auditor(), session, data: verdict === "pass" ? { ...common, verdict } : { ...common, verdict, reason: reason ?? (verdict === "fail" ? "not_supported" : "cannot_determine") } });
    return [handle, check];
  }));
  for (let i = 0; i < 10; i++) desk.record({ type: "probe.recorded", actor: auditor(), session, data: { probe: desk.id(), audit: id, kind: "number_swap", of: claims[0]!, statement: "It gains 5%.", fragments: [desk.id()], verdict: i < 7 ? "fail" : "pass" } });
  const count = (verdict: string) => planned.filter((plan) => plan[1] === verdict).length;
  desk.record({ type: "audit.completed", actor: KERNEL, session, data: { audit: id, outcome: "completed", verdicts: { pass: count("pass"), fail: count("fail"), inconclusive: count("inconclusive") }, probes: { total: 10, caught: 7, low: "0.3475", high: "0.9333" }, gap: { checkerPassed: 2, auditorFailed: 1 } } });
  return given;
}

/** A quotation is a whole sentence, and it has to stand somewhere in its passage. */
const PASSAGE = `${RESULTS} Nobody has tried it on longer questions.`;

/** A draft with a sentence of every label, a closed source, a web page, a retracted paper, and decisions of every kind. */
export function scene() {
  const desk = new Desk({ auditor: true, title: "Retrieval and factuality" });
  const { session } = desk;
  const [open] = desk.paper({ text: PASSAGE, section: "results", structure: { pages: [[0, [...PASSAGE].length]] } }) as [Handle];
  const [closed] = desk.paper({ id: "doi:10.1000/closed", text: SECRET, redistributable: false, csl: paper("A closed article", "\u00d6ster", 2021, "Journal of Closed Results") }) as [Handle];
  const [web] = desk.paper({ id: "url:https://corpus.example.org/about", origin: "web", text: WEB, csl: { type: "webpage", title: "About the corpus" }, hidden: true, stored: { url: "https://corpus.example.org/about", finalUrl: "https://corpus.example.org/about?lang=en" } }) as [Handle];
  const [withdrawn] = desk.paper({ id: "doi:10.1000/withdrawn", text: RETRACTED, csl: paper("A trial of the new method", "Marsh", 2018), checks: { "D-RETRACT": "retracted" } }) as [Handle];
  const trace = desk.search("retrieval for chemistry", ["openalex", "dblp"], ["openalex"]);
  const { lines } = desk.write([
    `{q} [[${open} ${WHOLE}]]`,
    `Dense retrieval gains [[${open} = "9%-19%"]] on open data [[${open}]] [[${closed} "nothing of its text may be passed on"]].`,
    `It never fails [[${open}]].`,
    `It gains 77% [[${open}]].`,
    `The gain holds for passages of any length [[${open} "holds for it in every one of the settings"]].`,
    "",
    "We think that this matters for every review that is written with a model.",
    `{n ${trace}} retrieval for chemistry exams`,
    `The effect vanishes at scale [[${closed}]].`,
    `One line in ninety was removed by the second pass [[${web} "the second pass removed about one line in ninety"]].`,
    `The new method reduced the error by 40% [[${withdrawn} "reduced the error by 40% on every data set"]].`,
  ].join("\n"));
  const at = (line: number) => lines.find((report) => report.line === line)!.handle!;
  const claims = { quote: at(1), value: at(2), refuted: at(3), typed: at(4), against: at(5), authorial: at(7), absence: at(8), waiting: at(9), web: at(10), retracted: at(11) };
  for (const claim of [claims.value, claims.against]) desk.verdict(claim, "M-SUPPORT-CHECK", "pass");
  desk.override(claims.retracted, "D-RETRACT", "doi:10.1000/withdrawn", "retracted");
  const verdicts = audit(desk, [[claims.value, "pass"], [claims.refuted, "fail"], [claims.against, "fail", "partially_supported"], [claims.waiting, "inconclusive"], [claims.web, "pass"], [claims.retracted, "pass"]]);
  desk.signAgainst(claims.against, verdicts.get(claims.against)!);
  desk.decide(claims.authorial, "sign");
  const limits = desk.write([`{i ${claims.quote}} So it is worth a try.`, "Nobody has measured the costs.", "The costs were not counted here.", "The authors of the tools were asked."].join("\n"), { section: "limits", title: "Limits" }).lines;
  const [inference, first, dropped, disliked] = limits.filter(({ handle }) => handle).slice(-4).map(({ handle }) => handle!) as [Handle, Handle, Handle, Handle];
  desk.decide(inference, "accept_unverified");
  desk.revise(first, "Nobody has measured the costs of the index.");
  desk.decide(dropped, "retract");
  desk.decide(disliked, "reject");
  buildDocument(desk, { session, out: desk.project.paths.out });
  return { desk, open, closed, claims: { ...claims, inference, revised: first, dropped, disliked }, input: draftInput(desk, { closed: ["doi:10.1000/closed"] }) };
}

/** The same document with a signed release: a sample that a person looked at, an obligation that was accepted, and a statement. */
export function released() {
  const { desk, claims } = scene();
  const { session } = desk;
  const refOf = (handle: Handle) => { const { current } = desk.view.claim(handle)!; return { claim: current.claim, version: current.version }; };
  const [release, sampled] = [desk.id(), refOf(claims.value)];
  desk.record({ type: "release.started", actor: KERNEL, session, data: { release, document: "review" } }, { type: "release.sampled", actor: KERNEL, session, data: { release, seed: ZERO, population: [sampled, refOf(claims.web)], claims: [sampled] } });
  desk.decide(claims.value, "sign");
  const obligation = { code: "weak_auditor" as const, probes: { caught: 7, total: 10 } };
  desk.record({ type: "human.decided", actor: PERSON, session, data: { decision: "acknowledge", release, obligation, reason: "The next audit is planned." } });
  const decision = (handle: Handle) => desk.view.decisionsOn(desk.view.claim(handle)!.current).at(-1)!.hash;
  const acknowledged = desk.ledger.events.findLast((event) => event.type === "human.decided" && event.data.decision === "acknowledge")!.hash;
  buildDocument(desk, { session, out: desk.project.paths.out, profile: "release" });
  const built = desk.ledger.events.findLast((event) => event.type === "document.built")!.data;
  desk.record({ type: "release.signed", actor: { kind: "human", username: "reader", display: "R. Eader" }, session, data: { release, document: "review", ir: built.ir.sha256, build: built.build, statement: {
    authorial: [refOf(claims.authorial)], acceptedUnverified: [refOf(claims.inference)], signed: [{ ...refOf(claims.value), decision: decision(claims.value) }],
    signedAgainstAuditor: [{ ...refOf(claims.against), decision: decision(claims.against), against: desk.id(), reason: "The table says so." }], overrides: [decision(claims.retracted)],
    acknowledged: [{ obligation, decision: acknowledged }], rejected: [], retracted: [{ ...refOf(claims.dropped), decision: decision(claims.dropped) }],
    webSources: [{ source: "url:https://corpus.example.org/about", url: "https://corpus.example.org/about?lang=en", fetchedAt: "2026-12-03T10:00:00.000Z" }], glossaryTerms: [{ term: "GPT-4", claims: [refOf(claims.authorial)] }],
  } } });
  return { desk, claims, release, input: draftInput(desk, { closed: ["doi:10.1000/closed"], release }) };
}

/** Three entries of a bibliography: one confirmed, one retracted, one that nobody could decide. */
export function bibliography(entries: BibliographyEntry[] = [
  { key: "karpukhin2020", csl: { ...paper("Dense Passage Retrieval", "Karpukhin", 2020), DOI: "10.1000/dense" } },
  { key: "marsh2018", csl: paper("A trial of the new method", "Marsh", 2018) }, { key: "", csl: { type: "book" } },
]): ReportInput {
  const desk = new Desk();
  const bibliography = desk.id();
  const blob = desk.blobs.putJson(entries, { class: "public" });
  const asked = (outcome: "ok" | "undetermined") => ({ registry: outcome === "ok" ? "crossref" : "dblp", fetch: { method: "GET" as const, url: "https://api.example.org/", at: "2026-12-03T10:00:00.000Z", redirects: [], cached: false, ...(outcome === "ok" ? { outcome, status: 200, sha256: ZERO, bytes: 2 } : { outcome, reason: "timeout" as const }) } });
  const checked = (entry: number, code: "D-ID" | "D-RETRACT" | "D-VERSION", result: "pass" | "retracted" | "ambiguous_match"): NewEvent => {
    const common = { check: desk.id(), target: { bibliography, entry }, code, algorithm: `${code}@1`, inputs: [], flags: [], responses: [asked("ok"), asked("undetermined")], ...(code === "D-ID" && result === "pass" && { resolved: "doi:10.1000/dense" }) };
    return { type: "check.recorded", actor: KERNEL, doc: null, data: (result === "pass" ? { ...common, verdict: "pass" } : { ...common, verdict: result === "retracted" ? "fail" : "inconclusive", reason: result }) as EventData<"check.recorded"> };
  };
  desk.record(
    { type: "bibliography.recorded", actor: KERNEL, data: { bibliography, file: ZERO, format: "bib", parser: "bibtex@1", entries: blob, count: entries.length, citeKeys: ["karpukhin2020", "nobody1999"], problems: [{ line: 7, code: "unclosed" }] } },
    ...entries.flatMap((_, i) => [checked(i, "D-ID", i === 2 ? "ambiguous_match" : "pass"), checked(i, "D-RETRACT", i === 1 ? "retracted" : "pass"), checked(i, "D-VERSION", "pass")]),
  );
  const { events } = desk.ledger;
  const last = events.at(-1)!;
  const head: BundleHead = { format: "bundle@1.0", profile: "check-bib", head: { seq: last.seq, hash: last.hash }, algorithms: ["D-ID@1", "bibtex@1"], report: "report@1", guarantees, bibliography: { id: bibliography, file: ZERO, format: "bib" } };
  return { head, events, excluded: [], text: (sha256) => readFrom(desk.blobs)({ sha256, class: "public" }) };
}

/** Hides events as an exporter does. */
export const hide = (input: ReportInput, test: (event: LedgerEvent) => boolean): ReportInput => ({ ...input, events: input.events.map((event): LedgerEvent | RedactedEvent => ("redacted" in event || !test(event) ? event : redactEvent(event))) });
