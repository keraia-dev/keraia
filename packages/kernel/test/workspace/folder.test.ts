// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { sha256 } from "../../src/core/index.ts";
import { WorkError, WorkFolder, type WorkProblem, assertPlainPath, readOffered } from "../../src/workspace/index.ts";
import { bytes, picture, project, text } from "./support.ts";

const MAX = 1 << 20;
const says = (code: WorkProblem, path?: string) => (error: unknown) => {
  assert.ok(error instanceof WorkError, String(error));
  assert.equal(error.code, code);
  if (path !== undefined) assert.equal(error.path, path);
  return true;
};
const ignoresCase = (dir: string) => lstatSync(join(dir, "NOTES.MD"), { throwIfNoEntry: false }) !== undefined;

describe("a file of work/", () => {
  test("is read and replaced as a whole, keeps its mode, and a new one gets its folders", () => {
    const root = project();
    const folder = new WorkFolder(root);
    chmodSync(join(root, "work/notes.md"), 0o755);
    const notes = folder.read("notes.md", MAX)!;
    assert.deepEqual([notes.path, text(notes.bytes), notes.sha256], ["notes.md", "notes", sha256("notes")]);
    folder.write("notes.md", bytes("other"), notes);
    assert.equal(readFileSync(join(root, "work/notes.md"), "utf8"), "other");
    assert.equal(statSync(join(root, "work/notes.md")).mode & 0o777, 0o755);
    assert.equal(folder.read("new/deep/file.md", MAX), undefined);
    folder.write("new/deep/file.md", bytes("new"), undefined);
    assert.equal(readFileSync(join(root, "work/new/deep/file.md"), "utf8"), "new");
    assert.deepEqual(readdirSync(join(root, "work/new/deep")), ["file.md"], "nothing temporary is left");
  });

  test("is not touched if it is not what was read", () => {
    const root = project();
    const path = join(root, "work/notes.md");
    const changes: [string, () => void][] = [
      ["written in place", () => writeFileSync(path, "human")],
      ["replaced", () => { writeFileSync(`${path}.x`, "human"); renameSync(`${path}.x`, path); }],
      ["of the same size and time", () => { const { atime, mtime } = statSync(path); writeFileSync(path, "HUMAN"); execFileSync("/usr/bin/touch", ["-t", "202001010000", path]); void atime; void mtime; }],
      ["deleted", () => execFileSync("/bin/rm", [path])],
    ];
    for (const [name, change] of changes) {
      writeFileSync(path, "notes");
      let isFirst = true;
      const folder = new WorkFolder(root, { pass: (step) => { if (step === "work.written" && isFirst) { isFirst = false; change(); } } });
      const read = folder.read("notes.md", MAX);
      const before = picture(root);
      assert.throws(() => folder.write("notes.md", bytes("agent"), read), says("changed"), name);
      const after = picture(root);
      delete before["work/notes.md"];
      delete after["work/notes.md"];
      assert.deepEqual(after, before, `${name}: nothing is left behind`);
      assert.notEqual(lstatSync(path, { throwIfNoEntry: false }) && readFileSync(path, "utf8"), "agent", name);
    }
  });

  test("a new file never takes the place of one that came meanwhile", () => {
    const root = project();
    const folder = new WorkFolder(root, { pass: (step) => { if (step === "work.written") writeFileSync(join(root, "work/new.md"), "human", { flag: "wx" }); } });
    assert.equal(folder.read("new.md", MAX), undefined);
    assert.throws(() => folder.write("new.md", bytes("agent"), undefined), says("changed"));
    assert.equal(readFileSync(join(root, "work/new.md"), "utf8"), "human");
    assert.deepEqual(readdirSync(join(root, "work")).sort(), ["data", "new.md", "notes.md"]);
  });

  test("has a largest size", () => {
    const folder = new WorkFolder(project());
    assert.throws(() => folder.read("notes.md", 4), says("too_large"));
    assert.equal(folder.read("notes.md", 5)!.bytes.length, 5);
  });
});

test("WORK-14 a path that is no plain relative one reaches nothing, whoever sends it", () => {
  const root = project();
  const before = picture(root);
  const [work, library] = [new WorkFolder(root), new WorkFolder(root, { name: "library" })];
  const leaving = ["../.keraia/ledger/events.jsonl", "../library/paper.txt", "/etc/hosts", join(root, "work/notes.md"), "a/../../keraia.toml", "data/../notes.md", "./notes.md", ".", "..", "", "/", "notes.md/", "data//a.csv", "notes.md\u0000"];
  for (const path of [...leaving, "a\nb", "a\u001b[0m", "a\\b", "C:notes.md", "\ud800", "a".repeat(5_000), "\u0085"]) assert.throws(() => assertPlainPath(path), says("path"), JSON.stringify(path));
  for (const path of ["a/C:x", ".home/x y", "\u00e9\u202e.md", "..a/b..", "a".repeat(1_024)]) assertPlainPath(path);
  for (const path of leaving) {
    for (const folder of [work, library]) {
      assert.throws(() => folder.read(path, MAX), says("path"), JSON.stringify(path));
      assert.throws(() => folder.write(path, bytes("x"), undefined), says("path"), JSON.stringify(path));
    }
  }
  assert.deepEqual(picture(root), before);
  // A folder of the same name inside is a folder like any other.
  assert.equal(work.read(".KERAIA/ledger/events.jsonl", MAX), undefined);
});

describe("WORK-13 what a command has left behind", () => {
  test("WORK-13 a file that may not be read is refused like one that is none", { skip: process.getuid?.() === 0 ? "root may read everything" : false }, () => {
    const root = project();
    chmodSync(join(root, "work/notes.md"), 0);
    assert.throws(() => new WorkFolder(root).read("notes.md", MAX), says("not_a_file"));
    assert.equal(statSync(join(root, "work/notes.md")).mode & 0o777, 0, "its rights stay as they are");
  });

  test("WORK-13 a link, a folder and a pipe are no files, and a link to a folder is no way", { timeout: 5_000 }, () => {
    const root = project();
    const work = join(root, "work");
    symlinkSync("../.keraia/ledger/events.jsonl", join(work, "ledger"));
    symlinkSync(join(homedir(), ".ssh"), join(work, "ssh"));
    symlinkSync("../.keraia", join(work, "inner"));
    symlinkSync("notes.md", join(work, "near"));
    symlinkSync("nowhere", join(work, "dangling"));
    execFileSync("/usr/bin/mkfifo", [join(work, "pipe")]);
    const before = picture(root);
    const folder = new WorkFolder(root);
    for (const path of ["ledger", "near", "dangling", "pipe", "data", "ssh"]) assert.throws(() => folder.read(path, MAX), says("not_a_file"), path);
    for (const path of ["inner/ledger/events.jsonl", "ssh/id_ed25519", "notes.md/x", "inner/new"]) {
      assert.throws(() => folder.read(path, MAX), says("path"), path);
      assert.throws(() => folder.write(path, bytes("x"), undefined), says("path"), path);
    }
    for (const path of ["ledger", "dangling", "pipe", "data"]) assert.throws(() => folder.write(path, bytes("x"), undefined), says("changed"), path);
    assert.deepEqual(picture(root), before);
  });

  // The path is right when it is looked at and leads elsewhere when it is used.
  for (const step of ["work.entered", "work.checked", "work.written"]) {
    test(`WORK-13 a link put in the place of a folder at ${step} leads nowhere`, () => {
      for (const act of ["read", "replace", "create"] as const) {
        const root = project();
        const elsewhere = join(root, ".keraia/ledger");
        writeFileSync(join(elsewhere, "a.csv"), "secret");
        const before = picture(elsewhere);
        let passed = 0;
        let isArmed = act === "read";
        const swap = (at: string) => {
          // The folder `data` is the second one that is entered.
          if (!isArmed || at !== step || (at === "work.entered" && ++passed !== 2)) return;
          isArmed = false;
          renameSync(join(root, "work/data"), join(root, "work/moved"));
          symlinkSync(elsewhere, join(root, "work/data"));
        };
        const folder = new WorkFolder(root, { pass: swap });
        const name = act === "create" ? "data/new.csv" : "data/a.csv";
        try {
          const read = folder.read(name, MAX);
          assert.notEqual(read && text(read.bytes), "secret");
          isArmed = true;
          if (act !== "read") folder.write(name, bytes("agent"), read);
        } catch (error) {
          assert.ok(error instanceof WorkError, `${act}: ${String(error)}`);
        }
        assert.deepEqual(picture(elsewhere), before, act);
      }
    });
  }

  test("WORK-13 a link put in the place of the file itself is not followed", () => {
    const root = project();
    const swap = (at: string) => {
      if (at !== "work.checked") return;
      execFileSync("/bin/rm", [join(root, "work/notes.md")]);
      symlinkSync("../.keraia/ledger/events.jsonl", join(root, "work/notes.md"));
    };
    assert.throws(() => new WorkFolder(root, { pass: swap }).read("notes.md", MAX), says("not_a_file"));
  });
});

test("WORK-09 a file with a second name is neither read nor replaced", () => {
  const root = project();
  for (const [index, target] of [".keraia/ledger/events.jsonl", "out/doc/review.tex", "library/paper.txt"].entries()) {
    const name = `second-${index}`;
    linkSync(join(root, target), join(root, "work", name));
    const before = picture(root);
    const folder = new WorkFolder(root);
    assert.throws(() => folder.read(name, MAX), says("second_name"), target);
    assert.throws(() => folder.write(name, bytes("x"), undefined), says("changed"), target);
    assert.deepEqual(picture(root), before);
  }
});

describe("WORK-06 two spellings of one file", () => {
  const composed = "caf\u00e9.md";
  const decomposed = "cafe\u0301.md";

  test("WORK-06 the volume decides whether a file is there, and the refusal names it as the folder lists it", (t) => {
    const root = project();
    if (!ignoresCase(join(root, "work"))) return t.skip("this volume tells letter case apart");
    const folder = new WorkFolder(root);
    writeFileSync(join(root, "work", decomposed), "human");
    mkdirSync(join(root, "work/Drafts"));
    writeFileSync(join(root, "work/Drafts/One.md"), "human");
    const before = picture(root);
    const pairs: [string, string][] = [["NOTES.md", "notes.md"], ["Data/a.csv", "data"], ["data/A.CSV", "data/a.csv"], [composed, decomposed], ["drafts/new.md", "Drafts"], ["Drafts/ONE.md", "Drafts/One.md"]];
    for (const [asked, listed] of pairs) {
      assert.throws(() => folder.read(asked, MAX), says("spelling", listed), asked);
      assert.throws(() => folder.write(asked, bytes("agent"), undefined), says("spelling", listed), asked);
    }
    assert.deepEqual(picture(root), before);
    folder.write(decomposed, bytes("agent"), folder.read(decomposed, MAX));
    assert.deepEqual(readdirSync(join(root, "work")).filter((name) => name.startsWith("caf")), [decomposed]);
  });

  test("WORK-06 on a volume that tells them apart they are two files", { skip: process.platform === "darwin" ? false : "needs a disk image of macOS", timeout: 60_000 }, () => {
    const mount = join(project(), "v");
    mkdirSync(mount);
    execFileSync("hdiutil", ["create", "-size", "20m", "-fs", "Case-sensitive APFS", "-volname", "KeraiaTest", `${mount}.dmg`], { stdio: "ignore" });
    execFileSync("hdiutil", ["attach", "-nobrowse", "-mountpoint", mount, `${mount}.dmg`], { stdio: "ignore" });
    try {
      const root = project(mount);
      const folder = new WorkFolder(root);
      assert.equal(folder.read("NOTES.md", MAX), undefined);
      folder.write("NOTES.md", bytes("agent"), undefined);
      assert.deepEqual([readFileSync(join(root, "work/notes.md"), "utf8"), readFileSync(join(root, "work/NOTES.md"), "utf8")], ["notes", "agent"]);
    } finally {
      execFileSync("hdiutil", ["detach", "-force", mount], { stdio: "ignore" });
    }
  });
});

test("WORK-14 a file is offered from anywhere but the folders of the kernel and the agent, whatever names it", () => {
  const root = project();
  for (const folder of ["bundles", "elsewhere"]) mkdirSync(join(root, folder));
  writeFileSync(join(root, "bundles/b.zip"), "bundle");
  symlinkSync("../work/notes.md", join(root, "library/link.txt"));
  symlinkSync("../work", join(root, "library/inside"));
  symlinkSync("paper.txt", join(root, "library/near.txt"));
  const refused = ["work/notes.md", "work/data/a.csv", ".keraia/ledger/events.jsonl", "out/doc/review.tex", "bundles/b.zip", "library/../work/notes.md", "library/link.txt", "library/inside/notes.md"];
  if (ignoresCase(join(root, "work"))) refused.push("WORK/notes.md", ".KERAIA/ledger/events.jsonl");
  for (const path of refused) assert.throws(() => readOffered(root, join(root, path), MAX), says("path"), path);
  const { bytes: content, sha256: hash, changedAt } = readOffered(root, join(root, "library/near.txt"), MAX);
  assert.deepEqual([text(content), hash, changedAt], ["paper", sha256("paper"), Math.floor(statSync(join(root, "library/paper.txt")).ctimeMs)]);
  assert.throws(() => readOffered(root, join(root, "library"), MAX), says("not_a_file"));
  assert.throws(() => readOffered(root, join(root, "library/paper.txt"), 2), says("too_large"));
});
