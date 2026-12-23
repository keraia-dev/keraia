// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { releaseBench } from "../../../audit/test/verify/support/bench.ts";
import type { Ok } from "../../src/contract/index.ts";
import { LONG, ask, atRest, exported, finished, openWithBundles } from "./support.ts";

test("BUNDLE-07 no bundle goes to, or is read from, a place that the agent can read", LONG, async () => {
  const { root, at } = atRest(releaseBench());
  const room = await openWithBundles({ root }, { at });
  await room.ended(room.events("release.signed")[0]!.id);
  const { bundle } = await exported(room);
  const [bundles, aside] = [join(root, "bundles"), join(root, "bundles-aside")];
  const verify = (file: string) => room.client.call("verifyBundle", { body: { file } });

  const refusal = async (answer: { ok(): unknown }): Promise<unknown[]> => {
    const { state, error } = await finished(room, answer.ok() as Ok<"exportBundle">);
    return [state, error?.code];
  };

  for (const folder of ["work", "library", "out"]) {
    writeFileSync(join(root, folder, "a.zip"), "of the agent");
    symlinkSync(join(root, folder, "a.zip"), join(bundles, `${folder}.zip`));
    for (const file of [`${folder}/a.zip`, `bundles/../${folder}/a.zip`, `bundles/${folder}.zip`, join(root, folder, "a.zip")]) (await verify(file)).refused("path_refused");

    renameSync(bundles, aside);
    symlinkSync(join(root, folder), bundles);
    assert.deepEqual(await refusal(await ask(room)), ["failed", "path_refused"]);
    (await verify("bundles/a.zip")).refused("path_refused");
    assert.deepEqual(await refusal(await room.client.call("checkBibliography", { body: { name: "a.bib", content: "@misc{a, title={A}}", consentOnline: false, bundle: true } })), ["failed", "path_refused"]);
    assert.deepEqual(readdirSync(join(root, folder)).filter((name) => name.includes("bundle")), []);
    rmSync(bundles);
    renameSync(aside, bundles);
  }
  (await verify("bundles/none.zip")).refused("not_found");

  // The link comes while the export runs.
  const held = room.seams.steps.hold("bundle.verified");
  const { job } = (await ask(room, { includeWork: true })).ok();
  await held.reached;
  renameSync(bundles, aside);
  symlinkSync(join(root, "work"), bundles);
  held.release();
  const { state, error } = await finished(room, { job });
  assert.deepEqual([state, error?.code], ["failed", "path_refused"]);

  // A probe and a verdict of the auditor are in the bundle, and nowhere that the agent reads.
  const secrets = [room.events("probe.recorded")[0]!.data.probe, room.events("check.recorded").find(({ data }) => data.code === "M-SUPPORT-AUDIT")!.data.check];
  assert.ok(secrets.every((secret) => readFileSync(join(aside, bundle.file.slice("bundles/".length))).includes(secret)));
  for (const folder of ["work", "library", "out"]) for (const item of readdirSync(join(root, folder), { recursive: true, withFileTypes: true })) {
    if (item.isFile()) assert.ok(!secrets.some((secret) => readFileSync(join(item.parentPath, item.name)).includes(secret)), item.name);
    assert.ok(!["probes.jsonl", "checks.jsonl"].includes(item.name));
  }
});
