// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { GEMINI, OPUS, room, test } from "./support.ts";

test("SETTINGS-01 a file that changes between preview and approval is shown anew", async () => {
  const one = await room();
  const original = one.read();
  const roles = { generator: OPUS };
  const shown = await one.shown(roles);
  const changes: [what: string, text: string][] = [["a comment", `${original}# mine\n`], ["another role", original.replace('# auditor = "audit" ', 'auditor = "none" ')], ["one byte", original.replace("Keraia project", "keraia project")]];
  for (const [what, text] of changes) {
    one.write(text);
    const head = one.events().length;
    const refused = (await one.apply(shown, roles)).refused("content_changed");
    assert.equal(refused.details!["sha256"], (await one.settings()).revision, what);
    assert.deepEqual([one.read(), one.events().length], [text, head], what);
    assert.equal((await one.settings()).setup.roles.generator.state, "never_set", what);
  }
  // Changed and changed back is the same file.
  one.write(original);
  assert.equal((await one.apply(shown, roles)).ok().changed, true);
});

test("SETTINGS-01 an edit by hand comes into force only after it was shown, and together with a choice it is told apart", async () => {
  const one = await room();
  one.write(`${one.read()}\n[models.mine]\nprovider = "openai-chat"\nservice = "groq"\nmodel = "openai/gpt-oss-120b"\n`.replace('# auditor = "audit" ', 'auditor = "mine" '));
  const { changes, destinations } = await one.shown({ generator: OPUS });
  assert.deepEqual(changes.filter(({ by }) => by === "file").map(({ name, value }) => [name, value]), [
    ["models.mine.provider", '"openai-chat"'], ["models.mine.service", '"groq"'], ["models.mine.model", '"openai/gpt-oss-120b"'], ["roles.auditor", '"mine"'],
  ]);
  assert.deepEqual(changes.filter(({ by }) => by === "choice").map(({ name }) => name), ["models.anthropic.service", "models.anthropic.provider", "models.anthropic.model", "roles.generator"]);
  assert.deepEqual(destinations.map(({ service, isNew }) => [service, isNew]), [["groq", true], ["anthropic", true]]);
  const { setup, file } = await one.settings();
  assert.deepEqual([setup.roles.auditor.state, file.state, file.edited.length], ["never_set", "edited", 4]);
  await one.choose({ generator: OPUS, extractor: GEMINI });
  assert.equal((await one.settings()).setup.roles.auditor.entry, "mine");
});
