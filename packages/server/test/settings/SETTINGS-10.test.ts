// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { A_KEY, GEMINI, NOBODY, PLAIN, computer, room, test } from "./support.ts";

test("SETTINGS-10 what nobody has set, what somebody has switched off and a new project are told apart", async () => {
  const fresh = await room();
  const { setup, file } = await fresh.settings();
  assert.equal(file.state, "in_force");
  assert.deepEqual(Object.keys(setup.roles), ["generator", "colleague", "extractor", "checker", "auditor"]);
  assert.ok(Object.values(setup.roles).every(({ state }) => state === "never_set"));
  assert.equal(setup.needed, true);
  assert.deepEqual([setup.entries, setup.problems], [[], []]);

  const { setup: off } = await (await room({ toml: `${PLAIN}[roles]\nauditor = "none"\n` })).settings();
  assert.equal(off.roles.auditor.state, "disabled");
  assert.equal(off.roles.generator.state, "never_set");
  assert.equal(off.needed, true);
});

test("SETTINGS-10 a choice for one role says nothing about the others, and work without a writing model ends the question", async () => {
  const one = await room({ world: computer({ env: { GEMINI_API_KEY: A_KEY } }) });
  const shown = await one.choose({ auditor: GEMINI });
  assert.deepEqual(shown.changes.map(({ name }) => name), ["models.google.service", "models.google.provider", "models.google.model", "roles.auditor"]);
  assert.match(one.read(), /^auditor = "google"$/m);
  assert.doesNotMatch(one.read(), /^(generator|extractor|checker) =/m);
  assert.equal((await one.settings()).setup.needed, true);

  await one.choose({ generator: NOBODY });
  const { setup } = await one.settings();
  assert.deepEqual([setup.roles.generator.state, setup.roles.extractor.state, setup.needed], ["disabled", "never_set", false]);
  assert.match(one.read(), /^generator = "none"$/m);
});
