// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { sha256 } from "@keraia/kernel/core";
import { BUNDLING } from "../../src/check-bib/bundle.ts";
import { verify } from "../../src/verify/run.ts";
import { Desk, bib } from "./support.ts";

describe("--bundle", () => {
  test("exports the finished ledger into a file that keraia-kernel verify accepts, and says where it is", async () => {
    const desk = new Desk(bib("he2016deep"));
    const { code, bundle } = await desk.report("--bundle", "out.zip");
    assert.equal(code, 0);
    assert.deepEqual([bundle!.path, bundle!.sha256], ["out.zip", sha256(readFileSync(join(desk.folder, "out.zip")))]);
    assert.deepEqual(readdirSync(desk.folder).sort(), [".cache", "out.zip", "refs.bib"]);
    let said = "";
    assert.equal(await verify(["out.zip", "--input", "refs.bib"], { folder: desk.folder, variables: {}, signal: new AbortController().signal, out: async (text) => { said += text; }, err: (text) => { said += text; } }), 0, said);
    const { out } = await desk.call(["refs.bib", "--bundle", "second.zip"]);
    assert.match(out, /Bundle: second\.zip, digest sha256:[0-9a-f]{64}\. Anybody can check it: keraia-kernel verify second\.zip/);
  });

  test("a bundle that does not pass is not published, and the command says so instead of a result", async () => {
    for (const exit of [1, 3]) {
      const desk = new Desk(bib("he2016deep"));
      desk.bundling = {
        ...BUNDLING, verifyText: () => "chain: failed",
        async verifyBundle(file) {
          assert.ok(existsSync(file) && !existsSync(join(desk.folder, "out.zip")));
          return { ...await BUNDLING.verifyBundle(file), exit } as Awaited<ReturnType<typeof BUNDLING.verifyBundle>>;
        },
      };
      const { code, out, err } = await desk.call(["refs.bib", "--bundle", "out.zip"]);
      assert.deepEqual([code, out], [4, ""]);
      assert.match(err, /the bundle does not pass its own verification and was not published\nchain: failed/);
      assert.deepEqual(readdirSync(desk.folder).sort(), [".cache", "refs.bib"]);
    }
  });

  test("is refused before anybody is asked if the file exists", async () => {
    const desk = new Desk(bib("he2016deep"));
    desk.write("out.zip", "an older bundle");
    const again = await desk.call(["refs.bib", "--bundle", "out.zip"]);
    assert.deepEqual([again.code, again.requests, desk.read("out.zip")], [4, [], "an older bundle"]);
  });
});
