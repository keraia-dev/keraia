// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { type FauxTurn, type StreamEvent, faux } from "@keraia/providers";
import { READY, ended, scene, standing, text } from "../sessions/support.ts";
import { scriptedModels } from "../support/models.ts";
import { calm, startModels } from "./support.ts";

/** Gateways put their own numbers where the status of HTTP belongs. */
const STATUS = [-1, 429.5, Number.NaN, 1e300];
const failing = (status: number): FauxTurn => ({ steps: [{ fail: "invalid_request", status }] });

test("MODEL-09 a failure whose status is no number of the ledger is recorded without it", calm, async () => {
  const server = await startModels({ models: scriptedModels({ main: STATUS.map(failing) }) });
  for (const _ of STATUS) {
    const { outcome } = await server.call("main");
    assert.ok(!outcome.ok && outcome.error.kind === "invalid_request");
    const { attempt: _attempt, call: _call, ...data } = server.recorded("model.responded").at(-1)!.data;
    assert.deepEqual(data, { outcome: "error", error: "invalid_request" });
  }
  assert.equal(server.recorded("model.requested").length, server.recorded("model.responded").length);
});

test("MODEL-09 an end that the ledger does not take is recorded as broken off, so no call stays open", calm, async () => {
  const provider = faux([]);
  async function* stream(): AsyncGenerator<StreamEvent, void, undefined> {
    yield { type: "response_meta", model: "faux-1", family: "half of a \ud800 character" };
    yield { type: "usage", usage: { input: 3, output: 1, cacheRead: 0, cacheWrite: 0 } };
    yield { type: "stop", reason: "end", raw: "{}" };
  }
  const server = await startModels({ models: { open: () => ({ ...provider, stream }) } });
  await assert.rejects(server.call("main"));
  const { attempt: _attempt, call, ...data } = server.recorded("model.responded").at(-1)!.data;
  assert.equal(call, server.recorded("model.requested").at(-1)!.data.call);
  assert.deepEqual(data, { outcome: "error", error: "aborted", usage: { input: 3, output: 1, cacheRead: 0, cacheWrite: 0 } });
});

test("MODEL-09 a session whose provider fails with a nonsense status pauses, and goes on when a person says so", calm, async () => {
  const run = await scene({ script: [...READY, failing(-1), text("Done.")] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.rests(session, "paused", "provider_error");
  assert.deepEqual(run.seams.log.entries.filter(({ level }) => level === "error"), []);
  (await run.client.call("resumeSession", { params: { session } })).ok();
  await run.until(() => standing(run, session).state !== "running", "the end of the turn");
  assert.deepEqual([standing(run, session).state, run.requests().length], ["idle", 4]);
  await ended(run);
});
