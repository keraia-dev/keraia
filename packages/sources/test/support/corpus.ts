// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import type { Question } from "@keraia/kernel/registry";
import type { RegistryName } from "@keraia/schema";
import { type CheckedEntry, RegistryClient, checkBibliography, readBibliography } from "../../src/index.ts";
import { FakeWeb } from "./net.ts";
import { type Recorded, keyOf, replay } from "./replay.ts";

export interface Case { id: string; truth: "valid" | "invalid"; group: string; pair?: string; bib: string; sha256: string }
export interface Outcome { one: Case; entry: CheckedEntry; result: string }

export const readCases = (path: string): Case[] => readFileSync(path, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Case);

const REGISTRIES: readonly RegistryName[] = ["doi.org", "crossref", "datacite", "openalex", "dblp", "arxiv"];
/** Nobody is down, one registry, all but one, all of them. */
export const OUTAGES: readonly (readonly RegistryName[])[] = [[], ...REGISTRIES.map((one) => [one]), ...REGISTRIES.map((one) => REGISTRIES.filter((other) => other !== one)), REGISTRIES];

/**
 * Checks the cases as one bibliography against the recorded registries, of which some may be down. `missing` are the
 * questions that nobody recorded: they are answered with silence, so a result that needs them says nothing.
 */
export async function runCases(cases: readonly Case[], recorded: ReadonlyMap<string, Recorded>, down: readonly RegistryName[] = []): Promise<{ outcomes: Outcome[]; asked: Question[]; missing: Question[]; requests: number }> {
  const asked: Question[] = [];
  const web = new FakeWeb(replay(recorded, asked, down));
  const { entries } = await checkBibliography(readBibliography({ path: "cases.bib", content: cases.map(({ bib }) => bib).join("\n") }), new RegistryClient({ net: web.net, now: web.now, sleep: web.sleep }));
  if (entries.length !== cases.length) throw new Error("a case does not parse");
  return { outcomes: entries.map((entry, i) => ({ one: cases[i]!, entry, result: [entry.verdict, ...entry.reasons].join(": ") })), asked, missing: asked.filter((question) => !recorded.has(keyOf(question))), requests: web.requests.length };
}

export interface Measures {
  /** `fail` is the positive result: how often it is right, and how many of the wrong entries it finds. */
  precision: number;
  recall: number;
  inconclusive: number;
  /** Genuine entries that failed, by number, and the share of them that passed. */
  falseAlarms: number;
  cleared: number;
  /** Wrong entries that passed, and among them the ones without any flag. */
  missed: number;
  unnoticed: number;
}

export function measure(outcomes: readonly Outcome[]): Measures {
  const count = (truth: Case["truth"], ...verdicts: string[]) => outcomes.filter(({ one, entry }) => one.truth === truth && verdicts.includes(entry.verdict)).length;
  const [hits, falseAlarms] = [count("invalid", "fail"), count("valid", "fail")];
  return {
    precision: hits / (hits + falseAlarms), recall: hits / count("invalid", "fail", "pass", "inconclusive"), inconclusive: outcomes.filter(({ entry }) => entry.verdict === "inconclusive").length / outcomes.length,
    falseAlarms, missed: count("invalid", "pass"), unnoticed: outcomes.filter(({ one, entry }) => one.truth === "invalid" && entry.verdict === "pass" && entry.flags.length === 0).length, cleared: count("valid", "pass") / count("valid", "fail", "pass", "inconclusive"),
  };
}
