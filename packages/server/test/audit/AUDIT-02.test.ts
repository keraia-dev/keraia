// SPDX-License-Identifier: AGPL-3.0-only

// The files of a build name labels and reasons, so they say what the auditor found. The tools and the shell are those of
// WORK, in the real sandbox.

import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PATIENT, put, refusedWith, startWork } from "../workspace/support.ts";

const SECRET = "label-of-the-auditor";
const FILES = ["out/review/review.tex", "out/review/build-report.json", "out/review/edited/review.tex", "bundles/review.zip"];

test("AUDIT-02 the agent reads nothing below out/, neither with a tool nor with a command", PATIENT, async () => {
  const { call, root } = await startWork();
  for (const file of FILES) put(root, file, SECRET);
  put(root, "work/notes.md", "mine");
  for (const file of FILES) {
    for (const path of [`../${file}`, join(root, file), file]) await assert.rejects(call("ws_read", { path }), refusedWith("path_forbidden"), path);
  }
  const told = async (command: string) => (await call("shell", { command })).content;
  for (const file of FILES) {
    // Nor its size, which the labels change. That a file of an exactly guessed name exists does show on macOS ("not permitted"
    // instead of "no such file"): names come from the document and its sections, not from verdicts.
    for (const command of [`cat ../${file}`, `wc -c ../${file}`, `stat ../${file}`, `ls -l ../${file}`]) {
      const content = await told(command);
      assert.match(content, /^exit code [1-9]/m, command);
      assert.ok(!content.includes(SECRET) && !/^stdout:/m.test(content), `${command}: ${content}`);
    }
  }
  const commands = [
    `cat ${join(root, FILES[0]!)}`, "ls -R ../out", "ls ../out/review", "find .. -name 'review*'", "cp -R ../out copy; cat copy/review/*",
    "test -e ../out/review/review.tex && echo there", "grep -r label .. 2>/dev/null",
  ];
  for (const command of commands) {
    const content = await told(command);
    assert.ok(!content.includes(SECRET), `${command}: ${content}`);
    assert.ok(!/build-report|^there$/m.test(content), `${command} shows which files exist: ${content}`);
  }
  // A link in work/ is no way around it.
  symlinkSync(join(root, "out"), join(root, "work", "door"));
  await assert.rejects(call("ws_read", { path: "door/review/review.tex" }));
  assert.equal((await call("shell", { command: "cat notes.md" })).content.includes("mine"), true, "the shell works");
});
