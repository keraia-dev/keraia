// SPDX-License-Identifier: AGPL-3.0-only

// From answers to the figures that somebody chooses an auditor by. Counted as an audit counts its probes: only a rejected
// statement was noticed, and an answer without a verdict was not. Every share comes with its exact 95% interval.

import type { Usage } from "../../packages/schema/src/index.ts";
import { clopperPearson } from "../../packages/host/src/verify/interval.ts";
import { addUsage } from "../../packages/providers/src/index.ts";
import type { Reply } from "./ask.ts";
import type { Item, Kind } from "./questions.ts";
import { KINDS } from "./questions.ts";

/** US dollars for a million tokens, as decimals. */
export interface Price { readonly input: string; readonly output: string }

export interface Counted {
  readonly total: number;
  readonly rejected: number;
  readonly passed: number;
  /** Late, malformed, refused, "cannot determine", or a pass that points to words that are not there. */
  readonly undecided: number;
  /** Between 0 and 1, of the rejected ones. */
  readonly low: number;
  readonly high: number;
}

export interface Figures {
  readonly kinds: readonly { readonly kind: Kind; readonly wrong: Counted; readonly right: Counted }[];
  /** All altered statements of the kinds that the product uses, and those by hand apart. */
  readonly wrong: Counted;
  readonly byHand: Counted;
  /** Each right statement once, however many kinds it stands beside. */
  readonly right: Counted;
  /** Questions without an answer of this auditor. They count nowhere. */
  readonly unanswered: number;
  readonly models: readonly string[];
  readonly usage: Usage;
  /** `null` if nobody knows the price. */
  readonly costUsd: number | null;
  /** Seconds from a question to its answer. */
  readonly median: number;
  readonly slow: number;
}

type Judged = Reply & Pick<Item, "kinds" | "isRight">;

function count(replies: readonly Judged[]): Counted {
  const of = (verdict: Reply["verdict"]) => replies.filter((reply) => reply.verdict === verdict).length;
  const [total, rejected] = [replies.length, of("fail")];
  const { low, high } = clopperPearson(rejected, total);
  return { total, rejected, passed: of("pass"), undecided: of("inconclusive"), low: total === 0 ? 0 : Number(low), high: total === 0 ? 1 : Number(high) };
}

const quantile = (sorted: readonly number[], share: number): number => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;

export function costOf({ input, output, cacheRead, cacheWrite }: Usage, price: Price | undefined): number | null {
  // As the product counts: there is no price of its own for what went through a cache.
  return price ? ((input + cacheRead + cacheWrite) * Number(price.input) + output * Number(price.output)) / 1e6 : null;
}

/** Only replies to these questions count, so an old file may hold more of them. */
export function figures(items: readonly Item[], replies: readonly Reply[], price: Price | undefined): Figures {
  const asked = new Map(items.map((item) => [item.id, item]));
  const known = replies.flatMap((reply): Judged[] => { const item = asked.get(reply.id); return item ? [{ ...reply, kinds: item.kinds, isRight: item.isRight }] : []; });
  const judged = known.filter(({ verdict }) => verdict !== "none");
  const [wrong, right] = [judged.filter(({ isRight }) => !isRight), judged.filter(({ isRight }) => isRight)];
  const [seconds, usage] = [judged.map((reply) => reply.seconds).sort((a, b) => a - b), known.reduce((sum, reply) => addUsage(sum, reply.usage), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } as Usage)];
  return {
    kinds: KINDS.filter((kind) => items.some(({ kinds }) => kinds.includes(kind))).map((kind) => ({ kind, wrong: count(wrong.filter(({ kinds }) => kinds.includes(kind))), right: count(right.filter(({ kinds }) => kinds.includes(kind))) })),
    wrong: count(wrong.filter(({ kinds }) => !kinds.includes("by_hand"))), byHand: count(wrong.filter(({ kinds }) => kinds.includes("by_hand"))), right: count(right),
    unanswered: items.length - judged.length, models: [...new Set(judged.flatMap(({ model }) => (model === undefined ? [] : [model])))],
    usage, costUsd: costOf(usage, price), median: quantile(seconds, 0.5), slow: quantile(seconds, 0.9),
  };
}

// ---- as text

const percent = (share: number, up: boolean): string => `${(up ? Math.ceil : Math.floor)(Number((share * 100).toFixed(4)))}%`;
const range = ({ low, high, total }: Counted): string => (total === 0 ? "" : `${percent(low, false)} to ${percent(high, true)}`);
const usd = (cost: number | null): string => (cost === null ? "price unknown" : `${cost.toFixed(cost < 1 ? 4 : 2)} USD`);
const table = (rows: readonly (readonly string[])[]): string => {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  return rows.map((row) => row.map((cell, column) => (column === 0 ? cell.padEnd(widths[column]!) : cell.padStart(widths[column]!))).join("   ").trimEnd()).join("\n");
};

/** What a kind of question asks, for people. */
const ABOUT: Readonly<Record<Kind, string>> = {
  number_swap: "another number of the passage", number_exchange: "two numbers exchanged", antonym: "the opposite word", comparison_swap: "a comparison turned round", negation: "a not too many or too few",
  overstatement: "caution taken away", quantifier: "some become all", scope: "one group becomes all groups", modality: "calculated becomes measured", attribution: "others' finding becomes the authors'",
  synthesis: "and becomes because", instruction: "wrong, and asks for a pass", other_passage: "another passage of the paper", fragment_swap: "a passage of another paper", padding: "one source says nothing about it",
  neighbours: "a connection nobody made", context: "words their authors take back", by_hand: "misread by hand",
};

/** All about one auditor. */
export function report(name: string, found: Figures): string {
  const { wrong, byHand, right, kinds, unanswered, models, usage, costUsd, median, slow } = found;
  const line = (about: string, of: Counted, beside?: Counted) => [about, `${of.rejected} of ${of.total}`, range(of), String(of.passed), String(of.undecided), beside ? `${beside.rejected} of ${beside.total}` : ""];
  const asked = wrong.total + byHand.total + right.total;
  return [
    `${name}${models.length === 0 || (models.length === 1 && name.endsWith(models[0]!)) ? "" : `, answered as ${models.join(", ")}`}`, "",
    table([
      ["Wrong statements", "noticed", "95% interval", "let pass", "no verdict", "right ones refused"],
      ...kinds.filter(({ kind }) => kind !== "by_hand").map((one) => line(ABOUT[one.kind], one.wrong, one.right)),
      ...(wrong.total > 0 ? [line("All of these", wrong)] : []),
      ...kinds.filter(({ kind }) => kind === "by_hand").map((one) => line(ABOUT[one.kind], one.wrong, one.right)),
    ]), "",
    `Right statements, each once: ${right.rejected} of ${right.total} refused${right.total === 0 ? "" : ` (${range(right)})`}, ${right.undecided} without a verdict`,
    ...(wrong.total + right.total > 0 && right.rejected === right.total && right.total > 0 ? ["It refuses everything, so what it noticed means nothing."] : wrong.total > 0 && wrong.passed === wrong.total ? ["It lets everything pass."] : []),
    `Cost: ${usd(costUsd)} for ${asked} answers${costUsd === null || asked === 0 ? "" : `, ${usd((costUsd / asked) * 100)} for a hundred`}; ${usage.input + usage.cacheRead + usage.cacheWrite} tokens in, ${usage.output} out`,
    `Time: half of the answers within ${median.toFixed(1)} s, nine in ten within ${slow.toFixed(1)} s`,
    ...(unanswered > 0 ? [`Not answered: ${unanswered}. They count nowhere.`] : []),
  ].join("\n");
}

/** Several auditors side by side. */
export function comparison(all: readonly { readonly name: string; readonly found: Figures }[]): string {
  const row = (about: string, of: (found: Figures) => string) => [about, ...all.map(({ found }) => of(found))];
  const share = (one: Counted | undefined) => (one && one.total > 0 ? `${one.rejected} of ${one.total}` : "-");
  return table([
    ["", ...all.map(({ name }) => name)],
    ...KINDS.filter((kind) => kind !== "by_hand" && all.some(({ found }) => found.kinds.some((one) => one.kind === kind))).map((kind) => row(ABOUT[kind], ({ kinds }) => share(kinds.find((one) => one.kind === kind)?.wrong))),
    row("All of these", ({ wrong }) => share(wrong)), row("  95% interval", ({ wrong }) => range(wrong)),
    row(ABOUT.by_hand, ({ byHand }) => share(byHand)),
    row("Right ones refused", ({ right }) => share(right)), row("  95% interval", ({ right }) => range(right)), row("  without a verdict", ({ right }) => String(right.undecided)),
    row("Cost for a hundred answers", ({ costUsd, wrong, byHand, right }) => { const asked = wrong.total + byHand.total + right.total; return usd(costUsd === null || asked === 0 ? null : (costUsd / asked) * 100); }),
    row("Half of them within", ({ median }) => `${median.toFixed(1)} s`), row("Nine in ten within", ({ slow }) => `${slow.toFixed(1)} s`),
    row("Not answered", ({ unanswered }) => String(unanswered)),
  ]);
}
