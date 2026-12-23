// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Evidence, Handle, LedgerEvent } from "@keraia/schema";
import { foldEvents } from "../../src/core/index.ts";
import { spanProblem } from "../../src/document/derive.ts";
import { DocumentView, type ReadText, type Replayed, buildDocument, documentState, readFrom, recheckClaims, replay } from "../../src/document/index.ts";
import { Desk, KERNEL, MODEL, PERSON, problemOf } from "./support/desk.ts";
import { RESULTS, WHOLE, example } from "./support/example.ts";

const { desk, open, claims } = example();
desk.revise(claims.waiting, `It vanishes at ten thousand pairs [[${[...desk.view.state.handles.keys()].filter((handle) => handle.startsWith("e:"))[1]}]].`, PERSON);
desk.line(`We compare GPT-4 with GPT-4-based tools [[${open}]].`, { section: "models", title: "Models" });
// The words after the first part of the anchor occur twice; the anchor means the first place.
const LONGER = " They know the third passage of the text.";
const [twice] = desk.paper({ id: "doi:10.1000/twice", text: `They compare the second passage of the text.${LONGER} In every setting that they know of, nothing else was reported by them.` });
desk.line(`{q} [[${twice} "They compare the second" … "passage of the text."]]`, { section: "twice", title: "Twice" });
desk.record({ type: "glossary.updated", actor: PERSON, data: { added: ["GPT-4"], removed: [] } });
recheckClaims(desk, { session: desk.session });
buildDocument(desk, { session: desk.session, out: desk.project.paths.out });
const events = desk.ledger.events;
const read = readFrom(desk.blobs);

const count = (entries: Iterable<Replayed>) => {
  const counts: Record<string, number> = {};
  for (const { result } of entries) counts[result] = (counts[result] ?? 0) + 1;
  return counts;
};
/** The history with one event changed, as somebody would have who also forged the hashes. */
const forged = <T extends LedgerEvent["type"]>(type: T, change: (event: LedgerEvent<T>) => void, pick: (event: LedgerEvent<T>) => boolean = () => true): LedgerEvent[] => {
  const copy = structuredClone(events) as LedgerEvent[];
  const event = copy.find((event) => event.type === type && pick(event as LedgerEvent<T>));
  assert.ok(event, `no ${type}`);
  change(event as LedgerEvent<T>);
  return copy;
};
const differences = (events: readonly LedgerEvent[], reader: ReadText = read) => [...replay(events, reader)].filter(({ result }) => result === "different");

describe("offline re-run", () => {
  test("every recorded result, fragment table and file comes out again", () => {
    const entries = [...replay(events, read)];
    assert.deepEqual(count(entries), { same: entries.length });
    const checks = events.filter((event) => event.type === "check.recorded" && event.actor.kind === "kernel" && "claim" in event.data.target);
    assert.equal(entries.filter(({ what }) => what === "check").length, checks.length);
    assert.equal(entries.filter(({ what }) => what === "fragments").length, 3);
    assert.equal(entries.filter(({ what }) => what === "build").length, 1);
  });

  test("results of one claim before and after a change of the glossary are not mixed up, and a failed extraction is nothing to compare", () => {
    const desk = new Desk();
    const [handle] = desk.paper({ text: "The dense retriever beats every other system that we tried on all of the data sets." }) as [Handle];
    const failed = desk.blobs.put("another paper", { class: "source_text", sources: ["doi:10.1000/x"] }).sha256;
    desk.record({ type: "snapshot.extracted", actor: KERNEL, session: desk.session, data: { snapshot: failed, outcome: "failed", reason: "crashed", extractor: { name: "test", version: "1", params: `sha256:${"0".repeat(64)}` } } });
    assert.equal(problemOf(desk.line(`{p} It beats GPT-4 [[${handle}]].`)), "D-NUM number_missing");
    desk.record({ type: "glossary.updated", actor: PERSON, data: { added: ["GPT-4"], removed: [] } });
    const { length } = desk.ledger.events;
    recheckClaims(desk, { session: desk.session });
    const claim = desk.ledger.events.findLast((event) => event.type === "claim.asserted")!.data.claim;
    // Without the heading, which is checked first, nothing stands between the two results but the glossary.
    const history = desk.ledger.events.filter((event, i) => i < length || (event.type === "check.recorded" && "claim" in event.data.target && event.data.target.claim === claim));
    assert.deepEqual(history.flatMap((event) => (event.type === "check.recorded" && event.data.code === "D-NUM" ? [event.data.verdict] : [])).slice(-2), ["fail", "pass"]);
    assert.deepEqual(differences(history, readFrom(desk.blobs)), []);
  });

  test("a table of fragments from an extraction that nobody could have recorded is no table", () => {
    const [stored] = events.filter((event) => event.type === "snapshot.extracted" && event.data.outcome === "ok") as LedgerEvent<"snapshot.extracted">[];
    const structure = (stored!.data as { structure: { sha256: string } }).structure.sha256;
    const reader: ReadText = (blob) => { const text = read(blob); return blob.sha256 === structure && text !== undefined ? JSON.stringify({ ...JSON.parse(text), citations: [[8, 4]] }) : text; };
    assert.ok(differences(events, reader).some(({ what, detail }) => what === "fragments" && detail!.includes("the citations overlap")));
  });

  test("where a number stands in the output of a run comes out again, and no other place does", () => {
    const desk = new Desk();
    const work = (text: string) => desk.blobs.put(text, { class: "work" });
    desk.record({ type: "exec.completed", actor: KERNEL, session: desk.session, data: { run: desk.id(), after: work("[]"), changed: [], exit: 0, timedOut: false, durationMs: 5, stdout: work("mean 0.731"), stderr: work(""), truncated: false } });
    desk.line("The mean was 0.731.");
    desk.line("The mean was 0.732.");
    const [events, read] = [desk.ledger.events, readFrom(desk.blobs)];
    const [found, missing] = events.flatMap((event, i) => (event.type === "check.recorded" && event.data.code === "D-NUM-RUN" ? [i] : [])) as [number, number];
    const { runs } = events[found]!.data as { runs: { offset: number }[] };
    assert.equal(runs.length, 1);
    const changed = (at: number, data: object) => differences(events.map((event, i) => (i === at ? { ...event, data: { ...event.data, ...data } } as LedgerEvent : event)), read).map(({ code }) => code);
    assert.deepEqual(differences(events, read), []);
    assert.deepEqual([changed(found, { runs: [{ ...runs[0]!, offset: 1 }] }), changed(found, { runs: [] }), changed(missing, { runs })], [["D-NUM-RUN"], ["D-NUM-RUN"], ["D-NUM-RUN"]]);
  });

  test("a reader who lacks one of two files has nothing to compare, and a disk that fails is no finding", () => {
    const texts = events.flatMap((event) => (event.type === "snapshot.extracted" && event.data.outcome === "ok" ? [event.data] : []));
    for (const part of ["text", "structure"] as const) {
      const missing = new Set(texts.map((data) => data[part].sha256));
      const entries = [...replay(events, (blob) => (missing.has(blob.sha256) ? undefined : read(blob)))];
      assert.deepEqual(entries.filter(({ result }) => result === "different"), [], part);
      assert.deepEqual(entries.filter(({ what }) => what === "fragments").map(({ result }) => result), ["open", "open", "open"], part);
    }
    const failing = (error: Error): ReadText => () => { throw error; };
    assert.throws(() => [...replay(events, failing(Object.assign(new Error("EIO: i/o error, read"), { syscall: "read" })))], /EIO/);
    assert.ok(differences(events, failing(new Error("damaged"))).some(({ detail }) => detail === "damaged"));
  });

  test("without the text of a source its anchors, numbers, fragments and the full review stay open, and nothing differs", () => {
    const entries = [...replay(events, withoutClosed)];
    assert.deepEqual(entries.filter(({ result }) => result === "different"), []);
    assert.deepEqual([...new Set(entries.filter(({ result }) => result === "open").map(({ what, code }) => code ?? what))].sort(), ["D-ANCHOR", "D-NUM", "build", "fragments"]);
  });

  test("without its text a quotation still has to fit its place and its anchor", () => {
    const nothing: ReadText = () => undefined;
    const quoted = (change: (evidence: Evidence) => void) => forged("claim.asserted", ({ data }) => change(data.evidence[0]!), ({ data }) => data.kind === "quote");
    const found = (history: LedgerEvent[]) => differences(history, nothing).filter(({ what }) => what === "check").map(({ code }) => code);
    assert.deepEqual(found(structuredClone(events) as LedgerEvent[]), []);
    for (const [what, change] of Object.entries<(evidence: Evidence) => void>({
      "other words": (evidence) => { evidence.quote = evidence.quote!.replace("dense", "tense"); },
      "longer than its place": (evidence) => { evidence.quote += " s"; }, "no place": (evidence) => { delete evidence.span; },
      "a place outside of the fragment": (evidence) => { evidence.span = { start: 1e6, end: 1e6 + [...evidence.quote!].length }; }, "no words": (evidence) => { delete evidence.quote; },
      "neither": (evidence) => { delete evidence.span; delete evidence.quote; },
    })) assert.deepEqual(found(quoted(change)), ["D-ANCHOR"], what);
    assert.deepEqual(found(forged("claim.asserted", ({ data }) => { data.evidence[0]!.span = { start: 0, end: 9 }; }, ({ data }) => data.kind === "paraphrase" && data.evidence[0]!.anchor === undefined)), ["D-KIND", "D-ANCHOR"], "a place that no anchor points at");
    const cited = ({ relation, anchor }: Evidence) => relation === "supportedBy" && anchor !== undefined;
    assert.deepEqual(found(forged("claim.asserted", ({ data }) => { const { span } = data.evidence.find(cited)!; span!.end = span!.start; }, ({ data }) => data.evidence.some(cited))), ["D-ANCHOR"], "a place without room");
  });

  test("a recorded place is judged by its bounds, its length, its words and its anchor", () => {
    const desk = new Desk();
    const text = "This passage says something about caf\u00e9 tables. It says nothing at all. About the rest it goes on in this way for as long as a fragment has to be, because a shorter one would be joined to its neighbour in the same section of the text.";
    const [, handle] = desk.paper({ text: `${text.replace("passage", "paragraph")}\n\n${text}` }) as [Handle, Handle];
    desk.line(`{q} [[${handle} "This passage says something about caf\u00e9 tables."]]`);
    desk.line(`{q} [[${handle} "This passage says something" … "says nothing at all."]]`);
    desk.line(`It is said there [[${handle} "says something about caf\u00e9 tables"]].`);
    const [exact, pair, cite] = [...desk.view.claims.values()].filter(({ slot }) => slot === "body").map(({ current }) => current.content.evidence[0]!) as [Evidence, Evidence, Evidence];
    const { start, end } = desk.view.fragment(exact.fragment)!.record;
    assert.ok(start > 0);
    const state = foldEvents(desk.ledger.events, documentState);
    const [open, closed] = [readFrom(desk.blobs), () => undefined].map((reader) => new DocumentView(state, desk.session, reader)) as [DocumentView, DocumentView];
    const last = pair.quote!.replace(/all\.$/, "ill.");
    const { length } = [...cite.quote!];
    /** The words of the citation at another place. Only the text shows that they do not stand there. */
    const at = (place: number): Evidence => ({ ...cite, span: { start: place, end: place + length } });
    const cases: [what: string, evidence: Evidence, wrong: boolean, unseen?: false][] = [
      ["as recorded", exact, false], ["as recorded, from … to", pair, false], ["as recorded, without a quotation", cite, false],
      ["up to the end of the fragment", at(end - length), true, false], ["from the start of the fragment", at(start), true, false],
      ["beyond the end", at(end - length + 1), true], ["before the start", at(start - 1), true], ["no room", { ...cite, span: { start, end: start } }, true],
      ["shorter than its words", { ...cite, span: { start: end - 9, end } }, true],
      ["another end than the anchor", { ...pair, quote: last }, true], ["another start than the anchor", { ...pair, quote: pair.quote!.replace(/^This/, "That") }, true],
      ["letters in another form", { ...exact, quote: exact.quote!.normalize("NFD"), span: { start: exact.span!.start, end: exact.span!.end + 1 } }, true],
      ["other words than the anchor of a citation", { ...cite, quote: exact.quote! }, true], ...[exact, cite].map((evidence): (typeof cases)[number] => ["an anchor without words", { ...evidence, quote: undefined } as unknown as Evidence, true]),
    ];
    for (const [what, evidence, wrong, unseen] of cases) {
      const kind = evidence.relation === "quotes" ? "quote" : "paraphrase";
      assert.deepEqual([spanProblem(open, evidence, kind), spanProblem(closed, evidence, kind)], [wrong, unseen ?? wrong], what);
    }
    assert.deepEqual([spanProblem(open, exact, "paraphrase"), spanProblem(open, cite, "quote")], [true, true], "in a claim of another kind");
  });

  test("a claim that is not what its line says, or rests on something that is not in the ledger", () => {
    const paraphrase = ({ data }: LedgerEvent<"claim.asserted">) => data.kind === "paraphrase" && data.evidence.length === 1;
    const said = (history: LedgerEvent[]) => differences(history).filter(({ what }) => what === "check").map(({ code, detail }) => `${code} ${detail}`);

    assert.ok(said(forged("claim.asserted", ({ data }) => { data.evidence.pop(); }, ({ data }) => data.evidence.length > 1)).includes("D-KIND now fail (malformed_line)"));
    assert.ok(said(forged("claim.asserted", ({ data }) => { data.evidence.push({ ...data.evidence[0]!, id: data.claim }); }, paraphrase)).includes("D-KIND now fail (malformed_line)"));
    const unread = structuredClone(events.filter(({ type }) => type !== "fragments.segmented")) as LedgerEvent[];
    assert.ok(said(unread).includes("D-HANDLE now fail (unknown_handle)"));
    const alone = structuredClone(events.filter(({ type, data }) => type !== "claim.asserted" || (data as LedgerEvent<"claim.asserted">["data"]).kind !== "quote")) as LedgerEvent[];
    assert.ok(said(alone).includes("D-KIND now fail (inactive_premise)"));
  });

  test("a claim cannot be older than what it rests on, even if its handle was shown before", () => {
    for (const [kind, source] of [["quote", "fragments.segmented"], ["absence", "search.performed"]] as const) {
      const history = structuredClone(events) as LedgerEvent[];
      const claim = history.find((event) => event.type === "claim.asserted" && event.data.kind === kind)!;
      const from = history.findIndex((event) => event.type === source);
      const handles = history.filter((event) => event.type === "handle.issued" && event.seq < claim.seq);
      const early = [...handles, claim];
      const forged = [...history.slice(0, from), ...early, ...history.slice(from).filter((event) => !early.includes(event))].map((event, seq) => ({ ...event, seq }) as LedgerEvent);
      const found = differences(forged).flatMap(({ claim: of, code, detail }) => (of?.claim === (claim.data as { claim: string }).claim ? [`${code} ${detail}`] : []));
      assert.ok(found.includes("D-HANDLE now fail (unknown_handle)"), `${kind}: ${found.join()}`);
    }
  });

  type Report = { files: { path: string; sha256: string; bytes: number }[] };
  /** The build with another report, and with the files that it names if they are to agree. */
  const reported = (change: (report: Report) => void, agrees = false) => forged("document.built", ({ data }) => {
    const report = JSON.parse(desk.blobs.getText(data.report)) as Report;
    change(report);
    data.report = desk.blobs.putJson(report, { class: "public" });
    if (agrees) data.files = report.files.map(({ path, sha256 }) => ({ path, content: { sha256, class: "public" } })) as typeof data.files;
  });
  const withoutClosed: ReadText = (blob) => ("sources" in blob && (blob.sources as string[]).includes("doi:10.1000/closed") ? undefined : read(blob));

  test("a build is compared as far as its report and the texts are at hand", () => {
    const build = (history: readonly LedgerEvent[], reader: ReadText) => [...replay(history, reader)].flatMap(({ what, result, detail }) => (what === "build" ? [result, detail] : []));
    const { report } = events.find((event) => event.type === "document.built")!.data as { report: { sha256: string } };
    assert.deepEqual(build(events, (blob) => (blob.sha256 === report.sha256 ? undefined : read(blob))), ["open", "the build report is not at hand"]);
    assert.deepEqual(build(events, withoutClosed), ["open", "review.tex"]);
    const extra = reported(({ files }) => { files.push({ path: "extra.tex", sha256: `sha256:${"0".repeat(64)}`, bytes: 1 }); }, true);
    assert.deepEqual([build(extra, read), build(extra, withoutClosed)], [["different", "extra.tex"], ["different", "review.tex, extra.tex"]]);
  });

  const attacks: [what: string, events: () => LedgerEvent[], found: string][] = [
    ["a failed check becomes a pass", () => forged("check.recorded", (event) => { event.data = { ...event.data, verdict: "pass" } as typeof event.data; delete (event.data as { reason?: string }).reason; }, ({ data }) => data.code === "D-NUM" && data.verdict === "fail"), "D-NUM"],
    ["a failed check becomes one without an answer", () => forged("check.recorded", (event) => { event.data = { ...event.data, verdict: "inconclusive" } as typeof event.data; }, ({ data }) => data.code === "D-NUM" && data.verdict === "fail"), "D-NUM"],
    ["one character of a quotation", () => forged("claim.asserted", ({ data }) => { data.evidence[0]!.quote = data.evidence[0]!.quote!.replace("strong", "wrong"); }, ({ data }) => data.kind === "quote"), "D-ANCHOR"],
    ["the place of a quotation", () => forged("claim.asserted", ({ data }) => { data.evidence[0]!.span!.start += 1; data.evidence[0]!.span!.end += 1; }, ({ data }) => data.kind === "quote"), "D-ANCHOR"],
    ["a passage that ends where the anchor could have ended as well", () => forged("claim.asserted", ({ data }) => { data.evidence[0]!.span!.end += LONGER.length; data.evidence[0]!.quote += LONGER; }, ({ data }) => "start" in (data.evidence[0]?.anchor ?? {})), "D-KIND"],
    ["the place of an anchor", () => forged("claim.asserted", ({ data }) => { data.evidence[2]!.span!.start += 1; }, ({ data }) => data.evidence[2]?.anchor !== undefined), "D-ANCHOR"],
    ["an inserted value", () => forged("claim.asserted", ({ data }) => { data.evidence[0]!.quote = "9%-91%"; }, ({ data }) => data.evidence[0]?.relation === "value"), "D-ANCHOR"],
    ["the text of a sentence", () => forged("claim.asserted", ({ data }) => { data.ir[0] = { t: "text", s: "We know that " }; }, ({ data }) => data.kind === "paraphrase"), "D-KIND"],
    ["a text that was not taken from this snapshot", () => forged("snapshot.extracted", ({ data }) => { if (data.outcome === "ok") data.text = { ...data.text, sha256: `sha256:${"1".repeat(64)}` }; }), "fragments"],
    ["the text of one paper filed under another", () => {
      const copy = structuredClone(events) as LedgerEvent[];
      const [one, other] = copy.filter((event) => event.type === "fragments.segmented") as [LedgerEvent<"fragments.segmented">, LedgerEvent<"fragments.segmented">];
      Object.assign(other.data, { text: one.data.text, fragments: one.data.fragments });
      return copy;
    }, "fragments"],
    ["a file that was never stored", () => events.filter((event) => event !== events.find(({ type }) => type === "snapshot.stored")), "fragments"],
    ["a number of a fragment", () => forged("fragments.segmented", ({ data }) => { data.fragments[0]!.numbers.push(["77", "%"]); }), "fragments"],
    ["the place of a fragment", () => forged("fragments.segmented", ({ data }) => { data.fragments[0]!.end -= 1; }), "fragments"],
    ["the reading comes after the claim", () => { const copy = structuredClone(events) as LedgerEvent[]; const handle = copy.find((event) => event.type === "handle.issued" && event.data.handle === open)!; handle.session = "01JE0000000000000000000009"; return copy; }, "D-READ-ORDER"],
    ["a label", () => forged("document.built", ({ data }) => { data.labels[0]!.label = "verified"; }), "build"],
    ["a file", () => forged("document.built", ({ data }) => { data.files[0]!.content = { sha256: `sha256:${"0".repeat(64)}`, class: "public" }; }), "build"],
    ["the build report", () => reported((report) => { Object.assign(report, { removed: [] }); }), "build"],
    ["the files that the build report names", () => reported(({ files }) => { files.pop(); }), "build"],
    ["a file less than a build writes", () => reported(({ files }) => { files.pop(); }, true), "build"],
    ["a decision nobody made", () => forged("human.decided", (event) => { event.actor = MODEL; }), "build"],
    ["a check that a person extended the glossary for", () => forged("glossary.updated", ({ data }) => { data.added = []; }), "D-NUM"],
  ];
  for (const [what, history, found] of attacks) test(`is found: ${what}`, () => {
    const different = differences(history()).map(({ what, code }) => code ?? what);
    assert.ok((different as string[]).includes(found), JSON.stringify(different));
  });

  test("a history that lacks something is reported, whatever is missing, and stops no reader", { timeout: 60_000 }, () => {
    const [missed, unmissed] = [new Set<LedgerEvent["type"]>(), new Set<LedgerEvent["type"]>()];
    events.forEach(({ type }, i) => (differences(events.filter((_, k) => k !== i)).length > 0 ? missed : unmissed).add(type));
    // A rejected claim stays rejected without its other checks, and an audit may be followed by another one.
    for (const type of ["check.recorded", "audit.started"] as const) assert.ok(missed.has(type) && unmissed.delete(type), type);
    // No document rests on these. It does on its plan: the build report says whether a person has read its title there.
    assert.deepEqual([...unmissed].sort(), ["audit.completed", "config.recorded", "document.built", "project.initialized"]);
  });

  test("a change of any value is reported, except of those that no document rests on", { timeout: 60_000 }, () => {
    const known = [...new Set(JSON.stringify(events).match(/01[0-9A-HJKMNP-TV-Z]{24}|sha256:[0-9a-f]{64}/g))];
    const another = (value: unknown) => {
      const others = known.filter((other) => typeof value === "string" && other !== value && other.length === value.length);
      return typeof value === "number" ? value + 1 : typeof value === "boolean" ? !value : known.includes(value as string) ? others[5] : `${value}x`;
    };
    const paths = (value: unknown, path: string[] = []): string[][] => (value !== null && typeof value === "object" ? Object.entries(value).flatMap(([key, item]) => paths(item, [...path, key])) : [path]);
    const unnoticed = new Set<string>();
    const tried = new Set<string>();
    events.forEach((event, i) => {
      if (!["policy.recorded", "handle.issued", "fragments.segmented", "claim.asserted", "human.decided", "bibkey.assigned", "document.built"].includes(event.type) && !(event.type === "check.recorded" && "claim" in event.data.target)) return;
      for (const path of paths({ session: event.session, data: event.data })) {
        const name = `${event.type} ${path.map((key) => (/^\d+$/.test(key) ? "#" : key)).join(".")}`;
        if (tried.has(name)) continue;
        tried.add(name);
        const copy = structuredClone(events) as LedgerEvent[];
        const place = path.slice(0, -1).reduce<Record<string, unknown>>((value, key) => value[key] as Record<string, unknown>, copy[i] as unknown as Record<string, unknown>);
        place[path.at(-1)!] = another(place[path.at(-1)!]);
        if ([...replay(copy, read)].every(({ result }) => result === "same")) unnoticed.add(name);
      }
    });
    assert.ok(tried.size > 100, String(tried.size));
    assert.deepEqual([...unnoticed].sort(), [
      // Identifiers and sessions of facts that hold everywhere, and what the fragment of a handle says itself.
      "bibkey.assigned session", "check.recorded data.check", "document.built data.build", "fragments.segmented session", "handle.issued data.document", "handle.issued data.target.snapshot", "policy.recorded session",
      // The order of claims is compared, not the numbers it comes from.
      "claim.asserted data.ord", "claim.asserted data.paragraph",
      // What `verify` compares with the blobs themselves, and what a build does not depend on.
      "check.recorded data.inputs.#.class", "check.recorded data.inputs.#.sha256", "check.recorded data.inputs.#.sources.#", "document.built data.files.#.content.class", "document.built data.files.#.content.sources.#", "document.built data.ir.class", "document.built data.profile", "document.built data.report.class", "document.built data.targets.#",
      "fragments.segmented data.selectors.class", "fragments.segmented data.selectors.sha256", "fragments.segmented data.selectors.sources.#",
    ].sort());
  });

  test("a result of another version of an algorithm is not compared, and one that did not come from the kernel counts for nothing", () => {
    const others = (history: LedgerEvent[]) => [...replay(history, read)].filter(({ result }) => result !== "same").map(({ result, detail }) => [result, detail]);
    const isNumbers = ({ data }: LedgerEvent<"check.recorded">) => data.code === "D-NUM" && data.verdict === "pass";
    assert.deepEqual(others(forged("check.recorded", ({ data }) => { data.algorithm = "D-NUM@0"; }, isNumbers)), [["other_algorithm", "D-NUM@0"]]);
    assert.deepEqual(others(forged("document.built", ({ data }) => { data.algorithms = { ...data.algorithms, builder: "builder@0" }; })), [["other_algorithm", "builder@0"]]);
    assert.deepEqual(others(forged("check.recorded", (event) => { event.data = { ...event.data, verdict: "fail", reason: "number_missing" } as typeof event.data; }, isNumbers))[0], ["different", "now pass"]);

    const { seq, ...check } = events.find((event) => event.type === "check.recorded" && isNumbers(event)) as LedgerEvent<"check.recorded">;
    const failed = { ...check.data, verdict: "fail", reason: "number_missing" };
    // What a model judges cannot be computed again, whoever records it.
    for (const change of [{ actor: MODEL }, { session: undefined }, { data: { ...failed, code: "M-SUPPORT-AUDIT", algorithm: "support@1" } }]) {
      const wrong = { ...check, seq, data: failed, ...change } as unknown as LedgerEvent;
      const history = [...events.slice(0, seq + 1), wrong, ...events.slice(seq + 1)];
      assert.deepEqual([...replay(history, read)].filter(({ what, result }) => what === "check" && result !== "same"), []);
    }
  });
});

test("a build right behind the last line computes its premises again, and an honest history stays the same", () => {
  const desk = new Desk({ auditor: true });
  const [open] = desk.paper({ text: RESULTS, section: "results" });
  const { lines } = desk.write(`{q} [[${open} ${WHOLE}]]`);
  buildDocument(desk, { session: desk.session, out: desk.project.paths.out });
  desk.write(`{i ${lines[1]!.handle}} So it is worth a try.`, { section: "limits", title: "Limits" });
  buildDocument(desk, { session: desk.session, out: desk.project.paths.out });
  const entries = [...replay(desk.ledger.events, readFrom(desk.blobs))];
  assert.ok(entries.some(({ code }) => code === "D-PREMISES"));
  assert.deepEqual(entries.filter(({ result }) => result !== "same"), []);
});
