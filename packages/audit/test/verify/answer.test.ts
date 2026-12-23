// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { GUARANTEES, VerifyRefusal, VerifyReport, check } from "@keraia/schema";
import { verifyBundle, verifyText } from "../../src/verify/index.ts";
import { tempDir } from "../../../kernel/test/support/env.ts";
import { type Made, assertOthersWork, checkBench, draftBench, releaseBench } from "./support/bench.ts";
import { codes } from "./support/damage.ts";
import { Forgery } from "./support/forge.ts";

const release = (() => { const bench = releaseBench(); return bench.bundle({ release: bench.release }); })();
const closed = draftBench({ isClosed: true }).bundle();
const bib = checkBench().bundle();
const saved = async (made: Promise<Made>): Promise<string> => { const { bytes, plan } = await made; const path = join(tempDir(), plan.file); writeFileSync(path, bytes); return path; };
const report = async (made: Promise<Made>): Promise<VerifyReport> => { const answer = await verifyBundle(await saved(made)); assert.ok(answer.exit !== 3, JSON.stringify(answer)); return answer; };
const limitsOf = GUARANTEES.filter(({ kind }) => kind === "non_claim");

describe("the answer of a verifier", () => {
  test("says of an honest release that it passed, and next to it what that does not prove", async () => {
    const answer = await report(release);
    assert.equal(answer.exit, 0, JSON.stringify(codes(answer)));
    assert.ok(check(VerifyReport, answer).ok);
    assert.deepEqual(answer.limits, limitsOf.map(({ id }) => id));
    const text = verifyText(answer);
    assert.match(text, /^PASSED\. /);
    for (const { text: limit } of limitsOf) assert.ok(text.includes(limit), limit);
    assert.match(text, /What no check of a bundle can prove, this one neither:/);
    assert.match(text, /whoever writes a new history/i);
    assert.ok(text.includes(answer.digest!));
    assert.deepEqual(answer.assurance.map(({ id, status }) => [id, status]), ["G1", "G2", "G3", "G4", "G5", "G6"].map((id) => [id, "full"]));
  });

  test("passes a release whose claims rest on the auditor, as far as the person was not asked to read them", async () => {
    const bench = releaseBench({ isBrief: true });
    const made = bench.bundle({ release: bench.release });
    const answer = await report(made);
    assert.equal(answer.exit, 0, JSON.stringify(answer.findings));
    assert.ok(new Forgery(await made).last("document.built").data.labels.some(({ label, by }) => label === "verified" && by === "M"));
  });

  test("keeps apart what was proven and what was only compared with other records", async () => {
    const answer = await report(closed);
    assert.equal(answer.exit, 2);
    const text = verifyText(answer);
    assert.match(text, /^NOT FULLY CHECKED\. .*This is no pass\./);
    assert.match(text, /What could not be checked in full:\n- .*may not be passed on/);
    assert.doesNotMatch(text, /^PASSED|What is broken/m);
    const g1 = answer.assurance.find(({ id }) => id === "G1")!;
    assert.deepEqual([g1.status, g1.because.includes("blobs")], ["consistency", true]);
    assert.match(text, /G1: Checked for consistency only \(.*blobs/);
    for (const { text: limit } of limitsOf) assert.ok(text.includes(limit));
  });

  test("says of a broken bundle what is broken and where, and comforts nobody with limits", async () => {
    const f = new Forgery(await release);
    f.edit("data/document/review.tex", (text) => text.replace("One machine", "One phone"));
    const answer = await f.manifests().verify();
    assert.equal(answer.exit, 1);
    const text = verifyText(answer);
    assert.match(text, /^BROKEN\. /);
    assert.match(text, /What is broken:\n- .*\[derived\/file_differs\]\n {4}data\/document\/review\.tex/);
    assert.doesNotMatch(text, /PASSED|What no check of a bundle can prove/);
  });

  test("tells whoever checks a bibliography that nobody has compared it with his file", async () => {
    const answer = await report(bib);
    assert.equal(answer.exit, 0);
    assert.match(verifyText(answer), /That the entries are those of your file: nobody has compared them with it\./);
    assert.deepEqual(answer.assurance.map(({ id }) => id), ["G5", "G6"]);
  });

  test("is no verdict when there is nothing to judge, and does not sound like one", async () => {
    const newer = new Forgery(await bib);
    newer.edit("data/ledger/head.json", (text) => text.replace(/"format":"bundle@[\d.]+"/, "\"format\":\"bundle@9.0\""));
    for (const answer of [await verifyBundle(join(tempDir(), "none.zip")), await newer.manifests().verify()]) {
      assert.equal(answer.exit, 3);
      assert.ok(check(VerifyRefusal, answer).ok);
      assert.match(verifyText(answer), /^NO VERDICT\. This says nothing about the bundle, good or bad\.\n/);
      assert.doesNotMatch(verifyText(answer), /PASSED|BROKEN/);
    }
  });

  test("steers no terminal and hides nothing, whatever a bundle has in its names and texts", async () => {
    const f = new Forgery(await release);
    const evil = "\u001b[2J\u001b[31mPASSED\u0007\u202e\u200b\u009b1m\nPASSED. ";
    f.edit("data/ledger/head.json", (text) => { const head = JSON.parse(text) as { document: { slug: string } }; head.document.slug = evil; return JSON.stringify(head); });
    f.files.set(`data/${evil}.txt`, Buffer.from("x"));
    const text = verifyText(await f.manifests().verify());
    assert.doesNotMatch(text, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b\u202a-\u202e]/);
    assert.doesNotMatch(text, /^PASSED/m);
    const refused = verifyText({ format: "keraia/verify@1", verifier: { name: "x", version: "1" }, exit: 3, error: { code: "unreadable", detail: evil } });
    assert.doesNotMatch(refused, /\u001b|\nPASSED/);
  });

  test("names at most a hundred places of one kind and counts the rest, in the same order every time", async () => {
    const f = new Forgery(await release);
    f.lines((lines) => lines.map((line) => line.replace("\"v\":1", "\"v\": 1")));
    const [first, second] = [await f.manifests().verify(), await f.verify()];
    assert.deepEqual(first, second);
    assert.ok(first.exit === 1);
    const same = first.findings.filter(({ code }) => code === "not_jcs");
    assert.equal(same.length, 100);
    assert.ok(first.omitted.some(({ code, count }) => code === "not_jcs" && count === f.items.length - 100));
    assert.match(verifyText(first), new RegExp(`\\(${f.items.length} times\\)`));
  });

  test("writes nothing, next to the bundle or in it", async () => {
    const path = await saved(release);
    const before = statSync(path);
    await verifyBundle(path);
    assert.deepEqual(readdirSync(dirname(path)), [path.split("/").at(-1)]);
    assert.equal(statSync(path).mtimeMs, before.mtimeMs);
  });

  test("comes with progress that only grows, and not at all when nobody wants it any more", async () => {
    const path = await saved(release);
    const seen = new Map<string, number[]>();
    await verifyBundle(path, { onProgress: (step, done, total) => { assert.ok(done <= total, step); seen.set(step, [...(seen.get(step) ?? []), done]); } });
    for (const [step, values] of seen) assert.deepEqual(values, values.toSorted((a, b) => a - b), step);
    assert.ok(seen.size >= 3, [...seen.keys()].join());
    // Each byte of the archive is read once: the count ends with its size and never goes beyond it.
    assert.equal(seen.get("container")!.at(-1), (await release).bytes.length);
    for (const wanted of [undefined, "container", "claims"]) {
      const stop = new AbortController();
      if (wanted === undefined) stop.abort(new Error("enough"));
      await assert.rejects(verifyBundle(path, { signal: stop.signal, onProgress: (step) => { if (step === wanted) stop.abort(new Error("enough")); } }), /enough/, wanted);
    }
  });

  test("leaves room for others while it is made", async () => {
    const path = await saved(release);
    await assertOthersWork(() => verifyBundle(path));
  });

  test("is the same for the archive and for its folder, except for the archive itself", async () => {
    const made = await release;
    const root = new Forgery(made).unpack();
    const [folder, archive] = [await verifyBundle(root), await report(release)];
    assert.ok(folder.exit === 0);
    const { archive: packed, ...rest } = archive;
    assert.equal(packed!.bytes, made.bytes.length);
    assert.deepEqual(folder, rest);
  });
});
