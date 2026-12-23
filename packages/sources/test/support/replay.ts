// SPDX-License-Identifier: AGPL-3.0-only

// Registries that answer from recorded records. A record is kept per DOI or per title and not per
// URL, so the replay works however the client groups its questions; the lists around the records
// are rebuilt in the form each registry uses.

import { readFileSync } from "node:fs";
import { type Question, questionOf, requestFor } from "@keraia/kernel/registry";
import type { RegistryName } from "@keraia/schema";
import type { Reply } from "./net.ts";

export type Recorded =
  /** One DOI, short DOI or ID of OpenAlex: the record as the registry sent it, or `null` for "there is none". */
  | { question: Question; item: unknown }
  | { question: Question; body: unknown; type: string }
  /** The registry never answered while the corpus was recorded. */
  | { question: Question; status: number };

export const keyOf = (question: Question): string => JSON.stringify(Object.entries(question).sort());
/** A question about several DOIs, one by one. */
export const unitsOf = (question: Question): Question[] => ("dois" in question ? question.dois.map((doi) => ({ ...question, dois: [doi] })) : [question]);

export function readRecorded(path: string): Map<string, Recorded> {
  const lines = readFileSync(path, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Recorded);
  return new Map(lines.map((line) => [keyOf(line.question), line]));
}

const HOSTS: Record<string, RegistryName> = { "api.crossref.org": "crossref", "api.datacite.org": "datacite", "api.openalex.org": "openalex", "api.dblp.org": "dblp", "doi.org": "doi.org", "export.arxiv.org": "arxiv", "oaipmh.arxiv.org": "arxiv" };
const ACCEPT = ["application/json", "application/vnd.citationstyles.csl+json", "application/atom+xml", "text/xml"];

export function questionAt(url: string): Question | undefined {
  const registry = HOSTS[new URL(url).host];
  for (const accept of ACCEPT) {
    const question = registry && questionOf({ registry, fetch: { method: "GET", url, accept, at: "", redirects: [], cached: false, outcome: "undetermined", reason: "offline" } });
    if (question) return question;
  }
  return undefined;
}

/** `asked` collects the questions, one DOI at a time; registries that are `down` hear none. */
export function replay(recorded: ReadonlyMap<string, Recorded>, asked: Question[] = [], down: readonly RegistryName[] = []): (url: string) => Reply {
  const failure = (status: number): Reply => ({ status, type: "text/html", body: "<html>" });
  return (url) => {
    const question = questionAt(url);
    if (!question) throw new Error(`not a question of the kernel: ${url}`);
    if (down.includes(requestFor(question).registry)) return failure(503);
    const units = unitsOf(question);
    asked.push(...units);
    const found = units.map((unit) => recorded.get(keyOf(unit)));
    // One DOI that nobody answered for does not silence the others: the client asks again in smaller groups.
    const failed = found.find((one) => !one || "status" in one);
    if (failed !== undefined || found.includes(undefined)) return failure(found.length > 1 ? 400 : (failed as { status: number } | undefined)?.status ?? 503);
    const [first] = found as [Recorded];
    if ("body" in first) return { type: first.type, body: typeof first.body === "string" ? first.body : JSON.stringify(first.body) };
    const items = found.map((one) => (one as { item: unknown }).item);
    if (question.ask === "alias") return items[0] === null ? { status: 404, body: JSON.stringify({ responseCode: 100, handle: question.doi }) } : { body: JSON.stringify(items[0]) };
    if (question.ask === "openalex" || (question.ask === "dois" && question.registry === "openalex")) return items[0] === null ? { status: 404, body: JSON.stringify({ error: "Not Found" }) } : { body: JSON.stringify(items[0]) };
    // Two DOIs of one work are one record.
    const known = [...new Map(items.filter((item) => item !== null).map((item) => [JSON.stringify(item), item])).values()];
    return { body: JSON.stringify(question.ask === "agency" ? items
      : question.ask === "dois" && question.registry === "crossref" ? { status: "ok", "message-type": "work-list", message: { "total-results": known.length, items: known } } : { data: known, meta: { total: known.length } }) };
  };
}
