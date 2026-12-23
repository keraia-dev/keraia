// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import type { FauxTurn } from "@keraia/providers";
import { LIMITS } from "../../src/limits.ts";
import { type Request, type Scene, agent, calls, ended, said, scene, test, text } from "./support.ts";

const [SESSIONS, SLOTS, STEPS] = [10, 4, 5];

/** A session makes five steps, whichever it is: how many it has made stands in its history. */
const worker = (request: Request): FauxTurn => {
  const made = request.messages.filter(({ role }) => role === "assistant").length;
  if (said(request).some((words) => words.startsWith("Fail")) && made === 2) return { steps: [{ fail: "auth" }] };
  return made < STEPS - 1 ? calls(["find", { query: `${made}` }]) : text("Done.");
};

interface Traffic { most: number; now: number; open(): void; close(): void }
/** Counts the calls that run at the same time. None gets an answer before `open`, and after `close`. */
function counted(): { traffic: Traffic; wrap: NonNullable<NonNullable<Parameters<typeof scene>[0]>["wrap"]> } {
  let gate = Promise.withResolvers<void>();
  const traffic: Traffic = { most: 0, now: 0, open: () => gate.resolve(), close: () => { gate = Promise.withResolvers<void>(); } };
  return { traffic, wrap: (models) => ({ ...models, open: (name) => {
    const provider = models.open(name);
    return { ...provider, async *stream(request, signal) {
      traffic.most = Math.max(traffic.most, traffic.now += 1);
      try {
        await Promise.race([gate.promise, new Promise<void>((resolve) => { signal?.addEventListener("abort", () => resolve(), { once: true }); })]);
        yield* provider.stream(request, signal);
      } finally {
        traffic.now -= 1;
      }
    } };
  } }) };
}

async function crowd(words = (_: number): string => "Go."): Promise<{ run: Scene; traffic: Traffic; sessions: string[] }> {
  const { traffic, wrap } = counted();
  const run = await scene({ script: worker, wrap });
  const sessions: string[] = [];
  for (let n = 0; n < SESSIONS; n += 1) sessions.push(await run.create({ document: `d${n}` }));
  for (const [n, session] of sessions.entries()) await run.say(session, words(n));
  return { run, traffic, sessions };
}

test("RUN-30 four of ten sessions run, six say that they wait for a place, and the places go round", async () => {
  const { run, traffic, sessions } = await crowd();
  await run.until(() => run.of("model.requested").length === SLOTS);
  await run.quiet();
  assert.equal(run.of("model.requested").length, SLOTS);
  const stream = await run.client.stream(run.records.history.head.seq < 0 ? "start" : undefined);
  await stream.until("caught_up");
  const waiting = new Set<string>();
  while (waiting.size < SESSIONS - SLOTS) waiting.add((await stream.until("session", ({ data }) => data.waiting?.on === "slot")).data.session);
  assert.deepEqual(sessions.filter((session) => waiting.has(session)), sessions.slice(SLOTS));
  stream.close();

  traffic.open();
  for (const session of sessions) await run.rests(session, "idle");
  assert.equal(traffic.most, SLOTS);
  // Nobody begins a step before everybody else has begun the one before it.
  const begun = new Map(sessions.map((session) => [session, 0]));
  for (const { session } of run.of("model.requested")) {
    begun.set(session!, begun.get(session!)! + 1);
    const least = Math.min(...begun.values());
    assert.ok(begun.get(session!)! <= least + 1, [...begun.values()].join(" "));
  }
  assert.deepEqual([...begun.values()], sessions.map(() => STEPS));
  await ended(run);
});

test("RUN-30 a failure and a stop give their places back, also while a session only waits for one", async () => {
  const { run, traffic, sessions } = await crowd((n) => (n % 3 === 0 ? "Fail, please." : "Go."));
  await run.until(() => run.of("model.requested").length === SLOTS);
  await run.quiet();
  // One that has a place, and one that waits.
  for (const stopped of [sessions[1]!, sessions[8]!]) assert.equal((await run.abort(stopped)).changed, true);
  traffic.open();
  for (const [n, session] of sessions.entries()) await (n === 1 || n === 8 ? run.rests(session, "paused", "user") : n % 3 === 0 ? run.rests(session, "paused", "provider_error") : run.rests(session, "idle"));
  assert.ok(traffic.most <= SLOTS);
  assert.equal(traffic.now, 0);
  // All places are there again: four sessions run at once.
  traffic.close();
  for (const session of [1, 8, 0, 3].map((n) => sessions[n]!)) await run.say(session, "Again.");
  await run.until(() => traffic.now === SLOTS, "all places are taken");
  traffic.open();
  for (const n of [1, 8]) await run.rests(sessions[n]!, "idle");
  await ended(run);
});

test("RUN-30 a session that waits for a person holds no place", async () => {
  const run = await scene({ limits: { published: { ...LIMITS.published, sessionsRunning: 1 } }, script: [calls(["escalate", { kind: "question", message: "Which?" }]), text("ok")] });
  const [asking, other] = [await run.create({ document: "d0" }), await run.create({ document: "d1" })];
  await run.say(asking, "Ask.");
  await run.rests(asking, "paused", "escalation");
  await run.say(other, "Go.");
  await run.rests(other, "idle");
  await ended(run);
});

test("RUN-30 a session that waits for checks before it hands over holds no place", async () => {
  const run = await scene({ checker: true, script: agent, limits: { published: { ...LIMITS.published, sessionsRunning: 1 } } });
  const first = await run.create({ autoConfirmPlan: true });
  await run.say(first, "Write.");
  await run.until(() => run.of("tool.called").at(-1)?.data.tool === "submit");
  await run.quiet();
  assert.equal(run.of("document.submitted").length, 0);
  // Nothing of the first one computes, so there is room for another one.
  const second = await run.create({ document: "other" });
  await run.say(second, "Write.");
  await run.rests(second, "paused", "plan_confirmation");
  // The title comes first, then the paraphrase.
  await run.verdict(run.of("handle.issued").filter(({ data }) => data.target.kind === "claim")[1]!.data.handle, "pass");
  await run.rests(first, "idle");
  assert.equal(run.of("document.submitted").length, 1);
  await ended(run);
});
