// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { DocumentView, documentState, readFrom } from "@keraia/kernel/document";
import { BlobStore, Ledger, LedgerError, systemRuntime } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import type { LedgerEvent } from "@keraia/schema";
import type { CreateModule } from "../../src/ports/index.ts";
import { hostOf } from "../../src/start/host.ts";
import { knowLedger, ledgerOf, newProject } from "../support/project.ts";
import { copyOf } from "./copies.ts";
import { WORDS, actAsPerson } from "./person.ts";
import { testSeams } from "../support/seams.ts";
import { type Scene, READY, calls, ended, planned, scene, standing, test, text } from "./support.ts";

/** Runs the scenario in a process of its own, which kills itself when the step is passed for the time after `count`. */
async function killed(root: string, step: string, count: number, from = "start.ready"): Promise<boolean> {
  knowLedger(root);
  const child = spawn(process.execPath, [join(import.meta.dirname, "child.ts"), root, step, String(count), from], { stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => { log += text; });
  const { code, signal } = await new Promise<{ code: number | null; signal: string | null }>((resolve) => { child.once("close", (code, signal) => resolve({ code, signal })); });
  if (signal === "SIGKILL") return true;
  assert.equal(code, 0, log);
  return false;
}

/** The text of the document without the names that every run makes anew. */
const textOf = (run: Scene): string[] => run.read((state) => {
  const session = run.of("document.submitted").at(-1)!.session!;
  const view = new DocumentView(state.of(documentState), session, readFrom(new BlobStore(projectPaths(run.root).blobs)));
  return [...view.claims.values()].filter((claim) => claim.state === "active").map(({ section, slot, current }) => `${section}/${slot}: ${current.content.cm.replace(/e:[0-9a-z]{5}/g, "e:?")}`);
});
const openOf = (events: readonly LedgerEvent[]) => {
  const open = new Set<string>();
  for (const { type, data } of events) {
    if (type === "model.requested") open.add(`${data.call}/${data.attempt}`);
    else if (type === "model.responded") open.delete(`${data.call}/${data.attempt}`);
    else if (type === "tool.called") open.add(data.invocation);
    else if (type === "tool.completed" || type === "tool.failed" || type === "tool.denied") open.delete(data.invocation);
  }
  return open;
};

/** Half a command is not for the server to remove (START-07): a person does it with one command, and here the test. */
function repair(root: string): void {
  try {
    Ledger.recover(projectPaths(root).ledger, { runtime: { ...systemRuntime, host: hostOf("keraia-kernel") } }).close();
  } catch (error) {
    if (!(error instanceof LedgerError && error.code === "nothing_to_recover")) throw error;
  }
}

/** Starts on what the crash has left, looks at it, and brings the work to its end. */
async function goOn(root: string, wanted: readonly string[] | undefined, what: string): Promise<{ text: string[]; commits: number }> {
  repair(root);
  const before = ledgerOf(root);
  const run = await scene({ root });
  await run.quiet();
  // Nothing that costs money, and nothing open.
  assert.equal(run.requests().length, 0, what);
  assert.equal(openOf(run.events()).size, 0, what);
  const session = run.of("session.started")[0]?.session;
  const isOpen = openOf(before).size > 0;
  if (session !== undefined) {
    const now = standing(run, session);
    if (isOpen) assert.deepEqual(now, { state: "paused", reason: "restart" }, what);
    else assert.notEqual(now.state, "running", what);
    const interrupted = run.events().slice(before.length).filter(({ type }) => /^(model\.responded|tool\.)/.test(type)).map(({ data }) => (data as { error?: string; reason?: string; usage?: unknown }));
    for (const { error, reason, usage } of interrupted) assert.deepEqual([error ?? reason, usage], [error === undefined ? "interrupted" : "aborted", undefined], what);
  }
  const waiting = session === undefined ? [] : run.record(session).waiting.map(({ hash }) => hash);
  await actAsPerson({ client: run.client, history: run.records.history });
  await run.quiet();
  const text = textOf(run);
  if (wanted) assert.deepEqual(text, wanted, what);
  // What waited came along with the first request that anybody heard, a steer in any case.
  const answered = new Set(run.of("model.responded").filter(({ data }) => data.outcome === "ok").map(({ data }) => data.call));
  const listed = run.of("model.requested").filter(({ data }) => answered.has(data.call)).flatMap(({ data }) => data.inputs ?? []);
  for (const input of waiting) assert.equal(listed.filter((hash) => hash === input).length, 1, what);
  assert.deepEqual(await Promise.all(run.of("input.received").filter(({ data }) => data.origin === "user").map(({ data }) => run.text(data.text))), [...WORDS], what);
  // Every tool took effect once: a plan, a source, a section, a submission.
  assert.deepEqual([run.of("plan.confirmed").length, run.of("document.created").length, run.of("document.submitted").length, run.of("claim.asserted").length], [1, 1, 1, 3], what);
  const events = await ended(run);
  return { text, commits: new Set(events.map(({ command, seq }) => command?.key ?? seq)).size };
}

test("RUN-27 killed at any commit of a session, the next server closes what is open, waits for a person and ends with the same document", async () => {
  const { text: wanted } = await goOn(newProject(), undefined, "undisturbed");
  assert.equal(wanted.length, 3);
  let count = 0;
  // Behind the write and before anybody knows of it, one commit after the other, until the work is done.
  for (; ; count += 1) {
    const root = newProject();
    if (!await killed(root, "publish.before", count)) break;
    await goOn(root, wanted, `killed behind commit ${count}`);
  }
  assert.ok(count > 18, `${count} commits`);
  // And in the middle of a write.
  for (let half = 1; half < count; half += 4) {
    const root = newProject();
    assert.ok(await killed(root, "append.partial", half));
    await goOn(root, wanted, `killed inside commit ${half}`);
  }
});

test("RUN-27 killed again while it closes what is open, the next server closes the rest and nothing twice", async () => {
  const { text: wanted } = await goOn(newProject(), undefined, "undisturbed");
  for (const [step, count] of [["request.sent", 2], ["tool.start", 2], ["tool.end", 3]] as const) {
    const crashed = newProject();
    assert.ok(await killed(crashed, step, count));
    for (const [again, commits] of [["append.partial", 0], ["publish.before", 0], ["append.partial", 1], ["publish.before", 1]] as const) {
      const root = copyOf(crashed);
      const isKilled = await killed(root, again, commits, "start.recover");
      await goOn(root, isKilled ? wanted : undefined, `${step}, then ${again} ${commits}`);
    }
  }
});

test("RUN-27 a question of another session stays open over the crash", async () => {
  const before = await scene({ script: [calls(["escalate", { kind: "question", message: "Which?" }]), calls(planned()), { steps: ["hang"] }] });
  const asking = await before.create({ document: "other" });
  await before.say(asking, "Ask me.");
  await before.rests(asking, "paused", "escalation");
  const session = await before.create();
  await before.say(session, "Write.");
  await before.rests(session, "paused", "plan_confirmation");
  await before.confirm();
  await before.until(() => before.requests().length === 3);
  const root = before.crash();
  await before.abort(session);
  await before.rests(session, "paused", "user");
  await ended(before);

  const run = await scene({ root });
  await run.rests(session, "paused", "restart");
  await run.rests(asking, "paused", "escalation");
  assert.equal(run.requests().length, 0);
  await ended(run);
});

test("RUN-27 nothing is asked while the server still closes what was open, however long that takes", async () => {
  const before = await scene({ script: [...READY, { steps: ["hang"] }] });
  const session = await before.planned();
  await before.say(session, "Go.");
  await before.until(() => before.requests().length === 3);
  const root = before.crash();
  await before.abort(session);
  await before.rests(session, "paused", "user");
  await ended(before);

  // MODEL has closed the request, and the session is not paused yet.
  const seams = testSeams("a slow start");
  const closing = seams.steps.hold("recovery.sessions");
  // A warning changes the status, and is no reason to begin.
  const audit: CreateModule = ({ life }) => ({ prompts: { checker: "Judge." }, recovery: [{ name: "disk", order: 1, closing: () => life.warn("disk_low", true) }] });
  const starting = scene({ root, seams, audit, script: [text("ok")] });
  await closing.reached;
  for (let turns = 0; turns < 50; turns += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([ledgerOf(root).at(-1)!.type, seams.steps.passed.includes("history.read")], ["model.responded", false]);
  closing.release();
  const run = await starting;
  await run.rests(session, "paused", "restart");
  assert.equal(run.requests().length, 0);
  await ended(run);
});
