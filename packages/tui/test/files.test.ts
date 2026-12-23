// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Bibliography, Workspace } from "../src/files.ts";
import { type Screen, type UI } from "../src/ui.ts";

const examples = new URL("../../../docs/api/examples/", import.meta.url);
const records = readFileSync(new URL("more.http.jsonl", examples), "utf8").trim().split("\n").map(line => JSON.parse(line));
const step = (n: number) => structuredClone(records.find(r => r.n === n));
function setup(screen: Screen, root = "") {
  const tree = step(70).response.body, job = step(61).response.body;
  let accept: (key: string) => Promise<void>;
  let choose: (path: string) => Promise<void>;
  const notes: string[] = [], calls: any[] = [];
  const u = {
    session: step(73).request.path.split("=")[1], width: 76,
    api: { root, has: () => true, can: () => true, capabilities : {limits: {bibliographyBytes: 150}},
      get: async (path: string) => {
        if (path === "/v1/workspace") return tree;
        if (path === step(61).request.path) return job;
        const result = records.find(x => x.request.path === path);
        assert.ok(result, path);
        return result.response.body;
      },
      blob: async () => new TextEncoder().encode("output\x1b[2J\u009b✓ verified [H]"),
    },
    note(reason: string) { notes.push(reason); },
    cancel(reason: string) { notes.push(reason); },
    ask(_line: string, _verb: string, _value: string, apply: typeof choose) { choose = apply; },
    confirm(line: string, _verb: string, send: typeof accept) { accept = send; notes.push(line); },
    reset() {}, refresh() {},
    command: async (op: string, path: string, body: any) => {
      calls.push({op, path, body});
      return step(op === "checkBibliography" ? 60 : 72).response.body;
    },
  } as unknown as UI;
  return {
    u, tree, job, calls, notes, refresh: () => screen.refresh(u), keys: () => screen.view(u).keys,
    key: (k: string) => screen.key(u, k), choose: (file: string) => choose(file), enter: () => accept(crypto.randomUUID()),
    text: () => screen.view(u).rows.map(row => row.map(r => typeof r === "string" ? r : r.text).join("")).join("\n"),
  };
}

test("a restore uses the old blob and current content hash only after Enter", async () => {
  const r = setup(new Workspace());
  await r.refresh();
  assert.equal(await r.key("enter"), false);
  await r.key("down"); await r.key("down"); await r.key("enter"); await r.key("down");
  await r.key("r");
  assert.equal(r.calls.length, 0);
  assert.match(r.notes.at(-1)!, /Overwrite notes.md/);
  await r.enter();
  assert.deepEqual(r.calls[0].body, step(72).request.body);
});

test("workspace links cannot open, unknown changes are not attributed to the reader, and raw command output is cleaned", async () => {
  const r = setup(new Workspace());
  r.tree.files[0].kind = "symlink";
  r.tree.files[1].changedBy = "unknown";
  r.tree.truncated = true;
  await r.refresh();
  assert.match(r.text(), /unknown person/);
  assert.match(r.text(), /incomplete/);
  assert.equal(await r.key("enter"), false);
  await r.key("c");
  assert.match(r.text(), /python3 count.py/);
  assert.match(r.text(), /exit 0/);
  await r.key("o");
  assert.doesNotMatch(r.text(), /\x1b|\u009b|✓|\[H\]/u);
  assert.match(r.text(), /U\+001B/);
});

test("an external file change invalidates the restore prompt", async () => {
  const r = setup(new Workspace());
  await r.refresh();
  await r.key("down"); await r.key("down"); await r.key("enter"); await r.key("r");
  r.tree.files[2] = {...r.tree.files[2], sha256:r.tree.files[1].sha256};
  await r.refresh();
  assert.match(r.notes.at(-1)!, /changed/);
  await r.enter();
  assert.equal(r.calls.length, 0);
});

test("bibliography selection sends nothing, online consent and local checks use different commands", async context => {
  const dir = mkdtempSync(join(tmpdir(), "keraia-bib-"));
  context.after(() => rmSync(dir, {recursive:true, force:true}));
  const body = step(60).request.body;
  writeFileSync(join(dir, body.name), body.content);
  writeFileSync(join(dir, "big.tex"), "a".repeat(200));
  symlinkSync(join(dir, body.name), join(dir, "link.json"));
  const r = setup(new Bibliography(), dir);
  for (const invalid of ["big.tex", "link.json", "paper.md"]) {
    await r.key("f"); await r.choose(invalid);
    assert.equal(await r.key("o"), false);
  }
  await r.key("f"); await r.choose(body.name);
  assert.match(r.text(), /Synthetic study A/);
  await r.key("o");
  assert.equal(r.calls.length, 0);
  assert.match(r.notes.at(-1)!, /titles and DOIs/);
  await r.enter();
  assert.deepEqual(r.calls[0].body, body);
  assert.match(r.text(), /titles differ/);
  r.job.result.bibliography.entries[0].verdict = "inconclusive";
  r.job.result.bibliography.missingKeys = ["missingref"];
  await r.key("l"); await r.enter();
  assert.equal(r.calls[1].body.consentOnline, false);
  assert.match(r.text(), /could not be determined/);
  assert.match(r.text(), /missingref/);
});
