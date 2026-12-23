// SPDX-License-Identifier: AGPL-3.0-only

// The tables of docs/providers.md, written from the entries: `bun packages/providers/test/catalog/page.ts` puts them in.

import { readFileSync, writeFileSync } from "node:fs";
import { SERVICES, type Service, type Terms, modelsOf, snapshotOrigin } from "../../src/index.ts";
import type { Recording } from "./local.ts";

export const PAGE = new URL("../../../../docs/providers.md", import.meta.url);

/** The server that answered, as its recording names it. */
const answered = (id: string) => (JSON.parse(readFileSync(new URL(`recorded/${id}.json`, import.meta.url), "utf8")) as Recording).version;
const row = (...cells: string[]) => `| ${cells.join(" | ")} |`;
const code = (text: string) => `\`${text}\``;
const RESTS = { live: "our own requests", recorded: "recorded answers", documentation: "documentation only" };
const TRAINING: Record<Terms["training"], string> = { yes: "yes", no: "no", opt_in: "only if you allow it", opt_out: "yes, unless you object", unknown: "not clear to us" };
const PEOPLE: Record<Terms["humanReview"], string> = { yes: "yes", no: "no", unknown: "not stated" };

const reach = ({ id, name, ways, keyVariable, keyPage, keyOptional, checked }: Service) => row(name, code(id), ways.map(({ provider }) => code(provider)).join(", "), keyVariable === null ? "none" : `[${code(keyVariable)}](${keyPage})${keyOptional ? " (optional)" : ""}`, String(Object.keys(modelsOf(id)).length || "–"), `[${checked.how === "live" ? "one request of ours, and documentation" : RESTS[checked.how]}](${checked.sources[0]}), ${checked.date}`);

function prices(): string[] {
  const shown: [service: string, model: string, page: string][] = [
    ["google", "gemini-helium", "https://aistudio.google.com/docs/pricing"], ["anthropic", "claude-opus-5-6", "https://platform.claude.com/docs/en/about-claude/pricing"], ["anthropic", "claude-sonnet-5-6", "https://platform.claude.com/docs/en/about-claude/pricing"],
    ["openai", "gpt-6.2-sol", "https://developers.openai.com/api/docs/pricing"], ["openai", "gpt-6-luna", "https://developers.openai.com/api/docs/pricing"],
  ];
  return shown.map(([service, model, page]) => { const [input, output] = modelsOf(service)[model]!.price!; return row(code(model), `$${input}`, `$${output}`, `[price page](${page}), ${snapshotOrigin.date}`); });
}

const withKey = SERVICES.filter(({ kind }) => kind !== "local" && kind !== "agent");
export const TABLES: Record<string, string> = {
  services: [row("Provider", "`service`", "`provider`", "Variable of the key", "Models listed", "Our entry rests on"), row("---", "---", "---", "---", "---", "---"), ...withKey.map(reach)].join("\n"),
  local: [row("Server", "`service`", "Usual address", "Our entry rests on"), row("---", "---", "---", "---"), ...SERVICES.filter(({ kind }) => kind === "local").map(({ id, name, ways, checked }) => row(name, code(id), code(ways[0]!.address!), `${checked.how === "live" ? `our own requests to ${answered(id)}` : `[${RESTS[checked.how]}](${checked.sources[0]})`}, ${checked.date}`))].join("\n"),
  terms: [row("Provider", "Plan", "Used for training", "Read by people", "In short"), row("---", "---", "---", "---", "---"), ...withKey.flatMap(({ name, terms }) => terms.map(({ plan, training, humanReview, note, source }) => row(name, plan === "any" ? "all" : plan, TRAINING[training], PEOPLE[humanReview], `${note} [Source](${source})`)))].join("\n"),
  notes: SERVICES.filter(({ note }) => note !== undefined).map(({ name, note }) => `- **${name}.** ${note}`).join("\n"),
  prices: [row("Model", "Input", "Output", "Source"), row("---", "---", "---", "---"), ...prices()].join("\n"),
};

export const withTables = (page: string): string => Object.entries(TABLES).reduce((text, [name, table]) => text.replace(new RegExp(`(<!-- ${name} -->\n)[\\s\\S]*?(<!-- /${name} -->)`), (_, open: string, close: string) => `${open}\n${table}\n\n${close}`), page);

if (import.meta.main) writeFileSync(PAGE, withTables(readFileSync(PAGE, "utf8")));
