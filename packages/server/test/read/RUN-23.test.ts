// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { NewEvent } from "@keraia/schema";
import { SAMPLES } from "../../../schema/test/samples.ts";
import { Desk, serve } from "./support.ts";

test("RUN-23 what is shown of the steps is what the limit counts: the number of this server, and from the last word of a person on", async () => {
  const desk = new Desk();
  const { client, record } = await serve(desk, { limits: { sessionSteps: 7 } });
  const { session } = desk;
  const steps = async () => (await client.call("getSession", { params: { session } })).ok().steps;
  assert.deepEqual(await steps(), { used: 0, limit: 7 });
  for (const call of ["01M0000000000000000000000A", "01M0000000000000000000000B"]) {
    await record({ type: "model.requested", actor: KERNEL_ACTOR, session, data: { ...SAMPLES["model.requested"][0]!, call } } as NewEvent);
    await record({ type: "model.responded", actor: KERNEL_ACTOR, session, data: { call, attempt: 1, outcome: "error", error: "rate_limited", status: 429 } } as NewEvent);
  }
  assert.deepEqual(await steps(), { used: 2, limit: 7 });
  await record({ type: "session.paused", actor: KERNEL_ACTOR, session, data: { reason: "step_limit" } });
  await record({ type: "session.resumed", actor: KERNEL_ACTOR, session, data: { cause: "user" } });
  assert.deepEqual(await steps(), { used: 0, limit: 7 });
});
