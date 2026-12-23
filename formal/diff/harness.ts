// SPDX-License-Identifier: AGPL-3.0-only

// Runs one operation of the kernel and of the Lean model on the same generated inputs and compares.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Random } from "../../packages/kernel/test/support/random.ts";
import { KNOWN, type Known } from "./known.ts";

export { Random };

const MODEL = join(import.meta.dirname, "../.lake/build/bin/keraia-model");

/**
 * An operation both sides implement. Inputs and answers are JSON without fractions; bytes are
 * hexadecimal, texts are strings, offsets count code points.
 */
export interface Operation<I = any> {
  name: string;
  generate(random: Random): I;
  /** What the kernel says. An exception is not an answer, but a difference. */
  kernel(input: I): unknown;
  /** Where the model knowingly says less than the kernel, this turns its answer into the expected one. */
  expect?(input: I, model: any): unknown;
  /** Which kind of answer this was. */
  outcome(answer: any, input: I): string;
  /** Kinds that must occur, or the run proves nothing. */
  outcomes: readonly string[];
  /** At most so many cases, for operations whose input is always the same. */
  cases?: number;
}

interface Case { id: string; op: string; in: unknown }
export interface Mismatch { case: Case; kernel: unknown; model: unknown }
export interface Report {
  op: string;
  cases: number;
  seen: Record<string, number>;
  missing: string[];
  mismatches: Mismatch[];
  /** Differences that `known.ts` explains, by name. They are not among the mismatches. */
  known: Record<string, Mismatch[]>;
}

const kernels = new WeakMap<object, () => unknown>();
/** For cases whose input is a reduced picture of what the kernel gets: the kernel's side goes along with it. */
export function withKernel<I extends object>(input: I, kernel: () => unknown): I {
  kernels.set(input, kernel);
  return input;
}
export const kernelOf = (input: object): unknown => kernels.get(input)!();

/** Answers of the model by case. The model is a separate process that reads JSON lines. */
export function askModel(cases: readonly Case[]): Map<string, unknown> {
  if (!existsSync(MODEL)) throw new Error(`no model at ${MODEL}: run "lake build keraia-model" in formal/ first`);
  const input = cases.map((item) => `${JSON.stringify(item)}\n`).join("");
  const { status, stdout, stderr } = spawnSync(MODEL, { input, encoding: "utf8", maxBuffer: 2 ** 30 });
  if (status !== 0) throw new Error(`the model stopped with status ${status}: ${stderr}`);
  const answers = new Map<string, unknown>();
  for (const line of stdout.split("\n").slice(0, -1)) {
    const { id, out, error } = JSON.parse(line) as { id: string; out?: unknown; error?: string };
    if (error !== undefined) throw new Error(`the model could not run ${id}: ${error}`);
    answers.set(id, out);
  }
  if (answers.size !== cases.length) throw new Error(`${cases.length} cases, ${answers.size} answers`);
  return answers;
}

/** The seed of one case, which is also its number. The first case has the seed of the run, and runs with other seeds make other cases. */
const seedOf = (seed: number, i: number): number => (seed + Math.imul(i, 0x9e3779b1)) >>> 0;

export function compare(op: Operation, options: { cases: number; seed: number }, flaws: readonly Known[] = KNOWN): Report {
  const { seed } = options;
  const count = Math.min(options.cases, op.cases ?? Infinity);
  const items = Array.from({ length: count }, (_, i) => {
    const number = seedOf(seed, i);
    const item: Case = { id: `${op.name}-${number}`, op: op.name, in: null };
    try {
      item.in = op.generate(new Random(number));
      return { item, kernel: op.kernel(item.in) };
    } catch (error) {
      return { item, kernel: { crashed: String(error) }, crashed: true };
    }
  });
  const answers = askModel(items.map(({ item }) => item).filter(({ in: input }) => input !== null));
  const seen: Record<string, number> = Object.fromEntries(op.outcomes.map((outcome) => [outcome, 0]));
  const different: Mismatch[] = [];
  for (const { item, kernel, crashed } of items) {
    const answer = answers.get(item.id);
    const model = op.expect && item.in !== null ? op.expect(item.in, answer) : answer;
    const outcome = crashed ? "crashed" : op.outcome(kernel, item.in);
    seen[outcome] = (seen[outcome] ?? 0) + 1;
    if (canonical(kernel) !== canonical(model)) different.push({ case: item, kernel, model });
  }
  return { op: op.name, cases: count, seen, missing: op.outcomes.filter((outcome) => seen[outcome] === 0), ...explain(op.name, different, flaws.filter(({ ops }) => ops.includes(op.name))) };
}

const ROUND = 500;
/** The same cases, but no more of them than it takes to find a mismatch. */
export function search(op: Operation, { cases, seed }: { cases: number; seed: number }): Report {
  const [seen, known]: [Report["seen"], Report["known"]] = [{}, {}];
  for (let from = 0; ; from += ROUND) {
    const report = compare(op, { cases: Math.min(ROUND, cases - from), seed: seedOf(seed, from) });
    for (const [kind, count] of Object.entries(report.seen)) seen[kind] = (seen[kind] ?? 0) + count;
    for (const [name, found] of Object.entries(report.known)) (known[name] ??= []).push(...found);
    if (report.mismatches.length > 0 || from + ROUND >= Math.min(cases, op.cases ?? Infinity)) return { ...report, cases: from + report.cases, seen, missing: op.outcomes.filter((outcome) => seen[outcome] === 0), known };
  }
}

/** A difference is known only if the model, given the case as the kernel misreads it, answers what the kernel did. */
function explain(op: string, different: Mismatch[], flaws: readonly Known[]): Pick<Report, "mismatches" | "known"> {
  const readings = different.flatMap((mismatch) => {
    if (mismatch.case.in === null) return [];
    let all: { input: any; names: string[] }[] = [{ input: mismatch.case.in, names: [] }];
    for (const { name, misread } of flaws) all = [...all, ...all.flatMap(({ input, names }) => misread(input).map((other) => ({ input: other, names: [...names, name] })))];
    return all.slice(1).map(({ input, names }, i) => ({ mismatch, names, case: { id: `${mismatch.case.id}/${i}`, op, in: input } }));
  });
  const answers = readings.length > 0 ? askModel(readings.map((reading) => reading.case)) : new Map();
  const explained = new Map<Mismatch, string[]>();
  for (const { mismatch, names, case: { id } } of readings) if (!explained.has(mismatch) && canonical(answers.get(id)) === canonical(mismatch.kernel)) explained.set(mismatch, names);
  const known: Record<string, Mismatch[]> = {};
  for (const [mismatch, names] of explained) for (const name of names) (known[name] ??= []).push(mismatch);
  return { mismatches: different.filter((mismatch) => !explained.has(mismatch)), known };
}

/** JSON with sorted keys, which for integers is the canonical form. Independent of the kernel's own `jcs`, which is under test here. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) =>
    typeof item === "object" && item !== null && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item);
}
