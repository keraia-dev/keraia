// SPDX-License-Identifier: AGPL-3.0-only

// From the first words of a person to a signed document in a bundle, and both verifiers as a stranger would start them.

import assert from "node:assert/strict";
import { hashJson } from "@keraia/kernel/core";
import type { Job, Ok, Release } from "../../src/contract/index.ts";
import { answerTo } from "../review/support.ts";
import { accepted, pathOf } from "../bundle/support.ts";
import { test } from "../sessions/support.ts";
import { type World, world } from "./world.ts";

async function ended(run: World, { job }: { job: Job }): Promise<Job> {
  for (;;) {
    const now = (await run.client.call("getJob", { params: { job: job.job } })).ok();
    if (now.state !== "queued" && now.state !== "running") return now;
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
}

/** The person does what the obligations ask for, until the gate has none left. */
async function ready(run: World): Promise<Release> {
  const { client } = run;
  for (let round = 0; ; round++) {
    const started = (await client.call("startRelease", { body: { document: "review" } })).ok() as Ok<"startRelease">;
    const { state } = await ended(run, started);
    const shown = (await client.call("getRelease", { params: { release: started.release } })).ok();
    if (shown.state === "ready") return shown;
    const said = JSON.stringify([state, shown.state, shown.obligations, run.seams.log.entries]);
    assert.ok(round < 4, said);
    let decided = 0;
    for (const claim of new Set(shown.obligations.flatMap(({ resolve, claim }) => (resolve === "decide" && claim ? [claim.claim] : [])))) {
      const view = (await client.call("getClaim", { params: { claim } })).ok();
      const decision = view.allowedActions.some(({ decision, against }) => decision === "sign" && against === undefined) ? "sign" : "accept_unverified";
      (await client.call("recordDecisions", { body: { decisions: [answerTo(view, decision, { ...(view.decision && { replaces: view.decision.event }) })] } })).ok();
      decided++;
    }
    for (const { basis } of shown.obligations) if (basis !== undefined) {
      (await client.call("recordDecisions", { body: { decisions: [{ decision: "acknowledge", release: started.release, basis, reason: "I have read all of it." }] } })).ok();
      decided++;
    }
    assert.ok(decided > 0, said);
  }
}

test("BUNDLE-02 a document that was written, checked and signed here ends as a bundle that both verifiers accept", async () => {
  const run = await world();
  await run.finish();
  const { release, documentHash, basis } = await ready(run);
  const signed = (await run.client.call("signRelease", { params: { release }, body: { documentHash: documentHash!, basis: basis ?? hashJson("none was shown") } })).ok() as Ok<"signRelease">;
  const { state, result } = await ended(run, signed);
  assert.equal(state, "succeeded", JSON.stringify(run.seams.log.entries));
  await accepted(pathOf(run, result!.bundle!));
});
