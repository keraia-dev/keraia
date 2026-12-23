// SPDX-License-Identifier: AGPL-3.0-only

// What a person could choose on this machine. It looks which variables are set, asks the servers on this machine for
// their models, and looks for programs without starting them. It never asks a service outside, except in `listModels`.

import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { Failure, httpFailure, readKey, redactor } from "../failure.ts";
import { isThisComputer, plainFetch } from "../http.ts";
import { type Time, systemTime } from "../time.ts";
import type { ModelConfig, ProviderFailure } from "../types.ts";
import { configProblem, destinationOf, needsNoKey } from "./resolve.ts";
import { SERVICES, type Service, serviceOf } from "./services.ts";

type Environment = Record<string, string | undefined>;

/** `ready`: the variable is set, or the server answers. Whether a key is accepted shows only in a request. */
export type State = "ready" | "key_missing" | "address_missing" | "not_running" | "no_answer" | "not_installed" | "not_checked";

export interface LocalModel {
  id: string;
  /** Some servers on this machine pass a model on. */
  runsOn: "this_computer" | "elsewhere" | "unknown";
  /** Ollama says that the model was made to call tools. The entry can then declare `capabilities = { tools = true }`. */
  tools?: true;
}

export interface Availability {
  service: string;
  state: State;
  /** For a server on this machine that answers. */
  models?: LocalModel[];
  /** Where it answered, if not at its usual address: an entry needs this as `base_url`. */
  address?: string;
}

export interface LookOptions {
  env?: Environment;
  /** Where the servers of this machine listen, by service, if not where they usually do. The first is the usual one. */
  addresses?: Readonly<Record<string, string | readonly string[]>>;
  /** For everything that is asked: all of it is asked at the same time. */
  waitMs?: number;
  time?: Time;
}

export function available({ env = process.env, addresses = {}, waitMs = 1_000, time = systemTime }: LookOptions = {}): Promise<Availability[]> {
  return Promise.all(SERVICES.map(async (service): Promise<Availability> => {
    const { id, kind, ways, program } = service;
    if (kind === "agent") return { service: id, state: isInstalled(program!, env) ? "not_checked" : "not_installed" };
    if (kind === "local") return { service: id, ...await findLocal(id, [addresses[id] ?? [ways[0]!.address!, ways[0]!.address!.replace("127.0.0.1", "[::1]")]].flat(), waitMs, time) };
    if (!hasKey(service, service.keyVariable!, env)) return { service: id, state: "key_missing" };
    return { service: id, state: ways[0]!.address === null ? "address_missing" : "ready" };
  }));
}

/** The state of an entry under [models], as far as it shows without asking anybody. */
export function stateOf(config: ModelConfig, env: Environment = process.env): State {
  const problem = configProblem(config);
  if (problem) return problem.setting === "base_url" ? "address_missing" : "not_checked";
  const service = config.service === undefined ? undefined : serviceOf(config.service);
  if (service?.kind === "local" || config.provider.endsWith("-cli")) return "not_checked";
  const { variable } = destinationOf(config);
  return variable === undefined || hasKey(service, variable, env) ? "ready" : "key_missing";
}

function hasKey(service: Service | undefined, variable: string, env: Environment): boolean {
  if (!env[variable]) return needsNoKey(service?.id);
  try {
    readKey(env, variable);
    return true;
  } catch {
    return false;
  }
}

function isInstalled(program: string, env: Environment): boolean {
  return (env["PATH"] ?? "").split(delimiter).filter(isAbsolute).some((folder) => {
    try {
      accessSync(join(folder, program), constants.X_OK);
      return statSync(join(folder, program)).isFile();
    } catch {
      return false;
    }
  });
}

type Found = Pick<Availability, "state" | "models" | "address">;

/** Some servers listen at one of the two addresses of this computer only. */
async function findLocal(id: string, addresses: readonly string[], waitMs: number, time: Time): Promise<Found> {
  const answers = await Promise.all(addresses.map((address) => askLocal(id, address, waitMs, time)));
  const at = answers.findIndex(({ state }) => state === "ready");
  if (at > 0) return { ...answers[at]!, address: addresses[at]! };
  return answers[at] ?? answers.find(({ state }) => state === "no_answer") ?? { state: "not_running" };
}

async function askLocal(id: string, address: string, waitMs: number, time: Time): Promise<Found> {
  const ollama = id === "ollama";
  try {
    const body = await getJson(ollama ? new URL("/api/tags", address).href : `${address.replace(/\/$/, "")}/models`, {}, waitMs, time);
    const models = ollama
      ? named(body, "models", "name")?.map(({ name, entry }): LocalModel => ({ id: name, runsOn: entry["remote_host"] || entry["remote_model"] ? "elsewhere" : "this_computer", ...(Array.isArray(entry["capabilities"]) && entry["capabilities"].includes("tools") && { tools: true }) }))
      : named(body, "data", "id")?.map(({ name }): LocalModel => ({ id: name, runsOn: "unknown" }));
    // Something else listens there.
    return models ? { state: "ready", models } : { state: "not_running" };
  } catch (error) {
    return { state: error instanceof Failure && error.failure.kind === "timeout" ? "no_answer" : "not_running" };
  }
}

export type ModelList = { ok: true; models: string[] } | { ok: false; failure: ProviderFailure };

/** The names in the service's own list. This sends the key to the service, so only on the word of a person. */
export async function listModels(written: ModelConfig, { env = process.env, waitMs = 15_000, time = systemTime }: Omit<LookOptions, "addresses"> = {}): Promise<ModelList> {
  // A key belongs to the address of its service, also when somebody only wants a list.
  const problem = configProblem(written);
  if (problem) return { ok: false, failure: new Failure("invalid_request", problem.message).failure };
  const { provider } = written;
  const { address, variable } = destinationOf(written);
  if (address === undefined) return { ok: false, failure: new Failure("invalid_request", "a client of a vendor has no list that can be asked for").failure };
  let key: string | undefined;
  try {
    if (variable !== undefined && !(needsNoKey(written.service) && !env[variable])) key = readKey(env, variable);
    const root = address.replace(/\/$/, "");
    const auth: Record<string, string> = key === undefined ? {} : provider === "anthropic" ? { "x-api-key": key, "anthropic-version": "2023-06-01" } : provider === "gemini" ? { "x-goog-api-key": key } : { authorization: `Bearer ${key}` };
    const body = await getJson(provider === "anthropic" ? `${root}/v1/models?limit=1000` : provider === "gemini" ? `${root}/models?pageSize=1000` : `${root}/models`, auth, waitMs, time, key);
    const models = provider === "gemini" ? named(body, "models", "name")?.map(({ name }) => name.replace(/^models\//, "")) : named(body, "data", "id")?.map(({ name }) => name);
    if (!models) throw new Failure("malformed_output", "the service answers, but not with a list of models");
    return { ok: true, models };
  } catch (error) {
    const failed = error instanceof Failure ? error : new Failure(error instanceof Error && error.name === "ProviderConfigError" ? "auth" : "transport", error instanceof Error && error.name === "ProviderConfigError" ? error.message : "no connection to the service");
    return { ok: false, failure: failed.failure };
  }
}

/** The longest list of a service has a megabyte. On this computer that is the most that is read, because anything may listen there. */
const tokensOf = (url: string): number => (isThisComputer(new URL(url)) ? 0 : 15_000);

async function getJson(url: string, auth: Record<string, string>, waitMs: number, time: Time, key?: string): Promise<unknown> {
  const controller = new AbortController();
  const cancel = time.after(waitMs, () => controller.abort());
  try {
    const response = await plainFetch(auth, tokensOf(url), () => {})(url, { headers: { accept: "application/json" }, signal: controller.signal });
    const body = await response.json().catch((error: unknown) => { if (controller.signal.aborted) throw error; }) as { error?: { code?: unknown; message?: unknown } } | undefined;
    if (response.ok) return body;
    const { code, message } = body?.error ?? {};
    throw httpFailure(response.status, typeof code === "string" ? [code] : [], typeof message === "string" ? message : "no reason given", redactor(key), response.headers, time.now());
  } catch (error) {
    if (controller.signal.aborted) throw new Failure("timeout", `no answer within ${waitMs} ms`);
    throw error;
  } finally {
    cancel();
  }
}

type Entry = Record<string, unknown>;

/** The entries of a list that all have a name, or nothing if this is no such list. */
function named(body: unknown, list: string, field: string): { name: string; entry: Entry }[] | undefined {
  const entries = (body as Record<string, unknown> | null | undefined)?.[list];
  if (!Array.isArray(entries)) return undefined;
  const found = (entries as (Entry | null)[]).flatMap((entry) => (typeof entry?.[field] === "string" ? [{ name: entry[field], entry }] : []));
  return found.length === entries.length ? found : undefined;
}
