// SPDX-License-Identifier: AGPL-3.0-only

// Cases of other modules that only show when a command runs.

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { sandboxed } from "../../src/outside/shell.ts";
import { newProject } from "../support/project.ts";
import { PATIENT, contentOf, eventsOf, namesOf, probing, put, reachedIn, real, refusedWith, startWork } from "./support.ts";

test("START-16 work/ becomes a link between two commands: the second is refused, and nothing behind the link is touched", PATIENT, async () => {
  const { call, root } = await startWork();
  const elsewhere = real(mkdtempSync(join(tmpdir(), "krx-")));
  after(() => rmSync(elsewhere, { recursive: true, force: true }));
  put(elsewhere, "marker", "marker");
  await call("shell", { command: "echo one > a" });
  renameSync(join(root, "work"), join(root, "was"));
  symlinkSync(elsewhere, join(root, "work"));
  await assert.rejects(call("shell", { command: "echo two > marker" }), refusedWith("path_forbidden"));
  await assert.rejects(call("ws_write", { path: "new.md", content: "x" }), refusedWith("path_forbidden"));
  await assert.rejects(call("ws_read", { path: "marker" }), refusedWith("path_forbidden"));
  assert.equal(contentOf(elsewhere, "marker"), "marker");
  assert.equal(contentOf(elsewhere, "new.md"), undefined);
  unlinkSync(join(root, "work"));
  renameSync(join(root, "was"), join(root, "work"));
  await call("shell", { command: "echo three >> a" });
  assert.equal(contentOf(root, "work/a"), "one\nthree\n");
  assert.equal(eventsOf(root, "exec.started").length, 2);
});

test("START-16 work/ becomes a link after a command was prepared and before it starts: it does not start", PATIENT, async () => {
  const elsewhere = real(mkdtempSync(join(tmpdir(), "krx-")));
  after(() => rmSync(elsewhere, { recursive: true, force: true }));
  put(elsewhere, "marker", "marker");
  let swap = (): void => {};
  const { call, core, root } = await startWork({
    async start() {
      const opened = await sandboxed(core.site)();
      if ("missing" in opened) return opened;
      const { shell } = opened;
      return { ...opened, shell: { endLeftovers: (run) => shell.endLeftovers(run), files: () => shell.files(), prepare: async (command) => { const prepared = await shell.prepare(command); swap(); return prepared; } } };
    },
  });
  await call("shell", { command: "echo one > a" });
  swap = () => { renameSync(join(root, "work"), join(root, "was")); symlinkSync(elsewhere, join(root, "work")); };
  await assert.rejects(call("shell", { command: "echo two > marker; echo two > new" }), refusedWith("path_forbidden"));
  assert.deepEqual(readdirSync(elsewhere), ["marker"]);
  assert.equal(contentOf(elsewhere, "marker"), "marker");
  assert.equal(eventsOf(root, "exec.completed").length, 1);
});

describe("START-15 the project under another spelling of its path", () => {
  const spellings: Record<string, (root: string) => string> = {
    "a link": (root) => { const link = `${root}-link`; symlinkSync(root, link); after(() => unlinkSync(link)); return link; },
    "the data volume": (root) => `/System/Volumes/Data${real(root)}`,
    "other letter case": (root) => join(real(root), "..", real(root).split("/").at(-1)!.toUpperCase()),
  };
  for (const [name, spell] of Object.entries(spellings)) {
    test(`START-15 by ${name}: a command reaches work/ and not the ledger`, { ...PATIENT, skip: process.platform === "darwin" ? false : "only macOS has these" }, async () => {
      const root = newProject();
      const { call, core, folder } = await startWork({ root: spell(root) });
      assert.equal(folder, real(root));
      const paths = [real(root), root, spell === spellings["a link"] ? `${root}-link` : spell(root)];
      put(root, "work/items.json", JSON.stringify([...paths.map((path, i) => ({ id: `ledger ${i}`, do: "read", path: join(path, ".keraia/ledger/events.jsonl") })), { id: "new", do: "create", path: join(real(root), "work/new") }]));
      await call("shell", { command: probing("items") });
      assert.deepEqual(namesOf(await reachedIn(core, root), true), ["new: created"]);
    });
  }
});

test("AUDIT-02 what was built can be neither listed nor read, by command or tool", PATIENT, async () => {
  const { call, root } = await startWork();
  put(root, "out/review/review.tex", "claim c3 [M]");
  put(root, "out/review/build-report.json", "{}");
  symlinkSync("../out/review", join(root, "work/built"));
  const { output, content } = await call("shell", { command: "ls ../out; ls ../out/review; cat ../out/review/review.tex built/review.tex; ls -d ../out && echo there; exit 0" });
  assert.equal(output["exit"], 0);
  assert.doesNotMatch(content, /c3|build-report\.json\n|^there/m);
  for (const [folder, path] of [["work", "../out/review/review.tex"], ["library", "../out/review/review.tex"], ["work", "built/review.tex"]]) await assert.rejects(call("ws_read", { path, folder }), refusedWith("path_forbidden"));
  assert.match(content, /No file in work\/ differs/);
});
