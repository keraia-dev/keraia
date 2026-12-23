// SPDX-License-Identifier: AGPL-3.0-only

// All modules together, and the server dies: the folder is copied at a step, and a new server goes on from the copy. The
// tests of the modules do this with doubles for their neighbours; here are the borders between them.

import assert from "node:assert/strict";
import { Ledger, LedgerError, systemRuntime } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import { hostOf } from "../../src/start/host.ts";
import { copyOf } from "../sessions/copies.ts";
import { ended, test } from "../sessions/support.ts";
import { COPY, type World, documentOf, sourcesOf, workOf, world } from "./world.ts";

/** Every so many times that a step is passed. With `KERAIA_EVERY=1` at each one, about two hundred. */
const EVERY = Number(process.env["KERAIA_EVERY"] ?? 11);
/** Steps at which the folder is as it was at the step before. */
const NOTHING_NEW = /^(command\.|respond\.|load\.|commit\.enter|append\.before|sync\.|publish\.after|start\.|stop\.)/;

/** A line that is half written is cut off by whoever starts the server. */
function repair(root: string): void {
  try {
    Ledger.recover(projectPaths(root).ledger, { runtime: { ...systemRuntime, host: hostOf("keraia-kernel") } }).close();
  } catch (error) {
    if (!(error instanceof LedgerError && error.code === "nothing_to_recover")) throw error;
  }
}
const sum = (asked: Record<string, number>): number => Object.values(asked).reduce((a, b) => a + b);

test("RUN-27 wherever the whole server dies, the next one ends with the same document, the same sources and the same files, and at most one answer is paid for again", async () => {
  const points: { at: string; root: string; asked: Record<string, number>; fetched: number }[] = [];
  let run: World | undefined;
  let isOn = false;
  run = await world({
    watch(step, before) {
      if (step === "start.ready") isOn = true;
      if (isOn && run && !NOTHING_NEW.test(step) && before % EVERY === 0) points.push({ at: `${step} ${before}`, root: copyOf(run.root), asked: run.asked(), fetched: run.net.count(COPY) });
    },
  });
  await run.finish();
  const [document, sources, files, asked] = [documentOf(run), sourcesOf(run.events()), workOf(run.root), run.asked()];
  assert.equal(document.length, 3);
  await ended(run);
  assert.ok(points.length > 20);

  for (const { at, root, asked: before, fetched } of points) {
    repair(root);
    const next = await world({ root });
    await next.quiet();
    assert.equal(sum(next.asked()), 0, `${at}: nothing that costs money runs by itself`);
    await next.finish();
    await next.quiet();
    assert.deepEqual({ document: documentOf(next), sources: sourcesOf(next.events()), files: workOf(root) }, { document, sources, files }, at);
    const again = Object.fromEntries(Object.entries(next.asked()).map(([name, times]) => [name, times + before[name]! - asked[name]!]));
    assert.ok(sum(again) <= 2 && Object.values(again).every((times) => times <= 1), `${at}: asked again ${JSON.stringify(again)}`);
    const [sent, recorded] = [sum(before) + sum(next.asked()), next.of("model.requested").length];
    assert.ok(recorded >= sent && recorded <= sent + 1, `${at}: ${sent} requests were sent and ${recorded} are on record`);
    assert.ok(fetched + next.net.count(COPY) <= 1, `${at}: the paper is fetched once`);
    assert.deepEqual([next.of("plan.confirmed").length, next.of("document.created").length, next.of("document.submitted").length], [1, 1, 1], at);
    assert.deepEqual(next.seams.log.entries.filter(({ level }) => level === "error"), [], at);
    await ended(next);
  }
});
