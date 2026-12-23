// SPDX-License-Identifier: AGPL-3.0-only

// The way to the registries. All tools and imports share one client, because the registries count requests by machine.

import type { FetchOutcome, FetchRequest, Net } from "@keraia/kernel/net";
import { readAnswer } from "@keraia/kernel/registry";
import type { FetchReason, ProjectConfig, RegistryName } from "@keraia/schema";
import { RegistryClient } from "@keraia/sources";
import type { Clock, Lifecycle } from "../../ports.ts";

export interface RegistryKeys {
  /** The person's address for the polite pools, if the settings have one. Sent and never recorded. */
  readonly contact?: string | undefined;
  readonly openalex?: string | undefined;
  readonly semanticScholar?: string | undefined;
}

/** A variable of the environment that the settings name. An empty name means that there is none. */
export const secretOf = (name: string, env: NodeJS.ProcessEnv = process.env): string | undefined => (name === "" ? undefined : env[name] || undefined);
export const registryKeys = ({ sources }: Pick<ProjectConfig, "sources">): RegistryKeys =>
  ({ contact: sources.contact_email || undefined, openalex: secretOf(sources.openalex_api_key_env), semanticScholar: secretOf(sources.s2_api_key_env) });

const MINUTE = 60_000;
/** A client keeps every answer it got. After this time a question is asked again; the cache of `net` knows which answers are still good. */
const LIFETIME = 10 * MINUTE;
/** A client keeps silence as well. A registry that was down may be asked again after this time. */
const REST = MINUTE;

const HOSTS: Readonly<Record<string, string>> = {
  "api.crossref.org": "crossref", "api.datacite.org": "datacite", "api.openalex.org": "openalex", "dblp.org": "dblp", "api.dblp.org": "dblp", "doi.org": "doi.org",
  "export.arxiv.org": "arxiv", "oaipmh.arxiv.org": "arxiv", "api.semanticscholar.org": "semantic_scholar",
};
const OUTAGES: Partial<Record<FetchReason, "throttled" | "unreachable" | "offline">> = {
  rate_limited: "throttled", server_error: "unreachable", connection: "unreachable", dns: "unreachable", timeout: "unreachable", offline: "offline",
};

export class Registries {
  readonly #ports: { net: Net; clock: Clock; life: Pick<Lifecycle, "upstream"> };
  readonly #keys: RegistryKeys;
  readonly #states = new Map<string, string>();
  #client: RegistryClient | undefined;
  #made = 0;
  #silentAt: number | undefined;

  constructor(ports: { net: Net; clock: Clock; life: Pick<Lifecycle, "upstream"> }, keys: RegistryKeys) {
    this.#ports = ports;
    this.#keys = keys;
  }

  /** The client for one piece of work. Do not keep it: the next piece may get another one. */
  client(): RegistryClient {
    const { clock } = this.#ports;
    const now = clock.monotonic();
    if (this.#client && now - this.#made < LIFETIME && (this.#silentAt === undefined || now - this.#silentAt < REST)) return this.#client;
    this.#made = now;
    this.#silentAt = undefined;
    const { contact, openalex, semanticScholar } = this.#keys;
    return this.#client = new RegistryClient({
      net: { fetch: (url, request) => this.#fetch(url, request) },
      contact, openalexKey: openalex, semanticScholarKey: semanticScholar, now: () => clock.now(), sleep: (ms) => new Promise((resolve) => { clock.after(ms, () => { resolve(undefined); }); }),
    });
  }

  async #fetch(url: string, request: FetchRequest): Promise<FetchOutcome> {
    const name = HOSTS[new URL(url).hostname];
    const { net } = this.#ports;
    let outcome = await net.fetch(url, request);
    if (name === undefined) return outcome;
    // The cache takes every body with status 200 and the right type, also half a JSON from a server in trouble. That is no
    // answer, and it must not be the last word for a month.
    if (outcome.record.cached && !isReadable(name, outcome)) outcome = await net.fetch(url, { ...request, maxAgeMs: 0 });
    return this.#watched(name, isNonsense(name, outcome) ? silenceOf(outcome.record) : outcome);
  }

  /** Clients see which registry does not answer (LIFE), and only when that changes. */
  #watched(name: RegistryName, outcome: FetchOutcome): FetchOutcome {
    const silent = outcome.outcome === "undetermined";
    if (outcome.record.cached || (silent && outcome.reason === "aborted")) return outcome;
    if (silent) this.#silentAt ??= this.#ports.clock.monotonic();
    const outage = silent ? OUTAGES[outcome.reason] : undefined;
    if (silent && outage === undefined) return outcome;
    if (this.#states.get(name) !== outage) {
      this.#ports.life.upstream("registry", name, outage === undefined ? null : { state: outage });
      if (outage === undefined) this.#states.delete(name);
      else this.#states.set(name, outage);
    }
    return outcome;
  }
}

/** What stands in every answer to the questions that the kernel does not read itself: where a copy is, under which license, an abstract, a search there. */
const FORM: Partial<Record<RegistryName, string>> = { openalex: "id", crossref: "message", semantic_scholar: "total" };

function isReadable(registry: RegistryName, outcome: FetchOutcome): boolean {
  if (outcome.outcome === "undetermined") return false;
  const answer = readAnswer({ registry, fetch: outcome.record }, outcome.bytes);
  return answer ? answer.silence === undefined : !isNonsense(registry, outcome);
}

/** JSON that answers none of these questions. The kernel says of its own ones what it could not read, and keeps it as evidence. */
function isNonsense(registry: RegistryName, outcome: FetchOutcome): boolean {
  if (outcome.outcome === "undetermined" || !outcome.record.contentType?.includes("json") || readAnswer({ registry, fetch: outcome.record }, outcome.bytes)) return false;
  try {
    const said: unknown = JSON.parse(new TextDecoder().decode(outcome.bytes));
    const field = FORM[registry];
    return typeof said !== "object" || said === null || (outcome.outcome === "ok" && field !== undefined && !Object.hasOwn(said, field));
  } catch {
    return true;
  }
}

/** Whoever asked has got no answer, also not "there is no open copy", and may ask again (SRC-03). */
function silenceOf({ method, url, accept, at, redirects, cached, ...rest }: FetchOutcome["record"]): FetchOutcome {
  const reason = "content_type";
  return { outcome: "undetermined", reason, record: { method, url, ...(accept !== undefined && { accept }), at, redirects, cached, outcome: "undetermined", reason, ...(rest.status !== undefined && { status: rest.status }) } };
}

/** Ends with the work, also when whoever does the work cannot be told to stop. What it was asked for goes on unseen and harms nobody. */
export function unlessAborted<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(signal.reason as Error);
  }
  return new Promise((resolve, reject) => {
    const abort = () => { reject(signal.reason as Error); };
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => { signal.removeEventListener("abort", abort); });
  });
}
