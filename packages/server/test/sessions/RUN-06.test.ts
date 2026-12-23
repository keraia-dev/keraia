// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { type Scene, READY, calls, ended, said, scene, text, test } from "./support.ts";

const settings = (config: Scene["core"]["site"]["config"]): Scene["core"]["site"]["config"] => ({ ...config, web: { ...config.web, search: "brave", confirm_queries: true } });
const search = calls(["web_search", { query: "secret" }], ["find", { query: "x" }]);

async function asking(more = [text("Well.")]): Promise<{ run: Scene; session: string; invocation: string }> {
  const run = await scene({ settings, script: [...READY, search, ...more] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.rests(session, "paused", "query_confirmation");
  assert.equal(run.tools.ran.length, 0);
  return { run, session, invocation: run.of("tool.called").at(-2)!.data.invocation };
}
const decide = (run: Scene, session: string, invocation: string, send: boolean) => run.client.call("decideQuery", { params: { session, invocation }, body: { send } });
const sent = (run: Scene): number => run.tools.ran.filter(({ tool }) => tool === "web_search").length;
const endings = (run: Scene): unknown[] => run.events().filter(({ type }) => /^tool\.(completed|failed|denied)$/.test(type)).slice(-2).map(({ type, data }) => [type, (data as { reason?: string }).reason]);

test("RUN-06 a confirmed query is sent once, and an equal one asks again", async () => {
  const { run, session, invocation } = await asking([calls(["web_search", { query: "secret" }]), text("Well.")]);
  (await decide(run, session, invocation, true)).ok();
  await run.until(() => run.record(session).steps.length === 4);
  await run.rests(session, "paused", "query_confirmation");
  assert.equal(sent(run), 1);
  assert.deepEqual(run.tools.ran.map(({ tool }) => tool), ["web_search", "find"], "the rest of the batch goes on");
  (await decide(run, session, invocation, true)).refused("already_answered");
  await run.quiet();
  assert.equal(sent(run), 1);
  (await decide(run, session, run.of("tool.called").at(-1)!.data.invocation, false)).ok();
  await run.rests(session, "idle");
  await ended(run);
});

test("RUN-06 a refused query is not sent, and the model learns why", async () => {
  const { run, session, invocation } = await asking();
  (await decide(run, session, invocation, false)).ok();
  await run.rests(session, "idle");
  assert.equal(sent(run), 0);
  assert.deepEqual(endings(run), [["tool.denied", "query_rejected"], ["tool.completed", undefined]]);
  assert.match(said(run.requests().at(-1)!).at(-1)!, /The person does not want this query to be sent/);
  await ended(run);
});

test("RUN-06 after a stop nobody can let the query go", async () => {
  const { run, session, invocation } = await asking();
  const { turn } = run.record(session);
  assert.equal((await run.abort(session, turn!.id)).changed, true);
  await run.rests(session, "paused", "user");
  assert.deepEqual(endings(run), [["tool.failed", "aborted"], ["tool.denied", "interrupted"]]);
  (await decide(run, session, invocation, true)).refused("already_answered");
  await run.quiet();
  assert.equal(sent(run), 0);
  await ended(run);
});

test("RUN-06 after a restart nobody can let the query go", async () => {
  const { run: before, session, invocation } = await asking();
  const root = before.crash();
  await before.stop();
  const run = await scene({ root, settings, script: [text("Well.")] });
  await run.rests(session, "paused", "restart");
  assert.deepEqual(endings(run), [["tool.failed", "interrupted"], ["tool.denied", "interrupted"]]);
  (await decide(run, session, invocation, true)).refused("already_answered");
  await run.quiet();
  assert.equal(sent(run), 0);
  await ended(run);
});

test("RUN-06 without the setting nobody is asked", async () => {
  const run = await scene({ settings: (config) => ({ ...config, web: { ...config.web, search: "brave" } }), script: [...READY, search, text("Well.")] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.rests(session, "idle");
  assert.equal(sent(run), 1);
  await ended(run);
});
