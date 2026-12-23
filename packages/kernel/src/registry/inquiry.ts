// SPDX-License-Identifier: AGPL-3.0-only

import type { CheckReason, RegistryResponse } from "@keraia/schema";
import type { Answer } from "./answers.ts";
import type { DoiRegistry, Question } from "./questions.ts";
import { type WorkRecord, sourceIdOf } from "./work.ts";

const HALF_A_YEAR = 183 * 24 * 3_600_000;
const keysOf = (question: Question): string[] => (question.ask === "agency" ? question.dois.map((doi) => `agency ${doi}`) : question.ask === "dois" ? question.dois.map((doi) => `${question.registry} ${doi}`) : [JSON.stringify(Object.entries(question).sort())]);

/** An answer counts more than silence, a later one more than an earlier one. The rest only makes the order total: which answer counts must not depend on who reads them. */
const rankOf = ({ silence, response }: Answer): string => {
  const record = response.fetch;
  return [silence === undefined ? 1 : 0, record.at, record.url, record.outcome === "undetermined" ? "" : record.sha256].join(" ");
};

/** All recorded answers of a check or a run, by what was asked. */
export class Answers {
  readonly #byKey = new Map<string, Answer>();

  constructor(answers: Iterable<Answer> = []) { for (const answer of answers) this.add(answer); }

  add(answer: Answer): void {
    for (const key of keysOf(answer.question)) {
      const known = this.#byKey.get(key);
      if (!known || rankOf(answer) >= rankOf(known)) this.#byKey.set(key, answer);
    }
  }

  /** `question` must be about a single DOI, if it is about DOIs. */
  get(question: Question): Answer | undefined { return this.#byKey.get(keysOf(question)[0]!); }
}

export type Lookup = { state: "found"; work: WorkRecord } | { state: "absent" } | { state: "silent"; reason: CheckReason } | { state: "open" };

/**
 * One derivation of one verdict. The derivation asks for what it needs; what is not recorded yet
 * becomes an open question, and what it looked at is the evidence of the verdict. The same code
 * therefore decides online what to ask next and repeats the verdict offline in `verify`.
 */
export class Inquiry {
  readonly #answers: Answers;
  readonly #used = new Set<Answer>();
  readonly #open: Question[] = [];

  constructor(answers: Answers) { this.#answers = answers; }

  ask(question: Question): Answer | undefined {
    const answer = this.#answers.get(question);
    if (answer) this.#used.add(answer);
    else this.#open.push(question);
    return answer;
  }

  doi(registry: DoiRegistry, doi: string): Lookup {
    return lookup(this.ask({ ask: "dois", registry, dois: [doi] }), doi);
  }

  /** The agency, `null` if the DOI does not exist. */
  agency(doi: string): { state: "known"; agency: string | null } | { state: "silent"; reason: CheckReason } | { state: "open" } {
    const answer = this.ask({ ask: "agency", dois: [doi] });
    if (!answer) return { state: "open" };
    const agency = answer.agencies.get(doi);
    return agency === undefined ? { state: "silent", reason: answer.silence ?? "registry_unavailable" } : { state: "known", agency };
  }

  history(id: string): Lookup {
    return lookup(this.ask({ ask: "arxiv-history", id }));
  }

  get open(): Question[] { return this.#open; }
  get evidence(): RegistryResponse[] { return [...new Set([...this.#used].map((answer) => answer.response))]; }
  /** Works up to this year are indexed by now: half a year before the newest answer. Judged by the answers and never by the clock of whoever verifies. */
  get indexedUntil(): number | undefined {
    const latest = [...this.#used].map((answer) => answer.response.fetch.at).sort().at(-1);
    return latest === undefined ? undefined : new Date(Date.parse(latest) - HALF_A_YEAR).getUTCFullYear() - 1;
  }
}

function lookup(answer: Answer | undefined, doi?: string): Lookup {
  if (!answer) return { state: "open" };
  if (answer.silence !== undefined) return { state: "silent", reason: answer.silence };
  const id = doi === undefined ? undefined : sourceIdOf(doi);
  const work = answer.works.find(({ ids }) => id === undefined || ids.includes(id)) ?? answer.works.find(({ covers }) => covers?.includes(id!));
  return work ? { state: "found", work } : answer.complete ? { state: "absent" } : { state: "silent", reason: "registry_unavailable" };
}
