// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { chmodSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OPUS, halfWritten, room, test } from "./support.ts";

const THEIRS = "\n# saved by an editor\n";

for (const how of ["writes into the file", "renames its copy over it"] as const) {
  const save = (file: string, text: string) => {
    if (how === "writes into the file") return writeFileSync(file, text);
    writeFileSync(`${file}~`, text);
    renameSync(`${file}~`, file);
  };

  test(`SETTINGS-02 an editor that ${how} before the last look keeps its version`, async () => {
    const one = await room();
    const [text, head] = [`${one.read()}${THEIRS}`, one.events().length];
    const shown = await one.shown({ generator: OPUS });
    one.seams.steps.at("settings.written", () => save(one.file, text));
    (await one.apply(shown, { generator: OPUS })).refused("content_changed");
    assert.equal(one.read(), text);
    assert.deepEqual([halfWritten(one.root), one.events().length], [[], head]);
    assert.equal((await one.settings()).setup.roles.generator.state, "never_set");
  });

  test(`SETTINGS-02 an editor that ${how} right after the replacement wins, and the settings say so`, async () => {
    const one = await room();
    const before = one.read();
    const shown = await one.shown({ generator: OPUS });
    one.seams.steps.at("settings.replaced", () => save(one.file, before));
    const { settings } = (await one.apply(shown, { generator: OPUS })).ok();
    assert.equal(one.read(), before);
    assert.deepEqual([settings.file.state, settings.setup.roles.generator.state], ["edited", "set"]);
    assert.ok(settings.file.edited.includes("roles.generator"));
    assert.equal(one.decisions().length, 1);
  });
}

test("SETTINGS-02 the whole new text is on the drive before it gets its name, and the file keeps its mode", async () => {
  const one = await room();
  chmodSync(one.file, 0o640);
  const shown = await one.shown({ generator: OPUS });
  const syncs = one.seams.sync.count;
  let atRename = 0;
  one.seams.steps.at("settings.written", () => { atRename = one.seams.sync.count - syncs; });
  (await one.apply(shown, { generator: OPUS })).ok();
  assert.equal(atRename, 1);
  assert.equal(statSync(join(one.root, "keraia.toml")).mode & 0o777, 0o640);
});
