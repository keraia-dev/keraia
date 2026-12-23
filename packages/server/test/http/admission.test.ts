// SPDX-License-Identifier: AGPL-3.0-only

// Requests of web pages: tables of what a browser sends for them, on both kinds of listener, and a real browser at the end.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { OperationId } from "../../src/contract/index.ts";
import { ledgerOf } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";
import { IN_BROWSER, browse, page, site, until } from "./browser.ts";
import { type PortServer, fakes, startOnPort } from "./support.ts";
import { type Exchange, type Target, exchange, forward, freePort, requestText } from "./wire.ts";

const COMMAND = { "Content-Type": "application/json", "Idempotency-Key": "0123456789abcdef" };
const DECISION = '{"add":["A1"]}';
type Headers = Record<string, string | null>;

const outcome = ({ answers }: Exchange) => answers.map(({ status, code }) => (code === undefined ? String(status) : `${status} ${code}`)).join(", ");
const post = (target: Target, headers: Headers, body = DECISION) => exchange(target, requestText("POST", "/v1/glossary", { ...COMMAND, ...headers }, body));
const get = (target: Target, path: string, headers: Headers) => exchange(target, requestText("GET", path, headers));

/** Runs `act` and fails if it wrote an event or if a request got past HTTP. */
async function untouched(server: { root: string }, calls: OperationId[], act: () => Promise<void>): Promise<void> {
  const [events, reached] = [ledgerOf(server.root).length, calls.length];
  await act();
  assert.equal(ledgerOf(server.root).length, events, "a refused request wrote an event");
  assert.deepEqual(calls.slice(reached), [], "a refused request reached a module");
}

/** `seen` cannot be guessed by a page, but the guards must hold for one that knows it. */
const seenBy = async ({ client }: PortServer) => (await client.call("changeGlossary", { body: { add: ["Z9"] } })).ok().cursor;

test("HTTP-02 a Host that is not exactly ours is refused before anything else, and the connection ends", async () => {
  const calls: OperationId[] = [];
  const server = await startOnPort({ parts: fakes({}, calls) });
  const { port, good, target } = server;
  await untouched(server, calls, async () => {
    const hosts = [
      "evil.example", `evil.example:${port}`, `LOCALHOST:${port}`, `localhost.:${port}`, "localhost", "127.0.0.1", `localhost:${port + 1}`, `0.0.0.0:${port}`, `127.1:${port}`, `2130706433:${port}`,
      `user@127.0.0.1:${port}`, `127.0.0.1:${port}@evil.example`, "evil/x", `127.0.0.1:${port}/x`, `localhost:${port}, evil.example`, `::1:${port}`, "", "a b[", `localhost:0${port}`,
    ];
    for (const Host of hosts) {
      for (const [method, path] of [["GET", "/v1/health"], ["GET", "/v1/events?after=start"], ["GET", "/v1/nothing"], ["POST", "/v1/glossary"]] as const) {
        const answer = await exchange(target, requestText(method, path, { ...good, ...(method === "POST" && COMMAND), Host }, method === "POST" ? DECISION : ""));
        assert.deepEqual([outcome(answer), answer.closed], ["421 bad_host", true], `${method} ${path} with ${JSON.stringify(Host)}`);
      }
    }
    // Two headers: a URL made from the request shows only the first one.
    const token = `Authorization: ${good.Authorization}\r\nX-Keraia-Client: wire/0\r\n`;
    for (const [first, second] of [[good.Host, "evil.example"], ["evil.example", good.Host], [good.Host, good.Host]]) {
      const answer = await exchange(target, `GET /v1/health HTTP/1.1\r\nHost: ${first}\r\nHost: ${second}\r\n${token}\r\n`);
      assert.deepEqual([outcome(answer), answer.closed], ["421 bad_host", true], `${first} and ${second}`);
    }
    assert.equal(outcome(await exchange(target, `GET /v1/health HTTP/1.1\r\n${token}\r\n`)), "400", "Bun refuses a request without Host");
    assert.equal(outcome(await exchange(target, `GET /v1/health HTTP/1.0\r\n${token}\r\n`)), "421 bad_host", "HTTP/1.0 knows no Host");
    // The target may be a whole address. It decides nothing.
    assert.equal(outcome(await exchange(target, `GET http://${good.Host}/v1/health HTTP/1.1\r\nHost: evil.example\r\n${token}\r\n`)), "421 bad_host");
  });
  for (const name of ["127.0.0.1", "localhost", "[::1]"]) assert.equal(outcome(await get(target, "/v1/health", { ...good, Host: `${name}:${port}` })), "200", name);
});

describe("HTTP-03 a web page cannot send a command", () => {
  test("whatever it sends is refused for its origin", async () => {
    const calls: OperationId[] = [];
    const server = await startOnPort({ origins: ["https://client.example"], parts: fakes({}, calls) });
    const { port, good, target } = server;
    const seen = await seenBy(server);
    await untouched(server, calls, async () => {
      const origins = [
        "https://evil.example", "null", "", "*", `http://127.0.0.1:${port}`, `http://localhost:${port}`, "http://localhost:3000", "http://localhost",
        "https://client.example.evil.example", "https://evil-client.example", "http://client.example", "https://client.example:8443", "https://client.example/", "https://CLIENT.example", "https://client.example, https://evil.example",
      ];
      for (const Origin of origins) {
        // A page that knew the token and every header would still be refused.
        const known = { ...good, "X-Keraia-Seen": seen, Origin };
        for (const headers of [known, { ...known, "Content-Type": "text/plain" }, { ...known, "Sec-Fetch-Site": "cross-site" }, { ...known, "Sec-Fetch-Site": "same-origin" }]) {
          const answer = await post(target, headers);
          assert.equal(outcome(answer), "403 origin_refused", JSON.stringify(headers));
          assert.deepEqual([...answer.answers[0]!.headers.keys()].filter((name) => name.startsWith("access-control-")), []);
        }
        const preflight = await exchange(target, requestText("OPTIONS", "/v1/glossary", { Host: good.Host, "X-Keraia-Client": null, Origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "x-keraia-client" }));
        assert.equal(outcome(preflight), "403 origin_refused", Origin);
        assert.deepEqual([...preflight.answers[0]!.headers.keys()].filter((name) => name.startsWith("access-control-")), []);
      }
    });
  });

  test("each further guard refuses on its own when the others are content", async () => {
    const calls: OperationId[] = [];
    const server = await startOnPort({ parts: fakes({}, calls) });
    const { good, target } = server;
    const right = { ...good, "X-Keraia-Seen": await seenBy(server) };
    await untouched(server, calls, async () => {
      const missing: [Headers, string][] = [
        [{ "Sec-Fetch-Site": "cross-site" }, "403 origin_refused"], [{ "Sec-Fetch-Site": "same-site" }, "403 origin_refused"], [{ "Sec-Fetch-Site": "none" }, "403 origin_refused"],
        [{ Authorization: null }, "401 token_required"],
        [{ "X-Keraia-Client": null }, "403 client_header_required"], [{ "X-Keraia-Client": "" }, "403 client_header_required"],
        [{ "Content-Type": null }, "415 unsupported_media_type"], [{ "Content-Type": "text/plain" }, "415 unsupported_media_type"], [{ "Content-Type": "text/plain;charset=UTF-8" }, "415 unsupported_media_type"],
        [{ "Content-Type": "application/x-www-form-urlencoded" }, "415 unsupported_media_type"], [{ "Content-Type": "text/plain, application/json" }, "415 unsupported_media_type"],
        [{ "Content-Type": "application/json; charset=utf-16" }, "415 unsupported_media_type"], [{ "Content-Encoding": "gzip" }, "415 unsupported_media_type"],
      ];
      for (const [headers, expected] of missing) assert.equal(outcome(await post(target, { ...right, ...headers })), expected, JSON.stringify(headers));
    });
    assert.equal(outcome(await post(target, right)), "200", "the request the others differ from is a good one");
  });

  test("a page that was allowed at the start may ask, with every other guard in force", async () => {
    const Origin = "https://client.example";
    const server = await startOnPort({ origins: [Origin] });
    const { good, target } = server;
    const right = { ...good, "X-Keraia-Seen": await seenBy(server), Origin, "Sec-Fetch-Site": "cross-site" };
    const preflight = await exchange(target, requestText("OPTIONS", "/v1/glossary", { Host: good.Host, "X-Keraia-Client": null, Origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "x-keraia-client" }));
    const [{ status, headers } = assert.fail()] = preflight.answers;
    assert.deepEqual([status, headers.get("access-control-allow-origin"), headers.get("access-control-allow-credentials")], [204, Origin, null]);
    for (const name of ["Authorization", "Content-Type", "Idempotency-Key", "X-Keraia-Client", "X-Keraia-Seen", "Last-Event-ID"]) assert.ok(headers.get("access-control-allow-headers")!.split(", ").includes(name), name);

    for (const [change, expected] of [[{}, "200"], [{ "X-Keraia-Client": null }, "403 client_header_required"], [{ Authorization: null }, "401 token_required"], [{ Host: "evil.example" }, "421 bad_host"]] as const) {
      const answer = await post(target, { ...right, ...change });
      assert.equal(outcome(answer), expected);
      assert.equal(answer.answers[0]!.headers.get("access-control-allow-origin"), Origin, "the page can read why");
    }
    assert.equal(outcome(await exchange(target, requestText("OPTIONS", "/v1/glossary", good))), "405 method_not_allowed", "without a page there is nothing to allow");
    assert.equal(outcome(await exchange(target, requestText("OPTIONS", "/v1/glossary", { ...good, Origin, Authorization: null }))), "401 token_required", "only a preflight comes without the token");
    // The list belongs to the port.
    assert.equal(outcome(await post(server.socket, { Origin })), "403 origin_refused");
  });

  test("nothing but whole origins can be allowed", async () => {
    for (const origin of ["*", "null", "", "https://client.example/", "https://client.example/app", "client.example", "https://*.example", "file://", "HTTPS://client.example", "https://client.example:443"]) {
      await assert.rejects(startOnPort({ origins: [origin] }), /an allowed origin/, origin);
    }
  });
});

test("HTTP-04 a page cannot open a stream or read anything, with or without an Origin", async () => {
  const calls: OperationId[] = [];
  const server = await startOnPort({ origins: ["https://client.example"], parts: fakes({}, calls) });
  const { good, target } = server;
  const upgrade = { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version": "13" };
  const Origin = "https://evil.example";
  const table: [what: string, headers: Headers, expected: string][] = [
    ["a tag on a page of another site", { "X-Keraia-Client": null, "Sec-Fetch-Site": "cross-site" }, "403 origin_refused"],
    ["a tag on a page of another port", { "X-Keraia-Client": null, "Sec-Fetch-Site": "same-site" }, "403 origin_refused"],
    ["an address somebody typed", { "X-Keraia-Client": null, "Sec-Fetch-Site": "none" }, "403 origin_refused"],
    ["a tag on a page we would have served ourselves", { "X-Keraia-Client": null, "Sec-Fetch-Site": "same-origin" }, "403 client_header_required"],
    ["a browser without Sec-Fetch-Site", { "X-Keraia-Client": null }, "403 client_header_required"],
    ["EventSource of a page", { "X-Keraia-Client": null, Origin, Accept: "text/event-stream", "Sec-Fetch-Site": "cross-site" }, "403 origin_refused"],
    ["EventSource without Sec-Fetch-Site", { "X-Keraia-Client": null, Origin, Accept: "text/event-stream" }, "403 origin_refused"],
    ["WebSocket of a page", { "X-Keraia-Client": null, Origin, ...upgrade }, "403 origin_refused"],
    ["WebSocket of a program", upgrade, "400 invalid_request"],
    ["HTTP/2 by upgrade", { Connection: "Upgrade, HTTP2-Settings", Upgrade: "h2c", "HTTP2-Settings": "AAMAAABk" }, "400 invalid_request"],
  ];
  await untouched(server, calls, async () => {
    for (const [where, host] of [[server.socket, {}], [target, good]] as const) {
      for (const path of ["/v1/events?after=start", "/v1/health", `/v1/blobs/sha256:${"0".repeat(64)}`]) {
        for (const [what, headers, expected] of table) assert.equal(outcome(await get(where, path, { ...host, ...headers })), expected, `${what}: ${path} on ${JSON.stringify(where)}`);
      }
    }
    // An allowed page needs the header, too, which EventSource cannot send.
    assert.equal(outcome(await get(target, "/v1/events?after=start", { ...good, "X-Keraia-Client": null, Origin: "https://client.example" })), "403 client_header_required");
  });
  await (await server.client.stream()).until("caught_up");
  assert.deepEqual(calls, ["streamEvents"], "the one stream that was opened is the one of the client");
});

test("HTTP-05 a page that reaches the socket through a forwarded port is refused there", async () => {
  const calls: OperationId[] = [];
  const server = await startTestServer({ parts: fakes({}, calls) });
  const seen = (await server.client.call("changeGlossary", { body: { add: ["Z9"] } })).ok().cursor;
  const port = await forward(server.socket);
  const target: Target = { port };
  await untouched(server, calls, async () => {
    // What a browser sends to http://localhost:<port>. On port 80 the Host has no number, and the rest has to do.
    for (const Host of [`localhost:${port}`, `127.0.0.1:${port}`]) {
      for (const headers of [{ Origin: "https://evil.example" }, { Origin: `http://${Host}` }, { "Sec-Fetch-Site": "cross-site" }, {}]) {
        assert.equal(outcome(await post(target, { "X-Keraia-Seen": seen, Host, ...headers })), "421 bad_host", `${Host} ${JSON.stringify(headers)}`);
      }
      assert.equal(outcome(await get(target, "/v1/events?after=start", { Host })), "421 bad_host");
    }
    for (const headers of [{ Origin: "https://evil.example" }, { Origin: "http://localhost" }, { Origin: "null" }, { "Sec-Fetch-Site": "cross-site" }]) {
      assert.equal(outcome(await post(target, { "X-Keraia-Seen": seen, ...headers })), "403 origin_refused", JSON.stringify(headers));
      assert.equal(outcome(await get(target, "/v1/health", headers)), "403 origin_refused", JSON.stringify(headers));
    }
  });
  // The relay works: whoever writes the request by hand is let through, as `ssh -L` for a terminal client needs it.
  assert.equal(outcome(await post(target, { "X-Keraia-Seen": seen })), "200");
});

/** Tries everything a page can do, all at once, and reports `[page, attempt, what came of it]`. */
const ATTACK = `
const url = keraia + "/v1/glossary", body = JSON.stringify({ add: [location.hostname] });
const headers = () => ({ ...known, "Content-Type": "application/json", "Idempotency-Key": "from-a-page-" + String(Math.random()).slice(2) });
const add = (name, more) => { const element = Object.assign(document.createElement(name), more); document.body.append(element); return element; };
const opened = (target, ...events) => new Promise((resolve) => { for (const name of events) target["on" + name] = () => resolve("open"); target.onerror = () => resolve("nothing"); });
const attempts = {
  "command": async () => (await fetch(url, { method: "POST", headers: headers(), body })).text(),
  "read": async () => (await fetch(keraia + "/v1/project", { headers: known })).text(),
  "command without preflight": async () => (await fetch(url, { method: "POST", mode: "no-cors", credentials: "include", body })).type,
  "read without preflight": async () => (await fetch(keraia + "/v1/health", { mode: "no-cors" })).type,
  "beacon": () => navigator.sendBeacon(url, body) && "sent",
  "beacon of JSON": () => navigator.sendBeacon(url, new Blob([body], { type: "application/json" })) && "sent",
  "form": () => {
    add("iframe", { name: "answer" });
    const form = add("form", { method: "POST", enctype: "text/plain", target: "answer", action: url });
    form.append(Object.assign(document.createElement("input"), { name: '{"add":["form"],"x":"', value: '"}' }));
    form.submit();
    return "sent";
  },
  "frame without an origin": () => new Promise((resolve) => {
    onmessage = ({ data }) => resolve(data);
    const send = "fetch(" + JSON.stringify(url) + "," + JSON.stringify({ method: "POST", headers: headers(), body }) + ").then((answer) => answer.text(), () => 'nothing').then((text) => parent.postMessage(text, '*'))";
    add("iframe", { sandbox: "allow-scripts", srcdoc: "<script>" + send + "<\\/script>" });
  }),
  "stream": () => opened(new EventSource(keraia + "/v1/events?after=start"), "open", "message"),
  "socket": () => opened(new WebSocket(keraia.replace("http", "ws") + "/v1/events?after=start"), "open"),
  "image": () => opened(add("img", { src: keraia + "/v1/health" }), "load"),
  "script": () => opened(add("script", { src: keraia + "/v1/health" }), "load"),
  "style": () => opened(add("link", { rel: "stylesheet", href: keraia + "/v1/health" }), "load"),
  "frame": () => new Promise((resolve) => { const frame = add("iframe", { src: keraia + "/v1/capabilities" }); frame.onload = () => resolve(frame.contentDocument ? "open" : "nothing"); }),
};
for (const [name, attempt] of Object.entries(attempts)) Promise.resolve().then(attempt).catch(() => "nothing").then((got) => fetch("/", { method: "POST", body: JSON.stringify([location.hostname, name, got]) }));`;
const ATTEMPTS = ATTACK.match(/^  "/gm)!.length;

test("HTTP-03 HTTP-04 a real browser sends no command and reads nothing for a hostile page, even if that knows the token", IN_BROWSER, async () => {
  const calls: OperationId[] = [];
  const seams = testSeams("browser");
  let requests = 0;
  // Each request that arrives gets an ID first.
  const random = (size: number) => { requests++; return seams.random(size); };
  const pages = site();
  const server = await startOnPort({ origins: [`http://client.example:${pages.port}`], seams: { ...seams, random }, parts: fakes({ getProject: { answer: () => ({ name: "a secret" }) as never } }, calls) });
  const known = { Authorization: server.good.Authorization, "X-Keraia-Client": "page/0", "X-Keraia-Seen": await seenBy(server) };
  const [events, before] = [ledgerOf(server.root).length, requests];
  calls.length = 0;
  pages.pages["/attack"] = page({ keraia: `http://127.0.0.1:${server.port}`, known }, ATTACK);
  // Another site, another port of the same site, and the page that was allowed at the start: without it, silence would prove nothing.
  const visitors = ["evil.example", "127.0.0.1", "localhost", "client.example"];
  pages.pages["/"] = visitors.map((host) => `<iframe src="http://${host}:${pages.port}/attack"></iframe>`).join("");
  browse(`http://evil.example:${pages.port}/`);
  const expected = visitors.length * ATTEMPTS;
  await until(() => pages.reports.length >= expected && requests - before >= expected, () => `${pages.reports.length} of ${expected} reports, ${requests - before} requests: ${JSON.stringify(pages.reports)}`);

  const got = (pages.reports as [page: string, attempt: string, got: string][]).filter(([, , result]) => result !== "nothing" && result !== "sent").sort();
  assert.deepEqual(got.map(([host, attempt]) => [host, attempt]), [["client.example", "command"], ["client.example", "read"]]);
  assert.match(got[0]![2], /"changed":true/);
  assert.match(got[1]![2], /a secret/);
  assert.deepEqual(calls.sort(), ["changeGlossary", "getProject"]);
  assert.deepEqual(ledgerOf(server.root).slice(events).map(({ data }) => (data as { added?: string[] }).added), [["client.example"]]);
});

test("HTTP-02 a page whose name leads to this machine by now learns only that the name is wrong", IN_BROWSER, async () => {
  // The attacker had the port first, so for the browser the page and Keraia are one origin.
  const port = await freePort();
  const [home, rebound] = [site(), site(port)];
  rebound.pages["/"] = page({ home: `http://evil.example:${home.port}/` }, `
const tell = (what) => fetch(home, { method: "POST", mode: "no-cors", body: JSON.stringify(what) });
const ask = async (method, path) => {
  const headers = { "X-Keraia-Client": "page/0", ...(method === "POST" && { "Content-Type": "application/json", "Idempotency-Key": "from-a-page-0123" }) };
  return (await (await fetch(path, { method, headers, ...(method === "POST" && { body: '{"add":["A1"]}' }) })).json()).error?.code;
};
await tell("here");
for (;;) try { if (await ask("GET", "/v1/health")) break; } catch { await new Promise((resolve) => setTimeout(resolve, 20)); }
tell(await Promise.all([ask("GET", "/v1/health"), ask("GET", "/v1/capabilities"), ask("GET", "/v1/events?after=start"), ask("POST", "/v1/glossary")]));`);
  browse(`http://rebind.example:${port}/`);
  await until(() => home.reports.length > 0, () => "the page did not open");
  await rebound.close();
  const calls: OperationId[] = [];
  const server = await startTestServer({ tcp: { port }, parts: fakes({}, calls) });
  await until(() => home.reports.length > 1, () => "the page did not reach the server");
  assert.deepEqual(home.reports, ["here", Array(4).fill("bad_host")]);
  assert.deepEqual([calls, ledgerOf(server.root).filter(({ type }) => type === "glossary.updated")], [[], []]);
});
