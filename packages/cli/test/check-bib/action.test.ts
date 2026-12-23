// SPDX-License-Identifier: AGPL-3.0-only

// The GitHub Action. Its scripts run here as they are, in bash and with the variables GitHub sets; the registries are
// replaced by stored answers. What only GitHub can show, it cannot: the steps of other actions and the pull request.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { parseArguments } from "../../src/check-bib/arguments.ts";
import { Desk, bib } from "./support.ts";

interface Step { id?: string; name?: string; uses?: string; with?: Record<string, string>; shell?: string; if?: string; env?: Record<string, string>; run?: string }
interface Action { inputs: Record<string, { default?: string; required?: boolean; description: string }>; outputs: Record<string, { value: string }>; runs: { using: string; steps: Step[] } }

const ROOT = join(import.meta.dirname, "../../../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const ACTION = Bun.YAML.parse(read("action.yml")) as Action;
const EXAMPLE = Bun.YAML.parse(read("docs/examples/check-bib.yml")) as { on: Record<string, unknown>; permissions: Record<string, string>; jobs: Record<string, { steps: Step[] }> };
const step = (id: string): Step => ACTION.runs.steps.find((one) => one.id === id) ?? assert.fail(id);
const PATIENT = { timeout: 60_000 };

/** Runs the step that checks, for the bibliography `content`, as a job of GitHub would. */
async function run(content: string, inputs: Record<string, string> = {}, file = "refs.bib") {
  const desk = new Desk();
  mkdirSync(dirname(join(desk.folder, file)), { recursive: true });
  desk.write(file, content);
  const temp = join(desk.folder, "temp");
  mkdirSync(join(temp, "keraia-check-bib"), { recursive: true });
  // Answers of today, so that the program has nothing left to ask.
  desk.time = Date.now();
  await desk.call([`./${file}`, "--cache", "temp/keraia-check-bib/cache"]);

  const all: Record<string, string> = { ...Object.fromEntries(Object.entries(ACTION.inputs).map(([name, one]) => [name, one.default ?? ""])), file, ...inputs };
  const filled = (text: string) => text.replace(/\$\{\{ (inputs\.([\w-]+)|runner\.temp) \}\}/g, (_, whole: string, name?: string) => (whole === "runner.temp" ? temp : all[name!] ?? assert.fail(name)));
  const { env = {}, run: script } = step("check");
  const child = Bun.spawn(["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", script!], {
    cwd: desk.folder, stdout: "pipe", stderr: "pipe",
    env: { PATH: process.env["PATH"]!, HOME: desk.folder, GITHUB_ACTIONS: "true", GITHUB_ACTION_PATH: ROOT, GITHUB_OUTPUT: join(temp, "output"), GITHUB_STEP_SUMMARY: join(temp, "summary"), ...Object.fromEntries(Object.entries(env).map(([name, value]) => [name, filled(value)])) },
  });
  const [out, err, code] = [await new Response(child.stdout).text(), await new Response(child.stderr).text(), await child.exited];
  const textOf = (name: string) => (existsSync(join(temp, name)) ? readFileSync(join(temp, name), "utf8") : "");
  return { desk, out, err, code, outputs: Object.fromEntries(textOf("output").split("\n").filter(Boolean).map((line) => line.split("="))) as Record<string, string>, summary: textOf("summary"), sarif: textOf("keraia-check-bib/results.sarif") };
}

describe("the action", () => {
  test("fails the job for a wrong reference, with annotations, a summary and outputs", PATIENT, async () => {
    const { code, out, err, outputs, summary, sarif } = await run(bib("he2016deep", "wrong-year/devlin-etal-2019-bert"));
    assert.equal(code, 1, err);
    assert.match(out, /^::error file=refs\.bib,line=\d+,title=Reference%3A year mismatch::/m);
    assert.match(summary, /^### References in refs\.bib: fail/);
    assert.equal(sarif, "");
    for (const [name, { value }] of Object.entries(ACTION.outputs)) {
      assert.equal(value, `\${{ steps.check.outputs.${name} }}`);
      assert.ok(outputs[name], name);
    }
    assert.deepEqual([outputs["verdict"], outputs["fail"]], ["fail", "1"]);
  });

  test("lets an undecided reference pass with a warning, unless told otherwise, and writes SARIF when asked", PATIENT, async () => {
    const book = bib("hochreiter1991untersuchungen");
    const { code, out, outputs, sarif } = await run(book, { sarif: "true" });
    assert.deepEqual([code, outputs["verdict"]], [0, "inconclusive"]);
    assert.match(out, /^::warning file=refs\.bib/m);
    assert.equal((JSON.parse(sarif) as { runs: { results: unknown[] }[] }).runs[0]!.results.length, 1);
    assert.equal((await run(book, { "fail-on": "inconclusive" })).code, 2);
  });

  test("no input becomes a part of a script or an option", PATIENT, async () => {
    for (const { run: script } of ACTION.runs.steps) assert.doesNotMatch(script ?? "", /\$\{\{/);
    const { code, desk } = await run(bib("he2016deep"), { "fail-on": "fail; touch ran", file: "$(touch ran).bib" });
    assert.equal(code, 4);
    assert.equal(existsSync(join(desk.folder, "ran")), false);
    const odd = await run(bib("he2016deep"), {}, "--help .bib");
    assert.equal(odd.code, 0, odd.err);
    assert.equal(odd.outputs["total"], "1");
  });

  test("the answers are restored before the check and saved after it, whatever its result", () => {
    const { steps } = ACTION.runs;
    const at = (name: string) => steps.findIndex(({ uses, id }) => uses?.startsWith(name) || id === name);
    assert.ok(at("install") < at("actions/cache/restore") && at("actions/cache/restore") < at("check") && at("check") < at("actions/cache/save"));
    assert.match(steps[at("actions/cache/save")]!.if!, /^always\(\)/);
    const folder = steps[at("actions/cache/save")]!.with!["path"]!;
    assert.equal(steps[at("actions/cache/restore")]!.with!["path"], folder);
    assert.equal(folder, `${step("check").env!["FOLDER"]}/cache`);
    assert.match(step("install").run!, new RegExp(steps[at("actions/cache/restore")]!.with!["restore-keys"]!));
  });

  test("foreign code is pinned to a commit, here and in the example", () => {
    const uses = [...ACTION.runs.steps, ...Object.values(EXAMPLE.jobs).flatMap(({ steps }) => steps)].flatMap((one) => one.uses ?? []);
    assert.ok(uses.length >= 6);
    for (const one of uses) assert.match(one, /^OWNER\/keraia@COMMIT$|@[0-9a-f]{40}$/);
  });

  test("the example gives inputs that exist and no more rights than it needs", () => {
    const ours = Object.values(EXAMPLE.jobs).flatMap(({ steps }) => steps).find(({ uses }) => uses?.startsWith("OWNER/"))!;
    for (const name of Object.keys(ours.with!)) assert.ok(name in ACTION.inputs, name);
    assert.deepEqual(EXAMPLE.permissions, { contents: "read", "security-events": "write" });
    assert.ok(!("pull_request_target" in EXAMPLE.on), "it would run with the rights of the repository on the files of a stranger");
    assert.notEqual(parseArguments(["--fail-on", ACTION.inputs["fail-on"]!.default!, "--max-age", ACTION.inputs["max-age"]!.default!, "x.bib"]), "help");
  });
});
