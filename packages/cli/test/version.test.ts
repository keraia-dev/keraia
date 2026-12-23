// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
      assert.deepEqual([version.code, version.output, version.errors], [0, `${name} ${versionOf("cli")}\n`, ""]);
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
