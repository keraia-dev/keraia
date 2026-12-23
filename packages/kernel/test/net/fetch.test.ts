// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { gzipSync } from "node:zlib";
import { FetchRecord, type FetchReason, check } from "@keraia/schema";
import { sha256 } from "../../src/core/index.ts";
import type { FetchOutcome, FetchRequest } from "../../src/net/index.ts";
import { FakeWeb } from "../support/net.ts";

const PUBLIC: FetchRequest = { store: { class: "public" } };
const URL_A = "https://api.example.org/works/1";

function undetermined(outcome: FetchOutcome, reason: FetchReason): void {
  assert.ok(check(FetchRecord, outcome.record).ok);
  assert.deepEqual([outcome.outcome, outcome.outcome === "undetermined" && outcome.reason], ["undetermined", reason]);
}

describe("outcomes", () => {
  test("ok: the body is hashed, stored and recorded", async () => {
    const web = new FakeWeb({ [URL_A]: { headers: { "content-type": "application/json" }, body: '{"a":1}' } });
    const outcome = await web.net().fetch(URL_A, { ...PUBLIC, accept: "application/json" });
    assert.ok(outcome.outcome === "ok");
    assert.equal(new TextDecoder().decode(outcome.bytes), '{"a":1}');
    assert.deepEqual(outcome.record, {
      method: "GET", url: URL_A, accept: "application/json", at: "2026-12-03T10:00:00.000Z", redirects: [], cached: false,
      outcome: "ok", status: 200, contentType: "application/json", sha256: sha256('{"a":1}'), bytes: 7, body: { sha256: sha256('{"a":1}'), class: "public" },
    });
    assert.ok(check(FetchRecord, outcome.record).ok);
    assert.deepEqual(web.blobs.get({ sha256: sha256('{"a":1}'), class: "public" }), outcome.bytes);
    assert.equal(web.requests[0]!.headers["user-agent"], "keraia/0.1.0");
    assert.deepEqual(Object.keys(web.requests[0]!.headers).sort(), ["accept", "accept-encoding", "user-agent"]);
  });

  test("not_found is what the server says; it keeps the evidence", async () => {
    for (const status of [404, 410]) {
      const outcome = await new FakeWeb({ [URL_A]: { status, body: "Resource not found." } }).net().fetch(URL_A, PUBLIC);
      assert.ok(outcome.outcome === "not_found" && outcome.record.outcome === "not_found");
      assert.equal(outcome.record.status, status);
      assert.equal(outcome.record.sha256, sha256("Resource not found."));
      assert.ok(check(FetchRecord, outcome.record).ok);
    }
  });

  test("every other failure is undetermined, with its reason and never as not_found", async () => {
    const cases: [number, FetchReason][] = [[429, "rate_limited"], [500, "server_error"], [502, "server_error"], [503, "server_error"], [504, "server_error"], [400, "http_status"], [401, "http_status"], [403, "http_status"], [418, "http_status"], [451, "http_status"], [304, "http_status"], [300, "http_status"]];
    for (const [status, reason] of cases) {
      const outcome = await new FakeWeb({ [URL_A]: { status, body: "not found" } }).net().fetch(URL_A, PUBLIC);
      undetermined(outcome, reason);
      assert.equal(outcome.record.status, status);
    }
  });

  test("dns, connection, broken bodies", async () => {
    const web = new FakeWeb({ [URL_A]: () => { throw Object.assign(new Error("reset"), { code: "ECONNRESET" }); } });
    undetermined(await web.net().fetch(URL_A, PUBLIC), "connection");
    web.dns.set("gone.example.org", []);
    undetermined(await web.net().fetch("https://gone.example.org/", PUBLIC), "dns");
    const failed = await web.net().fetch(URL_A, PUBLIC);
    assert.equal(failed.outcome === "undetermined" && failed.detail, "ECONNRESET", "the code helps a person; it is not part of the record");
    assert.ok(!JSON.stringify(failed.record).includes("ECONNRESET"));
    web.dns.set("odd.example.org", ["not an address"]);
    undetermined(await web.net().fetch("https://odd.example.org/", PUBLIC), "blocked_address");
    async function* broken() { yield new Uint8Array(3); throw new Error("reset"); }
    undetermined(await new FakeWeb({ [URL_A]: () => ({ body: broken() }) }).net().fetch(URL_A, PUBLIC), "connection");
    undetermined(await new FakeWeb({ [URL_A]: { headers: { "content-length": "10" }, body: "short" } }).net().fetch(URL_A, PUBLIC), "truncated");
  });

  test("timeout and abort, before the headers and inside the body", async () => {
    const never = () => new Promise<never>(() => {});
    async function* stalls() { yield new Uint8Array(1); await never(); }
    for (const reply of [never, { body: stalls() }]) {
      undetermined(await new FakeWeb({ [URL_A]: reply }).net().fetch(URL_A, { ...PUBLIC, timeoutMs: 30 }), "timeout");
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 30);
      undetermined(await new FakeWeb({ [URL_A]: reply }).net().fetch(URL_A, { ...PUBLIC, signal: controller.signal }), "aborted");
    }
    undetermined(await new FakeWeb().net({ resolve: never }).fetch(URL_A, { ...PUBLIC, timeoutMs: 30 }), "timeout");
  });

  test("size limit counts received bytes, declared or not", async () => {
    let sent = 0;
    async function* endless() { for (;;) { sent++; yield new Uint8Array(1000); } }
    undetermined(await new FakeWeb({ [URL_A]: { body: endless() } }).net().fetch(URL_A, { ...PUBLIC, maxBytes: 5000 }), "too_large");
    assert.equal(sent, 6);
    undetermined(await new FakeWeb({ [URL_A]: { headers: { "content-length": "5001" }, body: "x" } }).net().fetch(URL_A, { ...PUBLIC, maxBytes: 5000 }), "too_large");
    const exact = await new FakeWeb({ [URL_A]: { body: new Uint8Array(5000) } }).net().fetch(URL_A, { ...PUBLIC, maxBytes: 5000 });
    assert.equal(exact.outcome, "ok");
  });

  test("compressed answers are unpacked within the size limit, unknown encodings are refused", async () => {
    const reply = (encoding: string, body: Uint8Array) => new FakeWeb({ [URL_A]: { headers: { "content-encoding": encoding, "content-length": String(body.length) }, body } }).net().fetch(URL_A, { ...PUBLIC, maxBytes: 100_000 });
    const good = await reply("gzip", gzipSync("hello"));
    assert.ok(good.outcome === "ok");
    assert.equal(good.record.outcome === "ok" && good.record.sha256, sha256("hello"));
    undetermined(await reply("gzip", gzipSync(new Uint8Array(10_000_000))), "too_large");
    undetermined(await reply("gzip", new TextEncoder().encode("not gzip")), "content_encoding");
    undetermined(await reply("zstd-custom", new TextEncoder().encode("x")), "content_encoding");
  });

  test("an unexpected content type is not an answer", async () => {
    const web = new FakeWeb({ [URL_A]: { headers: { "content-type": "text/html; charset=utf-8" }, body: "<html>" }, "https://api.example.org/none": { body: "%PDF" } });
    undetermined(await web.net().fetch(URL_A, { ...PUBLIC, contentTypes: ["application/pdf"] }), "content_type");
    undetermined(await web.net().fetch("https://api.example.org/none", { ...PUBLIC, contentTypes: ["application/pdf"] }), "content_type");
    assert.equal((await web.net().fetch(URL_A, { ...PUBLIC, contentTypes: ["application/pdf", "text/html"] })).outcome, "ok");
  });
});

describe("SSRF guard", () => {
  test("only https on the default port, no credentials, unless http is allowed", async () => {
    const web = new FakeWeb({ "http://example.org/": {}, "https://example.org/": {} });
    for (const url of ["http://example.org/", "https://example.org:8443/", "https://example.org:80/", "https://user:pw@example.org/", "https://user@example.org/", "ftp://example.org/", "file:///etc/passwd", "data:text/plain,x", "javascript:1", "not a url", "", "//example.org/", "https://"]) {
      undetermined(await web.net().fetch(url, PUBLIC), "blocked_url");
    }
    assert.equal(web.requests.length, 0);
    assert.equal((await web.net().fetch("https://example.org:443/", PUBLIC)).outcome, "ok");
    assert.equal((await web.net().fetch("http://example.org/", { ...PUBLIC, allowHttp: true })).outcome, "ok");
    undetermined(await web.net().fetch("http://example.org:8080/", { ...PUBLIC, allowHttp: true }), "blocked_url");
  });

  test("addresses that are not public, written in the URL in any form or returned by DNS", async () => {
    const web = new FakeWeb();
    for (const host of ["127.0.0.1", "127.1", "2130706433", "0x7f000001", "0177.0.0.1", "[::1]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "169.254.169.254", "[fd00:ec2::254]", "10.0.0.1", "0.0.0.0", "[fe80::1]", "①②⑦.0.0.1"]) {
      undetermined(await web.net().fetch(`https://${host}/`, PUBLIC), "blocked_address");
    }
    for (const address of ["127.0.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "::1", "::ffff:10.0.0.1", "fe80::1%en0"]) {
      web.dns.set("evil.example.org", [address]);
      undetermined(await web.net().fetch("https://evil.example.org/", PUBLIC), "blocked_address");
      web.dns.set("evil.example.org", ["93.184.215.14", address]);
      undetermined(await web.net().fetch("https://evil.example.org/", PUBLIC), "blocked_address");
    }
    assert.equal(web.requests.length, 0);
  });

  test("DNS rebinding: one lookup per hop, and the connection goes to the address that was checked", async () => {
    const web = new FakeWeb({ "https://rebind.example.org/": { body: "ok" } });
    const answers = ["93.184.215.14", "127.0.0.1"];
    let lookups = 0;
    const outcome = await web.net({ resolve: async () => [answers[Math.min(lookups++, 1)]!] }).fetch("https://rebind.example.org/", PUBLIC);
    assert.equal(outcome.outcome, "ok");
    assert.equal(lookups, 1);
    assert.equal(web.requests[0]!.address, "93.184.215.14");
  });

  test("every redirect hop is checked again", async () => {
    const start = "https://start.example.org/";
    const targets: [string, FetchReason][] = [["https://127.0.0.1/", "blocked_address"], ["https://internal.example.org/", "blocked_address"], ["http://start.example.org/", "blocked_url"], ["https://start.example.org:22/", "blocked_url"], ["file:///etc/passwd", "blocked_url"], ["https://sci-hub.se/x", "blocked_url"], ["http://[", "blocked_url"]];
    for (const [target, reason] of targets) {
      const web = new FakeWeb({ [start]: { status: 302, headers: { location: target } } });
      web.dns.set("internal.example.org", ["10.0.0.5"]);
      const outcome = await web.net().fetch(start, PUBLIC);
      undetermined(outcome, reason);
      assert.equal(web.requests.length, 1);
    }
  });

  test("follows at most five redirects and records each", async () => {
    const hop = (n: number) => `https://example.org/${n}`;
    const routes = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((n) => [hop(n), { status: 301 + (n % 2), headers: { location: `/${n + 1}` } }]));
    const five = await new FakeWeb({ ...routes, [hop(5)]: { body: "done" } }).net().fetch(hop(0), PUBLIC);
    assert.equal(five.outcome, "ok");
    assert.deepEqual(five.record.redirects, [1, 2, 3, 4, 5].map((n) => ({ status: 301 + ((n - 1) % 2), url: hop(n) })));
    undetermined(await new FakeWeb({ ...routes, [hop(6)]: { body: "done" } }).net().fetch(hop(0), PUBLIC), "too_many_redirects");
    undetermined(await new FakeWeb({ [hop(0)]: { status: 302 } }).net().fetch(hop(0), PUBLIC), "http_status");
  });

  test("a 404 behind a redirect shows in the record, so callers can tell whose answer it is", async () => {
    const web = new FakeWeb({ "https://doi.org/10.1000/x": { status: 302, headers: { location: "https://publisher.example.org/x" } } });
    const outcome = await web.net().fetch("https://doi.org/10.1000/x", PUBLIC);
    assert.equal(outcome.outcome, "not_found");
    assert.deepEqual(outcome.record.redirects, [{ status: 302, url: "https://publisher.example.org/x" }]);
  });

  test("shadow libraries are refused under any domain", async () => {
    const web = new FakeWeb();
    for (const host of ["sci-hub.se", "www.sci-hub.ru", "libgen.is", "annas-archive.org", "z-lib.example"]) undetermined(await web.net().fetch(`https://${host}/x`, PUBLIC), "blocked_url");
    assert.equal(web.lookups.length, 0);
    assert.notEqual((await web.net().fetch("https://my-sci-hub-review.example.org/", PUBLIC)).outcome, "undetermined");
  });

  test("a configured private endpoint is reachable only on request, and a redirect cannot borrow it", async () => {
    const local = "http://127.0.0.1:8080";
    const web = new FakeWeb({ [`${local}/search?q=x`]: { body: "[]" }, "https://example.org/": { status: 302, headers: { location: `${local}/search?q=x` } } });
    undetermined(await web.net().fetch(`${local}/search?q=x`, PUBLIC), "blocked_url");
    undetermined(await web.net().fetch("https://example.org/", PUBLIC), "blocked_url");
    const outcome = await web.net().fetch(`${local}/search?q=x`, { ...PUBLIC, trustedOrigin: `${local}/ignored/path` });
    assert.equal(outcome.outcome, "ok");
    assert.equal(web.requests.at(-1)!.address, "127.0.0.1");
    assert.equal(outcome.record.url, "http://configured-endpoint.invalid/search?q=x", "the address of a private server is private");
    undetermined(await web.net().fetch("http://127.0.0.1:9090/", { ...PUBLIC, trustedOrigin: local }), "blocked_url");
  });
});

describe("private parameters", () => {
  const secret = "someone@example.org";
  const everything = (web: FakeWeb) => readdirSync(web.dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8")).join("\n");

  test("are sent and never recorded, also when a redirect repeats them", async () => {
    const sent = `https://api.example.org/v2/10.1000/x?email=${encodeURIComponent(secret)}&k2=s3cr3t`;
    const target = `https://api.example.org/moved?EMAIL=${encodeURIComponent(secret)}&contact=${encodeURIComponent(secret)}&page=2`;
    const web = new FakeWeb({ [sent]: { status: 302, headers: { location: target } }, [target]: { body: "{}" } });
    const outcome = await web.net().fetch("https://api.example.org/v2/10.1000/x", { ...PUBLIC, privateParams: { email: secret, k2: "s3cr3t" }, privateHeaders: { "x-api-key": "hunter2" }, maxAgeMs: 1000 });
    assert.equal(outcome.outcome, "ok");
    assert.equal(web.requests[0]!.url.href, sent);
    assert.equal(web.requests[0]!.headers["x-api-key"], "hunter2");
    assert.equal(outcome.record.url, "https://api.example.org/v2/10.1000/x");
    assert.equal(outcome.record.redirects[0]!.url, "https://api.example.org/moved?page=2");
    const written = everything(web) + JSON.stringify(outcome.record);
    for (const value of [secret, encodeURIComponent(secret), "s3cr3t", "hunter2"]) assert.ok(!written.includes(value), value);
  });

  test("are cut out of a URL that already contains them, and such a URL is not cached", async () => {
    const url = (email: string) => `https://api.example.org/a?mailto=${email}&q=1&API_KEY=k#frag`;
    const web = new FakeWeb({ "https://api.example.org/a?mailto=x&q=1&API_KEY=k": { body: "for x" }, "https://api.example.org/a?mailto=y&q=1&API_KEY=k": { body: "for y" } });
    const x = await web.net().fetch(url("x"), { ...PUBLIC, maxAgeMs: Infinity });
    const y = await web.net().fetch(url("y"), { ...PUBLIC, maxAgeMs: Infinity });
    assert.equal(x.record.url, "https://api.example.org/a?q=1");
    assert.ok(x.outcome === "ok" && y.outcome === "ok");
    assert.notDeepEqual(x.bytes, y.bytes);
  });

  test("an empty private value or a parameter without a value removes nothing else", async () => {
    const web = new FakeWeb();
    const outcome = await web.net().fetch("https://api.example.org/a?flag&empty=&x=%zz&q=a+b", { ...PUBLIC, privateParams: { mailto: "", k: "flag" } });
    assert.equal(outcome.record.url, "https://api.example.org/a?flag&empty=&x=%zz&q=a+b");
    assert.equal(web.requests[0]!.url.search, "?flag&empty=&x=%zz&q=a+b&mailto=&k=flag");
  });

  test("private headers do not follow a redirect to another origin", async () => {
    const web = new FakeWeb({ [URL_A]: { status: 307, headers: { location: "https://elsewhere.example.org/" } }, "https://elsewhere.example.org/": {} });
    await web.net().fetch(URL_A, { ...PUBLIC, privateHeaders: { "x-api-key": "hunter2" } });
    assert.equal(web.requests[0]!.headers["x-api-key"], "hunter2");
    assert.ok(!("x-api-key" in web.requests[1]!.headers));
  });
});

describe("cache and offline mode", () => {
  const routes = () => ({ [URL_A]: { headers: { "content-type": "text/plain" }, body: "first" } }) as Record<string, { status?: number; body: string; headers?: Record<string, string> }>;

  test("answers from disk within maxAgeMs and says when the bytes were really fetched", async () => {
    const web = new FakeWeb(routes());
    const first = await web.net().fetch(URL_A, PUBLIC);
    web.time += 5000;
    const cached = await web.net().fetch(URL_A, { store: { class: "source_text", sources: ["acl:P19-1001"] }, maxAgeMs: 10_000 });
    assert.equal(web.requests.length, 1);
    assert.ok(first.outcome === "ok" && cached.outcome === "ok" && cached.record.outcome === "ok");
    assert.equal(cached.record.cached, true);
    assert.equal(cached.record.at, first.record.at);
    assert.deepEqual(cached.bytes, first.bytes);
    assert.deepEqual(cached.record.body, { sha256: sha256("first"), class: "source_text", sources: ["acl:P19-1001"] }, "the label is the caller's, not the first caller's");
    await web.net().fetch(URL_A, { ...PUBLIC, maxAgeMs: 4000 });
    assert.equal(web.requests.length, 2, "too old");
    await web.net().fetch(URL_A, PUBLIC);
    assert.equal(web.requests.length, 3, "the default always asks the server");
    await web.net().fetch(URL_A, { ...PUBLIC, accept: "text/plain", maxAgeMs: Infinity });
    assert.equal(web.requests.length, 4, "Accept is part of the key");
  });

  test("WRITER-20 an answer dated in the future counts as expired: once the clock is right again it is asked for anew", async () => {
    const web = new FakeWeb(routes());
    const YEAR = 365 * 24 * 3_600_000;
    web.time += YEAR;
    await web.net().fetch(URL_A, PUBLIC);
    web.time -= YEAR;
    for (const maxAgeMs of [10_000, Infinity]) {
      web.time += YEAR;
      await web.net().fetch(URL_A, PUBLIC);
      web.time -= YEAR;
      const { record } = await web.net().fetch(URL_A, { ...PUBLIC, maxAgeMs });
      assert.equal(record.cached, false);
      assert.equal((await web.net().fetch(URL_A, { ...PUBLIC, maxAgeMs })).record.cached, true, "and the new answer has the right time");
    }
  });

  test("remembers not_found but never a failure", async () => {
    const web = new FakeWeb();
    assert.equal((await web.net().fetch(URL_A, PUBLIC)).outcome, "not_found");
    assert.equal((await web.net().fetch(URL_A, { ...PUBLIC, maxAgeMs: Infinity })).record.cached, true);
    web.routes["https://api.example.org/2"] = { status: 500 };
    await web.net().fetch("https://api.example.org/2", PUBLIC);
    web.routes["https://api.example.org/2"] = { body: "recovered" };
    assert.equal((await web.net().fetch("https://api.example.org/2", { ...PUBLIC, maxAgeMs: Infinity })).outcome, "ok");
  });

  test("offline: the cache or nothing", async () => {
    const web = new FakeWeb(routes());
    await web.net().fetch(URL_A, PUBLIC);
    const offline = web.net({ offline: true });
    assert.equal((await offline.fetch(URL_A, { ...PUBLIC, maxAgeMs: Infinity })).outcome, "ok");
    web.time += 5000;
    undetermined(await offline.fetch(URL_A, { ...PUBLIC, maxAgeMs: 1000 }), "offline");
    undetermined(await offline.fetch("https://api.example.org/other", { ...PUBLIC, maxAgeMs: Infinity }), "offline");
    undetermined(await offline.fetch("https://127.0.0.1/", { ...PUBLIC, maxAgeMs: Infinity }), "blocked_address");
    assert.equal(web.requests.length, 1);
    assert.equal(web.lookups.length, 1);
  });

  test("a damaged entry or blob is a miss", async () => {
    const web = new FakeWeb(routes());
    await web.net().fetch(URL_A, PUBLIC);
    const request = { ...PUBLIC, maxAgeMs: Infinity };
    writeFileSync(web.blobs.path(sha256("first")), "f1rst");
    assert.equal((await web.net().fetch(URL_A, request)).record.cached, false);
    const [entry] = readdirSync(join(web.dir, "cache"));
    for (const damage of ["", "{}", readFileSync(join(web.dir, "cache", entry!), "utf8").replace("api.example.org", "bad.example.org"), readFileSync(join(web.dir, "cache", entry!), "utf8").replace('"at":', '"accept":"text/html","at":')]) {
      writeFileSync(join(web.dir, "cache", entry!), damage);
      assert.equal((await web.net().fetch(URL_A, request)).record.cached, false, damage.slice(0, 20));
    }
    assert.equal((await web.net().fetch(URL_A, request)).record.cached, true);
  });

  test("hash-only responses leave no copy anywhere", async () => {
    const web = new FakeWeb({ [URL_A]: { body: "do not keep me" } });
    const outcome = await web.net().fetch(URL_A, { store: "hash-only", maxAgeMs: Infinity });
    assert.ok(outcome.outcome === "ok" && outcome.record.outcome === "ok");
    assert.equal(outcome.record.sha256, sha256("do not keep me"));
    assert.ok(!("body" in outcome.record));
    assert.ok(!web.blobs.has(outcome.record.sha256));
    assert.equal((await web.net().fetch(URL_A, { store: "hash-only", maxAgeMs: Infinity })).record.cached, false);
  });
});

describe("politeness", () => {
  test("requests to one host are spaced, hosts do not wait for each other", async () => {
    const web = new FakeWeb();
    const net = web.net();
    for (const url of ["https://export.arxiv.org/1", "https://arxiv.org/2", "https://export.arxiv.org/3"]) await net.fetch(url, PUBLIC);
    assert.deepEqual(web.times.map((time) => time - web.times[0]!), [0, 3000, 6000], "arXiv: one request in three seconds for the whole domain");
    const quick = new FakeWeb();
    const other = quick.net();
    await Promise.all(["https://a.example.org/", "https://b.example.org/", "https://a.example.org/2"].map((url) => other.fetch(url, PUBLIC)));
    assert.deepEqual(quick.sleeps, [200], "only the second request to host a waits");
  });

  test("retry-after in seconds and as a date is respected, then the request succeeds", async () => {
    for (const value of ["7", new Date(Date.UTC(2026, 11, 3, 10, 0, 7)).toUTCString()]) {
      let calls = 0;
      const web = new FakeWeb({ [URL_A]: () => (++calls === 1 ? { status: 429, headers: { "retry-after": value } } : { body: "ok" }) });
      assert.equal((await web.net().fetch(URL_A, PUBLIC)).outcome, "ok");
      assert.ok(web.time >= Date.UTC(2026, 11, 3, 10, 0, 7));
      assert.equal(calls, 2);
    }
  });

  test("a long retry-after is not waited for, and blocks the host without new requests", async () => {
    const web = new FakeWeb({ [URL_A]: { status: 429, headers: { "retry-after": "3600" } } });
    const net = web.net();
    undetermined(await net.fetch(URL_A, PUBLIC), "rate_limited");
    undetermined(await net.fetch("https://api.example.org/works/2", PUBLIC), "rate_limited");
    assert.equal(web.requests.length, 1);
    web.time += 3_600_000;
    await net.fetch(URL_A, PUBLIC);
    assert.equal(web.requests.length, 2);
  });

  test("failures that may pass are retried a bounded number of times, answers and refusals are not", async () => {
    const count = async (status: number) => {
      const web = new FakeWeb({ [URL_A]: { status } });
      await web.net().fetch(URL_A, PUBLIC);
      return web.requests.length;
    };
    assert.deepEqual([await count(503), await count(429), await count(404), await count(403), await count(200)], [3, 3, 1, 1, 1]);
    const web = new FakeWeb({ [URL_A]: { status: 503 } });
    await web.net().fetch(URL_A, { ...PUBLIC, retries: 0 });
    assert.equal(web.requests.length, 1);
  });

  test("an abort during the wait ends the request", async () => {
    const web = new FakeWeb({ [URL_A]: { status: 503 } });
    const controller = new AbortController();
    const outcome = await web.net({ sleep: async () => controller.abort() }).fetch(URL_A, { ...PUBLIC, signal: controller.signal });
    undetermined(outcome, "aborted");
    assert.equal(web.requests.length, 1);
  });
});
