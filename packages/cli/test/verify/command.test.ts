// SPDX-License-Identifier: AGPL-3.0-only

// The command around the verifier. The bundles are real: `check-bib` makes them from recorded answers of the registries.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { planBundle, publishBundle, writeBundle } from "@keraia/audit/bundle";
import type { NetOptions } from "@keraia/kernel/net";
import { verifyBundle, verifyText } from "@keraia/audit/verify";
import { VerifyRefusal, VerifyReport, assertValid } from "@keraia/schema";
import { verify } from "../../src/verify/run.ts";
import { Desk, bib, everybody, transportOf, without } from "../check-bib/support.ts";

/** A desk with a checked bibliography and the bundle of the check. */
async function checked(ids: readonly string[] = ["he2016deep"], name = "refs.bib", content = bib(...ids)): Promise<Desk> {
  const desk = new Desk(bib(...ids));
  if (name !== "refs.bib") desk.write(name, content);
  desk.bundling = { planBundle, writeBundle, publishBundle, verifyBundle, verifyText };
  const { code, err } = await desk.call([name, "--bundle", "out.zip"]);
  assert.ok(code !== 4 && existsSync(join(desk.folder, "out.zip")), err);
  return desk;
}

async function call(cwd: string, args: readonly string[], { net, signal = new AbortController().signal, isTerminal = false, variables = {} }: { net?: Partial<NetOptions>; signal?: AbortSignal; isTerminal?: boolean; variables?: Record<string, string> } = {}) {
  let [out, err] = ["", ""];
  const code = await verify(args, {
    folder: cwd, variables: { KERAIA_PYTHON: "/nowhere/python", ...variables }, signal, isTerminal, out: async (text) => { out += text; }, err: (text) => { err += text; },
    // Whoever is asked without being allowed to ends the test.
    net: net ?? { transport: async ({ url }) => assert.fail(`asked ${url.href}`), resolve: async () => assert.fail("asked for an address") },
  });
  return { code, out, err };
}
const own = () => readdirSync(tmpdir()).filter((name) => name.startsWith("keraia-verify-"));

describe("keraia-kernel verify", () => {
  test("passes the bundle that check-bib has made, without a network, and leaves the folder as it was", async () => {
    const desk = await checked();
    const before = [readdirSync(desk.folder), own()];
    const { code, out, err } = await call(desk.folder, ["out.zip"]);
    assert.deepEqual([code, err], [0, ""], out);
    assert.match(out, /^PASSED\. /);
    assert.match(out, /What no check of a bundle can prove, this one neither:/);
    assert.match(out, /nobody has compared them with it/);
    assert.deepEqual([readdirSync(desk.folder), own()], before);
  });

  test("ends with the code of the answer: 1 for a changed bundle, 3 for a file that nobody can read", async () => {
    const desk = await checked();
    const bytes = readFileSync(join(desk.folder, "out.zip"));
    bytes[bytes.length >> 1]! ^= 1;
    writeFileSync(join(desk.folder, "changed.zip"), bytes);
    const changed = await call(desk.folder, ["changed.zip"]);
    assert.equal(changed.code, 1);
    assert.match(changed.out, /^BROKEN\. /);
    const missing = await call(desk.folder, ["missing.zip"]);
    assert.equal(missing.code, 3);
    assert.match(missing.out, /^NO VERDICT\. /);
  });

  test("gives the whole answer as one JSON object that follows its published schema, also without a verdict", async () => {
    const desk = await checked();
    for (const [name, schema, exit] of [["out.zip", VerifyReport, 0], ["missing.zip", VerifyRefusal, 3]] as const) {
      const { code, out } = await call(desk.folder, [name, "--json"]);
      const answer: unknown = JSON.parse(out);
      assertValid(schema, answer, "answer");
      assert.deepEqual([code, (answer as { exit: number }).exit], [exit, exit]);
    }
  });

  test("compares the entries with the file that was checked, also through a paper that names its bibliography", async () => {
    const desk = await checked();
    const right = await call(desk.folder, ["out.zip", "--input", "refs.bib"]);
    assert.equal(right.code, 0, right.out);
    assert.doesNotMatch(right.out, /nobody has compared/);
    desk.write("other.bib", `${desk.read("refs.bib")}\n% one line more\n`);
    const other = await call(desk.folder, ["out.zip", "--input", "other.bib"]);
    assert.equal(other.code, 1);
    assert.match(other.out, /about another file/);

    const paper = await checked(["he2016deep", "vaswani2017attention"], "paper.tex", "\\documentclass{article}\\begin{document}\\cite{he2016deep}\\bibliography{refs}\\end{document}\n");
    assert.equal((await call(paper.folder, ["out.zip", "--input", "paper.tex"])).code, 0);
    // The paper is the same, and its bibliography is not.
    paper.write("refs.bib", bib("vaswani2017attention"));
    const swapped = await call(paper.folder, ["out.zip", "--input", "paper.tex"]);
    assert.equal(swapped.code, 1);
    assert.match(swapped.out, /other entries/);
  });

  test("asks the registries only with --online, and one that is silent accuses nobody", async () => {
    const desk = await checked();
    const asked: string[] = [];
    const net = (answer: typeof everybody): Partial<NetOptions> => ({ resolve: async () => ["93.184.215.14"], sleep: async () => {}, transport: transportOf(answer, (url) => { asked.push(url); }) });
    const before = own();
    const now = await call(desk.folder, ["out.zip", "--online"], { net: net(everybody) });
    assert.equal(now.code, 0, now.out);
    assert.match(now.out, /passed +.*regist.*\n/i);
    assert.ok(asked.length > 0);
    const silent = await call(desk.folder, ["out.zip", "--online"], { net: net(without("crossref.org", "datacite.org", "openalex.org", "dblp.org", "doi.org", "arxiv.org")) });
    assert.equal(silent.code, 2, silent.out);
    assert.match(silent.out, /did not answer/);
    assert.deepEqual(own(), before, "what was stored for the questions is gone");
  });

  test("sends the contact address of the environment to the registries and to nobody else, and prints it nowhere", async () => {
    const desk = await checked();
    const asked: string[] = [];
    const { out, err } = await call(desk.folder, ["out.zip", "--online", "--json"], { variables: { KERAIA_CONTACT_EMAIL: "reader@example.org" }, net: { resolve: async () => ["93.184.215.14"], sleep: async () => {}, transport: transportOf(everybody, (url) => { asked.push(url); }) } });
    assert.ok(asked.some((url) => url.includes("mailto=")));
    assert.ok(!`${out}${err}`.includes("example.org"));
  });

  test("takes own copies from files and folders, names those that match nothing, and says when it cannot read their text", async () => {
    const desk = await checked();
    mkdirSync(join(desk.folder, "papers/deeper"), { recursive: true });
    desk.write("papers/a.pdf", "%PDF of something else");
    desk.write("one.txt", "x");
    const { code, out, err } = await call(desk.folder, ["out.zip", "--copy", "papers", "--copy", "one.txt"]);
    assert.equal(code, 0, out);
    assert.match(out, /match nothing in the bundle and were ignored:\n- .*a\.pdf\n- .*one\.txt/);
    assert.match(err, /no Python with keraia-workers/);
  });

  test("says what is wrong with the call, and ends with a code that is no answer", async () => {
    const desk = await checked();
    for (const args of [[], ["out.zip", "again.zip"], ["out.zip", "--force"], ["out.zip", "--input", "missing.bib"], ["out.zip", "--input", "."], ["out.zip", "--input", ""], ["out.zip", "--copy", "missing"], ["out.zip", "--copy", ""]]) {
      const { code, out, err } = await call(desk.folder, args);
      assert.deepEqual([code, out], [4, ""], args.join(" "));
      assert.match(err, /^keraia-kernel verify: .+\nCall it with --help for the options\.\n$/);
    }
    const help = await call(desk.folder, ["--help"]);
    assert.equal(help.code, 0);
    assert.match(help.out, /^usage: keraia-kernel verify <bundle>/);
  });

  test("shows a person how far it is, and clears the line for the answer", async () => {
    const desk = await checked();
    const { err } = await call(desk.folder, ["out.zip"], { isTerminal: true });
    assert.match(err, /\r[a-z]+ \d+%/);
    assert.ok(err.endsWith("\r\u001b[K"));
  });

  test("gives no answer when it was interrupted", async () => {
    const desk = await checked();
    const stop = new AbortController();
    stop.abort();
    assert.deepEqual(await call(desk.folder, ["out.zip"], { signal: stop.signal }), { code: "interrupted", out: "", err: "" });
  });
});
