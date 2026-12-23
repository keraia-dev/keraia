// SPDX-License-Identifier: AGPL-3.0-only

// What became of a command: the table of docs/api/README.md 4.2, seen from the client. The server is a scripted one whose
// ledger of keys is this file.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { APPROVALS, type Outcome } from "../../src/client/sending.ts";
import type { CommandOperation } from "../../src/contract/index.ts";
import { type Answer, type Asked, type ScriptedServer, example, refusal, scripted } from "./scripted.ts";
import { type Followed, follow, meanwhile } from "./support.ts";

const [GLOSSARY, DECISIONS] = ["/v1/glossary", "/v1/human/decisions"];

/** Records each key once, like a ledger. `loses` answers never arrive, although the command is carried out. */
async function open(loses = 0): Promise<{ server: ScriptedServer; seen: Followed; recorded: Map<string, string>; commit: (asked: Asked) => Answer; asks(): number; posts(path?: string): Asked[] }> {
  const server = await scripted();
  const recorded = new Map<string, string>();
  const closed = new Set<string>();
  const commit = ({ headers, path }: Asked): Answer => {
    const key = String(headers["idempotency-key"]);
    if (closed.has(key)) return refusal("idempotency_key_reused", 422, { applied: "not_by_this_attempt" });
    const replayed = recorded.has(key);
    if (!replayed) recorded.set(key, server.record("glossary.updated", { glossary: "g" }));
    const more = path === DECISIONS ? { results: [] } : { glossary: ["GPT-4"], affected: { claims: [], more: false } };
    return { body: { changed: true, cursor: recorded.get(key), ...more }, ...(replayed && { headers: { "Idempotency-Replayed": "true" } }) };
  };
  for (const path of [GLOSSARY, DECISIONS]) server.answers.set(path, (asked) => { const made = commit(asked); return loses-- > 0 ? { lost: true } : made; });
  const seen = follow(server.root);
  await seen.live();
  const ask = (asked: Asked): Answer => {
    const key = asked.path.split("/").at(-1)!;
    if (!recorded.has(key)) closed.add(key);
    return { body: recorded.has(key) ? { state: "recorded", cursor: recorded.get(key), events: 1 } : { state: "not_recorded" } };
  };
  const { answers } = server;
  // The key is known only when it is asked for.
  const get = answers.get.bind(answers);
  answers.get = (path) => get(path) ?? (path.startsWith("/v1/commands/") ? get("/v1/commands") ?? ask : undefined);
  return { server, seen, recorded, commit, asks: () => server.asked.filter(({ path }) => path.startsWith("/v1/commands/")).length, posts: (path = GLOSSARY) => server.asked.filter((asked) => asked.method === "POST" && asked.path === path) };
}
/** The outcome, with the clock going on until it is there. */
async function outcome<Op extends CommandOperation>(seen: Followed, sent: Promise<Outcome<Op>>): Promise<Outcome<Op>> {
  let made: Outcome<Op> | undefined;
  void sent.then((given) => { made = given; });
  await seen.until("the outcome of the command", () => made !== undefined, 20);
  return made!;
}
const state = ({ state: name, ...rest }: Outcome<CommandOperation>) => [name, (rest as { error?: { code: string } }).error?.code];

describe("commands", () => {
  test("the approvals of this library are those that openapi.yaml marks", () => {
    const text = readFileSync(join(import.meta.dirname, "../../../../docs/api/openapi.yaml"), "utf8");
    const marked = text.split(/^ {6}operationId: /m).slice(1).filter((part) => /^ {6}x-keraia-approval: true$/m.test(part)).map((part) => part.split("\n", 1)[0]!);
    assert.ok(marked.length > 0);
    assert.deepEqual([...APPROVALS].toSorted(), marked.toSorted());
  });

  test("a command says which event the client has applied last, and its answer is what counts", async () => {
    const { server, seen, posts } = await open();
    const last = server.record("handle.issued", { handle: "q:00009", kind: "search" });
    await seen.until("the event", () => seen.client.cursor === last);
    const made = await outcome(seen, seen.client.send("changeGlossary", { body: { add: ["GPT-4"] } }));
    assert.ok(made.state === "done" && !made.replayed && made.changed);
    const [sent] = posts();
    assert.equal(sent!.headers["x-keraia-seen"], last);
    assert.equal(sent!.headers["x-keraia-client"], "keraia-test/0");
    assert.deepEqual(sent!.body, { add: ["GPT-4"] });
    assert.equal(seen.client.commands.size, 0);
  });

  test("a lost answer: the same request goes out again with the same key, and the command is done once", async () => {
    const { seen, recorded, posts, asks } = await open(2);
    const sent = seen.client.send("changeGlossary", { body: { add: ["GPT-4"] } });
    await seen.until("a doubt", () => [...seen.client.commands.values()].some(({ isUnclear }) => isUnclear));
    const made = await outcome(seen, sent);
    assert.ok(made.state === "done" && made.replayed && made.answer);
    assert.deepEqual([recorded.size, posts().length, new Set(posts().map(({ headers }) => headers["idempotency-key"])).size, asks()], [1, 3, 1, 0]);
  });

  for (const [what, isCarriedOut] of [["carried out", true], ["lost on its way", false]] as const) {
    test(`an approval that was ${what} without an answer is asked for, and never sent again`, async () => {
      const { server, seen, recorded, commit, posts, asks } = await open();
      server.answers.set(DECISIONS, (asked) => { if (isCarriedOut) commit(asked); return { lost: true }; });
      const made = await outcome(seen, seen.client.send("recordDecisions", { body: { decisions: [] } }));
      assert.deepEqual(state(made), isCarriedOut ? ["done", undefined] : ["not_recorded", undefined]);
      assert.deepEqual([posts(DECISIONS).length, asks(), recorded.size], [1, 1, isCarriedOut ? 1 : 0]);
    });
  }

  test("overloaded: five attempts, each after the time that was asked for, and then it is certain that nothing was recorded", async () => {
    const { server, seen, posts, asks } = await open();
    const at: number[] = [];
    server.answers.set(GLOSSARY, () => { at.push(seen.clock.monotonic()); return refusal("overloaded", 503, { applied: "not_by_this_attempt", retryAfterMs: 1_000 }); });
    assert.deepEqual(state(await outcome(seen, seen.client.send("changeGlossary"))), ["not_recorded", "overloaded"]);
    assert.deepEqual([posts().length, asks()], [5, 0]);
    for (const [index, time] of at.slice(1).entries()) assert.ok(time - at[index]! >= 1_000, `attempt ${index + 2} came after ${time - at[index]!} ms`);

    server.answers.set(DECISIONS, () => refusal("overloaded", 503, { applied: "not_by_this_attempt", retryAfterMs: 1_000 }));
    assert.deepEqual(state(await outcome(seen, seen.client.send("recordDecisions"))), ["not_recorded", "overloaded"]);
    assert.equal(posts(DECISIONS).length, 1, "an approval waits for a key press");
  });

  test("a refusal after a lost answer settles nothing: the server is asked", async () => {
    const { server, seen, commit, posts, asks } = await open();
    let count = 0;
    server.answers.set(GLOSSARY, (asked) => {
      if (count++ > 0) return refusal("read_only", 503, { applied: "not_by_this_attempt" });
      commit(asked);
      return { lost: true };
    });
    const made = await outcome(seen, seen.client.send("changeGlossary"));
    assert.deepEqual(state(made), ["done", undefined]);
    assert.ok(posts().length >= 2 && asks() === 1);
  });

  test("a refusal that says `no` is certain, also after a lost answer, and is not repeated", async () => {
    const { server, seen, posts, asks } = await open();
    const answers: Answer[] = [{ lost: true }, refusal("invalid_request", 422)];
    server.answers.set(GLOSSARY, () => answers.shift()!);
    assert.deepEqual(state(await outcome(seen, seen.client.send("changeGlossary"))), ["not_recorded", "invalid_request"]);
    assert.deepEqual([posts().length, asks()], [2, 0]);
  });

  test("an answer nobody can read, and a code nobody knows, are no answer; a 413 without a body is one", async () => {
    const { server, seen, commit, posts } = await open();
    const answers: Answer[] = [{ status: 502, body: "<html>" }, { status: 500, body: { error: { code: "of_a_later_version", message: "?" } } }];
    server.answers.set(GLOSSARY, (asked) => answers.shift() ?? commit(asked));
    assert.deepEqual(state(await outcome(seen, seen.client.send("changeGlossary"))), ["done", undefined]);
    assert.equal(posts().length, 3);
    server.answers.set(GLOSSARY, () => ({ status: 413, body: "" }));
    assert.deepEqual(state(await outcome(seen, seen.client.send("changeGlossary"))), ["not_recorded", "payload_too_large"]);
  });

  test("outcome_unknown on a server that writes no more: only its successor is asked again", async () => {
    const { server, seen, recorded, asks } = await open();
    server.answers.set("/v1/commands", () => ({ body: { state: "unknown" } }));
    server.answers.set(GLOSSARY, ({ headers }) => {
      recorded.set(String(headers["idempotency-key"]), server.head);
      server.status = { ...server.status, state: "read_only", reason: "write_failed" };
      for (const stream of server.streams) stream.send("status", server.status);
      return refusal("outcome_unknown", 503, { applied: "unknown" });
    });
    const sent = seen.client.send("changeGlossary");
    await seen.until("the question", () => asks() === 1);
    await meanwhile(seen.clock, 100, 100);
    assert.equal(asks(), 1, "this server cannot find out");
    assert.ok([...seen.client.commands.values()][0]!.isUnclear);

    server.answers.delete("/v1/commands");
    server.answers.delete(GLOSSARY);
    server.status = { ...server.status, state: "ready" };
    await server.restart();
    assert.deepEqual(state(await outcome(seen, sent)), ["done", undefined]);
  });

  test("while nobody can record anything, or what is shown may be out of date, nothing is sent and nothing is kept for later", async () => {
    const { server, seen, posts } = await open();
    const { client } = seen;
    server.behind(server.streams[0]!);
    await seen.until("behind", () => client.phase === "behind");
    for (const approval of APPROVALS) assert.deepEqual(state(await client.send(approval)), ["not_recorded", "catching_up"]);
    assert.equal(client.blocks("sendInput"), undefined);
    server.caughtUp(server.streams[0]!);
    await seen.live();
    server.streams[0]!.send("status", { ...server.status, state: "read_only", reason: "disk_full" });
    await seen.until("read only", () => client.status!.state === "read_only");
    assert.deepEqual(state(await client.send("changeGlossary")), ["not_recorded", "read_only"]);
    assert.equal(client.blocks("abortTurn"), undefined, "a person can always stop");
    await server.close();
    await seen.until("the end of the connection", () => client.phase === "offline");
    assert.deepEqual(state(await client.send("abortTurn", { params: { session: server.project } })), ["not_recorded", "not_connected"]);
    assert.equal(server.asked.filter(({ method }) => method === "POST").length, 0);
    assert.equal(posts().length, 0);
  });

  test("a client that is closed while a command is unclear says so", async () => {
    const { server, seen } = await open();
    server.answers.set(GLOSSARY, () => ({ lost: true }));
    const sent = seen.client.send("changeGlossary");
    await seen.until("a doubt", () => [...seen.client.commands.values()].some(({ isUnclear }) => isUnclear));
    seen.client.close();
    assert.deepEqual(state(await sent), ["unclear", undefined]);
  });

  test("a lost command that the next server does not know any more is asked for, and does not wait for ever", async () => {
    const { server, seen, commit } = await open();
    server.answers.set(GLOSSARY, (asked) => { commit(asked); return { lost: true }; });
    const sent = seen.client.send("changeGlossary");
    await seen.until("a doubt", () => [...seen.client.commands.values()].some(({ isUnclear }) => isUnclear));
    const { operations, ...capabilities } = example("getCapabilities", "capabilities");
    server.answers.set("/v1/capabilities", () => ({ body: { ...capabilities, operations: operations.filter((id: string) => id !== "changeGlossary") } }));
    await server.restart();
    const made = await outcome(seen, sent);
    assert.ok(made.state === "done");
    assert.deepEqual(state(await seen.client.send("changeGlossary")), ["not_recorded", "not_implemented"]);
  });

  test("history_diverged: nothing was recorded, and the client begins with the other ledger", async () => {
    const { server, seen } = await open();
    server.answers.set(GLOSSARY, () => refusal("history_diverged", 409));
    assert.deepEqual(state(await outcome(seen, seen.client.send("changeGlossary"))), ["not_recorded", "history_diverged"]);
    await seen.until("another beginning", () => seen.replaced === 1 && seen.client.phase === "live");
  });
});
