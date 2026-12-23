// SPDX-License-Identifier: AGPL-3.0-only

// How much an auditor notices, how many right statements it refuses, what it costs and how long it takes.
//
//   bun eval/auditor/run.ts                              the auditor that Keraia proposes
//   bun eval/auditor/run.ts <service>/<model>            any other, with the key in the variable of its service
//   bun eval/auditor/run.ts --project <folder> [name]    an entry of [models] in its keraia.toml, or the auditor under [roles]
//   bun eval/auditor/run.ts minicheck                    the small model on this machine; KERAIA_CHECKER_MODEL names its folder
//   bun eval/auditor/run.ts --show <file>...             figures of earlier runs, side by side
//
// Options: --dry            says how many questions there are and what they cost, and asks nothing
//          --each <number>  of each kind, 20 if not given       --only <kind,kind>
//          --budget <USD>   asks no more once this is spent     --at-once <number>, 4 if not given
//          --out <folder>   keeps each answer at once; the next run with the same folder asks only what is missing
// The requests hold the prompt of the product and invented texts, and nothing about whoever runs this.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { CheckerPort } from "../../packages/host/src/ports.ts";
import type { Policy } from "../../packages/schema/src/index.ts";
import { OUTPUT } from "../../packages/host/src/verify/answer.ts";
import { MAX_OUTPUT } from "../../packages/host/src/verify/ask.ts";
import { VERIFIER_PROMPT, questionText } from "../../packages/host/src/verify/prompt.ts";
import { parseConfig, parsePolicy } from "../../packages/kernel/src/project/index.ts";
import { DEFAULT_AUDITOR, type ModelConfig, ProviderConfigError, createProvider, factsOf, providerFor, serviceOf } from "../../packages/providers/src/index.ts";
import { type Auditor, type Reply, askAll, localAuditor, modelAuditor } from "./ask.ts";
import { type Item, KINDS, type Kind, questions } from "./questions.ts";
import { type Price, comparison, costOf, figures, report } from "./score.ts";

/** A mistake of whoever called this. */
export class Usage extends Error {}

export interface Chosen {
  readonly name: string;
  /** Not for the small model on this machine. */
  readonly config?: ModelConfig;
  readonly price?: Price;
  /** What the policy makes of the probability that the small model gives. */
  readonly limits?: Policy["support"]["minicheck"];
}

const MINICHECK = "minicheck";
const small = (policy: unknown): Chosen => ({ name: MINICHECK, price: { input: "0", output: "0" }, limits: parsePolicy(policy).support.minicheck });

export function choose(name: string | undefined, project?: string): Chosen {
  if (project !== undefined) {
    const settings = (file: string): unknown => Bun.TOML.parse(readFileSync(join(project, file), "utf8"));
    const { models, roles } = parseConfig(settings("keraia.toml"));
    const entry = name ?? roles.auditor;
    if (entry === MINICHECK) return small(settings("policy.toml"));
    const config = Object.hasOwn(models, entry) ? models[entry]! : undefined;
    if (!config) throw new Usage(`keraia.toml has no entry [models.${entry}]${name === undefined ? ", and [roles] names no auditor" : ""}`);
    return chosen(config);
  }
  if (name === undefined) { const { service, provider, model } = DEFAULT_AUDITOR; return chosen({ service, provider, model }); }
  if (name === MINICHECK) return small({ schema: "keraia/policy@1" });
  // The names of models have slashes, those of services have none.
  const [, service, model] = /^([^/]+)\/(.+)$/.exec(name) ?? [];
  if (service === undefined || model === undefined || !serviceOf(service)) throw new Usage(`${JSON.stringify(name)} is not a <service>/<model> that Keraia knows. With --project it is the name of an entry in keraia.toml.`);
  const provider = providerFor(service, model);
  if (!provider) throw new Usage(`Keraia cannot reach ${model} through ${service}`);
  return chosen({ service, provider, model });
}

function chosen(config: ModelConfig): Chosen {
  const listed = config.service === undefined ? undefined : factsOf(config.service, config.model)?.price;
  const price = config.price ?? (listed && { input: listed[0], output: listed[1] });
  return { name: `${config.service ?? config.provider}/${config.model}`, config, ...(price && { price }) };
}

/** The small model reads the passage alone, so an audit does not ask it about words that a neighbour takes back. */
export const kindsFor = ({ config }: Chosen, only?: readonly Kind[]): readonly Kind[] => (only ?? KINDS).filter((kind) => config || kind !== "context");

// ---- what is kept

/** The first line of a file of answers. Another prompt makes another auditor. */
interface Head { auditor: string; prompt: string; asked: string; price?: Price }
const PROMPT = createHash("sha256").update(JSON.stringify([VERIFIER_PROMPT, OUTPUT])).digest("hex");

/** Without a last line that was not written to its end. */
export function readAnswers(file: string): { head: Head; replies: Reply[]; whole: string } {
  const text = readFileSync(file, "utf8");
  const whole = text.slice(0, text.lastIndexOf("\n") + 1);
  const [head, ...replies] = whole.split("\n").filter(Boolean).map((line) => JSON.parse(line) as unknown);
  if (!head) throw new Usage(`${file} holds no answers`);
  return { head: head as Head, replies: [...new Map((replies as Reply[]).map((reply) => [reply.id, reply])).values()], whole };
}

/** Everything that was answered, from this run and those before it. */
export class Kept {
  readonly replies = new Map<string, Reply>();
  readonly #file: string | undefined;

  constructor({ name, price }: Chosen, folder: string | undefined) {
    if (folder === undefined) return;
    this.#file = join(folder, `${name.replaceAll(/[^A-Za-z0-9.-]+/g, "_")}.jsonl`);
    mkdirSync(folder, { recursive: true });
    if (!existsSync(this.#file)) {
      const head: Head = { auditor: name, prompt: PROMPT, asked: new Date().toISOString().slice(0, 10), ...(price && { price }) };
      writeFileSync(this.#file, `${JSON.stringify(head)}\n`);
      return;
    }
    const { head, replies, whole } = readAnswers(this.#file);
    if (head.auditor !== name || head.prompt !== PROMPT) throw new Usage(`${this.#file} holds answers to other questions: the prompt has changed since. Choose another folder.`);
    writeFileSync(this.#file, whole);
    for (const reply of replies) if (reply.verdict !== "none") this.replies.set(reply.id, reply);
  }

  add(reply: Reply): void {
    this.replies.set(reply.id, reply);
    if (this.#file !== undefined) appendFileSync(this.#file, `${JSON.stringify(reply)}\n`);
  }
}

// ---- asking

export interface Run { readonly items: readonly Item[]; readonly kept: Kept; readonly price?: Price; readonly budget?: number; readonly atOnce?: number; readonly tell?: (done: number, of: number) => void }

/** Asks what is missing. Resolves to the reason why not everything was asked, if there is one. */
export function complete(auditor: Auditor, { items, kept, price, budget, atOnce, tell }: Run): Promise<string | undefined> {
  const missing = items.filter(({ id }) => !kept.replies.has(id));
  let [spent, done] = [0, 0];
  return askAll(auditor, missing, {
    ...(atOnce !== undefined && { atOnce }),
    keep(reply) {
      kept.add(reply);
      spent += costOf(reply.usage, price) ?? 0;
      tell?.(done += 1, missing.length);
    },
    // Sums of floating numbers may stay a little below.
    enough: () => (budget !== undefined && spent >= budget - 1e-9 ? `the budget of ${budget} USD is spent` : undefined),
  });
}

/** About four characters make a token of English. What the model thinks and writes is known only afterwards. */
function estimate({ name, config, price }: Chosen, items: readonly Item[]): string {
  const input = Math.round(items.reduce((sum, item) => sum + VERIFIER_PROMPT.length + questionText({ ...item, fragments: [], inputs: [], sources: [] }, "0".repeat(16)).length, 0) / 4);
  const cost = costOf({ input, output: 0, cacheRead: 0, cacheWrite: 0 }, price);
  const most = costOf({ input: 0, output: MAX_OUTPUT, cacheRead: 0, cacheWrite: 0 }, price);
  return [
    `${name}: ${items.length} questions, ${items.filter(({ isRight }) => !isRight).length} about wrong statements and ${items.filter(({ isRight }) => isRight).length} about right ones`,
    !config ? "It runs on this machine and costs nothing." : cost === null ? `About ${input} tokens in. Nobody has said what they cost.` : `About ${input} tokens in, ${cost.toFixed(2)} USD. What it thinks and writes comes on top, at most ${most!.toFixed(2)} USD for a question; --budget sets a limit.`,
  ].join("\n");
}

/** The small model, started as the server starts it. */
async function startLocal(): Promise<{ checker: Pick<CheckerPort, "score">; close(): Promise<void> }> {
  const { LocalChecker, detectSandbox, findPython } = await import("../../packages/workers/src/index.ts");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = process.env.KERAIA_CHECKER_MODEL;
  if (!dir) throw new Usage("KERAIA_CHECKER_MODEL has to name the folder with the weights of the small model");
  const python = await findPython(process.env.KERAIA_CHECKER_PYTHON ?? process.env.KERAIA_PYTHON ?? join(import.meta.dirname, "../../py/.venv/bin/python"));
  const status = await detectSandbox(python);
  const [sandbox, project] = [status.active ? status.sandbox : null, mkdtempSync(join(tmpdir(), "keraia-auditor-"))];
  const checker = new LocalChecker({ project, python, sandbox, model: "factcg-deberta-v3-large", dir });
  return { checker, async close() { await checker.close(); sandbox?.close(); rmSync(project, { recursive: true, force: true }); } };
}

const positive = (name: string, text: string | undefined): number | undefined => {
  if (text === undefined) return undefined;
  const value = Number(text);
  if (!(value > 0) || (name !== "budget" && !Number.isInteger(value))) throw new Usage(`--${name} has to be a number above zero`);
  return value;
};

/** Everything after the command itself. Returns the exit code. */
export async function main(args: readonly string[], print: (text: string) => void = console.log): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...args], allowPositionals: true,
    options: { project: { type: "string" }, out: { type: "string" }, each: { type: "string" }, only: { type: "string" }, budget: { type: "string" }, "at-once": { type: "string" }, dry: { type: "boolean" }, show: { type: "boolean" } },
  });
  const [each, only, budget, atOnce] = [positive("each", values.each), values.only?.split(",") as Kind[] | undefined, positive("budget", values.budget), positive("at-once", values["at-once"])];
  const strange = only?.filter((kind) => !KINDS.includes(kind)) ?? [];
  if (strange.length > 0) throw new Usage(`There is no kind ${strange.join(", ")}. There are ${KINDS.join(", ")}.`);
  const itemsOf = (chosen: Chosen) => questions({ ...(each !== undefined && { each }), only: kindsFor(chosen, only) });

  if (values.show) {
    if (positionals.length === 0) throw new Usage("--show needs files of answers");
    const present = questions({ each: Number.MAX_SAFE_INTEGER });
    const all = positionals.map((file) => {
      const { head, replies } = readAnswers(file);
      const answered = new Set(replies.map(({ id }) => id));
      const items = present.filter(({ id }) => answered.has(id));
      return { name: `${head.auditor} (${head.asked})`, found: figures(items, replies, head.price), isOld: head.prompt !== PROMPT, changed: answered.size - items.length };
    });
    print(all.length === 1 ? report(all[0]!.name, all[0]!.found) : comparison(all));
    for (const { name, isOld, changed } of all) {
      if (isOld) print(`${name} was asked with another prompt than that of today.`);
      if (changed > 0) print(`${name}: ${changed} answers belong to questions that have changed since. They are left out.`);
    }
    return 0;
  }

  if (positionals.length > 1) throw new Usage("Name one model at a time");
  const chosen = choose(positionals[0], values.project);
  const items = itemsOf(chosen);
  if (budget !== undefined && !chosen.price) throw new Usage(`Nobody has said what ${chosen.name} costs, so --budget cannot hold. A price can stand in its entry in keraia.toml.`);
  if (values.dry) {
    print(estimate(chosen, items));
    return 0;
  }
  const provider = chosen.config && createProvider(chosen.config);
  const kept = new Kept(chosen, values.out);
  const local = provider ? undefined : await startLocal();
  const start = performance.now();
  let reason: string | undefined;
  try {
    reason = await complete(provider ? modelAuditor(provider) : localAuditor(local!.checker, chosen.limits!), {
      items, kept, ...(chosen.price && { price: chosen.price }), ...(budget !== undefined && { budget }), ...(atOnce !== undefined && { atOnce }),
      tell: (done, of) => { if (done % 25 === 0 || done === of) console.error(`${done} of ${of}, ${Math.round((performance.now() - start) / 1_000)} s`); },
    });
  } finally {
    await local?.close();
  }
  const found = figures(items, [...kept.replies.values()], chosen.price);
  print(report(chosen.name, found));
  if (reason !== undefined) print(`Not everything was asked: ${reason}`);
  return reason === undefined && found.unanswered === 0 ? 0 : 1;
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof Usage || error instanceof ProviderConfigError || (error as { code?: string }).code?.startsWith("ERR_PARSE_ARGS"))) throw error;
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
