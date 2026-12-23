// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { planBundle, publishBundle, writeBundle } from "@keraia/audit/bundle";
import { verifyBundle, verifyText } from "@keraia/audit/verify";
import { Desk, bib } from "../check-bib/support.ts";

const PACKAGE = join(import.meta.dirname, "../..");
const PATIENT = { timeout: 60_000 };

async function run(args: readonly string[], cwd: string): Promise<{ code: number; out: string; err: string }> {
  const child = Bun.spawn([join(PACKAGE, "bin/keraia-kernel"), "verify", ...args], { cwd, env: { ...process.env, HOME: cwd }, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, out, err };
}

describe("keraia-kernel verify as a program", () => {
  test("ends with the code of its answer: 0, 1, 3, and 4 for a call that makes no sense", PATIENT, async () => {
    const desk = new Desk(bib("he2016deep"));
    desk.bundling = { planBundle, writeBundle, publishBundle, verifyBundle, verifyText };
    assert.equal((await desk.call(["refs.bib", "--bundle", "out.zip"])).code, 0);
    writeFileSync(join(desk.folder, "cut.zip"), readFileSync(join(desk.folder, "out.zip")).subarray(0, -5));
    const passed = await run(["out.zip", "--input", "refs.bib"], desk.folder);
    assert.deepEqual([passed.code, passed.err], [0, ""], passed.out);
    assert.match(passed.out, /^PASSED\. /);
    assert.deepEqual([(await run(["cut.zip"], desk.folder)).code, (await run(["none.zip"], desk.folder)).code, (await run([], desk.folder)).code], [1, 3, 4]);
    assert.equal((JSON.parse((await run(["out.zip", "--json"], desk.folder)).out) as { exit: number }).exit, 0);
  });

  test("has no code of the agent, of a model provider or of the server in it", PATIENT, async () => {
    const { success, metafile, logs } = await Bun.build({ entrypoints: [join(PACKAGE, "src/verify/index.ts")], target: "bun", metafile: true });
    assert.ok(success, logs.join("\n"));
    const inputs = Object.keys(metafile!.inputs);
    assert.ok(inputs.some((path) => path.includes("audit/src/verify/verify.ts")));
    assert.deepEqual(inputs.filter((path) => /(^|\/)(host|providers|server)\/src\/|anthropic|openai(?!-)/.test(path)), []);
  });
});
