// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { TextExtractor } from "../../../kernel/src/core/index.ts";
import type { BibliographyEntry, ExtractionResult, LedgerEvent, VerifyRefusal, VerifyReport } from "@keraia/schema";
import type { Question } from "../../../kernel/src/registry/index.ts";
import { type BibliographyPort, type RegistryPort, type VerifyOptions, verifyBundle } from "../../src/verify/index.ts";
import { tempDir } from "../../../kernel/test/support/env.ts";
import { FakeRegistries, type FakeWork, answer, bodies, silent } from "../../../kernel/test/support/registry.ts";
import { type Made, checkBench, draftBench, releaseBench } from "./support/bench.ts";
import { codes } from "./support/damage.ts";
import { Forgery, assemble, blobPath } from "./support/forge.ts";

const outcomeOf = (answer: VerifyReport | VerifyRefusal, step: string): string | undefined => (answer.exit === 3 ? undefined : answer.steps.find((one) => one.step === step)!.outcome);
/** The bundle again on the disk: the folder of a test goes away with it. */
const verify = ({ bytes }: Made, options: VerifyOptions) => { const path = join(tempDir(), "b.zip"); writeFileSync(path, bytes); return verifyBundle(path, options); };

describe("a bibliography check next to the file that it was about", () => {
  const bench = checkBench();
  const bundle = bench.bundle();
  const { bibliography: _id, entries: _entries, ...facts } = (bench.events.find(({ type }) => type === "bibliography.recorded") as LedgerEvent<"bibliography.recorded">).data;
  const port = (entries: readonly BibliographyEntry[] = bench.entries, more: Partial<typeof facts> = {}): BibliographyPort => ({ parser: "bibliography@1", read: () => ({ facts: { ...facts, ...more }, entries }) });
  const input = (content: string, bibliography?: BibliographyPort) => ({ input: { path: "refs.bib", content: Buffer.from(content), ...(bibliography && { bibliography }) } });

  test("passes only with this file and these entries", async () => {
    const made = await bundle;
    const right = await verify(made, input(bench.file, port()));
    assert.deepEqual([right.exit, outcomeOf(right, "input")], [0, "passed"]);
    const other = await verify(made, input(`${bench.file}\n`, port()));
    assert.deepEqual([other.exit, codes(other)], [1, ["input/other_file breaks"]]);
    for (const changed of [port(bench.entries.slice(1)), port(bench.entries, { citeKeys: ["dense"] }), port(bench.entries, { problems: [{ line: 3, code: "missing_file", detail: "x" }] as never })]) {
      const answer = await verify(made, input(bench.file, changed));
      assert.deepEqual([answer.exit, codes(answer)], [1, ["input/entries_differ breaks"]]);
    }
  });

  test("says so when nobody here can read the file as it was read then", async () => {
    for (const none of [undefined, { ...port(), parser: "bibliography@2" as const }]) {
      const answer = await verify(await bundle, input(bench.file, none));
      assert.deepEqual([answer.exit, codes(answer)], [2, ["input/parser_missing opens"]]);
    }
  });

  test("without the file nothing is said about it", async () => assert.equal(outcomeOf(await verify(await bundle, {}), "input"), "not_applicable"));
});

describe("the registries as they are now", () => {
  const RETRACTED: FakeWork = { title: "Answers Without a Single Error at Last", authors: ["Ivo Perfect"], year: 2019, venue: "Journal of Retrieval", doi: "10.1000/retracted", notices: ["retraction"], openalex: { retracted: true } };
  const DENSE: FakeWork = { title: "Dense Passage Retrieval for Open Questions", authors: ["Vladimir Karpukhin"], year: 2020, venue: "Journal of Retrieval", doi: "10.1000/dense" };
  const bundle = checkBench().bundle();
  const world = (...works: FakeWork[]): RegistryPort & { asked: Question[] } => {
    const registries = new FakeRegistries(...works);
    const asked: Question[] = [];
    return { asked, ask: async (question) => { asked.push(question); return registries.answer(question); } };
  };

  test("agree with a bundle that is still true, and are asked only if somebody wants that", async () => {
    const port = world(DENSE, RETRACTED);
    const quiet = await verify(await bundle, {});
    assert.deepEqual([quiet.exit, outcomeOf(quiet, "online"), port.asked.length], [0, "not_applicable", 0]);
    const answer = await verify(await bundle, { online: port });
    assert.deepEqual([answer.exit, outcomeOf(answer, "online"), codes(answer)], [0, "passed", []]);
    assert.ok(port.asked.length > 3);
  });

  test("find made-up answers out: a DOI that nobody registered, and a retraction that was already known then", async () => {
    const gone = await verify(await bundle, { online: world(RETRACTED) });
    assert.deepEqual([gone.exit, codes(gone).includes("online/contradiction breaks")], [1, true]);
    // The notice is of 2020, and the check says that it saw none in 2026.
    const notice = await verify(await bundle, { online: world({ ...DENSE, notices: ["retraction"] }, RETRACTED) });
    assert.deepEqual([notice.exit, codes(notice).includes("online/contradiction breaks")], [1, true]);
  });

  test("do not turn what time explains into an accusation", async () => {
    // OpenAlex marks it without a day, so nobody can say since when.
    const news = await verify(await bundle, { online: world({ ...DENSE, openalex: { retracted: true } }, RETRACTED) });
    assert.notEqual(news.exit, 1, JSON.stringify(codes(news)));
    assert.ok(codes(news).some((code) => code.startsWith("online/new_information")));
    assert.ok(codes(news).every((code) => code.startsWith("online/")), "the other steps are what they were");
    // The same notice as above, but from a day after the check, or from no day at all.
    const registries = new FakeRegistries({ ...DENSE, notices: ["retraction"] }, RETRACTED);
    const dates = [`,"updated":{"date-time":"2027-02-01T00:00:00Z"}`, "", `,"updated":{"date-parts":[[2026]]}`];
    for (const date of dates) {
      const ask = async (question: Question) => {
        const { response } = registries.answer(question);
        const body = "body" in response.fetch && response.fetch.body ? Buffer.from(bodies.get(response.fetch.body.sha256)!).toString() : "";
        return body.includes("updated-by") ? answer(question, body.replaceAll(`,"updated":{"date-time":"2020-01-01T00:00:00Z"}`, date)) : registries.answer(question);
      };
      const later = await verify(await bundle, { online: { ask } });
      assert.ok(codes(later).includes("online/new_information tells") && later.exit !== 1, `${date}: ${codes(later).join()}`);
    }
  });

  test("that are silent accuse nobody", async () => {
    const answer = await verify(await bundle, { online: { ask: async (question) => silent(question) } });
    assert.notEqual(answer.exit, 1);
    assert.deepEqual([...new Set(codes(answer).map((code) => code.split(" ")[0]))], ["online/no_answer"]);
  });
});

describe("copies of the reader", () => {
  const bundle = draftBench({ isClosed: true }).bundle();
  const closed = async () => {
    const made = await bundle;
    const f = new Forgery(made);
    const { data: { content } } = f.one("snapshot.stored", ({ data }) => data.source === "doi:10.1000/closed");
    const { data } = f.one("snapshot.extracted", (event) => event.data.snapshot === content.sha256);
    assert.ok(data.outcome === "ok");
    const folder = tempDir();
    const save = (name: string, bytes: Uint8Array) => { const path = join(folder, name); writeFileSync(path, bytes); return path; };
    const extractorOf = (change: Partial<ExtractionResult> = {}): TextExtractor => ({ extract: async () => ({ ok: true, result: { text: Buffer.from(made.blobs.get(data.text.sha256)!).toString(), ...f.json(data.structure), extractor: data.extractor, ...change } }) });
    const [{ data: { selectors } }] = [f.one("fragments.segmented", (event) => event.data.text === data.text.sha256)];
    const texts = [data.text, data.structure, selectors].map(({ sha256 }, i) => save(`text-${i}`, made.blobs.get(sha256)!));
    return { made, f, data, extractorOf, pdf: save("paper.pdf", made.blobs.get(content.sha256)!), texts, other: save("other.pdf", Buffer.from("another paper")) };
  };

  test("fill the gap that a license leaves, by their hash alone", async () => {
    const { made, f, data, pdf, texts, other } = await closed();
    const before = await verify(made, {});
    assert.deepEqual([before.exit, outcomeOf(before, "claims")], [2, "consistency_only"]);
    assert.ok(!f.files.has(blobPath(data.text.sha256)));
    const after = await verify(made, { copies: { files: [pdf, ...texts, other] } });
    assert.deepEqual([outcomeOf(after, "claims"), after.exit === 3 ? [] : after.ignoredCopies], ["passed", [other]]);
    assert.equal(after.exit, 0, JSON.stringify(codes(after)));
  });

  test("give their text only if the same program takes the same text out of them", async () => {
    const { made, pdf, extractorOf } = await closed();
    const same = await verify(made, { copies: { files: [pdf], extractor: extractorOf() } });
    assert.deepEqual([same.exit, codes(same).filter((code) => !code.endsWith("tells"))], [0, []]);
    for (const change of [{ text: "something else" }, { extractor: { name: "test", version: "2", params: `sha256:${"0".repeat(64)}` as const } }, { pages: null }] as Partial<ExtractionResult>[]) {
      const answer = await verify(made, { copies: { files: [pdf], extractor: extractorOf(change) } });
      assert.deepEqual([answer.exit, outcomeOf(answer, "claims")], [2, "consistency_only"]);
    }
  });

  test("show a claim that its source does not bear out", async () => {
    const { made, pdf, extractorOf } = await closed();
    const f = new Forgery(made);
    const event = f.claim("This closed article reports");
    const { hash, data } = event;
    data.evidence[0]!.quote = data.evidence[0]!.quote!.replace("vanishes", "persists");
    const { claim } = data;
    f.history({ keep: (one) => one.hash === hash || (one.type === "check.recorded" && "claim" in one.data.target && one.data.target.claim === claim) });
    const path = join(tempDir(), "forged.zip");
    writeFileSync(path, assemble(f.pieces()));
    assert.equal((await verifyBundle(path)).exit, 2, "nobody can see it without the text");
    assert.equal((await verifyBundle(path, { copies: { files: [pdf], extractor: extractorOf() } })).exit, 1);
  });
});

describe("a signed release", () => {
  test("in which nobody signed that nothing was found is told so in the words for every missing signature", async () => {
    const bench = releaseBench();
    const f = new Forgery(await bench.bundle({ release: bench.release }));
    const { claim } = f.claim("retrieval for chemistry exams").data;
    f.remove(f.last("human.decided", ({ data }) => data.decision === "sign" && data.claim === claim));
    const report = await f.history({ patch: (event) => { if (event.type === "release.gated") Object.assign(event.data, { outcome: "ready", obligations: [] }); } }).verify() as VerifyReport;
    assert.equal(report.exit, 1);
    assert.ok(codes(report).some((code) => code.startsWith("release/unsigned_claim ")), codes(report).join(", "));
  });
});
