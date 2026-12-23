// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { type Called, DAY, Desk, asked, bib, everybody, knowsNothing, without } from "./support.ts";

const PAPER = bib("he2016deep", "devlin-etal-2019-bert", "karpukhin-etal-2020-dense", "breiman2001random", "dead-doi/hochreiter1997long", "wrong-doi/hopfield1982neural", "kingma2014adam", "tibshirani1997lasso", "altschul1990basic");
const ANSWERS = ".cache/keraia/check-bib/answers";
const answeredIn = ({ requests }: Pick<Called, "requests">, answer = everybody) => requests.map(({ url }) => url).filter((url) => [200, 404, undefined].includes(answer(url).status));
const questions = (urls: readonly string[]) => urls.flatMap(asked);
const filesIn = (folder: string): string[] => readdirSync(folder, { recursive: true, encoding: "utf8" }).map((name) => join(folder, name)).filter((path) => statSync(path).isFile());

describe("an interrupted check", () => {
  test("goes on where it was, whenever it was interrupted: nothing that was answered is asked again", async () => {
    const whole = await new Desk(PAPER).call(["refs.bib"]);
    assert.equal(whole.code, 1);
    assert.ok(whole.requests.length > 20);
    assert.doesNotMatch(whole.out, /did not answer/, "the recorded answers are complete, or the test says nothing");
    for (let until = 0; until < whole.requests.length; until += 3) {
      const desk = new Desk(PAPER);
      const first = await desk.call(["refs.bib"], until);
      assert.deepEqual([first.code, first.out], ["interrupted", ""], `after ${until}`);
      assert.match(first.err, /The answers so far are stored; the same command goes on from here\./);
      const second = await desk.call(["refs.bib"]);
      const known = new Set(questions(answeredIn(first)));
      assert.deepEqual(questions(second.requests.map(({ url }) => url)).filter((question) => known.has(question)), [], `after ${until}`);
      assert.deepEqual([second.code, second.out], [whole.code, whole.out], `after ${until}`);
      assert.deepEqual((await desk.call(["refs.bib"])).requests.map(({ url }) => url), [], "and a third call asks nothing");
    }
  });

  test("also after SIGKILL, and no lock and no half result is left", { timeout: 60_000 }, async () => {
    const desk = new Desk(PAPER);
    const start = (log: string) => Bun.spawn([process.execPath, join(import.meta.dirname, "child.ts"), desk.folder, join(desk.folder, log), "refs.bib", "--ledger", join(desk.folder, `ledger-${log}`)], { stdout: "pipe", stderr: "pipe" });
    const linesOf = (log: string) => (existsSync(join(desk.folder, log)) ? desk.read(log).split("\n").filter((line) => line !== "") : []);
    const killed = start("first");
    while (linesOf("first").length < 12) await delay(5);
    killed.kill("SIGKILL");
    await killed.exited;
    assert.equal(killed.signalCode, "SIGKILL");
    assert.equal(existsSync(join(desk.folder, "ledger-first")), false);

    const second = start("second");
    assert.equal(await second.exited, 1, await new Response(second.stderr).text());
    // The process may have died with answers on their way: at most one per registry.
    // A file that was being written keeps its temporary name, and nobody ever reads it.
    const stored = new Set(filesIn(join(desk.folder, ANSWERS, "http")).filter((path) => !basename(path).startsWith(".tmp-")).map((path) => (JSON.parse(readFileSync(path, "utf8")) as { record: { url: string } }).record.url));
    const known = new Set(questions(linesOf("first").filter((url) => stored.has(url) && !linesOf("second").includes(url))));
    assert.ok(known.size > 0);
    assert.ok(linesOf("first").filter((url) => linesOf("second").includes(url)).length <= 6);
    assert.deepEqual(questions(linesOf("second")).filter((question) => known.has(question)), []);
    assert.equal(await new Response(second.stdout).text(), (await new Desk(PAPER).call(["refs.bib"])).out.replaceAll("2026-12-23", new Date().toISOString().slice(0, 10)));
  });

  test("a registry that was silent is asked again, and only that one", async () => {
    const desk = new Desk(PAPER);
    desk.answer = without("api.dblp.org");
    const first = await desk.call(["refs.bib"]);
    desk.answer = everybody;
    const second = await desk.call(["refs.bib"]);
    const known = new Set(questions(answeredIn(first, without("api.dblp.org"))));
    assert.deepEqual(questions(second.requests.map(({ url }) => url)).filter((question) => known.has(question)), []);
    assert.equal(second.out, (await new Desk(PAPER).call(["refs.bib"])).out);
  });
});

describe("stored answers", () => {
  test("do not include what nobody can read: a page of a bot guard is asked for again", async () => {
    const desk = new Desk(PAPER);
    desk.answer = () => ({ body: "{}" });
    assert.equal((await desk.call(["refs.bib"])).code, 3);
    desk.answer = everybody;
    assert.equal((await desk.call(["refs.bib"])).out, (await new Desk(PAPER).call(["refs.bib"])).out);
  });

  test("serve another bibliography with the same works", async () => {
    const desk = new Desk(PAPER);
    await desk.call(["refs.bib"]);
    desk.write("other.bib", bib("devlin-etal-2019-bert", "breiman2001random"));
    const { code, requests } = await desk.call(["other.bib"]);
    assert.deepEqual([code, requests], [0, []]);
  });

  test("count for as many days as --max-age says, and are deleted then", async () => {
    const desk = new Desk(bib("devlin-etal-2019-bert"));
    const first = await desk.call(["refs.bib"]);
    desk.time += 6 * DAY;
    const later = await desk.call(["refs.bib"]);
    assert.deepEqual([later.requests, later.out], [[], first.out], "and the text says of which day they are");
    assert.ok((await desk.call(["refs.bib", "--max-age", "3"])).requests.length > 0);
    desk.time += 8 * DAY;
    desk.write("refs.bib", bib("breiman2001random"));
    await desk.call(["refs.bib"]);
    const urls = filesIn(join(desk.folder, ANSWERS, "http")).map((path) => readFileSync(path, "utf8"));
    assert.ok(urls.length > 0 && urls.every((text) => !text.includes("n19-1423")));
    assert.ok(filesIn(join(desk.folder, ANSWERS, "blobs")).length <= urls.length, "the bodies of the deleted answers are gone, too");
    assert.ok((await desk.call(["refs.bib", "--max-age", "0"])).requests.length > 0);
  });

  test("do not accuse anybody on an earlier day's word: a work may have been registered since", async () => {
    const desk = new Desk(bib("he2016deep"));
    desk.answer = knowsNothing;
    const first = await desk.report();
    assert.deepEqual([first.code, first.entries[0]!.reasons], [1, ["not_found"]]);
    desk.time += DAY / 24;
    assert.deepEqual((await desk.report()).requests, [], "an hour later it still counts");
    desk.time += 2 * DAY;
    desk.answer = () => ({ status: 503, type: "text/html", body: "" });
    const silent = await desk.report();
    assert.deepEqual([silent.code, silent.verdict, silent.repeat], [3, "inconclusive", true]);
    desk.answer = everybody;
    const second = await desk.report();
    assert.deepEqual([second.code, second.verdict], [0, "pass"]);

    // The same for a lookup, which other parts of the program would take from the store for a month.
    const other = new Desk(bib("dead-doi/breiman2001random"));
    const [entry] = (await other.report()).entries;
    assert.deepEqual(entry!.reasons, ["identifier_not_found"]);
    other.time += 2 * DAY;
    const { requests } = await other.report();
    assert.ok(requests.some(({ url }) => url.startsWith("https://doi.org/doiRA/")), "whether the DOI exists by now");
  });

  test("answer --offline without a request; without them nobody is blamed", async () => {
    const desk = new Desk(PAPER);
    const empty = await desk.call(["refs.bib", "--offline"]);
    assert.deepEqual([empty.code, empty.requests], [3, []]);
    assert.match(empty.out, /Nobody was asked\. Run the command without --offline/);
    assert.doesNotMatch(empty.out, /^fail/m);
    const online = await desk.call(["refs.bib"]);
    desk.time += 30 * DAY;
    const offline = await desk.call(["refs.bib", "--offline"]);
    assert.deepEqual([offline.code, offline.requests, offline.out], [online.code, [], online.out]);
  });

  test("that are damaged count as never given", async () => {
    const desk = new Desk(PAPER);
    const first = await desk.call(["refs.bib"]);
    for (const [i, path] of filesIn(join(desk.folder, ANSWERS, "http")).entries()) if (i % 3 === 0) writeFileSync(path, ["", "null", "{\"record\":{}}", "{\"record\":"][i % 4]!);
    for (const [i, path] of filesIn(join(desk.folder, ANSWERS, "blobs")).entries()) if (i % 3 === 0) writeFileSync(path, "{}");
    const second = await desk.call(["refs.bib"]);
    assert.ok(second.requests.length > 0);
    assert.deepEqual([second.code, second.out], [first.code, first.out]);
  });
});

describe("manners", () => {
  test("two checks at once take turns, and the second asks nothing that the first has asked", async () => {
    const desk = new Desk(PAPER);
    const [first, second] = await Promise.all([desk.call(["refs.bib"]), desk.call(["refs.bib"])]);
    assert.ok(first.requests.length > 0);
    assert.deepEqual(second.requests.map(({ url }) => url), []);
    assert.match(second.err, /Another check is running\. Waiting for it/);
    assert.equal(second.out, first.out);
  });

  test("requests name the program and its version, and nothing about the user", async () => {
    const { requests } = await new Desk(PAPER).call(["refs.bib"]);
    for (const { url, headers } of requests) {
      assert.match(headers["user-agent"] ?? "", /^keraia\/\d+\.\d+\.\d+$/);
      assert.doesNotMatch(url, /mailto|refs\.bib/);
    }
  });

  test("the address and the key of the environment are sent and stored nowhere, and answers count all the same", async () => {
    const desk = new Desk(PAPER);
    desk.variables = { KERAIA_CONTACT_EMAIL: "someone@example.org", OPENALEX_API_KEY: "SECRET-KEY" };
    const { requests, out, err } = await desk.call(["refs.bib", "--json", "--ledger", "kept"]);
    assert.ok(requests.some(({ url }) => url.includes("mailto=someone%40example.org")) && requests.some(({ url }) => url.includes("api_key=SECRET-KEY")));
    assert.ok(requests.filter(({ url }) => !/^https:\/\/api\.(crossref|openalex)\.org\//.test(url)).every(({ url }) => !/someone|SECRET/.test(url)));
    for (const text of [out, err, ...filesIn(desk.folder).filter((path) => !path.endsWith(".sqlite")).map((path) => readFileSync(path, "latin1"))]) assert.doesNotMatch(text, /someone|SECRET/);
    assert.deepEqual((await desk.call(["refs.bib"])).requests.map(({ url }) => url), []);
  });
});
