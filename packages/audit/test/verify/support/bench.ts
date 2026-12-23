// SPDX-License-Identifier: AGPL-3.0-only

// Whole projects that a correct bundle can be made of: every result in them follows from recorded answers and texts, as
// it would in a real one. Nothing here is a fake but the registries, whose answers have the form of the real ones.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { BibliographyEntry, ClaimRef, EventData, FetchRecord, Handle, LedgerEvent, LedgerPosition, NewEvent, RegistryResponse, Sha256, SourceId, Ulid } from "@keraia/schema";
import { type BundleChoice, type BundlePlan, planBundle, writeBundle } from "../../../src/bundle/index.ts";
import { BlobStore, Ledger, foldEvents, jcs, newUlid, sha256 } from "../../../../kernel/src/core/index.ts";
import { buildDocument, isOwnStatement, readFrom, segmentSnapshot } from "../../../../kernel/src/document/index.ts";
import { type CheckDraft, type CslItem, type Question, deriveEntry, deriveSnapshotIdentity, deriveSourceChecks, entryChecks, readAnswer, requestFor } from "../../../../kernel/src/registry/index.ts";
import { auditResult, releaseObligations, releaseStatement } from "../../../../kernel/src/release/release.ts";
import { type DeskOptions, KERNEL, PERSON, auditor } from "../../../../kernel/test/document/support/desk.ts";
import { fakeRuntime, tempDir } from "../../../../kernel/test/support/env.ts";
import { FakeRegistries, type FakeWork, settle } from "../../../../kernel/test/support/registry.ts";
import { Gate } from "./gate.ts";

const PARAMS: Sha256 = `sha256:${"0".repeat(64)}`;
type Verdict = "pass" | "fail" | "inconclusive";

/** Registries whose answers carry the time of the project, and are kept in its blobs. */
export class Registries extends FakeRegistries {
  readonly #blobs: BlobStore;
  readonly #now: () => number;
  constructor(blobs: BlobStore, now: () => number) { super(); this.#blobs = blobs; this.#now = now; }

  override answer(question: Question) {
    const { response } = super.answer(question);
    const mine = { ...response, fetch: { ...response.fetch, at: new Date(this.#now()).toISOString() } } as RegistryResponse;
    const body = "body" in response.fetch && response.fetch.body ? bodyOf(response) : undefined;
    if (body) this.#blobs.put(body, { class: "public" });
    return readAnswer(mine, body)!;
  }
}
// The helper keeps what it made up, by hash.
import { bodies } from "../../../../kernel/test/support/registry.ts";
const bodyOf = ({ fetch }: RegistryResponse): Uint8Array => bodies.get((fetch as { sha256: string }).sha256)!;

export interface Work {
  doi?: string;
  title?: string;
  author?: string;
  year?: number;
  /** What the file says below its title. */
  text: string;
  license?: string | null;
  /** The DOI was never registered. */
  isInvented?: boolean;
  /** The model never sees a passage of it. */
  isUnread?: boolean;
  facts?: Partial<FakeWork>;
  stored?: Partial<EventData<"snapshot.stored">>;
}

export class Bench extends Gate {
  readonly world: Registries;
  readonly doc: string;

  constructor(options: DeskOptions = {}) {
    super(options);
    this.world = new Registries(this.blobs, () => this.runtime.now());
    this.doc = this.last("session.started").doc!;
  }

  /** Registers a work with the answers of the registries, stores its file with the text, and shows the passages. */
  work({ doi = "10.1000/dense", title = "Dense Passage Retrieval for Open Questions", author = "Vladimir Karpukhin", year = 2020, text, license = "CC-BY-4.0", isInvented, isUnread, facts, stored }: Work): Handle[] {
    const source: SourceId = `doi:${doi}`;
    if (!isInvented) this.world.works.push({ title, authors: [author], year, venue: "Journal of Retrieval", doi, ...facts });
    const [given, family] = [author.slice(0, author.lastIndexOf(" ")), author.slice(author.lastIndexOf(" ") + 1)];
    const csl: CslItem = { type: "article-journal", DOI: doi, title, author: [{ family, given }], issued: { "date-parts": [[year]] }, "container-title": "Journal of Retrieval" };
    const checks = this.#checks(source, csl);
    this.record(
      { type: "source.registered", actor: KERNEL, doc: null, data: { source, aliases: [], csl: this.blobs.putJson(csl, { class: "public" }), cslOrigin: "registry", via: "registry", responses: [] } },
      ...checks.map((draft) => this.#check({ source }, draft)),
    );
    const label = { class: "source_text" as const, sources: [source] };
    // With the full stop the text behind it begins a sentence for certain. Otherwise nobody could quote its first one.
    const whole = `${title}\n${author}.\n\n${text}`;
    const [content, body, shape] = [this.blobs.put(`%PDF of ${source}\n${whole}`, label), this.blobs.put(whole, label), this.blobs.putJson({ pages: [[0, [...whole].length]], sections: [], references: null, citations: [] }, label)];
    const segmented = segmentSnapshot(this.blobs, { snapshot: content.sha256, text: body, structure: shape, access: "full_text" }, this.runtime);
    this.record(
      {
        type: "snapshot.stored", actor: KERNEL, doc: null,
        data: { content, source, readAs: source as `doi:${string}`, readVersion: "published", origin: "oa:unpaywall", fetchedAt: new Date(this.runtime.now()).toISOString(), contentType: "application/pdf", bytes: 100, access: "full_text", license: { spdx: license, via: "unpaywall" }, redistributable: license !== null, attempts: [], ...stored },
      },
      { type: "snapshot.extracted", actor: KERNEL, doc: null, data: { snapshot: content.sha256, outcome: "ok", text: body, structure: shape, extractor: { name: "test", version: "1", params: PARAMS } } },
      { ...segmented, doc: null },
      this.#check({ source, snapshot: content.sha256 }, { code: "D-SNAPSHOT-ID", algorithm: "D-SNAPSHOT-ID@1", inputs: [body, shape], flags: [], ...verdictOf(deriveSnapshotIdentity({ ids: [source], titles: [title], authors: [{ family, given }] }, { text: whole, pages: [[0, [...whole].length]] })) } as CheckDraft),
    );
    return isUnread ? [] : segmented.data.fragments.map(({ id }) => this.show({ kind: "fragment", fragment: id, snapshot: content.sha256 }, "e"));
  }

  #checks(source: SourceId, csl: CslItem): CheckDraft[] {
    return entryChecks(settle((known) => { const checks = deriveSourceChecks({ id: source, aliases: [], csl }, known); return { ...checks, open: [...checks.identity.open, ...checks.retraction.open, ...checks.version.open] }; }, this.world));
  }
  /** What is known of a source belongs to no session, as in the ledger of the server. */
  #check(target: EventData<"check.recorded">["target"], draft: CheckDraft, session?: Ulid): NewEvent { return { type: "check.recorded", actor: KERNEL, ...(session ? { session } : { doc: null }), data: { check: this.id(), target, ...draft } } as NewEvent; }

  /** A page that the kernel fetched over TLS. */
  page(url: string, text: string): Handle {
    const source: SourceId = `url:${url}`;
    const label = { class: "source_text" as const, sources: [source] };
    const [content, body, shape] = [this.blobs.put(`<html>${text}</html>`, label), this.blobs.put(text, label), this.blobs.putJson({ pages: [], sections: [], references: null, citations: [] }, label)];
    const at = new Date(this.runtime.now()).toISOString();
    const fetch: FetchRecord = { method: "GET", url, at, redirects: [], cached: false, outcome: "ok", status: 200, contentType: "text/html", sha256: content.sha256, bytes: 9 };
    const segmented = segmentSnapshot(this.blobs, { snapshot: content.sha256, text: body, structure: shape, access: "full_text" }, this.runtime);
    this.record(
      { type: "source.registered", actor: KERNEL, doc: null, data: { source, aliases: [], csl: this.blobs.putJson({ type: "webpage", title: "A page", URL: url }, { class: "public" }), cslOrigin: "web-page", via: "web", responses: [] } },
      { type: "snapshot.stored", actor: KERNEL, doc: null, data: { content, source, readAs: `url:${url}@${at}`, readVersion: "unknown", origin: "web", url, finalUrl: url, fetchedAt: at, contentType: "text/html", bytes: 9, access: "full_text", license: { spdx: "CC-BY-4.0", via: "page" }, redistributable: true, attempts: [{ origin: "web", fetch }] } },
      { type: "snapshot.extracted", actor: KERNEL, doc: null, data: { snapshot: content.sha256, outcome: "ok", text: body, structure: shape, extractor: { name: "test", version: "1", params: PARAMS } } },
      { ...segmented, doc: null },
      this.#check({ source, snapshot: content.sha256 }, { code: "D-WEB-ID", algorithm: "D-WEB-ID@1", inputs: [], flags: [], verdict: "pass", responses: [{ registry: "web", fetch }] }),
    );
    return this.show({ kind: "fragment", fragment: segmented.data.fragments[0]!.id, snapshot: content.sha256 }, "e");
  }

  /** An audit with its real numbers. Its beginning and end belong to a job of the server and name no session. */
  measure(verdicts: Readonly<Record<string, Verdict>>, probes = "ffffffffffffffffffff"): Record<string, Ulid> {
    const { doc } = this;
    const audit = this.id();
    const claims = Object.keys(verdicts).map((claim) => this.ref(claim as Handle));
    this.record({ type: "audit.started", actor: KERNEL, doc, data: { audit, document: "review", trigger: "manual", seed: PARAMS, auditor: this.view.auditor, claims, probes: probes.length } });
    const checks: Record<string, Ulid> = {};
    for (const [i, [claim, verdict]] of Object.entries(verdicts).entries()) {
      checks[claim] = this.id();
      const common = { check: checks[claim], target: claims[i]!, code: "M-SUPPORT-AUDIT" as const, algorithm: "support@1", inputs: [], flags: [] };
      this.record({ type: "check.recorded", actor: auditor(), session: this.session, data: verdict === "pass" ? { ...common, verdict } : { ...common, verdict, reason: verdict === "fail" ? "not_supported" : "cannot_determine" } });
    }
    const fragments = [this.last("fragments.segmented").data.fragments[0]!.id];
    for (const letter of probes) this.record({ type: "probe.recorded", actor: auditor(), session: this.session, data: { probe: this.id(), audit, kind: "antonym", of: claims[0]!, statement: "It never helps.", fragments, verdict: letter === "f" ? "fail" : letter === "p" ? "pass" : "inconclusive" } as EventData<"probe.recorded"> });
    this.record({ type: "audit.completed", actor: KERNEL, doc, data: auditResult({ of: (projection) => this.ledger.project(projection) }, audit) });
    return checks;
  }

  ref(claim: Handle): ClaimRef { const { claim: id, version } = this.view.claim(claim)!.current; return { claim: id, version }; }
  build(profile: "draft" | "release" = "draft"): Ulid { return buildDocument(this, { session: this.session, out: this.project.paths.out, profile }).build; }
  end(): void { this.record({ type: "session.ended", actor: KERNEL, session: this.session, data: { reason: "completed" } }); }

  /** Decisions of a person belong to the document, and not to the session of a model. */
  person(data: EventData<"human.decided">): Sha256 {
    return this.record({ type: "human.decided", actor: PERSON, doc: this.doc, data })[0]!.hash;
  }
  settleClaim(claim: Handle, decision: "sign" | "accept_unverified" | "reject", against?: Ulid): Sha256 {
    const { current } = this.view.claim(claim)!;
    return this.person({ decision, claim: current.claim, version: current.version, on: current.hash, ...(against && { against, reason: "Table 2 says so." }) } as EventData<"human.decided">);
  }
  /** Signs every title and every statement of the author. */
  signOwnWords(): void { for (const { handle } of [...this.view.claims.values()]) if (isOwnStatement(this.status(handle!))) this.settleClaim(handle!, "sign"); }

  /** From the first look at the conditions to the signature, all as the server does it. */
  /** `isBrief`: the person reads only what was drawn. Otherwise a forger could not change anything without another draw. */
  publish(isBrief = false): void {
    const { doc } = this;
    this.record({ type: "release.started", actor: PERSON, doc, data: { release: this.release, document: "review" } });
    const sample = this.draw();
    for (const { claim } of (isBrief ? sample?.claims : sample?.population) ?? []) this.settleClaim(this.view.claims.get(claim)!.handle!, "sign");
    this.sign(this.build("release"));
  }
  sign(build: Ulid): void {
    const { doc } = this;
    const ir = this.last("document.built").data.ir.sha256;
    for (const obligation of releaseObligations(this.input())) if (["flag_unresolved", "weak_auditor", "check_inconclusive"].includes(obligation.code)) this.person({ decision: "acknowledge", release: this.release, obligation, reason: "I have read the notice." });
    const obligations = releaseObligations(this.input());
    this.record({ type: "release.gated", actor: KERNEL, doc, data: { release: this.release, document: "review", ir, build, outcome: obligations.length === 0 ? "ready" : "blocked", obligations } });
    this.ledger.append([
      { type: "release.signed", actor: PERSON, doc, data: { release: this.release, document: "review", ir, build, statement: releaseStatement(this.input()) } },
      { type: "session.ended", actor: KERNEL, session: this.session, data: { reason: "completed" } },
    ] as NewEvent[], { key: "sign-the-release-1", fingerprint: `hmac-sha256:${"a".repeat(64)}` });
  }

  /** What another document found out about a source that this one cites, and something of its own. */
  otherDocument(source: SourceId = "doi:10.1000/dense", notice?: string, inside: () => void = () => {}): void {
    const [mine, session] = [this.session, this.id()];
    const { config, policy, prompts, tools, plugins, roles, algorithms, sandbox } = this.last("session.started").data;
    this.record(
      { type: "session.started", actor: KERNEL, session, data: { document: "other", config, policy, prompts, tools, plugins, roles, algorithms, sandbox } },
      { type: "input.received", actor: PERSON, session, data: { text: this.blobs.put("CANARY-OF-ANOTHER-DOCUMENT", { class: "chat" }), mode: "queue", origin: "user" } },
      { type: "search.performed", actor: KERNEL, session, data: { trace: this.id(), query: "CANARY of another document", registries: ["openalex"], filters: {}, results: [], responses: [] } },
    );
    const work = this.world.works.find(({ doi }) => `doi:${doi}` === source)!;
    if (notice) work.notices = [...(work.notices ?? []), notice];
    this.session = session;
    const csl = JSON.parse(this.blobs.getText(this.view.state.sources.get(source)!.csl)) as CslItem;
    this.record(...this.#checks(source, csl).map((draft) => this.#check({ source }, draft, session)));
    inside();
    this.end();
    this.session = mine;
  }

  // ---- export ----

  get head(): LedgerPosition { return { ...this.ledger.head }; }
  plan(choice: BundleChoice = {}, options: Parameters<typeof planBundle>[2] = {}): Promise<BundlePlan> {
    return planBundle({ events: join(this.project.paths.ledger, "events.jsonl"), blobs: this.project.paths.blobs, head: this.head }, { document: "review", ...choice }, options);
  }
  async bundle(choice: BundleChoice = {}): Promise<Made> { return made(await this.plan(choice), this.project.paths.blobs); }
}

/** A bundle on disk, and in memory with all blobs of its project, because folders of a test go away with it. */
export interface Made { readonly plan: BundlePlan; readonly bytes: Uint8Array; readonly blobs: ReadonlyMap<Sha256, Uint8Array> }
export async function made(plan: BundlePlan, folder: string): Promise<Made> {
  // A folder of its own: one of a test goes away with the test, and several wait for the same bundle.
  const own = mkdtempSync(join(tmpdir(), "keraia-test-"));
  const path = join(own, plan.file);
  await writeBundle(plan, path, { sync: () => {} });
  const bytes = readFileSync(path);
  rmSync(own, { recursive: true });
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((item) => item.isFile() && /^[0-9a-f]{62}$/.test(item.name));
  return { plan, bytes, blobs: new Map(files.map(({ parentPath, name }) => [`sha256:${basename(parentPath)}${name}`, readFileSync(join(parentPath, name))])) };
}

const verdictOf = ({ verdict, reason }: { verdict: Verdict; reason?: string }) => ({ verdict, ...(reason && { reason }) });

export const DENSE = "The dense retriever outperforms a strong Lucene-BM25 system largely by 9%-19% absolute in terms of top-20 passage retrieval accuracy, and \u03b1 \u2264 0.05 holds for it in every one of the settings that we tried, whatever the length of the passages is.";
const SPEED = "The index answers a question in 120 ms on one machine, and it needs 65 GB of memory for all passages of the collection. Building it takes one night, and nobody has to touch it afterwards unless the collection itself changes in between.";
const DOUBTED = "The gain vanishes when the questions are long, as our second experiment on legal documents shows. We tried three collections of judgments, and in each of them the older system found more of the relevant passages than the new one did.";
const RETRACTED = "All questions were answered without a single error by the proposed system, which nobody had expected before. The authors repeated the experiment on another machine and with other questions, and the result was the same every time.";
export const CLOSED = "This closed article reports that the effect vanishes at ten thousand pairs, which only its readers know about. Nothing of its text may be passed on to other people, and so a bundle can name only the hash of these very sentences.";

/** The claims of a document of every kind that a release can have, with one build from before the audit. */
export function writeDocument(bench: Bench, { isClosed = false, probes }: { isClosed?: boolean; probes?: string } = {}) {
  const [open] = bench.work({ text: DENSE }) as [Handle];
  const [speed] = bench.work({ doi: "10.1000/speed", title: "Fast Search in Large Collections of Passages", author: "Mina Lee", text: SPEED }) as [Handle];
  const [doubted] = bench.work({ doi: "10.1000/doubted", title: "Long Questions and the Limits of Retrieval", author: "Olga Brandt", text: DOUBTED, facts: { notices: ["expression_of_concern"] } }) as [Handle];
  const [retracted] = bench.work({ doi: "10.1000/retracted", title: "Answers Without a Single Error at Last", author: "Ivo Perfect", text: RETRACTED, facts: { notices: ["retraction"], openalex: { retracted: true } } }) as [Handle];
  const [invented] = bench.work({ doi: "10.1000/invented", title: "A Paper That Nobody Has Ever Written Down", author: "Ada Nobody", text: RETRACTED.replace("proposed", "imagined"), isInvented: true }) as [Handle];
  const closed = isClosed ? bench.work({ doi: "10.1000/closed", title: "A Closed Article About Pairs of Questions", author: "Per Strom", text: CLOSED, license: null })[0]! : undefined;
  const web = bench.page("https://example.org/post", "The maintainers of the index say on their page that new passages can be added at any time, while old ones stay where they are. They recommend to build it again once a year, because the order of the passages has an influence on the speed.");
  const trace = bench.search("retrieval for chemistry", ["openalex", "dblp"]);
  bench.record({ type: "glossary.updated", actor: PERSON, data: { added: ["Contriever-2"], removed: [] } }, { type: "input.received", actor: PERSON, session: bench.session, data: { text: bench.blobs.put("Please write about retrieval.", { class: "chat" }), mode: "queue", origin: "user" } });
  // Two commands of several events, as the server records them.
  for (const key of ["first-command-0001", "second-command-002"]) bench.ledger.append([{ type: "session.paused", actor: KERNEL, session: bench.session, data: { reason: "user" } }, { type: "session.resumed", actor: PERSON, session: bench.session, data: { cause: "user" } }], { key, fingerprint: `hmac-sha256:${"b".repeat(64)}` });
  const { lines } = bench.write([
    `{q} [[${open} "The dense retriever outperforms" \u2026 "length of the passages is."]]`,
    `Dense retrieval gains [[${open} = "9%-19%"]] on open questions [[${open}]].`,
    `The index answers within 120 ms [[${speed}]].`,
    `One machine is enough for the index [[${speed}]].`,
    `Nobody has to repair the index [[${speed}]].`,
    `It gains 77% [[${open}]].`,
    `Contriever-2 needs the same kind of passages [[${open}]].`,
    "",
    "We think that this matters.",
    `{n ${trace}} retrieval for chemistry exams`,
    `Long questions remain hard [[${doubted}]].`,
    `Some systems make no errors [[${retracted}]].`,
    `{q} [[${invented} "All questions were answered" \u2026 "expected before."]]`,
    `New passages can be added at any time [[${web}]].`,
    ...(closed ? [`{q} [[${closed} "This closed article reports" \u2026 "only its readers know about."]]`] : []),
  ].join("\n"));
  const at = (line: number): Handle => { const report = lines.find((one) => one.line === line)!; if (!report?.handle) throw new Error(`line ${line}: ${JSON.stringify(report)}`); return report.handle; };
  const claims = { quote: at(1), value: at(2), unit: at(3), contradicted: at(4), refuted: at(5), typed: at(6), term: at(7), own: at(9), absence: at(10), flagged: at(11), retracted: at(12), invented: at(13), web: at(14), ...(closed && { closed: at(15) }) };
  const inference = bench.write(`{i ${claims.quote}} So it is worth a try.\n{i ${claims.contradicted}} So a small lab can run it.`, { section: "limits", title: "Limits" }).lines;
  const [follows, rests] = [inference[1]!.handle!, inference[2]!.handle!];
  bench.revise(claims.own, "We think that this matters a lot.");
  bench.build();
  for (const claim of [claims.value, claims.unit, claims.refuted]) bench.verdict(claim, "M-SUPPORT-CHECK", "pass");
  const checks = bench.measure({ [claims.value]: "pass", [claims.unit]: "pass", [claims.contradicted]: "fail", [claims.refuted]: "fail", [claims.term]: "pass", [claims.flagged]: "pass", [claims.web]: "inconclusive" }, probes);
  bench.settleClaim(claims.contradicted, "sign", checks[claims.contradicted]!);
  bench.settleClaim(claims.web, "accept_unverified");
  bench.settleClaim(follows, "sign");
  bench.settleClaim(rests, "accept_unverified");
  bench.signOwnWords();
  return { open, speed, claims: { ...claims, follows, rests }, checks };
}

/** Fails if nobody else came to his turn while this work was going on: three times, because a busy computer can stretch any work once. */
export async function assertOthersWork(work: () => Promise<unknown>): Promise<void> {
  const seen: string[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    let turns = 0;
    const [timer, start] = [setInterval(() => { turns++; }, 1), performance.now()];
    try { await work(); } finally { clearInterval(timer); }
    const ms = performance.now() - start;
    // Nobody waits longer than 50 ms (BUNDLE-01). What is done in less owes no turn.
    if (turns >= 1 || ms < 50) return;
    seen.push(`${turns} turns in ${ms.toFixed(0)} ms`);
  }
  assert.fail(seen.join(", "));
}

export type Profile = "draft" | "release" | "check-bib";

/** A document in a project with another document. `noOther`: nothing in its bundle has to be hidden. */
export function draftBench(options: { noOther?: boolean; isClosed?: boolean; desk?: DeskOptions } = {}): Bench {
  const bench = new Bench(options.desk);
  writeDocument(bench, options);
  if (!options.noOther) bench.otherDocument();
  bench.build();
  bench.end();
  return bench;
}
/** Two claims of four are drawn, so that a forger has something to choose. */
export function releaseBench(options: { noOther?: boolean; isClosed?: boolean; isBrief?: boolean; desk?: DeskOptions; probes?: string } = {}): Bench {
  const bench = new Bench({ ...options.desk, policy: { human: { sample_size: 2, ...options.desk?.policy?.["human"] }, ...options.desk?.policy } });
  writeDocument(bench, options);
  if (!options.noOther) bench.otherDocument();
  bench.publish(options.isBrief);
  return bench;
}

/** The ledger of `check-bib`, as the command writes it. */
export function checkBench(seed = 5) {
  const runtime = fakeRuntime(seed);
  const root = tempDir();
  const paths = { ledger: join(root, "ledger"), blobs: join(root, "blobs") };
  const blobs = new BlobStore(paths.blobs, runtime);
  const world = new Registries(blobs, () => runtime.now());
  world.works.push(
    { title: "Dense Passage Retrieval for Open Questions", authors: ["Vladimir Karpukhin"], year: 2020, venue: "Journal of Retrieval", doi: "10.1000/dense" },
    { title: "Answers Without a Single Error at Last", authors: ["Ivo Perfect"], year: 2019, venue: "Journal of Retrieval", doi: "10.1000/retracted", notices: ["retraction"], openalex: { retracted: true } },
  );
  const entry = (key: string, doi: string, title: string, author: string, year: number): BibliographyEntry => ({ key, csl: { type: "article-journal", DOI: doi, title, author: [{ family: author.split(" ")[1]!, given: author.split(" ")[0]! }], issued: { "date-parts": [[year]] } } });
  const entries = [
    entry("dense", "10.1000/dense", "Dense Passage Retrieval for Open Questions", "Vladimir Karpukhin", 2020), entry("perfect", "10.1000/retracted", "Answers Without a Single Error at Last", "Ivo Perfect", 2019),
    entry("invented", "10.1000/invented", "A Paper That Nobody Has Ever Written Down", "Ada Nobody", 2021),
  ];
  const id = newUlid(runtime);
  const file = `@article{dense}\n`;
  const checks = entries.flatMap(({ csl }, i) => entryChecks(settle((known) => deriveEntry(csl as CslItem, known), world)).map((draft): NewEvent => ({ type: "check.recorded", actor: KERNEL, doc: null, data: { check: newUlid(runtime), target: { bibliography: id, entry: i }, ...draft } } as NewEvent)));
  const ledger = Ledger.create(paths.ledger, [
    { type: "project.initialized", actor: KERNEL, data: { kind: "check-bib", name: "refs.bib", format: "keraia/ledger@1" } },
    { type: "bibliography.recorded", actor: KERNEL, data: { bibliography: id, file: sha256(file), format: "bib", parser: "bibliography@1", count: entries.length, entries: blobs.put(jcs(entries), { class: "public" }) } },
    ...checks,
    { type: "session.ended", actor: KERNEL, doc: null, data: { reason: "completed" } },
  ], { runtime });
  ledger.close();
  const last = ledger.events.at(-1)!;
  const project = { events: join(paths.ledger, "events.jsonl"), blobs: paths.blobs, head: { seq: last.seq, hash: last.hash } };
  return { project, blobs, world, entries, file, events: ledger.events as readonly LedgerEvent[], bundle: async () => made(await planBundle(project, {}), paths.blobs) };
}

export { foldEvents, readFrom, requestFor };
