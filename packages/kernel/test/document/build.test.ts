// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { DocumentIR, type Handle, type LedgerEvent, assertValid } from "@keraia/schema";
import { foldEvents, hashJson, sha256 } from "../../src/core/index.ts";
import { type BuildResult, DocumentView, type Target, buildDocument, changedBlocks, documentIr, documentModel, documentState, labelClaims, readFrom, recordFacts, render, replay, segment } from "../../src/document/index.ts";
import { Desk, KERNEL, MODEL, PERSON } from "./support/desk.ts";
import { example, RESULTS, SECRET, WHOLE } from "./support/example.ts";

const build = (desk: Desk): BuildResult & { read: (path: string) => string; out: string } => {
  const out = join(desk.project.paths.out, "review");
  const result = buildDocument(desk, { session: desk.session, out: desk.project.paths.out });
  return { ...result, out, read: (path) => readFileSync(join(out, path), "utf8") };
};

const keysIn = (bib: string) => [...bib.matchAll(/^@\w+\{(\w+),/gm)].map(([, key]) => key);
const refOf = (desk: Desk, handle: Handle) => ({ claim: desk.view.claim(handle)!.id });

describe("what goes into which target", () => {
  const { desk, claims } = example();
  const result = build(desk);
  const review = result.read("review.tex");
  const clean = result.read("sections/results.tex");
  const report = JSON.parse(result.read("build-report.json"));

  test("rejected claims are in no text, and the report names them with the reason", () => {
    for (const text of [review, clean, result.read("review-redacted.tex")]) assert.doesNotMatch(text, /never fails|77\\%/);
    assert.deepEqual(report.removed.map(({ handle, by, reason }: Record<string, string>) => [handle, by, reason]), [[claims.refuted, "M", "not_supported"], [claims.typed, "D", "number_missing"]]);
    assert.match(clean, new RegExp(`% keraia omitted c=${desk.view.claim(claims.typed)!.id} label=rejected\n`));
  });

  test("unverified claims are marked in the review and absent from the manuscript, unless a person accepted them", () => {
    assert.match(review, new RegExp(`\\\\keraiaunverified\\{It vanishes at scale~\\\\cite\\{oster2021closed\\}\\\\keraiaref\\{\\d\\}\\.\\}\\\\keraiamark\\{unverified\\}\\{${claims.waiting}\\}`));
    assert.doesNotMatch(clean, /vanishes/);
    assert.match(clean, /% keraia omitted c=\w{26} label=unverified\n/);
    assert.match(result.read("sections/limits.tex"), /label=accepted_unverified h=sha256:[0-9a-f]{64}\nSo it is worth a try\.\n/);
  });

  test("the manuscript has no marks, and cites only from kernel data", () => {
    assert.doesNotMatch(clean, /\\keraia/);
    assert.match(clean, /\n\\textquotedblleft\{\}The dense retriever outperforms a strong Lucene-BM25 system .* length of the passages is\.\\textquotedblright\{\}~\\cite\{karpukhin2020dense\}\n/);
    assert.match(clean, /Dense retrieval gains 9\\%-19\\% on open data~\\cite\{karpukhin2020dense,oster2021closed\}\.\n/, "the number comes from the source and is cited once");
    assert.match(clean, /^\\section\{Results\}$/m);
  });

  test("text of the author stays text", () => {
    assert.ok(clean.includes("We think that this matters, 100\\% \\& more: \\$x\\_1\\$ \\{a\\} \\textbackslash{}input\\{x\\} \\textasciitilde{} \\#1 \\textasciicircum{}.\n"), clean);
  });

  test("absence says who was asked, who did not answer, what was asked and who judged", () => {
    assert.match(clean, /A search of OpenAlex on 2026-12-03 with the query \\textquotedblleft\{\}retrieval for chemistry\\textquotedblright\{\} reported 12 records and returned 2 of them; DBLP did not answer\. None of the returned records was judged by the agent to match: retrieval for chemistry exams\.\n/);
    assert.match(review, /the query \\textquotedblleft\{\}\\keraiaauthorial\{retrieval for chemistry\}\\textquotedblright\{\}[^]* to match: \\keraiaauthorial\{retrieval for chemistry exams\}\.\\keraiamark\[D\]\{verified\}/, "the review shows which words are the agent's");
  });

  test("each text has a bibliography of what it cites, and keys are assigned once", () => {
    for (const bib of ["refs.bib", "review.bib"]) assert.deepEqual(keysIn(result.read(bib)), ["karpukhin2020dense", "oster2021closed"]);
    assert.match(review, /\n\\bibliography\{review\}\n/);
    assert.deepEqual(desk.ledger.events.filter(({ type }) => type === "bibkey.assigned").map(({ data }) => data), [{ source: "doi:10.1000/dense", key: "karpukhin2020dense" }, { source: "doi:10.1000/closed", key: "oster2021closed" }]);
    build(desk);
    assert.equal(desk.ledger.events.filter(({ type }) => type === "bibkey.assigned").length, 2);
  });

  test("the record of the build holds the document, every label and every file", () => {
    const { data } = desk.ledger.events.find((event) => event.type === "document.built")!;
    const ir = JSON.parse(desk.blobs.getText(data.ir));
    assertValid(DocumentIR, ir, "ir");
    assert.equal(hashJson(ir), data.ir.sha256);
    assert.equal(result.ir, data.ir.sha256);
    assert.deepEqual(ir.sections.map(({ slug, title }: { slug: string; title: string }) => [slug, title]), [["results", "Results"], ["limits", "Limits"]]);
    assert.equal(data.labels.length, desk.view.claims.size);
    assert.deepEqual(data.files.map(({ path }) => path).sort(), ["build-report.json", "keraia-review.sty", "keraia-unicode.sty", "refs.bib", "review-redacted.tex", "review.bib", "review.tex", "sections/limits.tex", "sections/results.tex"].filter((path) => path !== "build-report.json"));
    for (const { path, content } of data.files) assert.equal(sha256(result.read(path)), content.sha256, path);
    assert.deepEqual(report.files.map(({ path }: { path: string }) => path), data.files.map(({ path }) => path));
    assert.deepEqual(data.files.filter(({ content }) => content.class !== "public").map(({ path }) => path), ["review.tex"]);
  });

  test("the record of the build names the version of every algorithm that a result or a file rests on", () => {
    const { algorithms } = desk.ledger.events.findLast((event) => event.type === "document.built")!.data;
    const used = desk.ledger.events.flatMap((event) => (event.type === "check.recorded" && event.actor.kind === "kernel" && "claim" in event.data.target ? [[event.data.code, event.data.algorithm]] : []));
    const { builder, label, cm, segment, units, "unicode-latex": table, ...checks } = algorithms;
    assert.deepEqual(checks, Object.fromEntries(used));
    assert.deepEqual([builder, label, cm, segment, units, table].filter((version) => !/^[a-z-]+@\d+$/.test(version ?? "")), []);
  });

  test("the report has every check, open obligations and the account of the search", () => {
    const typed = report.claims.find(({ handle }: { handle: string }) => handle === claims.typed);
    assert.deepEqual(typed.checks.find(({ code }: { code: string }) => code === "D-NUM"), { code: "D-NUM", verdict: "fail", reason: "number_missing", algorithm: "D-NUM@1" });
    assert.deepEqual(report.obligations.map(({ code }: { code: string }) => code).sort(), ["unsigned_absence", "unsigned_authorial", "unsigned_authorial", "unsigned_digits", "unverified_claim"], "both titles and the claim of absence owe a signature as well");
    assert.deepEqual(report.search, { registries: [{ registry: "openalex", searches: 1, reported: 12, returned: 2 }], unanswered: ["dblp"], candidates: 0, read: { full_text: 2, abstract: 0, metadata: 0 }, cited: 2, uncited: [] });
    assert.equal(report.policy, desk.project.policyHash);
  });
});

describe("the evidence appendix", () => {
  const { desk } = example();
  const result = build(desk);
  const [full, redacted] = [result.read("review.tex"), result.read("review-redacted.tex")];

  test("the full review shows the fragments, the redacted one only places, hashes and quoted words of a closed source", () => {
    assert.match(full, /ten thousand pairs/);
    assert.doesNotMatch(redacted, /ten thousand pairs|only its readers/);
    assert.match(redacted, /nothing of its text may be passed on/);
    assert.match(redacted, /holds for it in every one of the settings/, "an open source stays complete");
    const fragment = [...desk.view.state.fragments.values()].find(({ snapshot }) => desk.view.state.snapshots.get(snapshot)!.source === "doi:10.1000/closed")!;
    assert.ok(redacted.includes(fragment.record.exactHash.slice(7)), "the hash of the fragment");
  });

  test("both are the same before the appendix", () => {
    const head = (tex: string) => tex.slice(0, tex.indexOf("\\section*{Evidence}"));
    assert.ok(head(full).length > 500);
    assert.equal(head(full), head(redacted));
  });

  test("every reference has its entry", () => {
    const refs = new Set([...full.matchAll(/\\keraiaref\{(\d+)\}/g)].map(([, n]) => n));
    assert.deepEqual([...full.matchAll(/\\keraiaevidence\{(\d+)\}/g)].map(([, n]) => n), [...refs].sort());
  });

  test("without the text of a closed source everything but the full review can be built again, byte for byte", () => {
    const refs = new Set([...desk.view.state.texts.values()].flatMap(({ text, structure }) => [text, structure]).filter((ref) => ref.class === "source_text" && ref.sources.includes("doi:10.1000/closed")).map(({ sha256 }) => sha256));
    const { data } = desk.ledger.events.find((event) => event.type === "document.built")!;
    // The state right before the build, but with the keys that it assigned.
    const events = desk.ledger.events.slice(0, desk.ledger.events.findIndex((event) => event.type === "document.built"));
    const offline = new DocumentView(foldEvents(events, documentState), desk.session, (blob) => (refs.has(blob.sha256) ? undefined : desk.blobs.getText(blob)));
    const files = new Map(render(documentModel(offline)).files.map(({ path, text }) => [path, text]));
    assert.equal(files.has("review.tex"), false);
    for (const { path, content } of data.files) if (path !== "review.tex") assert.equal(sha256(files.get(path)!), content.sha256, path);
  });
});

describe("determinism and files", () => {
  test("a build follows no link: the folder behind it is not its own", () => {
    for (const link of ["", "sections", "edited", "review.tex"]) {
      const desk = new Desk();
      desk.write("Text.");
      const { out } = build(desk);
      const [elsewhere, target] = [join(desk.project.paths.out, "..", "elsewhere"), join(out, link)];
      mkdirSync(elsewhere);
      writeFileSync(join(elsewhere, "results.tex"), "mine");
      rmSync(target, { recursive: true, force: true });
      symlinkSync(link === "review.tex" ? join(elsewhere, "results.tex") : elsewhere, target);
      const events = desk.ledger.events.length;
      assert.throws(() => build(desk), (error: Error) => error.message.includes(target), link);
      assert.deepEqual([readdirSync(elsewhere), readFileSync(join(elsewhere, "results.tex"), "utf8")], [["results.tex"], "mine"]);
      assert.equal(desk.ledger.events.length, events, "no build is recorded that nobody can read");
    }
  });

  test("a file of any earlier build is no edit: a crash may have left it there", () => {
    const desk = new Desk();
    const contents = ["One.", "Two.", "Three."].map((text) => { desk.write(text); return build(desk).read("sections/results.tex"); });
    writeFileSync(join(desk.project.paths.out, "review", "sections", "results.tex"), contents[0]!);
    desk.write("Four.");
    const { kept, read } = build(desk);
    assert.deepEqual(kept, []);
    assert.match(read("sections/results.tex"), /Four\./);
  });

  test("a ledger from somebody else cannot make a build move or delete a file outside its folder", () => {
    const desk = new Desk();
    desk.write("Text.");
    build(desk);
    const outside = join(desk.project.paths.out, "..", "precious.txt");
    writeFileSync(outside, "mine");
    const { data } = desk.ledger.events.at(-1) as LedgerEvent<"document.built">;
    for (const path of ["../../precious.txt", "sections/../../../precious.txt", outside]) for (const content of [data.report, desk.blobs.put("mine", { class: "public" })]) {
      desk.record({ type: "document.built", actor: KERNEL, session: desk.session, data: { ...data, build: desk.id(), files: [{ path, content }] } });
      assert.deepEqual(build(desk).kept, []);
      assert.equal(readFileSync(outside, "utf8"), "mine", path);
    }
  });

  test("the same history gives the same bytes", () => {
    const desks = [example().desk, example().desk] as const;
    const [first, second] = desks.map(build);
    assert.deepEqual(desks[0].ledger.events, desks[1].ledger.events, "with the same clock even the same ledger");
    for (const path of ["review.tex", "review-redacted.tex", "refs.bib", "review.bib", "sections/results.tex", "keraia-review.sty", "keraia-unicode.sty", "build-report.json"]) assert.equal(first!.read(path), second!.read(path), path);
    for (const path of ["review.tex", "refs.bib", "review.bib", "sections/results.tex", "keraia-unicode.sty", "keraia-review.sty"]) assert.match(first!.read(path), /^[\n -~]*$/, `${path} is ASCII`);
  });

  test("a character without a LaTeX command goes through the fallback, is reported and flagged", () => {
    const desk = new Desk();
    const [a] = desk.paper({ text: `${RESULTS} The sign ⍟ marks the winner of all these comparisons here.` }) as [Handle];
    const claim = desk.write(`{q} [[${a} "The sign ⍟ marks the winner of all these comparisons here."]]`).lines[1]!.handle!;
    const result = build(desk);
    assert.match(result.read("sections/results.tex"), /The sign \\keraiaU\{235F\} marks/);
    assert.ok(existsSync(join(result.out, "keraia-unicode.sty")));
    assert.match(result.read("keraia-unicode.sty"), /\\newcommand|\\DeclareRobustCommand/);
    const glyphs = () => JSON.parse(build(desk).read("build-report.json")).glyphs;
    assert.deepEqual(glyphs(), [{ code: "235F", handles: [claim] }]);
    const [b] = desk.paper({ id: "doi:10.1000/signs", text: "Here the sign \u235f stands next to the sign \u2346, and nobody knows what either of them means in the end.", csl: { type: "book", title: "Signs \u235f and \u2350" } }) as [Handle];
    const both = desk.line(`{q} [[${b} "Here the sign \u235f stands next to the sign \u2346" … "in the end."]]`).handle!;
    desk.line("Nobody types \u2344 here.");
    assert.deepEqual(glyphs(), [{ code: "2346", handles: [both] }, { code: "2350", sources: ["doi:10.1000/signs"] }, { code: "235F", handles: [claim, both], sources: ["doi:10.1000/signs"] }], "what is in no text is not in the report");
    assert.ok(desk.status(claim).flags.includes("glyph_fallback"));
    assert.ok(result.labels.find(({ flags }) => flags.includes("glyph_fallback")));
  });

  test("in other languages typed text can hold characters without a command, too", () => {
    const desk = new Desk({ language: "ka" });
    const search = desk.search("retrieval");
    const [own, topic, plain] = ["ეს ჩვენი აზრია.", `{n ${search}} კვლევები`, "We think so."].map((line) => desk.line(line).handle!) as [Handle, Handle, Handle];
    assert.deepEqual([own, topic, plain].map((claim) => desk.status(claim).flags.includes("glyph_fallback")), [true, true, false]);
    assert.match(build(desk).read("review.tex"), /\\keraiaU\{10D4\}\\keraiaU\{10E1\}/);
  });

  test("what a person rejected or decided to retract is in no text", () => {
    const desk = new Desk();
    const [kept, rejected, gone] = desk.write("We keep this.\nWe reject this.\nWe retract this.").lines.slice(1).map(({ handle }) => handle!) as [Handle, Handle, Handle];
    desk.decide(rejected, "reject");
    desk.decide(gone, "retract");
    const { read, labels } = build(desk);
    for (const path of ["review.tex", "sections/results.tex"]) {
      assert.match(read(path), /We keep this\./);
      assert.doesNotMatch(read(path), /We re/);
    }
    assert.deepEqual(labels.map(({ claim, label }) => [claim, label]).slice(1), [[desk.view.claim(kept)!.id, "authorial"], [desk.view.claim(rejected)!.id, "rejected"]]);
    assert.deepEqual(JSON.parse(read("build-report.json")).obligations.map(({ code, claim }: { code: string; claim: { claim: string } }) => [code, claim.claim]), labels.slice(0, 2).map(({ claim }) => ["unsigned_authorial", claim]), "only the title and the claim that stays");
  });

  test("a section keeps its place when a person takes its title away", () => {
    const desk = new Desk();
    const [heading] = desk.write("Text.", { title: "In 50 trials" }).lines.map(({ handle }) => handle!) as [Handle];
    desk.decide(heading, "retract");
    assert.equal(desk.label(heading), "rejected H");
    assert.match(build(desk).read("review.tex"), /\\section\{Section 1\}\n\n+\\keraiaauthorial\{Text\.\}/);
  });

  test("a rejected title is not printed, and a later build replaces the files", () => {
    const desk = new Desk();
    desk.write("Text.", { title: "As shown in [12]" });
    const first = build(desk);
    for (const path of ["review.tex", "sections/results.tex"]) assert.doesNotMatch(first.read(path), /As shown in/);
    assert.match(first.read("review.tex"), /\\section\{Section 1\}/);
    desk.write("Text.", { section: "limits", title: "Limits" });
    desk.write("Other text.", { title: "Results" });
    const second = build(desk);
    assert.match(second.read("sections/results.tex"), /\\section\{Results\}\n[^]*Other text\./);
    assert.deepEqual(readdirSync(join(second.out, "sections")).sort(), ["limits.tex", "results.tex"]);
  });

  test("a title of the document that cites, quotes or bears a mark is not printed, and the report says why", () => {
    for (const [title, reason] of [["Retrieval (Smith et al., 2020)", "citation_like"], ['"Dense" retrieval', "quotation_mark"], ["Retrieval (verified)", "status_glyph"], ["Retrieval \u202elaveirter", "control_character"]] as const) {
      const desk = new Desk({ title });
      desk.write("Text.");
      const result = build(desk);
      assert.match(result.read("review.tex"), /\\title\{review\}/);
      assert.deepEqual(JSON.parse(result.read("build-report.json")).title, { text: title, reason });
    }
    const desk = new Desk({ title: "What 50 trials of 2020 say about retrieval" });
    desk.write("Text.");
    const result = build(desk);
    assert.match(result.read("review.tex"), /\\title\{What 50 trials of 2020 say about retrieval\}/);
    assert.deepEqual(JSON.parse(result.read("build-report.json")).title, { text: "What 50 trials of 2020 say about retrieval" });
  });

  test("a build judges by what holds now: the glossary, and the authors of the work that is cited", () => {
    const desk = new Desk();
    const [a] = desk.paper({ id: "arxiv:2004.04906", text: RESULTS }) as [Handle];
    desk.record({ type: "glossary.updated", actor: PERSON, data: { added: ["GPT-4"], removed: [] } });
    const [, first, second] = desk.write(`It beats GPT-4 [[${a}]].\nIt helps, as Karpukhin et al. say [[${a}]].`).lines.map(({ handle }) => handle!) as [Handle, Handle, Handle];
    for (const claim of [first, second]) desk.decide(claim, "sign");
    assert.match(build(desk).read("sections/results.tex"), /GPT-4[^]*Karpukhin et al\./);
    desk.record({ type: "glossary.updated", actor: PERSON, data: { added: [], removed: ["GPT-4"] } });
    desk.paper({ id: "doi:10.1000/other", text: SECRET, csl: { type: "article-journal", title: "Other", author: [{ family: "Miller" }], issued: { "date-parts": [[2021]] } } });
    desk.record({ type: "source.merged", actor: KERNEL, session: desk.session, data: { from: "arxiv:2004.04906", into: "doi:10.1000/other", reason: "published_version", responses: [] } });
    assert.doesNotMatch(build(desk).read("sections/results.tex"), /GPT|Karpukhin/);
    assert.deepEqual([first, second].map((claim) => desk.label(claim)), ["rejected D number_missing", "rejected D foreign_author"]);
    const from = desk.ledger.events.length;
    build(desk);
    assert.deepEqual(desk.ledger.events.slice(from).map(({ type }) => type), ["document.built"], "an unchanged result is not repeated");
    assert.deepEqual([...replay(desk.ledger.events, readFrom(desk.blobs))].filter(({ result }) => result !== "same"), []);
  });

  test("a claim stands at its recorded place, whenever it was recorded", () => {
    const desk = new Desk();
    const [, first, second] = desk.write("First.\n\nSecond.").lines.map(({ claim }) => claim!.claim) as [string, string, string];
    desk.retract(desk.view.claim(first)!.handle!);
    const late = desk.id();
    const { data } = desk.ledger.events.findLast((event) => event.type === "claim.asserted")!;
    desk.record(
      { type: "handle.issued", actor: MODEL, session: desk.session, data: { handle: desk.handles.next("c"), document: "review", target: { kind: "claim", claim: late } } },
      { type: "claim.asserted", actor: MODEL, session: desk.session, data: { ...data, claim: late, paragraph: 0, ord: 0 } },
    );
    assert.deepEqual(documentIr(desk.view).sections[0]!.paragraphs.map(({ claims }) => claims[0]!.claim), [late, second]);
    desk.write("Text.", { title: "{a} Plain title" });
    assert.equal(documentIr(desk.view).sections[0]!.title, "Plain title", "a tag is no part of the title");
  });

  test("edits outside the system are found, and a build keeps a copy of them", () => {
    const { desk } = example();
    const first = build(desk);
    const path = join(first.out, "sections/results.tex");
    const tex = first.read("sections/results.tex");
    assert.deepEqual(changedBlocks(tex), { changed: [], added: [] });
    assert.deepEqual(changedBlocks(tex.replace("Dense retrieval gains", "Dense\n  retrieval gains")), { changed: [], added: [] }, "line breaks do not matter");
    const edited = tex.replace("on open data", "on all data");
    assert.deepEqual(changedBlocks(edited).changed.map(({ label }) => label), ["verified"]);
    assert.deepEqual(changedBlocks(`${tex}\nIt always wins (Smith, 2020).\n`), { changed: [], added: ["It always wins (Smith, 2020)."] }, "a paragraph that no claim stands behind");
    assert.equal(changedBlocks(tex.replace(/^% keraia c=.*\n/m, "")).added.length, 1, "a claim whose comment is gone");
    writeFileSync(path, edited);
    const second = build(desk);
    assert.equal(second.read("sections/results.tex"), tex);
    assert.equal(second.kept.length, 1);
    assert.equal(readFileSync(second.kept[0]!, "utf8"), edited);
    assert.deepEqual(build(desk).kept, []);
  });

  test("the published version is cited when a preprint was read, and the appendix says what was read", () => {
    const desk = new Desk();
    const [a] = desk.paper({ id: "arxiv:2004.04906", text: RESULTS }) as [Handle];
    desk.paper({ id: "doi:10.1000/published", text: SECRET, csl: { type: "article-journal", title: "Published", author: [{ family: "Karpukhin" }], issued: { "date-parts": [[2021]] } } });
    desk.write(`{q} [[${a} ${WHOLE}]]`);
    desk.record({ type: "source.merged", actor: { kind: "kernel", version: "0.1.0" }, session: desk.session, data: { from: "arxiv:2004.04906", into: "doi:10.1000/published", reason: "published_version", responses: [] } });
    const result = build(desk);
    assert.match(result.read("sections/results.tex"), /\\cite\{karpukhin2021published\}/);
    assert.match(result.read("review.tex"), /doi:10\.1000\/x/);
  });

  test("the model for other renderers says of every piece of text whose it is", () => {
    const { desk, claims } = example();
    const model = documentModel(desk.view);
    const claim = model.sections[0]!.paragraphs[0]!.find(({ handle }) => handle === claims.value)!;
    assert.deepEqual(claim.runs.map((run) => [run.t, "text" in run ? run.text : run.sources]), [["text", "Dense retrieval gains "], ["value", "9%-19%"], ["text", " on open data "], ["cite", ["doi:10.1000/dense", "doi:10.1000/closed"]], ["text", "."]]);
    assert.deepEqual(model.removed.map(({ handle }) => handle), [claims.refuted, claims.typed]);
    assert.equal(model.summary.verified, [...labelClaims(desk.view).values()].filter(({ result }) => result.label === "verified").length);
    assert.equal(segment(RESULTS, { pages: [], sections: [], references: null, citations: [] }, "full_text").length, 1);
  });

  test("an inference is recorded as resting on premises, with the result at the time of the build", () => {
    for (const isRetracted of [false, true]) {
      const { desk, claims } = example();
      const results = () => desk.ledger.events.flatMap((event) => (event.type === "check.recorded" && event.data.code === "D-PREMISES" ? [event.data.verdict === "pass" ? "pass" : event.data.reason] : []));
      build(desk);
      assert.deepEqual(results(), ["pass"]);
      build(desk);
      assert.deepEqual(results(), ["pass"], "an unchanged result is not repeated");
      desk.decide(claims.quote, "reject");
      build(desk);
      build(desk);
      assert.deepEqual(results(), ["pass", "premise_rejected"]);
      if (isRetracted) desk.retract(claims.inference);
      desk.retract(claims.quote);
      build(desk);
      assert.deepEqual(results().slice(2), isRetracted ? [] : ["inactive_premise"], "another reason is another result, and a retracted inference needs none");
    }
  });
});

describe("which files a build writes, and what it does with those it finds", () => {
  test("a build of some targets has only their files", () => {
    const { desk } = example();
    assert.throws(() => render(documentModel(desk.view)), /has no citation key/, "the facts come first");
    assert.deepEqual([recordFacts(desk, desk.session), recordFacts(desk, desk.session)], [true, false]);
    const paths = (targets: Target[]) => render(documentModel(desk.view), targets).files.map(({ path }) => path);
    assert.deepEqual(paths(["review"]), ["keraia-review.sty", "keraia-unicode.sty", "review-redacted.tex", "review.bib", "review.tex"]);
    assert.deepEqual(paths(["clean"]), ["keraia-unicode.sty", "refs.bib", "sections/limits.tex", "sections/results.tex"]);
  });

  test("a kernel that brings no clock gets that of the system", () => {
    const desk = new Desk();
    desk.write("Text.");
    const { ledger, blobs, handles } = desk;
    const { build: id } = buildDocument({ ledger, blobs, handles }, { session: desk.session, out: desk.project.paths.out });
    assert.ok(id > desk.id(), "the desk has a clock that stands still in the past");
  });

  test("a section whose title was refused has a heading all the same, so its text does not stand under the title above", () => {
    const desk = new Desk();
    desk.write("We tried it.", { title: "Claims that later work has refuted" });
    desk.write("It works for us.", { section: "limits", title: 'What "works"' });
    const { read } = build(desk);
    const limits = read("sections/limits.tex");
    assert.match(limits, /\n% keraia omitted c=\w{26} label=rejected\n\\section\{Section 2\}\n\n% keraia c=[^\n]+\nIt works for us\.\n$/);
    assert.match(read("review.tex"), /\n\\section\{Section 2\}\n/, "the same as in the review");
    assert.deepEqual(changedBlocks(limits), { changed: [], added: [] }, "nobody has added this line");
    assert.deepEqual(changedBlocks(limits.replace("Section 2}", "What works}")).added, ["\\section{What works}"]);
  });

  test("what had failed before it was withdrawn or reworded is counted in the review, and the report has it with the reason", () => {
    const desk = new Desk();
    // The checker will reject something on the second one, and then nothing can be reworded there any more.
    const [handle, other] = desk.paper({ text: `${RESULTS}\n\n${RESULTS} Once more.` }) as [Handle, Handle];
    const count = () => /by a person[^;]*;/.exec(build(desk).read("review.tex"))![0];
    const [, wrong, worse, unproven, fine, own] = desk.write([`It gains 77% [[${handle}]].`, `It gains 78% [[${handle}]].`, `It never fails [[${other}]].`, `It helps [[${other}]].`, "We tried 3 systems."].join("\n")).lines.map(({ handle }) => handle!) as Handle[];
    assert.equal(count(), "by a person;");
    desk.retract(fine!);
    desk.retract(own!);
    assert.equal(count(), "by a person;", "these had passed, and a remark on their digits is no failure");
    desk.verdict(unproven!, "M-SUPPORT-CHECK", "fail");
    desk.retract(unproven!);
    assert.equal(count(), "by a person, and 1 more had failed a check before it was withdrawn or reworded;");
    desk.revise(wrong!, `It gains 76% [[${handle}]].`);
    desk.revise(wrong!, `It gains 9%-19% [[${handle}]].`);
    desk.write("Another text."); // Takes the place of all that is left: the one that is right by now, and `worse`.
    assert.equal(count(), "by a person, and 4 more had failed a check before they were withdrawn or reworded;");
    assert.deepEqual(JSON.parse(build(desk).read("build-report.json")).withdrawn, [
      { ...refOf(desk, wrong!), version: 1, handle: wrong, text: `It gains 77% [[${handle}]].`, failed: [{ code: "D-NUM", reason: "number_missing" }] },
      { ...refOf(desk, wrong!), version: 2, handle: wrong, text: `It gains 76% [[${handle}]].`, failed: [{ code: "D-NUM", reason: "number_missing" }] },
      { ...refOf(desk, worse!), version: 1, handle: worse, text: `It gains 78% [[${handle}]].`, failed: [{ code: "D-NUM", reason: "number_missing" }] },
      { ...refOf(desk, unproven!), version: 1, handle: unproven, text: `It never fails [[${other}]].`, failed: [{ code: "M-SUPPORT-CHECK", reason: "not_supported" }] },
    ]);
  });

  test("the review counts the quotations whose context is in doubt and marks those that the auditor disputes, and the report names both", () => {
    const desk = new Desk({ auditor: true });
    const [good, bad, unsure, silent] = ["strong", "weak", "new", "old"].map((word) => {
      const [passage] = desk.paper({ id: `doi:10.1000/${word}`, text: RESULTS.replace("strong", word) });
      return desk.line(`{q} [[${passage} ${WHOLE}]]`).handle!;
    }) as [Handle, Handle, Handle, Handle];
    desk.verdict(good, "M-SUPPORT-AUDIT", "pass");
    desk.verdict(bad, "M-SUPPORT-AUDIT", "fail", undefined, { reason: "out_of_context" });
    desk.verdict(unsure, "M-SUPPORT-AUDIT", "inconclusive");
    const { read } = build(desk);
    const review = read("review.tex");
    assert.match(review, /with the reasons\. Quotations that the auditor sees taken out of their context: 1\. Quotations whose context nobody has judged: 2\.\n/);
    assert.deepEqual([...review.matchAll(/\\keraiamark\[D\]\{verified\}\{(c:\w+)\}\\keraiaflags\{out-of-context\}/g)].map(([, handle]) => handle), [bad]);
    const nameOf = (handle: Handle) => ({ ...refOf(desk, handle), version: 1, handle, label: "verified", by: "D" });
    assert.deepEqual(JSON.parse(read("build-report.json")).context, { disputed: [nameOf(bad)], unjudged: [nameOf(unsure), nameOf(silent)] });
    // What is not in the text is in no doubt either.
    for (const claim of [bad, unsure, silent]) desk.decide(claim, "reject");
    assert.match(build(desk).read("review.tex"), /with the reasons\.\n/);
  });

  test("a document without a statement can be built", () => {
    const { read } = build(new Desk());
    assert.match(read("review.tex"), /Statements in this document: none\. 0 statements were removed/);
    assert.match(read("review.tex"), /\\section\*\{Evidence\}\nNo statement of this document points at a source\.\n\\end\{document\}\n$/);
  });

  test("one fragment makes the review a text of its source, and without the text of an open one there is no review", () => {
    const desk = new Desk();
    const [handle] = desk.paper({ text: RESULTS, stored: { url: "https://example.org/paper.pdf" } }) as [Handle];
    desk.line(`It helps [[${handle}]].`);
    assert.deepEqual([recordFacts(desk, desk.session), recordFacts(desk, desk.session)], [true, false], "one key is a fact");
    const { files, read } = build(desk);
    assert.deepEqual(files.filter(({ content }) => content.class !== "public"), [{ path: "review.tex", content: { sha256: sha256(read("review.tex")), class: "source_text", sources: ["doi:10.1000/dense"] } }]);
    assert.doesNotMatch(read("review.tex"), /undefined|example\.org/, "only of a web page the address counts");
    const texts = new Set([...desk.view.state.texts.values()].map(({ text }) => text.sha256));
    const unread = new DocumentView(foldEvents(desk.ledger.events, documentState), desk.session, (blob) => (texts.has(blob.sha256) ? undefined : readFrom(desk.blobs)(blob)));
    assert.deepEqual(render(documentModel(unread), ["review"]).files.map(({ path }) => path), ["keraia-review.sty", "keraia-unicode.sty", "review.bib"]);
    const page = desk.paper({ id: "url:https://example.org/a", origin: "web", text: "This page was read, but nobody recorded under which address it was found, so none can be shown in the review." })[0]!;
    desk.line(`The page says so [[${page}]].`);
    assert.doesNotMatch(build(desk).read("review.tex"), /undefined/);
  });

  test("a work that only unproven statements cite is in the bibliography of the review, and the manuscript has nothing of it", () => {
    const desk = new Desk();
    const [quoted, doubtful] = ["a", "b"].map((name) => desk.paper({ id: `doi:10.1000/${name}`, text: RESULTS, csl: { type: "book", title: `Book ${name}` } })[0]!) as [Handle, Handle];
    desk.write(`{q} [[${quoted} ${WHOLE}]]\nIt helps everybody [[${doubtful}]].`);
    const { read } = build(desk);
    assert.deepEqual([keysIn(read("refs.bib")), keysIn(read("review.bib"))], [["book"], ["book", "bookb"]]);
    assert.equal(read("refs.bib"), read("review.bib").split("\n\n")[0] + "\n", "the entry itself is the same");
  });

  test("two works never share a key, not even those of one build", () => {
    const desk = new Desk();
    const [a, b] = ["a", "b"].map((name) => desk.paper({ id: `doi:10.1000/${name}`, text: `${RESULTS} So says ${name}.` })[0]!) as [Handle, Handle];
    desk.line(`It helps [[${a}]] [[${b}]].`);
    const keys = keysIn(build(desk).read("review.bib"));
    assert.deepEqual([keys.length, new Set(keys).size], [2, 2], keys.join());
  });

  test("a paragraph of which nothing is left leaves no gap", () => {
    const desk = new Desk();
    const [handle] = desk.paper({ text: RESULTS }) as [Handle];
    desk.write(`One.\n\nIt gains 77% [[${handle}]].\n\nTwo.`);
    assert.match(build(desk).read("review.tex"), /\\keraiaauthorial\{One\.\}[^\n]*\n\n\\keraiaauthorial\{Two\.\}/);
  });

  test("the last block of a file ends with the file or with an empty line", () => {
    const tex = build(example().desk).read("sections/limits.tex");
    for (const same of [tex, tex.trimEnd(), `${tex}\n  \n`]) assert.deepEqual(changedBlocks(same), { changed: [], added: [] }, JSON.stringify(same.slice(-9)));
    assert.deepEqual(changedBlocks(`${tex} \nIt always wins.\n`), { changed: [], added: ["It always wins."] });
  });

  test("a file that somebody put there before the first build is kept, and one that is right already is not", () => {
    const { desk } = example();
    const own = join(desk.project.paths.out, "review", "sections", "results.tex");
    mkdirSync(join(own, ".."), { recursive: true });
    for (const text of ["My own text.", "My second text."]) {
      writeFileSync(own, text);
      const { kept, out } = build(desk);
      assert.deepEqual(kept, [join(out, "edited", `${sha256(text).slice(7, 15)}-results.tex`)]);
      assert.equal(readFileSync(kept[0]!, "utf8"), text);
    }
    const twin = example().desk;
    cpSync(join(desk.project.paths.out, "review"), join(twin.project.paths.out, "review"), { recursive: true });
    assert.deepEqual(build(twin).kept, []);
  });

  test("the file of a section that this branch does not have goes, but not what somebody wrote into it", () => {
    for (const edited of [false, true]) {
      const desk = new Desk();
      desk.write("Text.");
      const other = desk.branch();
      desk.write("More text.", { section: "limits", title: "Limits" });
      const { out } = build(desk);
      const path = join(out, "sections", "limits.tex");
      if (edited) writeFileSync(path, "Mine.");
      desk.session = other;
      const { kept } = build(desk);
      assert.equal(existsSync(path), false);
      assert.deepEqual(kept.map((copy) => readFileSync(copy, "utf8")), edited ? ["Mine."] : []);
    }
  });

  test("the report has a line for every claim, titles included, with its flags, its checks and what it lacks", () => {
    const { desk, claims } = example();
    const [unchecked] = desk.paper({ id: "doi:10.1000/unchecked", text: `${RESULTS} Nobody has asked for it.`, checks: { "D-RETRACT": null } }) as [Handle];
    const pending = desk.line(`{q} [[${unchecked} ${WHOLE}]]`).handle!;
    const report = JSON.parse(build(desk).read("build-report.json"));
    const titles = [...desk.view.claims.values()].filter(({ slot }) => slot === "heading").map(({ handle }) => handle);
    const { quote, value, refuted, typed, authorial, absence, waiting, inference } = claims;
    assert.deepEqual(report.claims.map(({ handle }: { handle: Handle }) => handle), [titles[0], quote, value, refuted, typed, authorial, absence, waiting, titles[1], inference, titles[2], pending]);
    const lineOf = (handle: Handle) => report.claims.find((line: { handle: Handle }) => line.handle === handle);
    assert.deepEqual([lineOf(pending).label, lineOf(pending).missing, lineOf(quote).missing], ["pending", ["D-RETRACT"], []]);
    const { checks, claim, ...rest } = lineOf(authorial);
    assert.equal(claim, desk.view.claim(authorial)!.id);
    assert.deepEqual(rest, { version: 1, handle: authorial, label: "authorial", section: "results", kind: "authorial", flags: ["digits"], review: true, clean: true, missing: [] });
    assert.deepEqual(checks.filter(({ verdict }: { verdict: string }) => verdict !== "pass"), [
      { code: "D-NUM-AUTHORIAL", verdict: "fail", reason: "digits_present", algorithm: "D-NUM-AUTHORIAL@1", flags: ["digits"] },
      { code: "D-NUM-RUN", verdict: "fail", reason: "number_not_in_run", algorithm: "D-NUM-RUN@1" },
    ]);
    assert.deepEqual(report.omitted.map(({ handle, label }: { handle: Handle; label: string }) => [handle, label]), [[waiting, "unverified"], [pending, "pending"]]);
  });
});
