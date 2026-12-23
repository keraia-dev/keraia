// SPDX-License-Identifier: AGPL-3.0-only

import type { FetchOutcome, FetchRequest, Net } from "@keraia/kernel/net";
import { Answers, type Question, isAwkward, readAnswer, requestFor } from "@keraia/kernel/registry";
import type { FetchReason, RegistryName } from "@keraia/schema";

export interface RegistryClientOptions {
  net: Net;
  /** The user's address for the polite pools. Sent only if the user configured it, and never recorded. */
  contact?: string | undefined;
  openalexKey?: string | undefined;
  semanticScholarKey?: string | undefined;
  /** Ask again even if a recent answer is cached: retractions at release. */
  fresh?: boolean;
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
}

/** Milliseconds between two requests; every registry gets one at a time. arXiv is paced by `net`. */
const PACE: Readonly<Record<string, number>> = { crossref: 1000, semantic_scholar: 1000, dblp: 500, datacite: 600, openalex: 100, "doi.org": 200 };
/** DOIs per request. DataCite needs seconds per record and gives up on long lists; OpenAlex gives away single records and sells lists. */
const PER_REQUEST: Readonly<Record<string, number>> = { "doi.org": 20, crossref: 20, datacite: 8, openalex: 1 };
/** Servers commonly refuse longer request lines than 8 KB; the encoded form of a DOI can triple its length. */
const MAX_DOI_CHARS = 2000;
const HOUR = 3_600_000;
const FAILURES_IN_A_ROW = 3;
const REST_MS = 60_000;
/** Registries turn anonymous users away for some seconds at a time. A check waits for its turn, a search of the user does not. */
const TURNED_AWAY_MS = 20_000;
const PATIENCE = 2;
const IS_OUTAGE: ReadonlySet<FetchReason> = new Set(["offline", "timeout", "dns", "connection", "rate_limited", "server_error", "content_type"]);
const TYPES: Readonly<Record<string, readonly string[]>> = {
  "application/json": ["application/json", "application/vnd.api+json"], "application/vnd.citationstyles.csl+json": ["application/vnd.citationstyles.csl+json", "application/json"],
  "application/atom+xml": ["application/atom+xml", "application/xml", "text/xml"], "text/xml": ["text/xml", "application/xml"],
};

interface Waiting extends PromiseWithResolvers<void> { question: Question }

/** Takes the kernel's questions to the registries, politely, and collects the answers. It decides nothing. */
export class RegistryClient {
  readonly answers = new Answers();
  readonly #options: RegistryClientOptions;
  readonly now: () => number;
  readonly #sleep: (ms: number) => Promise<unknown>;
  readonly #queues = new Map<RegistryName, Promise<unknown>>();
  readonly #waiting = new Map<RegistryName, Map<string, Waiting>>();
  readonly #serving = new Set<RegistryName>();
  readonly #lastRequest = new Map<RegistryName, number>();
  readonly #failures = new Map<string, { count: number; until: number }>();

  constructor(options: RegistryClientOptions) {
    this.#options = options;
    this.now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** Whether the registry failed so often that this question will not be asked for now. */
  gaveUp(question: Question): boolean {
    const failures = this.#failures.get(serviceOf(question));
    return failures !== undefined && failures.count >= FAILURES_IN_A_ROW && this.now() < failures.until;
  }

  /** Returns when every question has an answer, a recorded failure, or belongs to a registry that is down. */
  async ask(questions: readonly Question[]): Promise<void> {
    await Promise.all(questions.flatMap(apart).filter((question) => !this.answers.get(question)).map((question) => {
      const { registry } = requestFor(question);
      const waiting = this.#waiting.get(registry) ?? new Map<string, Waiting>();
      this.#waiting.set(registry, waiting);
      const key = JSON.stringify(question);
      const known = waiting.get(key);
      if (known) return known.promise;
      const added = { question, ...Promise.withResolvers<void>() };
      waiting.set(key, added);
      void this.#serve(registry, waiting);
      return added.promise;
    }));
  }

  /** Whatever is waiting when the turn comes goes into one request. */
  async #serve(registry: RegistryName, waiting: Map<string, Waiting>): Promise<void> {
    if (this.#serving.has(registry)) return;
    this.#serving.add(registry);
    while (waiting.size > 0) await this.#inTurn(registry, async () => {
      // Whoever got the last answer may have the next question already.
      await new Promise((resolve) => setImmediate(resolve));
      const batch = nextBatch([...waiting.values()].map(({ question }) => question));
      const asked = apart(batch).map((question) => JSON.stringify(question));
      try {
        await this.#send(batch);
        for (const key of asked) waiting.get(key)!.resolve();
      } catch (error) {
        for (const key of asked) waiting.get(key)!.reject(error);
      }
      for (const key of asked) waiting.delete(key);
    });
    this.#serving.delete(registry);
  }

  /** A request that is not a question of the kernel (Semantic Scholar, licenses), at the same pace and in the same queue. */
  fetch(registry: RegistryName, url: string, request: FetchRequest): Promise<FetchOutcome> {
    const { semanticScholarKey } = this.#options;
    const headers = registry === "semantic_scholar" && semanticScholarKey ? { privateHeaders: { "x-api-key": semanticScholarKey } } : {};
    return this.#inTurn(registry, () => this.#paced(registry, url, { ...request, ...headers }));
  }

  /** A document from wherever it lies; `net` paces the hosts. */
  download(url: string, request: FetchRequest): Promise<FetchOutcome> {
    const { net, signal } = this.#options;
    return net.fetch(url, { ...request, ...(signal && { signal }) });
  }

  #inTurn<T>(registry: RegistryName, job: () => Promise<T>): Promise<T> {
    const turn = (this.#queues.get(registry) ?? Promise.resolve()).then(job);
    this.#queues.set(registry, turn.catch(() => {}));
    return turn;
  }

  async #paced(registry: RegistryName, url: string, request: FetchRequest): Promise<FetchOutcome> {
    const wait = (this.#lastRequest.get(registry) ?? -Infinity) + (PACE[registry] ?? 0) - this.now();
    if (wait > 0) await this.#sleep(wait);
    const outcome = await this.download(url, request);
    if (!outcome.record.cached) this.#lastRequest.set(registry, this.now());
    return outcome;
  }

  async #send(question: Question): Promise<void> {
    if (this.gaveUp(question) || this.#options.signal?.aborted) return;
    const { registry, url, accept } = requestFor(question);
    const request = { accept, ...this.#request(question, registry) };
    let outcome = await this.#paced(registry, url, request);
    const isTurnedAway = () => outcome.outcome === "undetermined" && outcome.reason === "rate_limited";
    // Without a status nothing was sent: the registry asked for more time than anybody waits.
    for (let i = 0; i < PATIENCE && question.ask !== "search" && isTurnedAway() && outcome.record.status !== undefined && !this.#options.signal?.aborted; i++) {
      await this.#sleep(TURNED_AWAY_MS);
      outcome = await this.#paced(registry, url, request);
    }
    if (outcome.outcome === "undetermined" && outcome.reason === "http_status" && (question.ask === "dois" || question.ask === "agency") && question.dois.length > 1) {
      const half = Math.ceil(question.dois.length / 2);
      for (const dois of [question.dois.slice(0, half), question.dois.slice(half)]) await this.#send({ ...question, dois });
      return;
    }
    const failed = outcome.outcome === "undetermined" && IS_OUTAGE.has(outcome.reason);
    const count = isTurnedAway() ? FAILURES_IN_A_ROW : failed ? (this.#failures.get(serviceOf(question))?.count ?? 0) + 1 : 0;
    this.#failures.set(serviceOf(question), { count, until: this.now() + REST_MS });
    this.#keep(registry, outcome);
  }

  #keep(registry: RegistryName, outcome: FetchOutcome): void {
    const answer = readAnswer({ registry, fetch: outcome.record }, outcome.outcome === "undetermined" ? undefined : outcome.bytes);
    if (answer) this.answers.add(answer);
  }

  /** Puts on record that these questions got no answer: requests that are called off before they are sent. */
  async concede(questions: readonly Question[]): Promise<void> {
    for (const question of questions.flatMap(apart)) {
      const { registry, url, accept } = requestFor(question);
      if (!this.answers.get(question)) this.#keep(registry, await this.#options.net.fetch(url, { accept, ...this.#request(question, registry), signal: AbortSignal.abort() }));
    }
  }

  #request(question: Question, registry: RegistryName): Omit<FetchRequest, "accept"> {
    const { contact, openalexKey, fresh } = this.#options;
    const privateParams = { ...(contact && (registry === "crossref" || registry === "openalex") && { mailto: contact }), ...(openalexKey && registry === "openalex" && { api_key: openalexKey }) };
    return { store: { class: "public" }, contentTypes: TYPES[requestFor(question).accept]!, privateParams, maxAgeMs: fresh ? 0 : isSearch(question) ? 24 * HOUR : 30 * 24 * HOUR, retries: isSearch(question) ? 1 : 2 };
  }
}

/** Registries limit searches long before they limit lookups, so these fail separately. */
const serviceOf = (question: Question): string => `${requestFor(question).registry} ${question.ask}`;

/** Questions about several DOIs, one by one. */
const apart = (question: Question): Question[] => (question.ask === "dois" || question.ask === "agency" ? question.dois.map((doi) => ({ ...question, dois: [doi] })) : [question]);

const isSearch = ({ ask }: Question): boolean => ask === "title" || ask === "search";

/** What to send next. Questions about DOIs go together, and the joined answer counts for each of them. Lookups go first: a search that is turned away blocks the host for everything behind it. */
function nextBatch(questions: readonly Question[]): Question {
  const first = questions.find((question) => !isSearch(question)) ?? questions[0]!;
  if (first.ask !== "dois" && first.ask !== "agency") return first;
  const isJoinable = (question: Question): question is typeof first => question.ask === first.ask && !(question.ask === "dois" && isAwkward(question.dois[0]!));
  if (!isJoinable(first)) return first;
  const dois: string[] = [];
  for (const question of questions.filter(isJoinable)) {
    if (dois.length >= PER_REQUEST[requestFor(first).registry]! || dois.join().length + question.dois[0]!.length > MAX_DOI_CHARS) break;
    dois.push(question.dois[0]!);
  }
  return { ...first, dois };
}

/** One derivation asks a few times. More than this is a mistake in it. */
const MAX_STEPS = 20;

/** Runs derivations side by side, each as fast as its own questions are answered, until they have none left or nobody is there to answer. `onProgress` gets the number of those that are through. */
export async function settle<T extends { open: Question[] }>(client: RegistryClient, derivations: readonly ((answers: Answers) => T)[], onProgress?: (settled: number) => void): Promise<T[]> {
  const results = derivations.map((derive) => derive(client.answers));
  const steps = derivations.map(() => 0);
  const report = () => onProgress?.(results.filter(({ open }) => open.length === 0).length);
  report();
  const askable = (i: number) => (steps[i]! < MAX_STEPS ? results[i]!.open.filter((question) => !client.gaveUp(question)) : []);
  for (;;) {
    // A registry that failed rests for a while. When the others are through, it may answer again.
    while (results.some((_, i) => askable(i).length > 0)) await Promise.all(derivations.map(async (derive, i) => {
      for (let questions = askable(i); questions.length > 0; questions = askable(i)) {
        steps[i]!++;
        await client.ask(questions);
        results[i] = derive(client.answers);
        if (results[i]!.open.length === 0) report();
      }
    }));
    // If not, its silence is put on record, and the other registries are asked for what they know.
    const left = [...derivations.keys()].filter((i) => results[i]!.open.length > 0 && steps[i]! < MAX_STEPS);
    if (left.length === 0) return results;
    await client.concede(left.flatMap((i) => results[i]!.open));
    for (const i of left) { steps[i]!++; results[i] = derivations[i]!(client.answers); }
    report();
  }
}
