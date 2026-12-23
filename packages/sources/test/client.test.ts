// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Answers, type Question, claimedWork, deriveIdentity, questionOf, readAnswer } from "@keraia/kernel/registry";
import { RegistryClient, settle } from "../src/index.ts";
import { FakeWeb, type Reply } from "./support/net.ts";

const crossref = (dois: string[]): Reply => ({ body: JSON.stringify({ status: "ok", "message-type": "work-list", message: { "total-results": dois.length, items: dois.map((DOI) => ({ DOI, title: ["T"], type: "journal-article" })) } }) });
const dois = (...list: string[]): Question => ({ ask: "dois", registry: "crossref", dois: list });
const many = Array.from({ length: 45 }, (_, i) => `10.1000/${i}`);
const askedDois = (url: string) => [...decodeURIComponent(url).matchAll(/doi:([^,&]+)/g)].map(([, doi]) => doi!);
const client = (web: FakeWeb, options = {}) => new RegistryClient({ net: web.net, now: web.now, sleep: web.sleep, ...options });

describe("the registry client", () => {
  test("puts DOIs together, asks each question once, and every request is a question of the kernel", async () => {
    const web = new FakeWeb((url) => crossref(askedDois(url)));
    const registries = client(web);
    await registries.ask([...many.map((doi) => dois(doi)), dois("10.1000/0"), dois("10.1000/a,b")]);
    assert.deepEqual(web.requests.map(({ url }) => askedDois(url).length), [20, 20, 5, 0]);
    for (const { url } of web.requests) assert.ok(questionOf({ registry: "crossref", fetch: { method: "GET", url, accept: "application/json", at: "", redirects: [], cached: false, outcome: "undetermined", reason: "offline" } }), url);
    assert.ok(many.every((doi) => registries.answers.get(dois(doi))?.works.length === 1 || registries.answers.get(dois(doi))?.silence === undefined));
    await registries.ask([dois("10.1000/3")]);
    assert.equal(web.requests.length, 4, "what was answered is not asked again");
  });

  test("keeps the pace each registry asks for, one request at a time", async () => {
    const web = new FakeWeb((url) => (url.includes("crossref") ? crossref(askedDois(url)) : { body: JSON.stringify({ meta: { total: 0, count: 0 }, data: [], results: [] }) }));
    await client(web).ask([...many.map((doi) => dois(doi)), { ask: "dois", registry: "datacite", dois: ["10.1/x"] }]);
    const times = web.requests.filter(({ url }) => url.includes("crossref")).map(({ at }) => at);
    for (const [i, at] of times.entries()) if (i > 0) assert.ok(at - times[i - 1]! >= 1000, "Crossref: one list a second");
  });

  test("whoever asks, a registry gets one request at a time", async () => {
    let [open, most] = [0, 0];
    const web = new FakeWeb(() => ({ body: "{}" }));
    const net = { fetch: async (...args: Parameters<typeof web.net.fetch>) => { most = Math.max(most, ++open); try { return await web.net.fetch(...args); } finally { open--; } } };
    const registries = new RegistryClient({ net, now: web.now, sleep: web.sleep });
    await Promise.all([...["a", "b", "c"].map((name) => registries.fetch("crossref", `https://api.crossref.org/${name}`, { accept: "application/json", store: { class: "public" } })), registries.ask([dois("10.1000/1")])]);
    assert.deepEqual([web.requests.length, most], [4, 1]);
    for (const [i, { at }] of web.requests.entries()) if (i > 0) assert.ok(at - web.requests[i - 1]!.at >= 1000);
  });

  test("a check that was called off sends nothing more", async () => {
    const web = new FakeWeb((url) => crossref(askedDois(url)));
    const controller = new AbortController();
    const registries = new RegistryClient({ net: web.net, now: web.now, sleep: web.sleep, signal: controller.signal });
    const request = { accept: "application/json", store: { class: "public" as const } };
    await registries.ask([dois("10.1000/1")]);
    controller.abort();
    await registries.ask([dois("10.1000/2")]);
    const others = [await registries.fetch("semantic_scholar", "https://api.semanticscholar.org/graph/v1/paper/x", request), await registries.download("https://example.org/paper.pdf", request)];
    assert.deepEqual([web.requests.length, others.map(({ outcome }) => outcome)], [1, ["undetermined", "undetermined"]]);
    assert.equal(registries.answers.get(dois("10.1000/2")), undefined);
  });

  test("one bad DOI does not silence the others in its request", async () => {
    const web = new FakeWeb((url) => (askedDois(url).includes("10.1000/7") ? { status: 400, body: "{}" } : crossref(askedDois(url))));
    const registries = client(web);
    await registries.ask(many.slice(0, 20).map((doi) => dois(doi)));
    assert.deepEqual(many.slice(0, 20).filter((doi) => registries.answers.get(dois(doi))!.silence !== undefined), ["10.1000/7"]);
  });

  test("a registry that keeps failing is left alone for a while, and its questions stay open", async () => {
    let broken = true;
    const web = new FakeWeb((url) => (broken ? { status: 503, type: "text/html", body: "<html>" } : { body: JSON.stringify({ result: { hits: { "@total": "0" } } }), ...(url && {}) }));
    const registries = client(web);
    const titles = Array.from({ length: 10 }, (_, i): Question => ({ ask: "title", registry: "dblp", words: `title ${i}` }));
    await registries.ask(titles);
    const asked = web.requests.length;
    assert.ok(asked < 10, `${asked} requests`);
    assert.ok(registries.gaveUp(titles[9]!));
    assert.equal(registries.answers.get(titles[9]!), undefined);
    broken = false;
    web.time += 120_000;
    assert.ok(!registries.gaveUp(titles[9]!));
    await registries.ask(titles.slice(9));
    assert.equal(registries.answers.get(titles[9]!)!.silence, undefined);
  });

  test("waits when it is turned away, and gives up at once if that does not help", async () => {
    // More of them than `net` puts up with on its own.
    let refusals = 4;
    const title = (words: string): Question => ({ ask: "title", registry: "openalex", words });
    const web = new FakeWeb(() => (refusals-- > 0 ? { status: 429, headers: { "retry-after": "10" }, body: "{}" } : { body: JSON.stringify({ meta: { count: 0 }, results: [] }) }));
    const registries = client(web);
    const lookup: Question = { ask: "dois", registry: "openalex", dois: ["10.1000/1"] };
    const start = web.time;
    await registries.ask([title("a"), lookup]);
    assert.deepEqual([registries.answers.get(title("a"))!.silence, registries.answers.get(lookup)!.silence, web.requests[0]!.url.includes("/works/doi:")], [undefined, undefined, true]);
    assert.ok(web.time - start >= 20_000, "it waited");
    refusals = Infinity;
    await registries.ask([title("b"), title("c")]);
    assert.deepEqual([registries.answers.get(title("b"))!.silence, registries.answers.get(title("c")), registries.gaveUp(title("c"))], ["registry_unavailable", undefined, true]);
  });

  test("a check asks OpenAlex only for what it gives away", async () => {
    // Without a key a hundred searches a day are free. The one after them is refused for hours, and `net` then leaves the host alone.
    const web = new FakeWeb((url) => (/^https:\/\/api\.openalex\.org\/(?:works\/|autocomplete\/works\?)/.test(url) ? { status: 404, body: JSON.stringify({ error: "Not Found" }) } : url.includes("api.openalex.org") ? { status: 429, headers: { "retry-after": "9841" }, body: "{}" } : { body: JSON.stringify({ result: { hits: { "@total": "0" } } }) }));
    const questions: Question[] = [{ ask: "title", registry: "openalex", words: "A Title" }, { ask: "openalex", id: "W1" }, { ask: "dois", registry: "openalex", dois: ["10.1000/1"] }];
    const registries = client(web);
    await registries.ask(questions);
    assert.deepEqual([web.requests.length, questions.map((question) => registries.answers.get(question)!.response.fetch.outcome)], [3, ["not_found", "not_found", "not_found"]]);
  });

  test("keys and the contact address are sent and never recorded", async () => {
    const web = new FakeWeb((url) => (url.includes("crossref") ? crossref(askedDois(url)) : { body: JSON.stringify({ meta: { count: 0 }, results: [] }) }));
    const registries = client(web, { contact: "me@example.org", openalexKey: "SECRET" });
    await registries.ask([dois("10.1000/1"), { ask: "dois", registry: "openalex", dois: ["10.1000/1"] }]);
    assert.ok(web.requests.some(({ url }) => url.includes("mailto=me%40example.org")) && web.requests.some(({ url }) => url.includes("api_key=SECRET")));
    const recorded = JSON.stringify([registries.answers.get(dois("10.1000/1"))!.response, registries.answers.get({ ask: "dois", registry: "openalex", dois: ["10.1000/1"] })!.response]);
    assert.ok(!/SECRET|example\.org|%40/.test(recorded));
  });

  test("tells how far it is after every answer, not only when all have come", async () => {
    const web = new FakeWeb(() => ({ body: JSON.stringify({ result: { hits: { "@total": "0" } } }) }));
    const titles = Array.from({ length: 8 }, (_, i): Question => ({ ask: "title", registry: "dblp", words: `title ${i}` }));
    const done: number[] = [];
    await settle(client(web), titles.map((title) => (known) => ({ open: known.get(title) ? [] : [title] })), (count) => { done.push(count); });
    assert.deepEqual(done, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  test("a question that follows from an answer is asked once, whatever moment the other registries answer", async () => {
    const said: Record<string, object> = { "api.dblp.org": { result: { hits: { "@total": "0" } } }, "api.crossref.org": { status: "ok", "message-type": "work-list", message: { "total-results": 0, items: [] } } };
    for (let delay = 0; delay < 60; delay++) {
      const web = new FakeWeb((url) => ({ body: JSON.stringify(said[new URL(url).host]) }));
      let calls = 0;
      const net = { fetch: async (...request: Parameters<typeof web.net.fetch>) => { const outcome = await web.net.fetch(...request); for (let i = 0; i < (calls * delay) % 17; i++) await null; calls++; return outcome; } };
      const titles = Array.from({ length: 6 }, (_, i): Question => ({ ask: "title", registry: i % 2 === 0 ? "crossref" : "dblp", words: `title ${i}` }));
      /** Asks one after the other, beginning at another place of the list. */
      const chain = (from: number) => (known: Answers) => ({ open: [...titles.slice(from), ...titles.slice(0, from)].filter((title) => !known.get(title)).slice(0, 1) });
      const results = await settle(client(web, { net }), [chain(0), chain(1), chain(3)]);
      assert.deepEqual([results.every(({ open }) => open.length === 0), web.requests.length], [true, 6], `delay ${delay}`);
    }
  });

  test("an error in the program ends the check instead of leaving it waiting", async () => {
    const web = new FakeWeb(() => undefined);
    const net = { fetch: () => Promise.reject(new Error("a bug")) };
    await assert.rejects(client(web, { net }).ask([dois("10.1000/1"), dois("10.1000/2")]), /a bug/);
  });

  test("settling a derivation ends when nobody answers any more", async () => {
    const web = new FakeWeb(() => undefined);
    const registries = client(web);
    const result = await settle<{ open: Question[]; silence?: string | undefined }>(registries, [(known) => { const answer = known.get(dois("10.1000/1")); return { open: answer ? [] : [dois("10.1000/1")], silence: answer?.silence }; }, () => ({ open: [{ ask: "title", registry: "dblp", words: `never ${web.requests.length}` }], silence: undefined })]);
    assert.equal(result[0]!.silence, "registry_unavailable");
    assert.ok(web.requests.length < 100);
  });

  test("where a registry is given up, what the others know still counts", async () => {
    // DataCite went down in the middle of a check. Without its answers nobody asked arXiv, and 68 of 233 entries stayed open.
    const ids = Array.from({ length: 40 }, (_, i) => `2001.${String(i).padStart(5, "0")}`);
    const paper = (id: string) => ({ type: "article", title: `A Study of Things with the Number ${id}`, author: [{ family: "Doe", given: "Ann" }], issued: { "date-parts": [[2020]] }, URL: `https://arxiv.org/abs/${id}` });
    const web = new FakeWeb((url) => {
      const id = /oai:arXiv\.org:([\d.]+)/.exec(decodeURIComponent(url))?.[1];
      return id === undefined ? undefined : { type: "text/xml", body: `<OAI-PMH><GetRecord><record><metadata><arXivRaw><id>${id}</id><version version="v1"><date>Thu, 2 Jan 2020 00:00:00 GMT</date><size>9kb</size></version><title>${paper(id).title}</title><authors>Ann Doe</authors></arXivRaw></metadata></record></GetRecord></OAI-PMH>` };
    });
    const registries = client(web);
    const results = await settle(registries, ids.map((id) => (known: Answers) => deriveIdentity(claimedWork(paper(id)), known)));
    assert.deepEqual(results.filter(({ verdict }) => verdict !== "pass").map(({ reason }) => reason), []);
    assert.ok(web.requests.filter(({ url }) => url.includes("datacite")).length < 15, "and DataCite is left alone");
    const repeated = deriveIdentity(claimedWork(paper(ids[39]!)), new Answers(results[39]!.evidence.map((response) => readAnswer(response, response.fetch.outcome !== "undetermined" && response.fetch.body ? web.blobs.get(response.fetch.body) : undefined)!)));
    assert.deepEqual(repeated, results[39], "the questions nobody asked are on record, so the result can be repeated");
  });

  test("settling a derivation ends when it asks forever", async () => {
    const web = new FakeWeb((url) => crossref(askedDois(url)));
    let asked = 0;
    await settle(client(web), [() => ({ open: [dois(`10.1000/${asked++}`)] })]);
    assert.ok(asked < 100);
  });
});
