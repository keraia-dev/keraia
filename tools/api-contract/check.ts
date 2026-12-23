// SPDX-License-Identifier: AGPL-3.0-only

// Checks everything about docs/api and changes nothing. `bun run check` in this folder; exit code 1 if anything is wrong.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { readChain } from "../../packages/kernel/src/core/index.ts";
import { DOCS, FRAME, Report, api, checkExamples, checkExchange, mismatch, readDoc } from "./src/contract.ts";
import { generatedFiles } from "./src/generated.ts";
import { mutate } from "./src/mutation.ts";
import { checkProse } from "./src/prose.ts";
import { replayFiles, replayLauncher, replaySettings, replayStory, replayWithGaps, replayWithTrouble } from "./src/replay.ts";
import { checkStates } from "./src/states.ts";
import { checkSchema } from "./src/schema.ts";
import { exchanges, ledgerBytes, oneOfEach, timeline } from "./src/session.ts";

const SHOWN = 25;
let failed = 0;
async function step(title: string, run: (report: Report) => string | void | Promise<string | void>): Promise<void> {
  const report = new Report();
  let note: string | void = undefined;
  try {
    note = await run(report);
  } catch (error) {
    report.test(title, (error as Error).message);
  }
  const { count, problems } = report;
  console.log(`${problems.length ? "FAIL" : "ok  "} ${title}: ${[note, count > 0 && `${count} checked, ${problems.length} wrong`].filter(Boolean).join("; ")}`);
  for (const problem of problems.slice(0, SHOWN)) console.log(`       ${problem.slice(0, 400)}`);
  if (problems.length > SHOWN) console.log(`       and ${problems.length - SHOWN} more`);
  if (problems.length) failed++;
}

const sorted = (value: any): any => (Array.isArray(value) ? value.map(sorted) : value !== null && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value);

await step("openapi.yaml, read by two YAML parsers", (report) => report.test("openapi.yaml", JSON.stringify(sorted(Bun.YAML.parse(readDoc("openapi.yaml")))) !== JSON.stringify(sorted(api)) && "the parsers disagree; quote the value that one of them takes for something else"));

await step("openapi.yaml, linted by Redocly", (report) => {
  const bin = join(import.meta.dirname, "node_modules/@redocly/cli/bin/cli.js");
  if (!existsSync(bin)) return report.test("Redocly", "not installed: run `bun install --frozen-lockfile --ignore-scripts` in tools/api-contract");
  const { stdout, stderr } = spawnSync(process.execPath, [bin, "lint", "--format", "json", join(DOCS, "openapi.yaml")], { cwd: import.meta.dirname, encoding: "utf8", env: { ...process.env, REDOCLY_TELEMETRY: "off" }, maxBuffer: 2 ** 26 });
  if (!stdout.startsWith("{")) return report.test("Redocly", stderr || "no output");
  const { totals, problems } = JSON.parse(stdout);
  for (const { ruleId, message, location } of problems) report.test(`${ruleId} ${location?.[0]?.pointer ?? ""}`, message);
  return `${totals.errors} errors, ${totals.warnings} warnings`;
});

await step("examples in openapi.yaml", checkExamples);
await step("recorded exchanges", (report) => exchanges.forEach((exchange) => checkExchange(report, exchange)));
await step("recorded frames", (report) => timeline.forEach(({ frame }, i) => report.test(`frame ${i} ${frame.event} ${frame.data.type ?? ""}`, mismatch(FRAME, frame))));
await step("one frame per event type", (report) => oneOfEach().forEach((frame: any) => report.test(frame.data.type, mismatch(FRAME, frame))));
await step("ledger behind the session, read by the kernel", () => `${readChain(ledgerBytes()).length} events, hash chain intact`);
await step("contract against packages/schema", checkSchema);
await step("prose against contract", checkProse);
await step("generated parts are up to date", (report) => {
  for (const [name, content] of generatedFiles()) report.test(name, readDoc(name) !== content && "run `bun run examples` in tools/api-contract");
});
await step("state behind the mock against answers and `affected`", checkStates);
await step("shipped mock as launcher", replayLauncher);
await step("client against the shipped mock: the story", replayStory);
await step("client against the shipped mock: missing events", replayWithGaps);
await step("client against the shipped mock: settings", replaySettings);
await step("client against the shipped mock: consent and files", replayFiles);
await step("client against the shipped mock: trouble", replayWithTrouble);
await step("damaged answers and frames are noticed", (report) => {
  const { total, free, missed } = mutate(exchanges, timeline.map(({ frame }) => frame));
  for (const place of missed) report.test(place, "not noticed");
  return `${total} damages, ${total - free - missed.length} noticed, ${free} in fields without a fixed form`;
});
await step("no private data, no control characters", (report) => {
  // Accounts such as `root` or `runner` belong to nobody, and their names are ordinary words.
  const own = [homedir(), userInfo().username].filter((text) => text.length > 6 && text !== "researcher");
  for (const folder of [DOCS, import.meta.dirname])
    for (const name of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
      if (name.includes("node_modules") || !/\.(ts|md|yaml|json|jsonl|lock)$/.test(name)) continue;
      const content = readFileSync(join(folder, name), "utf8");
      report.test(name, own.some((text) => content.includes(text)) && "names the present user or a path of theirs");
      report.test(name, /[\w.+-]+@[\w-]+\.[a-z]{2,}(?![\w/])/i.test(content.replace(/@[a-z-]+\/[\w-]+@/g, "")) && !name.endsWith(".lock") && "contains an email address");
      report.test(name, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u2028-\u202e\u2066-\u2069\ufeff]/.test(content) && "contains control characters");
      if (name.endsWith(".ts") || name.endsWith(".yaml")) report.test(name, !content.slice(0, 200).includes("SPDX-License-Identifier: ") && "has no SPDX header");
    }
});

console.log(failed ? `${failed} of the checks failed` : "docs/api is consistent");
process.exit(failed ? 1 : 0);
