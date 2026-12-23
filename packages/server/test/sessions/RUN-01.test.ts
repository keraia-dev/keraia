// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createProvider } from "@keraia/providers";
import { type Answer, json, serve, sse } from "../../../providers/test/support/server.ts";
import { type Said, anthropic } from "../model/wire.ts";
import { PLAN, READY, calls, ended, said, scene, text, test } from "./support.ts";

const five = calls(["find", { query: "1" }], ["search", { query: "2" }], ["find", { query: "3" }], ["find", { query: "4" }], ["find", { query: "5" }]);

test("RUN-01 a steer comes after all results of the batch, and queued messages each get a turn of their own", async () => {
  const run = await scene({ script: [...READY, five, text("A"), text("B"), text("C")] });
  const session = await run.planned();
  const second = run.tools.hold("search");
  await run.say(session, "Go.");
  await second.reached;
  for (const [words, mode] of [["Q1", "queue"], ["Q2", "queue"], ["S1", "steer"], ["S2", "steer"]] as const) {
    const { input } = await run.say(session, words, mode);
    assert.ok(run.events().some(({ id }) => id === input), `${words} is recorded before the answer`);
  }
  second.release();
  await run.rests(session, "idle");

  assert.deepEqual(run.tools.ran.map(({ arguments: given }) => given["query"]), ["1", "2", "3", "4", "5"], "a steer cancels nothing");
  const [, , , steered, first, last] = run.requests();
  const { messages } = steered!;
  const batch = messages.at(-3)!;
  assert.equal(batch.role === "tool" && batch.results.length, 5);
  assert.deepEqual(said(steered!).slice(-2), ["S1", "S2"]);
  assert.deepEqual([said(first!).at(-1), said(last!).at(-1)], ["Q1", "Q2"]);
  assert.ok(!said(steered!).includes("Q1") && !said(first!).includes("Q2"));
  assert.equal(run.requests().length, 6);
  await ended(run);
});

test("RUN-01 after a crash behind the batch the same request is made", async () => {
  const script = [...READY, five, text("A")];
  const run = await scene({ script });
  const session = await run.planned();
  const second = run.tools.hold("search");
  await run.say(session, "Go.");
  await second.reached;
  await run.say(session, "S1", "steer");
  const next = run.seams.steps.hold("history.read");
  second.release();
  await next.reached;
  const root = run.crash();
  next.release();
  await run.rests(session, "idle");

  const again = await scene({ root, script: [text("A")] });
  await again.rests(session, "paused", "restart");
  assert.equal(again.requests().length, 0);
  (await again.client.call("resumeSession", { params: { session } })).ok();
  await again.rests(session, "idle");
  assert.deepEqual(again.requests()[0], run.requests()[3]);
  await ended(again);
  await ended(run);
});

test("RUN-01 in an idle session both modes start a turn", async () => {
  const run = await scene({ script: [...READY, text("A"), text("B")] });
  const session = await run.planned();
  await run.say(session, "one", "steer");
  await run.rests(session, "idle");
  await run.say(session, "two", "queue");
  await run.rests(session, "idle");
  assert.deepEqual(run.requests().slice(2).map((request) => said(request).at(-1)), ["one", "two"]);
  await ended(run);
});

/** A vendor that refuses a history in which the results do not stand first and complete behind their calls. */
const strict = (said: Said): Answer => (response, seen) => {
  const { messages } = seen.body as { messages: { role: string; content: string | { type: string; id?: string; tool_use_id?: string }[] }[] };
  const blocks = messages.map(({ content }) => (typeof content === "string" ? [{ type: "text" }] : content));
  const isGood = messages.every(({ role }, at) => {
    const asked = blocks[at]!.filter(({ type }) => type === "tool_use").map(({ id }) => id);
    const next = (blocks[at + 1] ?? []).slice(0, asked.length).map(({ type, tool_use_id: id }) => (type === "tool_result" ? id : type));
    return role !== "assistant" || JSON.stringify(asked) === JSON.stringify(next);
  });
  if (!isGood) return json(400, { type: "error", error: { type: "invalid_request_error", message: "tool_use ids were found without tool_result blocks immediately after" } })(response, seen);
  const events = anthropic.events(said).map((event) => (typeof event === "object" && event["type"] === "message_start" ? JSON.parse(JSON.stringify(event).replace('"input_tokens":400', '"input_tokens":50000')) as typeof event : event));
  return sse(events)(response, seen);
};

test("RUN-01 a vendor that wants every result before any text accepts what is sent", async () => {
  const call = (name: string, given: object, id: string) => ({ id, name, json: JSON.stringify(given) });
  const vendor = await serve(
    strict({ calls: [call("propose_plan", PLAN, "t0")], stop: "tool_use" }), strict({ text: "Ready.", stop: "end_turn" }),
    strict({ text: "I look.", calls: ["1", "2", "3"].map((query) => call("search", { query }, `t${query}`)), stop: "tool_use" }), strict({ text: "A", stop: "end_turn" }), strict({ text: "B", stop: "end_turn" }),
  );
  const provider = createProvider(anthropic.config(vendor.url), { env: { ANTHROPIC_API_KEY: "sk-ant-INVENTED" } });
  const run = await scene({ wrap: (models) => ({ ...models, open: () => provider }) });
  try {
    const session = await run.planned();
    const first = run.tools.hold("search");
    await run.say(session, "Go.");
    await first.reached;
    await run.say(session, "Q1");
    await run.say(session, "S1", "steer");
    first.release();
    await run.rests(session, "idle");
    assert.deepEqual(run.of("model.responded").map(({ data }) => data.outcome), Array(5).fill("ok"));
    const { messages } = vendor.seen[3]!.body as { messages: { role: string; content: { type: string; text?: string }[] }[] };
    assert.deepEqual(messages.slice(messages.findLastIndex(({ role }) => role === "assistant") + 1).flatMap(({ content }) => content).map(({ type, text: words }) => words ?? type), ["tool_result", "tool_result", "tool_result", "S1"]);
    await ended(run);
  } finally {
    await vendor[Symbol.asyncDispose]();
  }
});
