// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { newProject } from "../support/project.ts";
import { GEMINI, NOBODY, OPUS, room, test } from "./support.ts";

test("SETTINGS-25 an approval that is repeated with its key gets the first answer, whatever has happened to the file", async () => {
  const root = newProject();
  const one = await room({ root });
  const roles = { generator: OPUS };
  const shown = await one.shown(roles);
  const key = randomUUID();
  const first = (await one.apply(shown, roles, key)).ok();
  assert.equal((await one.client.call("getCommand", { params: { key } })).ok().state, "recorded");
  const repeat = async (at: typeof one, what: string) => {
    const answer = await at.apply(shown, roles, key);
    const body = answer.ok();
    assert.deepEqual([body.changed, answer.headers.get("idempotency-replayed"), body.settings.setup.roles.generator.entry], [first.changed, "true", "anthropic"], what);
    assert.equal(at.decisions().length, 1, what);
    return body;
  };
  await repeat(one, "at once");
  one.write(`${one.read()}\n# changed since\n`);
  assert.equal((await repeat(one, "after somebody has saved the file")).settings.revision, (await one.settings()).revision, "with the settings as they are now");
  // Another key is another request, and this one was made for another file.
  (await one.apply(shown, roles)).refused("content_changed");
  // The same key for something else.
  (await one.apply(shown, { generator: NOBODY }, key)).refused("idempotency_key_reused");
  await one.stop();
  await repeat(await room({ root }), "after a restart");
});

test("SETTINGS-25 a choice that is in force already changes nothing and records nothing", async () => {
  const one = await room();
  await one.choose({ generator: OPUS, auditor: GEMINI });
  const [text, head] = [one.read(), one.events().length];
  const shown = await one.shown({ generator: OPUS, auditor: { use: "entry", entry: "google" } });
  assert.deepEqual([shown.changes, shown.destinations.map(({ isNew }) => isNew)], [[], [false, false]]);
  assert.equal((await one.apply(shown, { generator: OPUS, auditor: { use: "entry", entry: "google" } })).ok().changed, false);
  assert.deepEqual([one.read(), one.events().length], [text, head]);
});
