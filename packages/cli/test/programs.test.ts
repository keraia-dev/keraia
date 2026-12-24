// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { KERAIA, PATIENT, scratch, told } from "../../server/test/start/support.ts";

const PROGRAMS = { keraia: KERAIA, "keraia-kernel": `${KERAIA}-kernel` };
const versionOf = (name: string): string => (JSON.parse(readFileSync(join(import.meta.dirname, "../..", name, "package.json"), "utf8")) as { version: string }).version;

describe("version and help", () => {
  test("both programs say the version of this package, and help is an answer and no error", PATIENT, async () => {
    const folder = scratch();
    for (const [name, program] of Object.entries(PROGRAMS)) {
      const version = await told([program, "--version"], folder);
      assert.deepEqual([version.code, version.output.split("\n")[0], version.errors], [0, `${name} ${versionOf("cli")}`, ""]);
      for (const word of ["--help", "-h", "help"]) {
        const help = await told([program, word], folder);
        assert.deepEqual([help.code, help.errors], [0, ""], word);
        assert.match(help.output, new RegExp(`^usage: ${name} `), word);
      }
    }
  });

  test("the server has the same version, or it would ask for a restart as soon as it runs", () => {
    assert.equal(versionOf("server"), versionOf("cli"));
  });
});

test("a copy that is not installed fetches nothing from npm and runs nothing from there", PATIENT, async () => {
  for (const [name, entry] of [["keraia", "main.ts"], ["keraia-kernel", "kernel.ts"]] as const) {
    const copy = join(scratch(), "cli");
    cpSync(join(import.meta.dirname, "../bin"), join(copy, "bin"), { recursive: true });
    mkdirSync(join(copy, "src"));
    writeFileSync(join(copy, "src", entry), "process.stdout.write(JSON.stringify(process.execArgv));");
    // The server in the background gets the same options (src/serve/launch.ts).
    assert.ok((JSON.parse((await told([join(copy, "bin", name)], scratch())).output) as string[]).includes("--no-install"), name);
  }
});
