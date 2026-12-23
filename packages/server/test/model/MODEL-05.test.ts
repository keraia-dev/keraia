// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Role } from "@keraia/schema";
import type { ModelCallEnd, Waiting } from "../../src/ports/index.ts";
import { READY, ended, scene, text } from "../sessions/support.ts";
import { breathe, calm, failure, type ModelServer, startModels, until } from "./support.ts";
import { type Answer, PROTOCOLS, anthropic, answer, json, reset, vendor } from "./wire.ts";

const good = answer(anthropic, { text: "Done", stop: "end_turn" });
const throttled = (retryAfter?: string) => json(429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } }, retryAfter === undefined ? {} : { "retry-after": retryAfter });
const failing = (status: number, type = "api_error") => json(status, { type: "error", error: { type, message: "why" } });
const upstreams = (server: ModelServer) => server.life.status.upstreams;
const ends = (server: ModelServer) => server.recorded("model.responded").map(({ data }) => (data.outcome === "ok" ? data.stop : data.error));

/** Holds every request until the test answers it, and knows how many are open. */
function desk() {
  const open: { body: Record<string, any>; end(answer: Answer): void }[] = [];
  let most = 0;
  const take: Answer = (response, seen) => {
    const entry = { body: seen.body, end(given: Answer) { open.splice(open.indexOf(entry), 1); given(response, seen); } };
    open.push(entry);
    most = Math.max(most, open.length);
  };
  return { take, open, get most() { return most; }, reset() { most = open.length; }, names: () => open.map(({ body }) => body["messages"][0].content[0].text as string) };
}
const named = (text: string) => ({ request: { system: "You write.", messages: [{ role: "user" as const, text }] } });

describe("MODEL-05 attempts", () => {
  for (const protocol of PROTOCOLS) {
    test(`MODEL-05 each of at most five attempts is one request with its own two events (${protocol.name})`, calm, async () => {
      const fine = answer(protocol, { text: "Done", stop: protocol.words.end });
      const cases: [string, Answer[], string[]][] = [
        ["it gets better", [failing(500), failing(529, "overloaded_error"), throttled("1"), reset([]), fine], ["server_error", "server_error", "rate_limited", "transport", "end"]],
        ["it does not", Array(5).fill(failing(503)), Array(5).fill("server_error")],
        ["all of it is throttled", Array(5).fill(throttled("2")), Array(5).fill("rate_limited")],
      ];
      for (const [name, answers, expected] of cases) {
        // One more would be answered, so that it shows.
        const provider = await vendor(...answers, fine);
        const server = await startModels({ configs: { main: protocol.config(provider.url) } });
        const { call, outcome } = await server.pass(server.call("main"));
        assert.deepEqual(ends(server), expected, name);
        assert.equal(outcome.ok ? outcome.response.attempt : outcome.attempt, expected.length, name);
        const requested = server.recorded("model.requested");
        assert.deepEqual(requested.map(({ data }) => [data.call, data.attempt]), expected.map((_, index) => [call, index + 1]), name);
        assert.equal(provider.seen.length, requested.length, name);
        // Request and answer take turns, and both belong to the same attempt.
        const pairs = server.records.history.after(-1, Number.POSITIVE_INFINITY).filter(({ type }) => type.startsWith("model.")).map(({ type, data }) => [type, (data as { attempt: number }).attempt]);
        assert.deepEqual(pairs, expected.flatMap((_, index) => [["model.requested", index + 1], ["model.responded", index + 1]]), name);
        // The request is stored once and named by all attempts.
        assert.equal(new Set(requested.map(({ data }) => data.params.sha256)).size, 1);
      }
    });
  }

  test("MODEL-05 what asking again cannot mend is asked once", calm, async () => {
    const cases: [Answer, string][] = [
      [failing(401, "authentication_error"), "auth"], [failing(403, "permission_error"), "auth"], [failing(400, "invalid_request_error"), "invalid_request"], [failing(402, "billing_error"), "quota"],
      [json(429, { type: "error", error: { type: "rate_limit_error", message: "x", details: { error_code: "enforced_spend_limit_reached" } } }, { "retry-after": "1" }), "quota"],
    ];
    const provider = await vendor(...cases.map(([given]) => given), good);
    const server = await startModels({ configs: { main: anthropic.config(provider.url) } });
    for (const [index, [, kind]] of cases.entries()) {
      const { outcome } = await server.pass(server.call("main"));
      assert.deepEqual([failure(outcome).kind, outcome.ok || outcome.attempt, provider.seen.length], [kind, 1, index + 1]);
    }
  });
});

describe("MODEL-05 one limit for all calls to a provider", () => {
  test("MODEL-05 after a 429 nobody sends anything for as long as the provider has said, and then everybody is served", calm, async () => {
    const at: number[] = [];
    const provider = await vendor((response, seen) => {
      at.push(server.seams.clock.monotonic());
      (server.seams.clock.monotonic() < 20_000 ? throttled("20") : good)(response, seen);
    });
    const server = await startModels({ configs: { main: anthropic.config(provider.url), second: anthropic.config(provider.url), elsewhere: anthropic.config(`${provider.url}/other`) } });
    const heard: (Waiting | null)[] = [];
    const first = server.call("main", { waiting: (on) => { heard.push(on); } });
    await until("the pause", () => upstreams(server).length > 0);
    const now = server.seams.clock.now();
    const reopens = new Date(now + 20_000).toISOString();
    assert.deepEqual(upstreams(server), [{ name: "main", kind: "provider", state: "throttled", until: reopens }]);
    // Another model with the same address and key uses up the same limit.
    const roles: Role[] = ["auditor", "checker", "extractor", "generator", "auditor", "checker"];
    const others = roles.map((role, index) => server.call(index % 2 === 0 ? "second" : "main", { role }));
    for (let second = 1; second < 20; second += 1) {
      server.seams.clock.advance(1_000);
      await breathe();
      assert.equal(provider.seen.length, 1, `after ${second} s`);
    }
    const results = await server.pass(Promise.all([first, ...others]), 500);
    assert.ok(results.every(({ outcome }) => outcome.ok));
    assert.ok(at.slice(1).every((time) => time >= 20_000), at.join());
    assert.equal(provider.seen.length, server.recorded("model.requested").length);
    assert.deepEqual(upstreams(server), []);
    assert.deepEqual(heard.at(-1), null);
    // Each comes back a moment later than the others.
    assert.ok(heard.some((on) => on?.on === "provider" && on.name === "main" && on.until! >= reopens && Date.parse(on.until!) < Date.parse(reopens) + 2_000 && on.attempt === 2), JSON.stringify(heard));
  });

  test("MODEL-05 the limit of one provider holds up nobody at another", calm, async () => {
    const [busy, free] = [await vendor(throttled("60"), good), await vendor(good)];
    const server = await startModels({ configs: { busy: anthropic.config(busy.url), free: anthropic.config(free.url) } });
    const waits = server.call("busy");
    await until("the pause", () => upstreams(server).length > 0);
    assert.ok((await server.call("free")).outcome.ok);
    assert.equal(server.seams.clock.monotonic(), 0);
    assert.ok((await server.pass(waits)).outcome.ok);
  });

  test("MODEL-05 four requests at a time, half as many after a 429, and more again after answers", calm, async () => {
    const provider = desk();
    const server = await startModels({ configs: { main: anthropic.config((await vendor(provider.take)).url) } });
    const calls = Array.from({ length: 60 }, () => server.call("main", { role: "auditor" }));
    const results = Promise.all(calls);
    await until("four requests", () => provider.open.length === 4);
    await breathe(20);
    assert.equal(provider.most, 4);
    // All four hear of it, but they were on their way together, so it halves once.
    for (const { end } of [...provider.open]) end(throttled("3"));
    await until("the pause", () => server.recorded("model.responded").length === 4);
    server.seams.clock.advance(3_000);
    await until("two requests", () => provider.open.length === 2);
    await breathe(20);
    provider.reset();
    const widths: number[] = [];
    for (let answered = 0; answered < 25; answered += 1) {
      const before = server.recorded("model.requested").length;
      provider.open[0]!.end(good);
      await until("the next request", () => server.recorded("model.requested").length > before);
      // A request is recorded before the provider has it, and an answer may let two begin.
      for (let quiet = 0, last = -1; quiet < 3;) {
        await breathe();
        const [asked, open] = [server.recorded("model.requested").length, provider.open.length];
        quiet = asked === last && open === asked - server.recorded("model.responded").length ? quiet + 1 : 0;
        last = asked;
      }
      widths.push(provider.open.length);
      server.seams.clock.advance(100);
    }
    assert.deepEqual([widths[0], widths[8], widths[10], widths[18], widths[20], widths[24]], [2, 2, 3, 3, 4, 4], widths.join());
    let over = false;
    void results.then(() => { over = true; });
    while (!over) {
      provider.open[0]?.end(good);
      server.seams.clock.advance(1_000);
      await breathe(1);
    }
    assert.ok((await results).every(({ outcome }) => outcome.ok));
    assert.equal(provider.most, 4);
  });

  test("MODEL-05 who waits for a turn gets it by role, and in the order of asking within one", calm, async () => {
    const provider = desk();
    const server = await startModels({ configs: { main: anthropic.config((await vendor(provider.take)).url) } });
    const busy = Array.from({ length: 4 }, () => server.call("main", { role: "auditor", ...named("busy") }));
    await until("four requests", () => provider.open.length === 4);
    const heard: (Waiting | null)[] = [];
    const order: [Role, string][] = [["auditor", "a1"], ["checker", "c1"], ["auditor", "a2"], ["generator", "g1"], ["extractor", "e1"], ["checker", "c2"], ["generator", "g2"]];
    const waiting = order.map(([role, name]) => server.call("main", { role, ...named(name), waiting: (on) => { if (name === "a1") heard.push(on); } }));
    await until("the wait", () => heard.length > 0);
    assert.deepEqual(heard, [{ on: "slot" }]);
    const served: string[] = [];
    while (served.length < order.length) {
      provider.open[0]!.end(good);
      await until("the next request", () => provider.open.length === 4);
      served.push(provider.names().at(-1)!);
    }
    assert.deepEqual(served, ["g1", "g2", "e1", "c1", "c2", "a1", "a2"]);
    while (provider.open.length > 0) { provider.open[0]!.end(good); await breathe(1); }
    await Promise.all([...busy, ...waiting]);
  });
});

describe("MODEL-05 how long to wait", () => {
  test("MODEL-05 a time the provider names is kept if it is one, and ends the call if it is too long", calm, async () => {
    const start = Date.UTC(2026, 11, 3, 10, 0, 0);
    const http = (ms: number) => new Date(start + ms).toUTCString();
    /** `undefined`: a wait of our own. `null`: nobody waits that long. */
    const cases: [string, number | undefined | null][] = [
      ["20", 20_000], ["0.5", 500], ["300", 300_000], [http(45_000), 45_000],
      ["301", null], ["3600", null], ["3000000", null], [http(3_600_000), null],
      ["-1", undefined], [http(-60_000), undefined], ["soon", undefined], ["", undefined], ["12 parsecs", undefined], ["1e3", undefined], ["1 Jan 2099", undefined], ["99", 99_000],
    ];
    for (const [value, expected] of cases) {
      const provider = await vendor(throttled(value), good);
      const server = await startModels({ configs: { main: anthropic.config(provider.url) } });
      const longest = watchTimers(server);
      let ended: ModelCallEnd | undefined;
      const call = server.call("main").then((end) => { ended = end; });
      if (expected === null) {
        await until("the end", () => ended !== undefined);
        const error = failure(ended!.outcome);
        assert.deepEqual([error.kind, provider.seen.length, server.seams.clock.monotonic()], ["rate_limited", 1, 0], value);
        assert.equal(upstreams(server)[0]!.state, "throttled", value);
      } else {
        await until("the pause", () => upstreams(server).length > 0);
        const due = Date.parse(upstreams(server)[0]!.until!) - server.seams.clock.now();
        if (expected === undefined) assert.ok(due >= 500 && due <= 1_000, `${value}: ${due}`);
        else assert.equal(due, expected, value);
        server.seams.clock.advance(due - 1);
        await breathe(20);
        assert.equal(provider.seen.length, 1, value);
        await server.pass(call, 50);
        assert.ok(ended!.outcome.ok, value);
      }
      assert.ok(longest() < 2 ** 31, `${value}: a timer of ${longest()} ms would fire at once`);
      await server.stop();
    }
  });

  test("MODEL-05 without a time the pauses double, and never come to the same length by plan", calm, async () => {
    const provider = await vendor(throttled(), throttled(), throttled(), throttled(), good);
    const server = await startModels({ configs: { main: anthropic.config(provider.url) } });
    const pauses: number[] = [];
    const call = server.call("main");
    for (let count = 1; count <= 4; count += 1) {
      await until("an answer", () => server.recorded("model.responded").length === count);
      await until("the pause", () => upstreams(server).length > 0);
      const due = Date.parse(upstreams(server)[0]!.until!) - server.seams.clock.now();
      pauses.push(due);
      server.seams.clock.advance(due - 1);
      await breathe();
      assert.equal(provider.seen.length, count);
      while (provider.seen.length === count) { server.seams.clock.advance(100); await breathe(1); }
    }
    assert.ok((await server.pass(call)).outcome.ok);
    for (const [index, pause] of pauses.entries()) assert.ok(pause >= 500 * 2 ** index && pause <= 1_000 * 2 ** index, pauses.join());
    assert.ok(pauses.some((pause) => pause % 500 !== 0), pauses.join());
  });

  test("MODEL-05 while the provider asks for a pause nobody waits for, checks end at once and a person may still try", calm, async () => {
    const provider = await vendor(throttled("3600"), good, good);
    const server = await startModels({ configs: { main: anthropic.config(provider.url) } });
    assert.equal(failure((await server.call("main", { role: "auditor" })).outcome).kind, "rate_limited");
    const later = (await server.call("main", { role: "checker" })).outcome;
    assert.deepEqual([failure(later).kind, later.ok || later.attempt, provider.seen.length], ["rate_limited", 0, 1]);
    assert.ok((await server.call("main", { role: "generator" })).outcome.ok);
    // It was served, so the pause is over for everybody.
    assert.deepEqual(upstreams(server), []);
    assert.ok((await server.call("main", { role: "checker" })).outcome.ok);
  });
});

describe("MODEL-05 cancelled while it waits", () => {
  const waits: [string, Answer[], number][] = [["the pause of the provider", [throttled("30")], 1], ["the next attempt", [failing(500)], 1]];
  for (const [name, answers, sent] of waits) {
    test(`MODEL-05 no further request after an abort during ${name}`, calm, async () => {
      const provider = await vendor(...answers, good);
      const server = await startModels({ configs: { main: anthropic.config(provider.url) } });
      const controller = new AbortController();
      let heard: Waiting | null = null;
      const call = server.call("main", { signal: controller.signal, waiting: (on) => { heard = on; } });
      await until("the wait", () => heard !== null && server.recorded("model.responded").length === sent);
      controller.abort();
      const { outcome } = await call;
      assert.deepEqual([failure(outcome).kind, outcome.ok || outcome.attempt], ["aborted", sent]);
      for (let passed = 0; passed < 120; passed += 1) { server.seams.clock.advance(1_000); await breathe(1); }
      assert.deepEqual([provider.seen.length, server.recorded("model.requested").length, server.recorded("model.responded").length], [sent, sent, sent]);
      assert.equal(heard, null);
    });
  }

  test("MODEL-05 no request at all after an abort while waiting for a turn, before the request is recorded, or before the call", calm, async () => {
    const provider = desk();
    const server = await startModels({ configs: { main: anthropic.config((await vendor(provider.take)).url) } });
    const cancelled = async (abort: (controller: AbortController) => Promise<void> | void) => {
      const controller = new AbortController();
      const before = server.recorded("model.requested").length;
      if (abort.length === 0) controller.abort();
      const call = server.call("main", { signal: controller.signal });
      await abort(controller);
      const { outcome } = await call;
      assert.deepEqual([failure(outcome).kind, outcome.ok || outcome.attempt], ["aborted", 0]);
      assert.equal(server.recorded("model.requested").length, before);
    };
    await cancelled(() => {});
    const hold = server.seams.steps.hold("request.append");
    await cancelled(async (controller) => { await hold.reached; controller.abort(); hold.release(); });

    const busy = Array.from({ length: 4 }, () => server.call("main"));
    await until("four requests", () => provider.open.length === 4);
    await cancelled(async (controller) => { await breathe(20); controller.abort(); });
    // Its place in the row is gone with it.
    while (provider.open.length > 0) { provider.open[0]!.end(good); await breathe(1); }
    assert.ok((await Promise.all(busy)).every(({ outcome }) => outcome.ok));
    assert.equal(server.recorded("model.requested").length, 4);
  });
});

test("MODEL-05 a pause that no calendar has stops a session like any other that is too long", calm, async () => {
  const run = await scene({ script: [...READY, { steps: [{ fail: "rate_limited", status: 429, retryAfterMs: Number.MAX_SAFE_INTEGER }] }, text("Done.")] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.rests(session, "paused", "provider_error");
  const { data } = run.of("model.responded").at(-1)!;
  assert.equal(data.outcome === "error" && data.error, "rate_limited");
  assert.deepEqual(run.seams.log.entries.filter(({ level }) => level === "error"), []);
  await ended(run);
});

/** The longest time that anybody has asked the clock for. */
function watchTimers(server: ModelServer): () => number {
  const { clock } = server.seams;
  const after = clock.after.bind(clock);
  let longest = 0;
  clock.after = (ms, task) => { longest = Math.max(longest, ms); return after(ms, task); };
  return () => longest;
}
