// SPDX-License-Identifier: AGPL-3.0-only

import type { SetName, Truth } from "./data.ts";
import type { Sampled } from "./sample.ts";
import { type Judged, NOT_REPORTED, READINGS, type Reading, type Share, compare, tally } from "./score.ts";
import type { Outcome } from "./tools.ts";

/** One tool on one reference, as stored in outcomes.jsonl. */
export interface Stored { tool: string; id: string; outcome: Outcome; why: string[] }

/** One call of a tool on one bibliography, as stored in runs.json. */
export interface Run {
  tool: string; version: string; chunk: number; startedAt: string; seconds: number; exit: number | string; references: number; answered: number | string;
  openalexBudgetBefore?: number; protocol: string; sample: string; code?: string; counted: string;
  /** Requests per host, and how many of them were refused or failed. */
  requests: Record<string, { sent: number; refused: number }>;
}

/** What the reviewer found out about the label of one reference. */
export interface Review { id: string; label: "right" | "wrong" | "open"; because: string; evidence: string[] }

export interface Inputs { sample: readonly Sampled[]; outcomes: readonly Stored[]; runs: readonly Run[]; reviews: readonly Review[]; published: Readonly<Record<string, Readonly<Record<string, "flagged" | "not_flagged">>>> }

const SETS: readonly SetName[] = ["badalova-mayr", "hallmark"];
const TITLES: Readonly<Record<SetName, string>> = { "badalova-mayr": "Badalova and Mayr", hallmark: "HALLMARK" };
const MAIN: Reading = "says wrong";

/** Every reference that a tool was asked about, with what it said. */
export function judge({ sample, outcomes, runs }: Inputs, tool: string, truthOf: (one: Sampled) => Truth | undefined = ({ truth }) => truth): (Judged & { set: SetName })[] {
  const asked = new Set(runs.filter((run) => run.tool === tool).map(({ chunk }) => chunk));
  const said = new Map(outcomes.filter((one) => one.tool === tool).map((one) => [one.id, one]));
  return sample.filter(({ chunk }) => asked.has(chunk)).flatMap((one) => {
    const truth = truthOf(one);
    return truth === undefined ? [] : [{ id: one.id, set: one.set, kind: one.kind, truth, said: said.get(one.id) ?? NOT_REPORTED }];
  });
}

/** The labels after the review: a wrong label changes sides. */
export function reviewed(reviews: readonly Review[]): (one: Sampled) => Truth {
  const isWrong = new Set(reviews.filter(({ label }) => label === "wrong").map(({ id }) => id));
  return ({ id, truth }) => (!isWrong.has(id) ? truth : truth === "wrong" ? "genuine" : "wrong");
}

const table = (head: string[], rows: string[][]): string => [head, head.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");
const percent = (value: number): string => (Number.isNaN(value) ? "-" : (100 * value).toFixed(1));
const cell = ({ k, n, share, low, high }: Share): string => (n === 0 ? "-" : `${percent(share)} [${percent(low)}, ${percent(high)}] (${k}/${n})`);
const plain = ({ k, n }: Share): string => `${k}/${n}`;

export function toolsOf(runs: readonly Run[]): string[] {
  const parts = new Map<string, number>();
  for (const { tool, references } of runs) parts.set(tool, (parts.get(tool) ?? 0) + references);
  return [...parts].sort(([a, m], [b, n]) => Number(b === "check-bib") - Number(a === "check-bib") || n - m || (a < b ? -1 : 1)).map(([tool]) => tool);
}

function results(inputs: Inputs, reading: Reading, truthOf?: (one: Sampled) => Truth): string {
  return SETS.map((set) => `**${TITLES[set]}**\n\n${table(["Tool", "Found, %", "Missed", "Undecided", "False alarms per 100 genuine", "Genuine undecided", "Precision, %"], toolsOf(inputs.runs).map((tool) => {
    const { found, missed, undecided, falseAlarms, undecidedGenuine, precision } = tally(judge(inputs, tool, truthOf).filter((one) => one.set === set), reading);
    return [tool, cell(found), plain(missed), plain(undecided), cell(falseAlarms), plain(undecidedGenuine), cell(precision)];
  }))}`).join("\n\n");
}

function kinds(inputs: Inputs): string {
  const tools = toolsOf(inputs.runs);
  const names = [...new Set(inputs.sample.map(({ set, kind }) => `${set} ${kind}`))].sort((a, b) => Number(a.endsWith("genuine")) - Number(b.endsWith("genuine")) || (a < b ? -1 : 1));
  return table(["Kind", ...tools], names.map((name) => [name.replace(/^\S+/, (set) => `${TITLES[set as SetName]}:`), ...tools.map((tool) => {
    const own = judge(inputs, tool).filter(({ set, kind }) => `${set} ${kind}` === name);
    const count = (outcome: Outcome) => own.filter(({ said }) => said.outcome === outcome).length;
    return own.length === 0 ? "-" : `${count("wrong")} / ${count("remark")} / ${count("undecided")} / ${count("fine")}`;
  })]));
}

const REFUSED = "refused or failed";

function cost({ runs }: Inputs): string {
  return table(["Tool", "References", "Seconds per reference", "Requests per reference", REFUSED, "Hosts, most asked first"], toolsOf(runs).map((tool) => {
    const own = runs.filter((run) => run.tool === tool);
    const total = (of: (run: Run) => number) => own.reduce((sum, run) => sum + of(run), 0);
    const references = total((run) => run.references);
    const hosts = new Map<string, { sent: number; refused: number }>();
    for (const [host, { sent, refused }] of own.flatMap((run) => Object.entries(run.requests))) hosts.set(host, { sent: (hosts.get(host)?.sent ?? 0) + sent, refused: (hosts.get(host)?.refused ?? 0) + refused });
    const all = [...hosts].sort(([, a], [, b]) => b.sent - a.sent);
    const [sent, refused] = [all.reduce((sum, [, one]) => sum + one.sent, 0), all.reduce((sum, [, one]) => sum + one.refused, 0)];
    const bound = own.some(({ counted }) => counted !== "every request") ? "at least " : "";
    return [tool, String(references), (total((run) => run.seconds) / references).toFixed(1), `${bound}${(sent / references).toFixed(1)}`, `${percent(refused / sent)}%`, all.slice(0, 8).map(([host, one]) => `${host} ${one.sent}${one.refused > 0 ? ` (${one.refused})` : ""}`).join(", ")];
  }));
}

function pairs(inputs: Inputs, truthOf?: (one: Sampled) => Truth): string {
  const [own, ...others] = toolsOf(inputs.runs);
  const p = (value: number) => (value < 0.001 ? "< 0.001" : value.toFixed(3));
  return table(["check-bib against", "Wrong references: only check-bib / only the other", "p", "Genuine references: only check-bib right / only the other", "p"], others.map((tool) => {
    const { wrong, genuine } = compare(judge(inputs, own!, truthOf), judge(inputs, tool, truthOf));
    return [tool, `${wrong.onlyA.length} / ${wrong.onlyB.length}`, p(wrong.p), `${genuine.onlyA.length} / ${genuine.onlyB.length}`, p(genuine.p)];
  }));
}

/** The six tools of the study, on the references of the sample, next to the reading that counts like the study. */
function published(inputs: Inputs): string {
  const old = [...new Set(Object.values(inputs.published).flatMap((row) => Object.keys(row)))].sort();
  const set: SetName = "badalova-mayr";
  const row = (name: string, judged: readonly Judged[]) => { const { found, falseAlarms, precision } = tally(judged, "anything but a clean pass"); return [name, cell(found), cell(falseAlarms), cell(precision)]; };
  return table(["Tool", "Found, %", "False alarms per 100 genuine", "Precision, %"], [
    ...toolsOf(inputs.runs).map((tool) => row(`${tool}, this run`, judge(inputs, tool).filter((one) => one.set === set))),
    ...old.map((tool) => row(`${tool}, as published`, inputs.sample.filter((one) => one.set === set).map(({ id, truth, kind }) => ({ id, truth, kind, said: { outcome: inputs.published[id]?.[tool] === "flagged" ? "wrong" as const : "fine" as const, why: [] } })))),
  ]);
}

/** References where a tool contradicts the label in the main reading. */
export function disagreements(inputs: Inputs): { one: Sampled; against: string[] }[] {
  const byTool = toolsOf(inputs.runs).map((tool) => [tool, new Map(judge(inputs, tool).map((judged) => [judged.id, judged.said.outcome]))] as const);
  return inputs.sample.map((one) => ({ one, against: byTool.filter(([, said]) => { const outcome = said.get(one.id); return one.truth === "genuine" ? outcome === "wrong" : outcome === "fine" || outcome === "remark"; }).map(([tool]) => tool) })).filter(({ against }) => against.length > 0);
}

function review(inputs: Inputs): string {
  const found = new Map(inputs.reviews.map((one) => [one.id, one]));
  return table(["Reference", "Label", "Contradicted by", "The label is", "Because"], disagreements(inputs).map(({ one, against }) => {
    const { label = "not reviewed", because = "", evidence = [] } = found.get(one.id) ?? {};
    return [one.id, one.kind, against.join(", "), label, `${because.replaceAll("|", "\\|")}${evidence.map((url, i) => ` [${i + 1}](${url})`).join("")}`];
  }));
}

export function render(inputs: Inputs): string {
  const { runs, reviews, sample } = inputs;
  const starts = runs.map(({ startedAt }) => startedAt).sort();
  const distinct = (of: (run: Run) => string | undefined) => [...new Set(runs.map(of).filter((value) => value !== undefined))].map((value) => `\`${value}\``).join(", ");
  const counts = (label: Review["label"]) => reviews.filter((one) => one.label === label).length;
  const found = disagreements(inputs);
  const left = found.filter(({ one }) => !reviews.some(({ id }) => id === one.id)).length;
  const wrongLabels = reviews.filter(({ label }) => label === "wrong");
  const truth = reviewed(reviews);
  return `${[
    "<!-- Written by eval/scripts/report.ts from outcomes.jsonl, runs.json and review.jsonl. Do not edit. -->",
    `# Results of ${starts[0]?.slice(0, 10)}`,
    `Runs from ${starts[0]} to ${starts.at(-1)}. Protocol ${distinct((run) => run.protocol)}, sample ${distinct((run) => run.sample)}, code of check-bib ${distinct((run) => run.code)}. ${sample.length} references. Shares are given with 95% Wilson intervals.`,
    "## Main reading: the tool says that the reference is wrong", "Labels as published.", results(inputs, MAIN),
    `After the review of every disagreement (${found.length} references${left > 0 ? `, ${left} of them NOT REVIEWED` : ""}; ${counts("right")} labels right, ${counts("wrong")} wrong, ${counts("open")} open):`, results(inputs, MAIN, truth),
    "## Per kind of error", "Says wrong / remark / undecided / clean pass. On genuine references the first number is false alarms.", kinds(inputs),
    "## The two other readings", ...(Object.keys(READINGS) as Reading[]).slice(1).flatMap((reading) => [`### ${reading[0]!.toUpperCase()}${reading.slice(1)}`, results(inputs, reading)]),
    "## Same references, two tools", "How many references only one of the two judged rightly in the main reading, with the exact McNemar test. Both sets together.", "Labels as published:", pairs(inputs), "Reviewed labels:", pairs(inputs, truth),
    "## Time and requests", cost(inputs),
    "## Next to the published results of Badalova and Mayr", "Everything except a clean pass counts, as in the study. The tools of the study ran in summer and autumn 2026, on the references as text, some with keys or language models. Only the references of this sample.", published(inputs),
    "## Wrong labels in the data", wrongLabels.length === 0 ? "None." : wrongLabels.map(({ id, because, evidence }) => { const one = sample.find((item) => item.id === id)!; return `- \`${id}\` (${TITLES[one.set]}, labelled ${one.kind}): ${because}${evidence.map((url, i) => ` [${i + 1}](${url})`).join("")}`; }).join("\n"),
    "## Every disagreement", review(inputs),
  ].join("\n\n")}\n`;
}
