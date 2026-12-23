// SPDX-License-Identifier: AGPL-3.0-only

// The tools of the other tests. A checker that lets everything pass would make each of them worthless.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ModelRequest } from "@keraia/providers";
import { casesIn, coverage, readCatalogue } from "../../scripts/case-coverage.ts";
import { OPERATIONS } from "../../src/contract/index.ts";
import { checkAnswer } from "../support/check.ts";
import { scriptedModels } from "../support/models.ts";
import { RawClient } from "../support/raw.ts";
import { ManualClock, seededRandom } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";
import { StepControl } from "../support/steps.ts";
import { StreamReader } from "../support/stream.ts";

const frame = (event: string, data: object, id?: string): string => `event: ${event}\n${id === undefined ? "" : `id: ${id}\n`}data: ${JSON.stringify(data)}\n\n`;
const ulid = "01MAH21YM0CXA6HMNSRCPSAD66";
const cursor = (seq: number): string => `${seq}.${"a".repeat(16)}`;
const hello = frame("hello", { api: "1.0", projection: "none", project: ulid, instance: ulid, head: cursor(2), heartbeatMs: 15_000 });
const event = (seq: number, more: object = {}): string => frame("ledger", { seq, id: ulid, ts: "2026-12-03T10:00:00.000Z", type: "policy.recorded", actor: { kind: "kernel", version: "0" }, data: { hash: `sha256:${"0".repeat(64)}` }, ...more }, cursor(seq));
const caughtUp = (seq: number): string => frame("caught_up", { head: cursor(seq) });
const status = frame("status", { state: "ready", warnings: [], upstreams: [] });

describe("the stream reader", () => {
  const read = (text: string) => new StreamReader(new Response(text).body!, new AbortController(), cursor(1)).rest();

  test("accepts a stream that keeps the rules", async () => {
    const frames = await read(hello + event(2) + caughtUp(2) + status + frame("heartbeat", { head: cursor(2), at: "2026-12-03T10:00:00.000Z" }) + event(3, { type: "probe.recorded", data: {}, withheld: true }) + frame("bye", { reason: "stopping" }));
    assert.equal(frames.length, 7);
  });

  const broken: Record<string, string> = {
    "no hello": event(2),
    "a second hello": hello + hello,
    "a gap": hello + event(3),
    "a repetition": hello + event(2) + event(2),
    "an id that is not that of the event": hello + event(2).replace(cursor(2), cursor(3)),
    "a live frame before caught_up": hello + status,
    "caught_up before the end": hello + frame("caught_up", { head: cursor(2) }),
    "a heartbeat ahead of the events": hello + event(2) + caughtUp(2) + frame("heartbeat", { head: cursor(3), at: "2026-12-03T10:00:00.000Z" }),
    "an event without the fields of its type": hello + event(2, { data: {}, withheld: true }),
    "an undocumented field": hello + event(2, { secret: 1 }),
    "data of a withheld event": hello + event(2, { withheld: true }),
    "a frame after bye": hello + frame("bye", { reason: "stopping" }) + event(2),
    "a line of another kind": `${hello}retry: 1\n\n`,
    "an end inside a frame": `${hello}event: ledger\n`,
    "a frame that is too large": hello + event(2, { type: "x".repeat(70_000) }),
  };
  for (const [what, text] of Object.entries(broken)) test(`refuses ${what}`, () => assert.rejects(read(text)));
});

test("the check of answers refuses what the contract does not say", () => {
  const health = OPERATIONS.get("getHealth")!;
  const headers = new Headers({
    "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'none'; sandbox; frame-ancestors 'none'", "Referrer-Policy": "no-referrer",
  });
  const error = (code: string, more: object = {}) => ({ error: { code, message: "m", applied: "no", requestId: ulid, ...more } });
  checkAnswer(health, "GET", 500, headers, error("internal"));
  const refused: [string, number, unknown, Headers?][] = [
    ["a code this operation does not have", 501, error("not_implemented")],
    ["another status", 503, error("internal")],
    ["a wrong word about the key", 500, error("internal", { applied: "unknown" })],
    ["details of another code", 500, error("internal", { details: { limit: 1 } })],
    ["a missing header", 500, error("internal"), new Headers()],
    ["another successful status", 201, {}],
    ["a body of another shape", 200, {}],
  ];
  for (const [what, code, body, given = headers] of refused) assert.throws(() => checkAnswer(health, "GET", code, given, body), assert.AssertionError, what);
});

test("a client that stops reading costs the others nothing", async () => {
  const { client, socket } = await startTestServer();
  const stalled = await RawClient.open(socket);
  stalled.send("GET /v1/events?after=start HTTP/1.1\r\nHost: localhost\r\nX-Keraia-Client: raw/0\r\n\r\n");
  assert.match(await stalled.readTo("event: caught_up"), /^HTTP\/1\.1 200 OK\r\n[^]*event: hello/);
  stalled.stall();
  const healthy = await client.stream();
  await healthy.until("status");
  for (let term = 0; term < 50; term++) (await client.call("changeGlossary", { body: { add: [`T${term}`] } })).ok();
  await healthy.until("ledger", ({ data }) => data.seq === 52);
  stalled.resume();
  await stalled.readTo("id: 52.");
  stalled.destroy();
});

test("scripted models answer in turn, record what they were sent, and can be held", async () => {
  const models = scriptedModels({ gen: [{ steps: [{ text: "one" }] }, { steps: [{ text: "two" }] }] });
  const request: ModelRequest = { system: "s", messages: [{ role: "user", text: "hi" }] };
  const read = async (): Promise<string> => {
    let text = "";
    for await (const part of models.open("gen").stream(request)) if (part.type === "text_delta") text += part.text;
    return text;
  };
  assert.equal(await read(), "one");
  const hold = models.hold("gen");
  const second = read();
  await hold.reached;
  assert.equal(models.requests("gen").length, 1);
  hold.release();
  assert.equal(await second, "two");
  assert.throws(() => models.open("other"), /no script/);
});

test("the clock moves only by hand, and timers run in their order", () => {
  const clock = new ManualClock(0);
  const seen: [string, number][] = [];
  clock.after(20, () => seen.push(["b", clock.now()]));
  clock.after(10, () => { seen.push(["a", clock.now()]); clock.after(5, () => seen.push(["c", clock.monotonic()])); });
  clock.after(10, () => seen.push(["never", 0]))();
  clock.jump(1_000);
  assert.deepEqual([clock.now(), clock.monotonic()], [1_000, 0]);
  clock.advance(30);
  assert.deepEqual(seen, [["a", 1_010], ["c", 15], ["b", 1_020]]);
  assert.deepEqual(seededRandom("x")(40), seededRandom("x")(40));
  assert.notDeepEqual(seededRandom("x")(40), seededRandom("y")(40));
});

test("only who waits for a held step can miss it: a hold that nobody asks about fails no later test", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const failures: unknown[] = [];
  const note = (error: unknown) => { failures.push(error); };
  process.on("unhandledRejection", note);
  const steps = new StepControl();
  const [forgotten, missed] = [steps.hold("a"), steps.hold("b")];
  const waiting = assert.rejects(missed.reached, /nobody reached b; passed: c/);
  steps.pass("c");
  t.mock.timers.tick(60_000);
  await waiting;
  t.mock.timers.reset();
  await new Promise((resolve) => { setTimeout(resolve, 10); });
  process.off("unhandledRejection", note);
  assert.deepEqual(failures, []);
  forgotten.release();
});

test("a step that cannot be held says so", () => {
  const steps = new StepControl();
  steps.hold("sync.before").reached.catch(() => {});
  assert.throws(() => steps.pass("sync.before"), /cannot be held/);
});

describe("the list of cases", () => {
  test("has every case of the catalogue once", () => {
    const { cases } = coverage();
    assert.equal(cases.length, 302);
    assert.equal(new Set(cases.map(({ id }) => id)).size, cases.length);
    assert.deepEqual([...new Set(cases.map(({ severity }) => severity))].sort(), ["critical", "major", "minor"]);
  });

  test("knows every ID that a test names, and counts none of the skeleton", () => {
    const { cases, unknown } = coverage();
    assert.deepEqual(unknown, []);
    assert.deepEqual(cases.filter(({ tests }) => tests.some((path) => path.startsWith("packages/server/test/skeleton/"))), []);
  });

  test("counts tests that run, by the beginning of their title", () => {
    // In capitals, or this file would itself count as a test of these cases.
    const source = 'TEST("CMD-01 answer lost", f); DESCRIBE(\n  "CMD-02 (a) reuse", f); test.skip("CMD-03 x", f); test.todo("CMD-04"); test("not CMD-05", f); // see CMD-06'.replace("TEST", "test").replace("DESCRIBE", "describe");
    assert.deepEqual(casesIn(source), ["CMD-01", "CMD-02"]);
    assert.deepEqual(readCatalogue("#### CMD-01 The title\n**Severity:** critical · x\n"), [{ id: "CMD-01", module: "CMD", title: "The title", severity: "critical" }]);
  });
});
