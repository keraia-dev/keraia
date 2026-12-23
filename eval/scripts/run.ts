// SPDX-License-Identifier: AGPL-3.0-only

// Runs every tool on every chunk of the sample, one at a time, and keeps all they wrote. A chunk that is
// there already is not run again, so a stopped run can be continued.
// Usage: node eval/scripts/run.ts <results folder> <folder with the tools> <copy of this repository> [tool,tool] [chunk,chunk]
// `--bib <file>` instead of the last two runs the tools on another file, to try an adapter.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { call } from "../src/call.ts";
import { sha256 } from "../src/data.ts";
import { CHUNKS, fromJsonl } from "../src/sample.ts";
import { startThrottle } from "../src/throttle.ts";
import { TOOLS, type Tool, checkBib, hallucinator } from "../src/tools.ts";

const TIME_LIMIT_MS = 45 * 60_000;
const EVAL = join(import.meta.dirname, "..");

const [results, installed, code, ...rest] = process.argv.slice(2) as [string, string, string, ...string[]];
const file = rest[0] === "--bib" ? rest[1] : undefined;
const wanted = file === undefined && rest[0] ? rest[0].split(",") : TOOLS.map(({ name }) => name);
const chunks = file !== undefined ? [0] : rest[1] ? rest[1].split(",").map(Number) : Array.from({ length: CHUNKS }, (_, i) => i + 1);
const sampleText = readFileSync(join(EVAL, "data/sample.jsonl"), "utf8");
const sample = fromJsonl(sampleText);

const throttle = await startThrottle();
const bibOf = (chunk: number): string => (file === undefined ? sample.filter((one) => one.chunk === chunk).map((one) => one.bib).join("\n") : readFileSync(file, "utf8"));
/** Another tool goes first every time, so the state of the registries favours nobody. */
const calls = chunks.flatMap((chunk) => TOOLS.map((_, i) => ({ tool: TOOLS[(chunk + i) % TOOLS.length]!, chunk })))
  .filter(({ tool, chunk }) => wanted.includes(tool.name) && (file !== undefined || tool.chunks?.includes(chunk) !== false) && !existsSync(join(results, tool.name, String(chunk))));
/** check-bib can be called as soon as there is a copy of it. What it missed until then comes first. */
const isReady = (tool: Tool): boolean => tool !== checkBib || existsSync(join(code, "packages"));
while (calls.length > 0) {
  const next = calls.findIndex(({ tool }) => isReady(tool));
  if (next < 0) { await delay(10_000); continue; }
  const [{ tool, chunk }] = calls.splice(next, 1) as [(typeof calls)[number]];
  await run(tool, chunk, bibOf(chunk));
}
throttle.stop();

async function run(tool: Tool, chunk: number, bib: string): Promise<void> {
  const target = join(results, tool.name, String(chunk));
  const folder = join(results, "running", `${tool.name}-${chunk}-${Date.now()}`);
  mkdirSync(join(folder, "home"), { recursive: true });
  writeFileSync(join(folder, "refs.bib"), bib);
  const { argv, env } = tool.call({ bib: join(folder, "refs.bib"), folder, installed, code });
  const openalex = await openalexBudget();
  const startedAt = new Date();
  console.log(`${startedAt.toISOString()} ${tool.name} ${chunk}: started, OpenAlex budget ${openalex ?? "unknown"}`);
  // Nothing of the environment is passed on: no keys, no addresses, no caches.
  const clean = { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", HOME: join(folder, "home"), ...(tool === hallucinator && { HTTPS_PROXY: throttle.url }), ...env };
  const exit = await call({ argv, cwd: folder, env: clean, output: join(folder, "stdout.txt"), limitMs: TIME_LIMIT_MS });
  const seconds = (Date.now() - startedAt.getTime()) / 1000;
  let answered: number | string;
  try { answered = tool.read(folder).size; } catch (error) { answered = (error as Error).message; }
  const meta = { tool: tool.name, version: tool.version, chunk, startedAt: startedAt.toISOString(), seconds, exit, answered, openalexBudgetBefore: openalex, protocol: sha256(readFileSync(join(EVAL, "PROTOCOL.md"))), sample: sha256(sampleText), ...(tool === checkBib && { code: hashOfCode(code) }) };
  writeFileSync(join(folder, "meta.json"), `${JSON.stringify(meta, null, 1)}\n`);
  mkdirSync(join(results, tool.name), { recursive: true });
  renameSync(folder, target);
  console.log(`${new Date().toISOString()} ${tool.name} ${chunk}: ${seconds.toFixed(0)} s, exit ${exit}, ${answered} references answered, ${safely(() => tool.requests(target).length)} requests`);
}

function safely<T>(read: () => T): T | "?" { try { return read(); } catch { return "?"; } }

/** Dollars left of the free daily budget that everybody on this address shares. Asking for one record costs nothing. */
async function openalexBudget(): Promise<number | undefined> {
  try {
    const response = await fetch("https://api.openalex.org/works/W2741809807?select=id", { headers: { "user-agent": "citation-benchmark/0.1" }, signal: AbortSignal.timeout(20_000) });
    const left = response.headers.get("x-ratelimit-remaining-usd");
    return left === null ? undefined : Number(left);
  } catch { return undefined; }
}

/** One hash over the source files that check-bib consists of. */
function hashOfCode(root: string): string {
  const files = ["packages/schema/src", "packages/kernel/src", "packages/sources/src"].flatMap((folder) => readdirSync(join(root, folder), { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".ts")).map((path) => join(folder, path))).sort();
  return sha256(files.map((path) => `${path} ${sha256(readFileSync(join(root, path)))}\n`).join(""));
}
