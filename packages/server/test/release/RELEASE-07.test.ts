// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `policyIn` without the line feed, without one of the two floors, or `checkPolicy` that takes a file as long as
// it is valid. A file that is cut off mostly parses, and then the kernel fills in the rest.

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { parsePolicy, projectPaths } from "@keraia/kernel/project";
import { DOCUMENT, LONG, hashOfPolicy, newDocument, open, policyText, writePolicy } from "./support.ts";

const CHANGED = { human: { sample_size: 7 }, probes: { min_catch_rate: "0.90" }, release: { full_snapshot_licenses: ["CC-BY-4.0"] } };

test("RELEASE-07 a policy file that is cut off anywhere starts no gate, and the refusal names what is missing or wrong", LONG, async () => {
  // Another document: the keys that are cut off last are those of the defaults, so only the session tells the difference.
  const room = await open(newDocument({ policy: CHANGED }));
  const [text, before] = [policyText(CHANGED), room.last.seq];
  let [filled, whole] = [0, 0];
  for (let end = 0; end < text.length; end++) {
    writePolicy(room.root, text.slice(0, end));
    const answer = await room.client.call("startRelease", { body: { document: DOCUMENT } });
    if (answer.status === 202) {
      // What is cut off here says the same as the defaults. The policy is whole, and the person is told what was filled in.
      const { policy } = (await room.client.call("getProject")).ok();
      assert.deepEqual([policy.hash, policy.filledIn, policy.refused], [hashOfPolicy(CHANGED), ["numbers.glossary"], undefined]);
      await room.ended(answer.ok().job.job);
      whole++;
      continue;
    }
    const { fields } = answer.refused("settings_invalid").details as { fields: { path: string; problem: string }[] };
    assert.ok(fields.length > 0 && fields.every(({ path, problem }) => path !== "" && problem !== ""), JSON.stringify(fields));
    if (fields.some(({ problem }) => problem.startsWith("is not in policy.toml"))) filled++;
  }
  assert.ok(filled > 0, "no prefix parsed, so this test would prove nothing");
  assert.equal(room.after(before).filter((type) => type === "release.started").length, whole);
  writePolicy(room.root, text);
  assert.equal((await room.client.call("startRelease", { body: { document: DOCUMENT } })).status, 202);
});

test("RELEASE-07 a value below the floor of the kernel is refused and not raised, whatever the document began with", LONG, async (t) => {
  for (const { name, text, path } of [
    { name: "no sample", text: policyText({ human: { sample_size: 0 } }), path: "human.sample_size" },
    { name: "an auditor who notices nothing", text: policyText({ probes: { min_catch_rate: "0" } }), path: "probes.min_catch_rate" },
    { name: "the same with digits behind the point", text: policyText({ probes: { min_catch_rate: "0.00" } }), path: "probes.min_catch_rate" },
    { name: "an unknown key", text: `${policyText()}skip_sample = true\n`, path: "policy.toml" },
    { name: "an empty file", text: "", path: "policy.toml" },
    { name: "no file", text: undefined, path: "policy.toml" },
  ]) await t.test(name, LONG, async () => {
    const room = await open(newDocument());
    if (text === undefined) rmSync(projectPaths(room.root).policy);
    else writePolicy(room.root, text);
    const { fields } = (await room.client.call("startRelease", { body: { document: DOCUMENT } })).refused("settings_invalid").details as { fields: { path: string }[] };
    assert.deepEqual(fields.map((field) => field.path), [path]);
    const { policy } = (await room.client.call("getProject")).ok();
    assert.equal(policy.refused?.path, path);
    assert.equal(policy.hash, hashOfPolicy());
  });
});

test("RELEASE-07 a session keeps its policy, and a gate for its text refuses another one, stricter or not", LONG, async () => {
  const room = await open(newDocument());
  writePolicy(room.root, policyText({ human: { sample_size: 60 }, support: { same_family_auditor: "forbid" } }));
  const { fields } = (await room.client.call("startRelease", { body: { document: DOCUMENT } })).refused("settings_invalid").details as { fields: { path: string }[] };
  assert.deepEqual(new Set(fields.map(({ path }) => path)), new Set(["human.sample_size", "support.same_family_auditor"]));
  assert.equal(room.events("release.started").length, 0);
});

test("RELEASE-07 a file with a few keys is a whole policy, and every key that the kernel filled in is named", LONG, async () => {
  const room = await open(newDocument());
  const seen = (await room.client.call("getProject")).ok();
  assert.deepEqual(seen.policy, { hash: hashOfPolicy(), filledIn: [] });
  writePolicy(room.root, 'schema = "keraia/policy@1"\n\n[human]\nsample_size = 30\n');
  const { policy } = (await room.client.call("getProject")).ok();
  const all = Object.entries(parsePolicy({ schema: "keraia/policy@1" })).flatMap(([table, keys]) => (typeof keys === "object" ? Object.keys(keys).map((key) => `${table}.${key}`) : []));
  const named = new Set(policy.filledIn.map((key) => key.split(".").slice(0, 2).join(".")));
  assert.deepEqual(named, new Set(all.filter((key) => key !== "human.sample_size")));
  assert.equal(policy.refused, undefined);
  assert.equal((await room.ready()).state, "ready");
});
