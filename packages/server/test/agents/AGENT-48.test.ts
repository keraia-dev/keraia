// SPDX-License-Identifier: AGPL-3.0-only

// The same from the side of a client: a person sees both sessions, stops them and writes into them through the API.

import assert from "node:assert/strict";
import type { Ulid } from "@keraia/schema";
import { READY, calls, ended, said, standing, test, text } from "../sessions/support.ts";
import { type Duo, type DuoOptions, duo } from "./support.ts";

const QUESTION = calls(["ask_colleague", { purpose: "find", question: "Is there a study of long answers?" }]);
const HANGS = { steps: ["hang" as const] };

/** The writer has asked, and the colleague thinks. */
async function asking(options: DuoOptions): Promise<{ run: Duo; writer: Ulid; talk: Ulid }> {
  const run = await duo({ isWhole: true, ...options });
  const writer = await run.planned();
  await run.say(writer, "Go.");
  await run.until(() => run.asked().length > 0, "the question");
  const called = (await run.client.call("listSessionItems", { params: { session: writer } })).ok().items.find((item) => item.kind === "tool_call" && item.tool === "ask_colleague");
  assert.ok(called?.kind === "tool_call" && called.state === "running" && called.refs.session, "the call leads to the conversation while it runs");
  assert.match(called.summary.text, /^ask a colleague: Is there a study of long answers\?/);
  return { run, writer, talk: called.refs.session };
}

const seen = async (run: Duo, session: Ulid) => (await run.client.call("getSession", { params: { session } })).ok();

test("AGENT-48 a person sees whom the writer waits for, and stops both with the writer", async () => {
  const { run, writer, talk } = await asking({ script: [...READY, QUESTION], colleague: [HANGS] });
  const [first, second] = [await seen(run, writer), await seen(run, talk)];
  assert.deepEqual([first.state, first.waiting?.on, second.state, second.askedBy?.session], ["running", "colleague", "running", writer]);
  assert.equal(second.steps.limit, 20);
  await run.abort(writer, first.turn);
  await run.rests(writer, "paused", "user");
  await run.until(() => standing(run, talk).state !== "running", "the end of the colleague");
  await run.quiet();
  assert.deepEqual([run.asked().length, run.requests().length], [1, 3], "nobody goes on");
  await ended(run);
});

test("AGENT-48 a person stops the colleague: the writer hears who did it, and cannot ask again in this turn", async () => {
  const { run, writer, talk } = await asking({ script: [...READY, QUESTION, QUESTION, text("I go on alone."), QUESTION, text("Done.")], colleague: [HANGS, text("I found nothing.")] });
  await run.abort(talk, (await seen(run, talk)).turn);
  await run.rests(writer, "idle");
  const [, , , told, refused] = run.requests();
  assert.match(said(told!).at(-1)!, /the person stopped it/);
  assert.match(said(refused!).at(-1)!, /The person has stopped the colleague/);
  assert.equal(run.asked().length, 1);
  assert.equal((await seen(run, writer)).state, "idle");

  await run.say(writer, "You may ask again.");
  await run.rests(writer, "idle");
  assert.equal(run.asked().length, 2, "after a word of the person it can");
  await ended(run);
});

test("AGENT-48 a person writes to the colleague: it hears that, and the writer is told that a person took part", async () => {
  const run = await duo({ isWhole: true, script: [...READY, QUESTION, text("Done.")], colleague: [calls(["find", { query: "long answers" }]), text("There is none after 2020.")] });
  await run.say(await run.planned(), "Go.");
  await run.until(() => run.requests().length === 4, "the answer");
  const alone = said(run.requests().at(-1)!).at(-1)!;
  assert.match(alone, /There is none after 2020/);
  assert.doesNotMatch(alone, /person/i);
  await ended(run);

  const other = await duo({ isWhole: true, script: [...READY, QUESTION, text("Done.")], colleague: [calls(["find", { query: "long answers" }]), text("There is none after 2020.")] });
  const held = other.models.hold("other");
  const session = await other.planned();
  await other.say(session, "Go.");
  await held.reached;
  const conversation = other.of("session.branched")[0]!.session!;
  await other.say(conversation, "Look only after 2020.", "steer");
  held.release();
  await other.rests(session, "idle");
  assert.ok(other.asked().some((request) => said(request).join("\n").includes("Look only after 2020.")), "the colleague reads it");
  assert.match(said(other.requests().at(-1)!).at(-1)!, /person/i);
  const { items } = (await other.client.call("listSessionItems", { params: { session: conversation } })).ok();
  assert.ok(items.some((item) => item.kind === "user_message" && item.text === "Look only after 2020."), "and it stands there as words of the person");
  await ended(other);
});
