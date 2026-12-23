// SPDX-License-Identifier: AGPL-3.0-only

import { stripVTControlCharacters } from "node:util";
import type { CheckBibReport } from "@keraia/schema";
import { type Finding, findingsOf } from "./findings.ts";

const MAX_LINE = 300;
const COLOURS = { fail: 31, inconclusive: 33, pass: 32, note: 36 };

/**
 * One line of text from a file or a registry. Both may be hostile: control characters could steer the terminal, and
 * direction marks could show something else than what is there. `##[` starts a command in the log of GitHub.
 */
export function plain(text: string, max = Infinity): string {
  const line = stripVTControlCharacters(text).replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, "").replaceAll("##[", "# #[").trim();
  return line.length > max ? `${[...line.slice(0, max)].slice(0, -1).join("")}…` : line;
}

export const count = (number: number, one: string, many = `${one}s`): string => `${number} ${number === 1 ? one : many}`;

/** The result in one sentence, without the name of the file. */
export function summaryOf({ counts: { total, pass, fail, inconclusive }, undefinedKeys, unread }: CheckBibReport): string {
  const parts = [
    ...(fail > 0 ? [`${fail} wrong`] : []), ...(inconclusive > 0 ? [`${inconclusive} undecided`] : []), `${pass} confirmed`,
  ];
  return `${parts.join(", ")} of ${count(total, "reference")}${undefinedKeys.length > 0 ? `; ${count(new Set(undefinedKeys.map(({ key }) => key)).size, "cited key")} without an entry` : ""}${unread.length > 0 ? `; ${count(unread.length, "problem")} with reading the file` : ""}`;
}

/** What the person can do next, as long as something is undecided because nobody answered. */
export function nextStep({ repeat, offline, entries }: CheckBibReport): string | undefined {
  if (!repeat) return undefined;
  if (offline) return "Nobody was asked. Run the command without --offline to look up the rest.";
  const silent = [...new Set(entries.filter(({ verdict }) => verdict === "inconclusive").flatMap((entry) => entry.silent))];
  return `No answer from ${silent.join(", ") || "some registries"}. Run the command again later: it asks only for what is missing.`;
}

export function printText(report: CheckBibReport, hasColour: boolean): string {
  const paint = (word: string, colour: keyof typeof COLOURS) => (hasColour ? `\u001b[1;${COLOURS[colour]}m${word}\u001b[0m` : word);
  const block = ({ level, key, file, line, why, facts, advice }: Finding) => [
    `${paint(level, level)}${" ".repeat(14 - level.length)}${key === undefined ? "" : `${plain(key, 80) || "(no key)"}  `}${plain(file)}${line === undefined ? "" : `:${line}`}`,
    ...[...why, ...facts, ...advice.map((one) => `-> ${one}`)].map((one) => `  ${plain(one, MAX_LINE)}`),
    ...(level === "note" ? [] : [""]),
  ];
  const { file, verdict, answered, uncitedKeys, bundle } = report;
  const next = nextStep(report);
  const days = answered && [...new Set([answered.from, answered.to].map((at) => at.slice(0, 10)))].join(" to ");
  const findings = findingsOf(report);
  const notes = findings.filter(({ level }) => level === "note");
  return [
    ...notes.flatMap(block), ...(notes.length > 0 ? [""] : []), ...findings.slice(notes.length).flatMap(block),
    ...(uncitedKeys.length > 0 ? [`${count(uncitedKeys.length, "entry is", "entries are")} not cited in the paper and ${uncitedKeys.length === 1 ? "was" : "were"} not checked: ${plain(uncitedKeys.join(", "), MAX_LINE)}`, ""] : []),
    `${paint(verdict.toUpperCase(), verdict)}  ${plain(file.path)}: ${summaryOf(report)}`,
    ...(days === undefined ? [] : [`Answers of the registries from ${days}.`]),
    ...(next === undefined ? [] : [next]),
    ...(bundle ? [`Bundle: ${plain(bundle.path)}, digest ${bundle.digest}. Anybody can check it: keraia-kernel verify ${plain(bundle.path)}`] : []),
    "",
  ].join("\n");
}
