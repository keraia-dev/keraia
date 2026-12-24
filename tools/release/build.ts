// SPDX-License-Identifier: AGPL-3.0-only

// Makes the archive that a release offers for download:
//
//   bun tools/release/build.ts [folder]      default: dist
//
// It is one archive for macOS and Linux: our own sources and the two lock files. install.sh fetches what they name, so
// nothing that belongs to somebody else is passed on, except the files named in THIRD-PARTY.txt. Everything comes out of
// the commit, not out of the folder, and has the time of the commit, so the same commit gives the same bytes.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const ROOT = join(import.meta.dirname, "../..");
const SHIPPED = [
  "LICENSE", "README.md", "package.json", "bun.lock", "bunfig.toml", "packages", "schema", "conformance/tables",
  "py/pyproject.toml", "py/uv.lock", "py/.python-version", "py/src", "py/verify",
  "docs/check-bib.md", "docs/terminal-demo.md", "docs/terminal-demo.sh", "docs/api/examples",
];
/** Go along as soon as the commit has them. */
const IF_THERE = ["LICENSES", "NOTICE", "TRADEMARK.md"];
const LEFT_OUT = ["packages/*/test/*", "packages/*/scripts/*", "packages/tui/*.md", "py/verify/tests/*", "*/LAWS.md", "*/ARCHITECTURE.md", "*/EVENTS.md"];
/** Lie in the top folder of the archive. */
const ADDED = ["tools/release/install.sh", "tools/release/THIRD-PARTY.txt", "tools/release/LICENSE-UNICODE.txt"];

const git = (...args: string[]): Buffer => execFileSync("git", args, { cwd: ROOT, maxBuffer: 2 ** 30 });
const versionOf = (name: string): string => (JSON.parse(git("show", `HEAD:packages/${name}/package.json`).toString()) as { version: string }).version;

function fail(why: string): never {
  process.stderr.write(`build: ${why}\n`);
  process.exit(1);
}

if (git("status", "--porcelain").length > 0) fail("the checkout has changes that are in no commit, and the archive would not have them");
const version = versionOf("cli");
if (versionOf("server") !== version) fail("packages/server and packages/cli have different versions");
const top = git("ls-tree", "--name-only", "HEAD").toString().split("\n");
const shipped = [...SHIPPED, ...IF_THERE.filter((name) => top.includes(name))];
const [commit, date] = git("show", "-s", "--format=%H %cI", "HEAD").toString().trim().split(" ") as [string, string];

const name = `keraia-${version}`;
const tar = git(
  // Settings of the person who builds change neither modes nor line ends.
  "-c", "tar.umask=0022", "-c", "core.autocrlf=false", "-c", "core.attributesFile=/dev/null",
  "archive", "--format=tar", `--prefix=${name}/`, ...ADDED.map((path) => `--add-file=${path}`),
  `--add-virtual-file=${name}/VERSION:${version}\ncommit ${commit}\ndate ${date}\n`,
  "HEAD", "--", ...shipped, ...LEFT_OUT.map((path) => `:(exclude)${path}`),
);
const archive = gzipSync(tar, { level: 9 });
// The byte for the system that has compressed it: 255 is "unknown".
archive[9] = 255;

const folder = resolve(process.argv[2] ?? join(ROOT, "dist"));
mkdirSync(folder, { recursive: true });
const file = `${name}.tar.gz`;
const hash = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
writeFileSync(join(folder, file), archive);
writeFileSync(join(folder, "SHA256SUMS"), `${hash(readFileSync(join(folder, file)))}  ${file}\n`);
process.stdout.write(`${join(folder, file)}\n${archive.length} bytes, sha256 ${hash(archive)}\nuncompressed ${tar.length} bytes, sha256 ${hash(tar)}\n`);
