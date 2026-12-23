// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import { createLife } from "../../src/life/index.ts";
import { LIMITS } from "../../src/limits.ts";
import type { Core, Life } from "../../src/ports/index.ts";
import { systemSeams } from "../../src/seams.ts";
import { TestClient } from "../support/client.ts";
import { newProject } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";
import { modules } from "./modules.ts";

/** Measures slices in events instead of milliseconds: this machine may be busy with something else. */
async function largeProject(events: number): Promise<string> {
  const root = newProject();
  let core: Core | undefined;
  const { stop } = await startTestServer({ root, parts: { modules: { ...modules, sessions: (given) => { core = given; return {}; } } } });
  for (let done = 0; done < events; done += 1_000) {
    await core!.journal.record((tx) => tx.append(...Array.from({ length: 1_000 }, (_, index) => ({ type: "glossary.updated" as const, actor: KERNEL_ACTOR, data: { added: [`T${done + index}`], removed: [] } }))));
  }
  await stop();
  return root;
}

describe("LIFE-12 CPU-bound work blocks every client", () => {
  test("LIFE-12 an `await` lets no timer run, a turn of the clock does", async () => {
    const { clock } = systemSeams();
    let fired = false;
    clock.after(0, () => { fired = true; });
    const end = clock.monotonic() + 30;
    while (clock.monotonic() < end) await Promise.resolve();
    assert.equal(fired, false);
    await clock.turn();
    assert.equal(fired, true);
  });

  test("LIFE-12 the check of a large ledger is cut into slices, and requests are answered between them", async () => {
    const root = await largeProject(10_000);
    const seams = testSeams("large");
    let life: Life | undefined;
    const slices: number[] = [];
    let checked = 0;
    const turn = seams.clock.turn.bind(seams.clock);
    seams.clock.turn = () => {
      const done = life?.status.progress?.done ?? checked;
      slices.push(done - checked);
      checked = done;
      return turn();
    };
    let answeredAfter: number | undefined;
    seams.steps.at("start.load", () => {
      const client = new TestClient(`${root}/.keraia/run/server.sock`, "start");
      void client.call("getHealth").then(() => { answeredAfter = slices.length; });
    });
    const { client } = await startTestServer({ root, seams, parts: { createLife: (deps) => life = createLife(deps) } });
    assert.ok(checked >= 10_000);
    assert.ok(Math.max(...slices) <= LIMITS.sliceEvents, `a slice of ${Math.max(...slices)} events`);
    assert.ok(answeredAfter !== undefined && answeredAfter < slices.length, `answered after ${answeredAfter} of ${slices.length} slices`);
    (await client.call("getHealth")).ok();
  });

  test("LIFE-12 a client that reads a long history gets it in pieces, and a command goes in between", async () => {
    const { client, seams: { steps }, records: { history } } = await startTestServer({ root: await largeProject(5_000) });
    const first = steps.hold("stream.replay");
    const stream = await client.stream();
    await first.reached;
    const second = steps.hold("stream.replay");
    first.release();
    await second.reached;
    (await client.call("changeGlossary", { body: { add: ["GPT-4"] } })).ok();
    second.release();
    await stream.until("caught_up");
    assert.equal(stream.ledger.at(-1)!.data.seq, history.head.seq);
    const pieces = steps.passed.filter((step) => step === "stream.replay").length;
    assert.ok(pieces > 10, `${pieces} pieces`);
    stream.close();
  });
});
