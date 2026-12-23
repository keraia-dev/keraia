// SPDX-License-Identifier: AGPL-3.0-only

// Reads what the tools wrote and stores what they said and what it cost in <folder>, then writes report.md.
// Without the first argument it only writes report.md again, for example after a review.
// Usage: node eval/scripts/report.ts <folder> [results folder of run.ts]

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Review, type Run, type Stored, render } from "../src/report.ts";
import { fromJsonl } from "../src/sample.ts";
import { TOOLS, type Tool } from "../src/tools.ts";

const [folder, raw] = process.argv.slice(2) as [string, string | undefined];
const data = join(import.meta.dirname, "../data");
const sample = fromJsonl(readFileSync(join(data, "sample.jsonl"), "utf8"));
const lines = <T>(path: string): T[] => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as T) : []);

if (raw !== undefined) {
  const outcomes: Stored[] = [];
  const runs: Run[] = [];
  for (const tool of TOOLS) for (const chunk of existsSync(join(raw, tool.name)) ? readdirSync(join(raw, tool.name)).filter((name) => /^\d+$/.test(name)).sort() : []) {
    const at = join(raw, tool.name, chunk);
    const own = sample.filter((one) => one.chunk === Number(chunk));
    const said = tool.read(at);
    for (const { id } of own) { const one = said.get(id); if (one) outcomes.push({ tool: tool.name, id, ...one }); }
    runs.push({ ...(JSON.parse(readFileSync(join(at, "meta.json"), "utf8")) as Run), references: own.length, counted: tool.counted, requests: perHost(tool, at) });
  }
  writeFileSync(join(folder, "outcomes.jsonl"), outcomes.map((one) => `${JSON.stringify(one)}\n`).join(""));
  writeFileSync(join(folder, "runs.json"), `${JSON.stringify(runs, null, 1)}\n`);
}

/** An answer is anything that a registry says about the question; 404 is one. */
function perHost(tool: Tool, at: string): Run["requests"] {
  const hosts: Run["requests"] = {};
  for (const { host, status } of tool.requests(at)) {
    const one = (hosts[host] ??= { sent: 0, refused: 0 });
    one.sent++;
    if (typeof status !== "number" || status === 202 || (status >= 400 && status !== 404 && status !== 410)) one.refused++;
  }
  return hosts;
}

writeFileSync(join(folder, "report.md"), render({
  sample, outcomes: lines<Stored>(join(folder, "outcomes.jsonl")), runs: JSON.parse(readFileSync(join(folder, "runs.json"), "utf8")) as Run[], reviews: lines<Review>(join(folder, "review.jsonl")),
  published: JSON.parse(readFileSync(join(data, "published-badalova-mayr.json"), "utf8")) as Record<string, Record<string, "flagged" | "not_flagged">>,
}));
