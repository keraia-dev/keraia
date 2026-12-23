// SPDX-License-Identifier: AGPL-3.0-only

// Makes models.json from a copy of https://models.dev/api.json (MIT) that somebody has downloaded:
//   bun packages/providers/src/catalog/snapshot.ts api.json <commit of the models.dev repository> <date>
// It prints the hash for facts.ts. Nothing here or elsewhere in the catalogue asks models.dev itself.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Effort } from "../types.ts";
import type { ModelFacts } from "./facts.ts";
import { SERVICES } from "./services.ts";

interface Listed {
  name: string;
  status?: string;
  tool_call?: boolean;
  structured_output?: boolean;
  temperature?: boolean;
  reasoning_options?: { type: string; values?: string[] }[];
  limit: { context: number; output: number };
  modalities?: { output?: string[] };
  cost?: { input?: number; output?: number };
  provider?: { npm?: string };
}
type Listing = Record<string, { models: Record<string, object> }>;

const EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max"] satisfies Effort[];

/** What the catalogue uses of the listing. What it does not say stays out. */
export function trimmed(listing: Listing, services: readonly string[]): Record<string, Record<string, ModelFacts>> {
  return Object.fromEntries(services.filter((id) => Object.hasOwn(listing, id)).map((id) => [id, Object.fromEntries(
    Object.entries(listing[id]!.models as Record<string, Listed>).filter(([, model]) => usable(model)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, model]) => [name, factsIn(model)]),
  )]));
}

const usable = ({ status, modalities, limit }: Listed): boolean => status !== "deprecated" && modalities?.output?.includes("text") === true && limit.context > 0 && limit.output > 0;

function factsIn({ name, limit, tool_call, structured_output, temperature, reasoning_options = [], cost, provider }: Listed): ModelFacts {
  const efforts = reasoning_options.filter(({ type }) => type === "effort").flatMap(({ values = [] }) => values.filter((value) => EFFORTS.includes(value))) as Effort[];
  return {
    name, context: limit.context, output: limit.output, ...(tool_call && { tools: true as const }), ...(structured_output && { schema: true as const }), ...(temperature && { temperature: true as const }),
    ...(efforts.length > 0 && { efforts }), ...(cost?.input !== undefined && cost.output !== undefined && { price: [String(cost.input), String(cost.output)] as const }), ...(provider?.npm && { by: provider.npm }),
  };
}

/** One model per line, so that a new snapshot can be read as a difference. */
function written(services: Record<string, Record<string, ModelFacts>>, head: object): string {
  const lines = Object.entries(services).map(([id, models]) => `    ${JSON.stringify(id)}: {\n${Object.entries(models).map(([name, facts]) => `      ${JSON.stringify(name)}: ${JSON.stringify(facts)}`).join(",\n")}\n    }`);
  return `{\n  "from": ${JSON.stringify(head)},\n  "services": {\n${lines.join(",\n")}\n  }\n}\n`;
}

if (import.meta.main) {
  const [file, commit, date] = process.argv.slice(2);
  if (!file || !commit || !date) throw new Error("usage: snapshot.ts <api.json> <commit> <date>");
  const bytes = readFileSync(file);
  const head = { source: "https://models.dev/api.json", license: "MIT", copyright: "Copyright (c) 2025 models.dev", commit, date, original_sha256: createHash("sha256").update(bytes).digest("hex") };
  const text = written(trimmed(JSON.parse(bytes.toString("utf8")) as Listing, SERVICES.map(({ id }) => id)), head);
  writeFileSync(join(import.meta.dirname, "models.json"), text);
  console.log(createHash("sha256").update(text).digest("hex"));
}
