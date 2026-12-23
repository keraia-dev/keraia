// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { LedgerEvent } from "@keraia/schema";
import { releaseBench } from "../../../audit/test/verify/support/bench.ts";
import { type KillAt, startProcess } from "../support/process.ts";
import { DOCUMENT, LONG, accepted, atRest, bundlesIn, copyOf, exported, finished, ledgerOf, openWithBundles, pathOf, unfinishedIn } from "./support.ts";

/** A signed release whose bundle was never written, and one of its texts may not be passed on. Copied for every test. */
const project = mkdtempSync(join(tmpdir(), "keraia-test-"));
let at: number;
before(() => {
  const made = atRest(releaseBench({ isClosed: true }));
  at = made.at;
  cpSync(made.root, project, { recursive: true });
});
after(() => { rmSync(project, { recursive: true, force: true }); });
const exportsIn = (root: string) => ledgerOf(root).filter((event): event is LedgerEvent<"bundle.exported"> => event.type === "bundle.exported");

/** A server that starts on it writes the bundle. */
const KILLS: readonly KillAt[] = [{ step: "job.started" }, ...["bundle.planned", "bundle.written", "bundle.verified", "bundle.published"].map((step) => ({ step })), { step: "append.before" }, { step: "append.partial" }, { step: "sync.after" }];
test("BUNDLE-06 killed at any step, on any day and in any time zone: no cut file has a name, no event is without its file, and the bytes are the same", LONG, async () => {
  const zone = process.env["TZ"];
  const seen = new Set<string>();
  try {
    for (const [i, kill] of KILLS.entries()) {
      process.env["TZ"] = ["Pacific/Kiritimati", "America/Los_Angeles", "UTC"][i % 3]!;
      const root = copyOf(project);
      const killed = await startProcess(root, kill);
      assert.equal((await killed.exited).signal, "SIGKILL", `${kill.step}: ${killed.log()}`);
      for (const file of bundlesIn(root)) await accepted(join(root, "bundles", file));
      if (kill.step === "append.partial") continue;
      for (const { data } of exportsIn(root)) assert.ok(bundlesIn(root).includes(data.file.slice("bundles/".length)));

      const next = await startProcess(root);
      const signature = ledgerOf(root).find(({ type }) => type === "release.signed")!;
      for (let state = ""; state !== "succeeded"; await new Promise((resolve) => { setTimeout(resolve, 20); })) {
        ({ state } = (await next.client.call("getJob", { params: { job: signature.id } })).ok());
        assert.notEqual(state, "failed", next.log());
      }
      next.signal("SIGTERM");
      await next.exited;
      const [event, ...more] = exportsIn(root);
      assert.deepEqual([more.length, bundlesIn(root), unfinishedIn(root)], [0, [event!.data.file.slice("bundles/".length)], []], kill.step);
      seen.add(event!.data.sha256);
    }
  } finally {
    if (zone === undefined) delete process.env["TZ"]; else process.env["TZ"] = zone;
  }
  assert.equal(seen.size, 1);
});

test("BUNDLE-06 another file under the name stays, a cancelled export leaves nothing, and code 2 is not shown as passed", LONG, async () => {
  const root = copyOf(project);
  const room = await openWithBundles({ root }, { at });
  const [signature] = room.events("release.signed");
  await room.ended(signature!.id);
  const { release } = signature!.data;
  const { bundle, verification } = await exported(room, { release });
  assert.equal(verification.exit, 2);
  assert.ok(verification.steps.some(({ outcome }) => outcome === "consistency_only"));
  assert.ok(verification.assurance.some(({ status, reason }) => status === "consistency" && reason !== undefined));

  const path = pathOf(room, bundle);
  writeFileSync(path, "something of a person");
  const asked = (await room.client.call("exportBundle", { body: { document: DOCUMENT, release } })).ok();
  const job = await finished(room, asked);
  assert.deepEqual([job.state, job.error?.code, readFileSync(path, "utf8")], ["failed", "output_blocked", "something of a person"]);

  const held = room.seams.steps.hold("bundle.written");
  const cut = (await room.client.call("exportBundle", { body: { document: DOCUMENT } })).ok();
  await held.reached;
  (await room.client.call("cancelJob", { params: { job: cut.job.job } })).ok();
  held.release();
  assert.equal((await finished(room, cut)).state, "cancelled");
  assert.deepEqual([bundlesIn(root), unfinishedIn(root), room.events("bundle.exported").length], [[bundle.file.slice("bundles/".length)], [], 1]);

  // The same answer for a file that is there, and for one that somebody has changed.
  const verify = async () => finished(room, (await room.client.call("verifyBundle", { body: { file: bundle.file } })).ok());
  rmSync(path);
  await exported(room, { release });
  assert.deepEqual((await verify()).result?.verification, verification);
  const bytes = readFileSync(path);
  bytes[bytes.length >> 1]! ^= 1;
  writeFileSync(path, bytes);
  assert.equal((await verify()).result?.verification?.exit, 1);
});
