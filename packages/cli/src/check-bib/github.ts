// SPDX-License-Identifier: AGPL-3.0-only

// What GitHub Actions shows: annotations at the lines of a pull request, and the summary of the job. Titles and names
// come from a file that anybody may have sent in, so none of them may become a command, markup or a mention.

import type { CheckBibReport } from "@keraia/schema";
import { type Finding, findingsOf } from "./findings.ts";
import { messageOf } from "./sarif.ts";
import { nextStep, plain, summaryOf } from "./text.ts";

const COMMANDS = { fail: "error", inconclusive: "warning", note: "notice" } as const;
/** GitHub refuses a summary above 1 MiB as a whole. */
const MAX_ROWS = 300;

/** GitHub shows the first ten of each kind, so the first of the file come first. */
export const annotationsOf = (report: CheckBibReport): string[] => findingsOf(report).filter(({ isUrgent }) => isUrgent).map((finding) =>
  `::${COMMANDS[finding.level]} file=${property(plain(finding.file))}${finding.line === undefined ? "" : `,line=${finding.line}`},title=${property(`Reference: ${finding.rule.replaceAll("_", " ")}`)}::${data(messageOf(finding))}`);

const data = (text: string): string => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const property = (text: string): string => data(text).replaceAll(":", "%3A").replaceAll(",", "%2C");

export function markdownOf(report: CheckBibReport): string {
  const findings = findingsOf(report).filter(({ level }) => level !== "note").reverse();
  const notes = findingsOf(report).filter(({ level, isUrgent }) => level === "note" && isUrgent);
  const row = ({ level, key, file, line, why, facts, advice }: Finding) =>
    `| ${level} | ${markdown(key ?? "")}<br>${markdown(`${file}${line === undefined ? "" : `:${line}`}`)} | ${[...why, ...facts].map(markdown).join("<br>")} | ${advice.map(markdown).join("<br>")} |`;
  const rows = [...findings, ...notes];
  const next = nextStep(report);
  return [
    `### References in ${markdown(report.file.path)}: ${report.verdict}`, "", `${summaryOf(report)}.`, "",
    ...(rows.length > 0 ? ["| Result | Reference | Why | Suggested |", "|---|---|---|---|", ...rows.slice(0, MAX_ROWS).map(row), ""] : []),
    ...(rows.length > MAX_ROWS ? [`${rows.length - MAX_ROWS} more are not shown.`, ""] : []),
    ...(next === undefined ? [] : [markdown(next), ""]),
  ].join("\n");
}

const markdown = (text: string): string => plain(text, 500).replace(/[&<>@]/g, (character) => `&#${character.codePointAt(0)};`).replace(/[\\`*_{}[\]()#+\-!|~$]/g, "\\$&").replaceAll("://", ":&#8203;//");

/** For the steps after this one. No text from the file is among them. */
export const outputsOf = ({ verdict, repeat, counts }: CheckBibReport): string =>
  Object.entries({ verdict, repeat, ...counts }).map(([name, value]) => `${name}=${value}\n`).join("");
