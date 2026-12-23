// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `finishOnStart` starts nothing; `createRelease` does not tell JOBS of `signatureJob`; `finishRelease` does not write the files; `sign` does not ask whether there is
// a signature already.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Ulid } from "@keraia/schema";
import { files, recorded } from "../build/support.ts";
import { bundler } from "./bundler.ts";
import { LONG, type Room, copyOf, copyWhen, newDocument, open } from "./support.ts";

/** Everything that the signature promises, on the drive and in the ledger. */
function assertFinished(room: Room, release: Ulid): void {
  const [signed, ...more] = room.events("release.signed");
  assert.deepEqual([signed!.data.release, more.length], [release, 0]);
  const { data } = room.events("document.built").find((event) => event.data.build === signed!.data.build)!;
  assert.deepEqual(files(room.root), recorded(room.root, data));
  const exported = room.events("bundle.exported");
  assert.deepEqual(exported.map((event) => event.data.release), [release]);
  assert.ok(existsSync(join(room.root, exported[0]!.data.file)));
}

test("RELEASE-09 of two people who sign at once one has signed, and a repetition of that request gets the same answer", LONG, async () => {
  const room = await open(newDocument(), { bundles: bundler });
  const shown = await room.ready();
  const keys = ["0193c1a8-7b5e-7000-8000-000000000001", "0193c1a8-7b5e-7000-8000-000000000002"];
  const answers = await Promise.all(keys.map((key) => room.sign(shown, { key })));
  const winner = answers.findIndex(({ status }) => status === 200);
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
  answers[1 - winner]!.refused("release_already_signed");
  const first = answers[winner]!.ok() as { job: { job: Ulid }; release: object; cursor: string };
  const again = (await room.sign(shown, { key: keys[winner]! })).ok() as typeof first;
  assert.deepEqual([again.release, again.job.job], [first.release, first.job.job]);
  assert.equal(await room.ended(first.job.job), "succeeded");
  assertFinished(room, shown.release);
  assert.deepEqual((await room.show(shown.release)).bundle?.file, room.events("bundle.exported")[0]!.data.file);

  // Also after a restart, when nobody remembers the job.
  await room.stop();
  const next = await open({ root: room.root }, { bundles: bundler });
  const later = (await next.sign(shown, { key: keys[winner]! })).ok() as typeof first & { job: { state: string } };
  assert.deepEqual([later.release, later.job.job, later.job.state], [first.release, first.job.job, "succeeded"]);
  const asked = (await next.client.call("getJob", { params: { job: first.job.job } })).ok();
  assert.deepEqual([asked.job, asked.kind, asked.state, asked.result?.bundle?.file], [first.job.job, "release_finish", "succeeded", next.events("bundle.exported")[0]!.data.file]);
  assertFinished(next, shown.release);
  assert.equal(next.events("bundle.exported").length, 1);
});

test("RELEASE-09 a crash at any point after the signature leaves a signed release, and the next start does the rest", LONG, async (t) => {
  const review = newDocument();
  const prepared = await open(review);
  const { release, gatedAt } = await prepared.ready();
  const later = { bundles: bundler, at: Date.parse(gatedAt!) + 60_000 };
  await prepared.stop();
  const crashes: [name: string, crash: (room: Room, sign: () => Promise<unknown>) => Promise<string>][] = [
    ["right after the signature is durable", async (room, sign) => {
      const copies = copyWhen(room, (events) => events.some(({ type }) => type === "release.signed"));
      await sign();
      return copies[0]!;
    }],
    ["before the files", (room, sign) => at(room, "finish.begin", sign)],
    ["between the files and the bundle", (room, sign) => at(room, "finish.written", sign)],
    ["inside the bundle", (room, sign) => at(room, "bundle.half", sign)],
  ];
  for (const [name, crash] of crashes) await t.test(name, LONG, async () => {
    const root = copyOf(review.root);
    const room = await open({ root }, later);
    const shown = await room.show(release);
    const copy = await crash(room, async () => (await room.sign(shown)).ok());
    const next = await open({ root: copy }, later);
    assert.equal((await next.show(release)).state, "signed");
    (await next.sign(shown)).refused("release_already_signed");
    await next.ended(next.events("release.signed")[0]!.id);
    assertFinished(next, release);
    assert.deepEqual(await next.verified(release), []);
    assert.equal((await next.client.call("getDocument", { params: { document: "review" } })).ok().output.state, "current");
  });
});

async function at(room: Room, step: string, sign: () => Promise<unknown>): Promise<string> {
  const held = room.seams.steps.hold(step);
  await sign();
  await held.reached;
  // What is unfinished is not shown as complete.
  if (step === "finish.begin") assert.notEqual((await room.client.call("getDocument", { params: { document: "review" } })).ok().output.state, "current");
  const copy = copyOf(room.root);
  held.release();
  return copy;
}
