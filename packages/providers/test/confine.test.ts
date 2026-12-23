// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { type Reach, confined } from "../src/cli/confine.ts";

const skip = process.platform !== "darwin" && "a client is confined on macOS only";
const SECRET = "nobody can read this";
/** A whole folder in one call of the system. */
const clone = (from: string, to: string) => `/usr/bin/perl -e 'syscall(462, -2, $ARGV[0], -2, $ARGV[1], 0)' "${from}" "${to}"`;
const swap = (one: string, other: string) => `/usr/bin/perl -e 'syscall(488, -2, $ARGV[0], -2, $ARGV[1], 2)' "${one}" "${other}"`;

interface Place { root: string; project: string; run(reach: Partial<Reach>, ...lines: string[]): string; secrets(): string[] }
/** `home/dev/project` is protected, `space` is the workspace of a client. */
function place(use: (place: Place) => void): void {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "keraia-confine-")));
  const project = join(root, "home/dev/project");
  try {
    for (const folder of [project, join(root, "home/dev/beside"), join(root, "home/other"), join(root, "space")]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(project, "file"), SECRET);
    writeFileSync(join(root, "home/dev/beside/file"), "free");
    use({
      root, project,
      run(reach, ...lines) {
        const [program, ...args] = confined({ protect: [project] }, { write: [], ports: [], ...reach }, ["/bin/sh", "-c", lines.join("\n")]);
        return spawnSync(program, args, { cwd: root, encoding: "utf8" }).stdout;
      },
      secrets: () => readdirSync(root, { recursive: true, encoding: "utf8", withFileTypes: true }).filter((entry) => entry.isFile() && readFileSync(join(entry.parentPath, entry.name), "utf8") === SECRET).map((entry) => join(entry.parentPath, entry.name)),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a protected folder inside a writable one can be neither read nor changed, under no name", { skip }, () => {
  const ways: [what: string, ...lines: string[]][] = [
    ["read", "cat home/dev/project/file"], ["by the path of the volume", 'cat "/System/Volumes/Data$PWD/home/dev/project/file"'], ["change", "echo x > home/dev/project/file"], ["create", "echo x > home/dev/project/new"],
    ["delete", "rm -f home/dev/project/file"], ["rename", "mv home/dev/project home/away", "cat home/away/file"], ["rename the folder above", "mv home/dev home/away", "cat home/away/project/file"],
    ["rename the writable folder", "mv home home2", "cat home2/dev/project/file"], ["swap the folder above", swap("home/dev", "home/other"), "cat home/other/project/file"], ["hard link", "ln home/dev/project/file home/hard", "cat home/hard"],
    ["symbolic link", 'ln -s "$PWD/home/dev/project" home/soft', "cat home/soft/file", "echo x > home/soft/new", "rm home/soft"], ["clone", clone("home/dev/project", "home/copy"), "cat home/copy/file"],
    ["clone the folder above", clone("home/dev", "home/copy"), "cat home/copy/project/file"], ["clone it by the path of the volume", clone("/System/Volumes/Data$PWD/home/dev", "home/copy"), "cat home/copy/project/file"],
    ["run a program of it", "cp /usr/bin/true home/dev/project/true", "home/dev/project/true && echo it ran"], ["loosen the folder above", "chmod 000 home/dev"],
  ];
  for (const [what, ...lines] of ways) place(({ root, project, run, secrets }) => {
    assert.equal(run({ write: [join(root, "home")] }, ...lines), "", what);
    assert.deepEqual([secrets(), readdirSync(project)], [[join(project, "file")], ["file"]], what);
  });
});

test("a client that may write to its workspace only cannot take a copy of the project there", { skip }, () => {
  for (const above of ["home/dev", "home", "/System/Volumes/Data$PWD/home/dev", "/System/Volumes/Data$PWD/home"]) place(({ root, project, run, secrets }) => {
    assert.equal(run({ write: [join(root, "space")] }, clone(above, "space/copy"), "cat space/copy/project/file space/copy/dev/project/file"), "", above);
    assert.deepEqual(secrets(), [join(project, "file")], above);
  });
});

test("beside a protected folder everything works as before", { skip }, () => place(({ root, run }) => {
  const said = run({ write: [join(root, "home")] }, "set -e", "echo new > home/dev/new", "mkdir home/dev/folder", "mv home/dev/new home/dev/folder/new", "echo changed > home/dev/beside/file", clone("home/dev/beside", "home/copy"), "cat home/copy/file", "rm -r home/dev/beside", "ls home/dev home");
  assert.deepEqual(said.split("\n").filter(Boolean), ["changed", "home:", "copy", "dev", "other", "", "home/dev:", "folder", "project"].filter(Boolean));
}));

test("a beginning allows a file and its names beside it, and nothing else in that folder", { skip }, () => place(({ root, run }) => {
  run({ begin: [join(root, "home/.own.json")] }, "mkdir home/.own.json.lock", "echo 1 > home/.own.json.tmp.12.ab", "mv home/.own.json.tmp.12.ab home/.own.json", "rmdir home/.own.json.lock", "echo 1 > home/.profile", "echo 1 > home/own.json", "echo 1 > space/.own.json");
  assert.deepEqual([readdirSync(join(root, "home")).sort(), readdirSync(join(root, "space"))], [[".own.json", "dev", "other"], []]);
}));

test("without anything to write to, nothing is writable", { skip }, () => place(({ root, run }) => {
  run({}, "echo 1 > home/new", "echo 1 > space/new");
  assert.ok(!existsSync(join(root, "home/new")) && !existsSync(join(root, "space/new")));
}));

test("a folder is protected by its real name, also if it does not exist yet", { skip }, () => place(({ root }) => {
  symlinkSync(join(root, "home"), join(root, "link"));
  const later = join(root, "link/dev/later");
  const [program, ...args] = confined({ protect: [later] }, { write: [join(root, "link")], ports: [] }, ["/bin/sh", "-c", "mkdir home/dev/later; mkdir home/dev/now"]);
  spawnSync(program, args, { cwd: root });
  assert.deepEqual([existsSync(later), existsSync(join(dirname(later), "now"))], [false, true]);
}));

/** Asks launchd for each name, as every library of the system does, and prints those it gets. */
const LOOK_UP = `
const { dlopen, ptr } = await import("bun:ffi");
const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", { mach_task_self: { args: [], returns: "u32" }, task_get_special_port: { args: ["u32", "i32", "ptr"], returns: "i32" }, bootstrap_look_up: { args: ["u32", "ptr", "ptr"], returns: "i32" } });
const start = new Uint32Array(1), port = new Uint32Array(1);
symbols.task_get_special_port(symbols.mach_task_self(), 4, ptr(start));
for (const name of process.argv.slice(1)) if (symbols.bootstrap_look_up(start[0], ptr(Buffer.from(name + "\\0")), ptr(port)) === 0) console.log(name);
`;
/** Those of macOS 27 through which a program gets at a keychain, or puts a question about one on the screen (seen on 2026-12-23), and one that every connection with TLS needs. */
const KEYCHAIN_SERVICES = ["com.apple.authd", "com.apple.SecurityServer", "com.apple.securityd.xpc", "com.apple.securityd.general", "com.apple.securityd.systemkeychain", "com.apple.security.octagon", "com.apple.security.kcsharing"];
const CERTIFICATES = "com.apple.trustd.agent";

// No keychain is touched to show this, and `security` is never run: a trial of that kind once left a dialog on the screen of
// a person. The names are asked of launchd, from inside the closed sandbox only, and the folders are those of the profile.
test("AGENT-34 a client with an invented login can neither read nor write a keychain", { skip, timeout: 60_000 }, () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "keraia-keychain-")));
  try {
    const closed = confined({ keychain: false }, { write: [root], ports: [] }, [process.execPath, "-e", LOOK_UP, ...KEYCHAIN_SERVICES, CERTIFICATES]);
    // By the name of the account, whatever home the client is told. That such a folder is closed to it is shown above.
    for (const folder of [join(userInfo().homedir, "Library/Keychains"), "/Library/Keychains"]) assert.ok(closed.some((arg) => /^PROTECT\d=/.test(arg) && arg.endsWith(`=${folder}`)), folder);
    const { stdout, status } = spawnSync(closed[0], closed.slice(1), { cwd: root, env: { HOME: root, PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 10_000 });
    assert.deepEqual([stdout.split("\n").filter(Boolean), status], [[CERTIFICATES], 0]);
    // Only for those that say so: the client of a person needs the place of its login.
    const open = confined({}, { write: [root], ports: [] }, ["/usr/bin/true"]);
    assert.ok(!open.some((arg) => /Keychains|SecurityServer/.test(arg)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
