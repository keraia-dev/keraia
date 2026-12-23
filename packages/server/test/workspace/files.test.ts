// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { contentOf, eventsOf, hashOf, put, refusedWith, startWork } from "./support.ts";

describe("ws_read, ws_write, ws_edit", () => {
  test("write, read and edit a file, and every version is in the ledger", async () => {
    const { call, root, core } = await startWork({ scripts: {} });
    const wrote = await call("ws_write", { path: "notes/a.md", content: "one\ntwo\n" });
    assert.equal(contentOf(root, "work/notes/a.md"), "one\ntwo\n");
    assert.equal(wrote.output["sha256"], hashOf("one\ntwo\n"));
    const read = await call("ws_read", { path: "notes/a.md" });
    assert.match(read.content, /^workspace file · not a source\n"work\/notes\/a\.md", sha256:[0-9a-f]{64}, lines 1 to 2 of 2\.\n\none\ntwo$/);
    await call("ws_edit", { path: "notes/a.md", expect: read.output["sha256"], edits: [{ old: "two", new: "three" }] });
    assert.equal(contentOf(root, "work/notes/a.md"), "one\nthree\n");
    const events = eventsOf(root, "workspace.written");
    assert.deepEqual(events.map(({ data }) => [data.path, data.by, data.before === null]), [["notes/a.md", "ws_write", true], ["notes/a.md", "ws_edit", false]]);
    assert.deepEqual(events[1]!.data.before, events[0]!.data.blob, "the version before is the one that is stored already");
    assert.equal(new TextDecoder().decode(await core.blobs.read(events[1]!.data.blob)), "one\nthree\n");
  });

  test("a file is replaced only by somebody who has read it, and a refusal records nothing", async () => {
    const { call, root } = await startWork({ scripts: {} });
    put(root, "work/a.md", "human");
    const refusals: [string, object, string, RegExp][] = [
      ["ws_write", { path: "a.md", content: "x" }, "content_changed", new RegExp(hashOf("human"))],
      ["ws_write", { path: "a.md", content: "x", expect: "absent" }, "content_changed", /exists/],
      ["ws_write", { path: "a.md", content: "x", expect: hashOf("old") }, "content_changed", /Nothing was written/],
      ["ws_write", { path: "none.md", content: "x", expect: hashOf("old") }, "content_changed", /no file/],
      ["ws_write", { path: "b.md", content: "\ud800" }, "invalid_arguments", /surrogate/],
      ["ws_edit", { path: "a.md", expect: hashOf("old"), edits: [{ old: "h", new: "H" }] }, "content_changed", /Read it/],
      ["ws_edit", { path: "a.md", expect: hashOf("human"), edits: [{ old: "H", new: "h" }] }, "invalid_arguments", /not in the file/],
      ["ws_edit", { path: "none.md", expect: hashOf("human"), edits: [{ old: "H", new: "h" }] }, "content_changed", /no file/],
    ];
    for (const name of ["x.tex", "refs.BIB", "d/style.sty", "a.cls", "a.bbl"]) refusals.push(["ws_write", { path: name, content: "x" }, "path_forbidden", /write_section/]);
    for (const [tool, args, reason, says] of refusals) await assert.rejects(call(tool, args), refusedWith(reason, says), JSON.stringify(args));
    assert.equal(contentOf(root, "work/a.md"), "human");
    assert.deepEqual(eventsOf(root, "workspace.written"), []);
    await call("ws_write", { path: "a.md", content: "agent", expect: hashOf("human") });
    assert.equal(contentOf(root, "work/a.md"), "agent");
  });

  test("a page shows whole lines and says what is missing, and text files of library/ carry their source", async () => {
    const { root, core, call } = await startWork({ scripts: {} });
    put(root, "work/long.txt", Array.from({ length: 5_000 }, (_, i) => `line ${i + 1}`).join("\n"));
    const first = await call("ws_read", { path: "long.txt" });
    const to = first.output["to"] as number;
    assert.ok(first.content.length < 27_000 && to < 5_000);
    assert.match(first.content, new RegExp(`Go on with offset ${to + 1}\\.`));
    assert.match((await call("ws_read", { path: "long.txt", offset: to + 1, limit: 1 })).content, new RegExp(`\n\nline ${to + 1}$`));
    await assert.rejects(call("ws_read", { path: "long.txt", offset: 5_001 }), refusedWith("invalid_arguments", /5000 lines/));
    put(root, "work/wide.txt", `${"x".repeat(40_000)}\nend`);
    const wide = await call("ws_read", { path: "wide.txt" });
    assert.match(wide.content, /Line 1 is longer than a page/);
    assert.ok(wide.content.length < 27_000);
    put(root, "work/data.bin", new Uint8Array([0xff, 0xfe, 0]));
    await assert.rejects(call("ws_read", { path: "data.bin" }), refusedWith("path_forbidden", /not UTF-8/));

    put(root, "library/abstract.txt", "a paper");
    const tool = core.tools().find(({ spec }) => spec.name === "ws_read")!;
    const finish = await tool.run({ invocation: "", session: "", arguments: { path: "abstract.txt", folder: "library" }, signal: new AbortController().signal });
    const { value } = await core.journal.record((tx) => finish(tx));
    assert.match(value.content, /a paper$/);
    assert.deepEqual(value.sources, [`file:${hashOf("a paper")}`]);
    await assert.rejects(call("ws_read", { path: "../out/a", folder: "library" }), refusedWith("path_forbidden"));
  });

  test("the byte order mark and CR LF of a file stay, and names of folders are made as needed", async () => {
    const { root, call } = await startWork({ scripts: {} });
    put(root, "work/data.csv", "\ufeffa,b\r\n1,2\r\n");
    await call("ws_edit", { path: "data.csv", expect: hashOf("\ufeffa,b\r\n1,2\r\n"), edits: [{ old: "b\n1", new: "c\n3" }] });
    assert.equal(contentOf(root, "work/data.csv"), "\ufeffa,c\r\n3,2\r\n");
  });
});
