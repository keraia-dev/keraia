// SPDX-License-Identifier: AGPL-3.0-only

import { setTimeout as delay } from "node:timers/promises";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import type { FetchReason, FetchRecord } from "@keraia/schema";
import { type BlobStore, KERNEL_VERSION, sha256, timestamp } from "../core/index.ts";
import { classifyAddress } from "./address.ts";
import { type AnsweredRecord, HttpCache, type OpenLabel } from "./cache.ts";
import { HostLimiter } from "./limiter.ts";
import { type Transport, type TransportResponse, createHttpTransport, resolveHost } from "./transport.ts";
import { type UrlRules, hostOf, isTrusted, refuseUrl, scrubUrl } from "./url.ts";

export interface NetOptions {
  blobs: BlobStore;
  /** Usually `.keraia/index/http`. Without it nothing is cached. */
  cacheDir?: string;
  /** Answer from the cache or report `offline`; never touch the network. */
  offline?: boolean;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>;
  resolve?: (host: string) => Promise<string[]>;
  transport?: Transport;
}

export interface FetchRequest {
  /** How to keep the body: a label for the blob store, or only its hash where the terms of a service forbid copies. */
  store: OpenLabel | "hash-only";
  accept?: string;
  /** Query parameters that are sent but never recorded: contact address, API keys. */
  privateParams?: Readonly<Record<string, string>>;
  /** Headers that are never recorded and do not follow a redirect to another origin. Lower-case names. */
  privateHeaders?: Readonly<Record<string, string>>;
  /** Media types that count as an answer. */
  contentTypes?: readonly string[];
  /** Accept a cached answer up to this age. Default 0: always ask the server. */
  maxAgeMs?: number;
  maxBytes?: number;
  /** For one attempt with its redirects, not counting the waits that politeness requires. */
  timeoutMs?: number;
  retries?: number;
  /** Permit plain http on port 80. */
  allowHttp?: boolean;
  /**
   * URL of a service from the user's configuration. Requests to this origin skip the scheme, port and
   * address rules. Must come from the configuration, never from a model, a page or a registry.
   */
  trustedOrigin?: string;
  signal?: AbortSignal;
}

/**
 * `not_found` means the server answered that there is no such resource. `undetermined` means nobody
 * knows: whoever derives a verdict from it can only say `inconclusive`.
 */
export type FetchOutcome =
  | { outcome: "ok" | "not_found"; record: AnsweredRecord; bytes: Uint8Array }
  | { outcome: "undetermined"; reason: FetchReason; record: FetchRecord; /** System error code, for messages only. */ detail?: string };

export interface Net {
  /** Network conditions are outcomes; only broken arguments and a failing disk throw. */
  fetch(url: string, request: FetchRequest): Promise<FetchOutcome>;
}

const MAX_REDIRECTS = 5;
const MAX_BYTES = 10_000_000;
const TIMEOUT_MS = 30_000;
const RETRIES = 2;
const BACKOFF_MS = 1000;
/** Longest `Retry-After` worth waiting for; beyond it the caller gets `rate_limited` at once. */
const MAX_BLOCK_MS = 30_000;
const TRANSIENT: ReadonlySet<FetchReason> = new Set(["dns", "connection", "truncated", "rate_limited", "server_error"]);
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** Ends an attempt without an answer. */
class Undetermined extends Error {
  readonly reason: FetchReason;
  readonly status: number | undefined;
  readonly final: boolean;

  constructor(reason: FetchReason, options: { status?: number; final?: boolean; cause?: unknown } = {}) {
    super(reason, { cause: options.cause });
    this.reason = reason;
    this.status = options.status;
    this.final = options.final ?? !TRANSIENT.has(reason);
  }
}

export function createNet(options: NetOptions): Net {
  const now = options.now ?? Date.now;
  return new GuardedNet({
    offline: false,
    now,
    sleep: (ms, signal) => delay(ms, undefined, { signal }),
    resolve: resolveHost,
    transport: createHttpTransport(),
    ...options,
  });
}

class GuardedNet implements Net {
  readonly #env: NetOptions & Required<Omit<NetOptions, "cacheDir">>;
  readonly #limiter: HostLimiter;
  readonly #cache: HttpCache | undefined;

  constructor(env: NetOptions & Required<Omit<NetOptions, "cacheDir">>) {
    this.#env = env;
    this.#limiter = new HostLimiter(env.now);
    this.#cache = env.cacheDir === undefined ? undefined : new HttpCache(env.cacheDir, env.blobs);
  }

  async fetch(input: string, request: FetchRequest): Promise<FetchOutcome> {
    const rules: UrlRules = { allowHttp: request.allowHttp ?? false, trustedOrigin: request.trustedOrigin === undefined ? undefined : new URL(request.trustedOrigin).origin };
    const scrub = (url: URL) => scrubUrl(url, request.privateParams ?? {}, rules);
    const redirects: { status: number; url: string }[] = [];
    const url = parse(input);
    const recorded = url && scrub(url);
    const common = { method: "GET" as const, url: recorded?.url ?? "invalid:", ...(request.accept !== undefined && { accept: request.accept }), redirects, cached: false };
    const undetermined = ({ reason, status, cause }: { reason: FetchReason; status?: number | undefined; cause?: unknown }): FetchOutcome => {
      const detail = (cause as { code?: unknown } | undefined)?.code;
      const record: FetchRecord = { ...common, at: timestamp(this.#env), outcome: "undetermined", reason, ...(status !== undefined && { status }) };
      return { outcome: "undetermined", reason, record, ...(typeof detail === "string" && { detail }) };
    };

    const refusal = url ? refuseUrl(url, rules) : "blocked_url";
    if (!url || refusal) return undetermined({ reason: refusal ?? "blocked_url" });

    // Two URLs that differ only in what was scrubbed would share an entry, so such answers are not cached.
    const cache = request.store === "hash-only" || recorded?.removed ? undefined : this.#cache;
    if (cache && request.store !== "hash-only" && request.maxAgeMs) {
      const now = this.#env.now();
      const hit = cache.get(common.url, request.accept, { from: now - request.maxAgeMs, to: now }, request.store);
      if (hit) return { outcome: hit.record.outcome, ...hit };
    }
    if (this.#env.offline) return undetermined({ reason: "offline" });

    for (let attempt = 0; ; attempt++) {
      redirects.length = 0;
      try {
        const { outcome, status, contentType, bytes } = await this.#attempt(withPrivateParams(url, request.privateParams ?? {}), request, rules, attempt, (hop, to) => redirects.push({ status: hop, url: scrub(to).url }));
        const body = request.store === "hash-only" ? undefined : this.#env.blobs.put(bytes, request.store);
        const record: AnsweredRecord = {
          ...common, at: timestamp(this.#env), outcome, status, ...(contentType !== undefined && { contentType }),
          sha256: sha256(bytes), bytes: bytes.length, ...(body && { body }),
        };
        cache?.put(record);
        return { outcome, record, bytes };
      } catch (error) {
        if (!(error instanceof Undetermined)) throw error;
        if (error.final || attempt >= (request.retries ?? RETRIES)) return undetermined(error);
        try {
          await this.#pause(BACKOFF_MS * 2 ** attempt, request.signal);
        } catch (stopped) {
          if (stopped instanceof Undetermined) return undetermined(stopped);
          throw stopped;
        }
      }
    }
  }

  /** One attempt: the request, its redirects and the body, within one time budget. */
  async #attempt(url: URL, request: FetchRequest, rules: UrlRules, attempt: number, onRedirect: (status: number, to: URL) => void) {
    let budget = request.timeoutMs ?? TIMEOUT_MS;
    let headers = { ...request.privateHeaders };
    for (let hop = 0; ; hop++) {
      const refusal = refuseUrl(url, rules);
      if (refusal) throw new Undetermined(refusal);
      const wait = this.#limiter.reserve(url.hostname, MAX_BLOCK_MS);
      if (wait === undefined) throw new Undetermined("rate_limited", { final: true });
      if (wait > 0) await this.#pause(wait, request.signal);

      const started = performance.now();
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(), Math.max(budget, 0));
      /** Names a foreign error: the request was stopped, or else what this step could not do. */
      const failed = (step: FetchReason) => (cause: unknown): never => {
        if (cause instanceof Undetermined) throw cause;
        throw new Undetermined(request.signal?.aborted ? "aborted" : timeout.signal.aborted ? "timeout" : step, { cause });
      };
      const signal = request.signal ? AbortSignal.any([request.signal, timeout.signal]) : timeout.signal;
      try {
        const address = await this.#address(url, rules, attempt, signal).catch(failed("dns"));
        const response = await raced(this.#env.transport({
          url, address, signal,
          headers: { "user-agent": `keraia/${KERNEL_VERSION}`, "accept-encoding": "identity", ...(request.accept !== undefined && { accept: request.accept }), ...headers },
        }), signal).catch(failed("connection"));

        const location = response.headers["location"];
        if (REDIRECTS.has(response.status) && location !== undefined) {
          if (hop >= MAX_REDIRECTS) throw new Undetermined("too_many_redirects", { status: response.status });
          const target = parse(location, url);
          if (!target) throw new Undetermined("blocked_url", { status: response.status });
          onRedirect(response.status, target);
          if (target.origin !== url.origin) headers = {};
          url = target;
          continue;
        }
        const outcome = this.#judge(response, url.hostname);
        const maxBytes = request.maxBytes ?? MAX_BYTES;
        const raw = await readBody(response, maxBytes, signal).catch(failed("connection"));
        const contentType = response.headers["content-type"] || undefined;
        if (outcome === "ok" && request.contentTypes && !request.contentTypes.includes(contentType?.split(";")[0]!.trim().toLowerCase() ?? "")) {
          throw new Undetermined("content_type", { status: response.status });
        }
        return { outcome, status: response.status, contentType, bytes: unpack(raw, response.headers["content-encoding"], maxBytes) };
      } finally {
        clearTimeout(timer);
        budget -= performance.now() - started;
        // Whatever is still open belongs to a response nobody will read.
        timeout.abort();
      }
    }
  }

  /** Every address the name resolves to must be public, and the connection goes to one of those checked. */
  async #address(url: URL, rules: UrlRules, attempt: number, signal: AbortSignal): Promise<string> {
    const host = hostOf(url);
    const literal = classifyAddress(host) !== "invalid";
    const addresses = literal ? [host] : await raced(this.#env.resolve(host), signal);
    if (addresses.length === 0) throw new Undetermined("dns");
    if (!isTrusted(url, rules) && addresses.some((address) => classifyAddress(address) !== "public")) throw new Undetermined("blocked_address");
    return addresses[attempt % addresses.length]!;
  }

  /** Whether the status is an answer. Only 404 and 410 say that the resource does not exist. */
  #judge({ status, headers }: TransportResponse, host: string): "ok" | "not_found" {
    if (status >= 200 && status < 300) return "ok";
    if (status === 404 || status === 410) return "not_found";
    if (status !== 429 && status < 500) throw new Undetermined("http_status", { status });
    const until = retryAfter(headers["retry-after"], this.#env.now());
    if (until !== undefined) this.#limiter.block(host, until);
    throw new Undetermined(status === 429 ? "rate_limited" : "server_error", { status, final: until !== undefined && until - this.#env.now() > MAX_BLOCK_MS });
  }

  async #pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
    try {
      await this.#env.sleep(ms, signal);
    } catch (error) {
      if (!signal?.aborted) throw error;
    }
    if (signal?.aborted) throw new Undetermined("aborted");
  }
}

function parse(input: string, base?: URL): URL | undefined {
  try {
    const url = new URL(input, base);
    url.hash = "";
    return url;
  } catch {
    return undefined;
  }
}

/** Appends without re-encoding the rest of the query, so what is recorded is what was sent, minus these. */
function withPrivateParams(url: URL, params: Readonly<Record<string, string>>): URL {
  const extra = Object.entries(params).map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`);
  const full = new URL(url);
  if (extra.length > 0) full.search = [url.search.slice(1), ...extra].filter((part) => part !== "").join("&");
  return full;
}

function retryAfter(value: string | undefined, now: number): number | undefined {
  if (value === undefined) return undefined;
  const until = /^\d+$/.test(value.trim()) ? now + Number(value) * 1000 : Date.parse(value);
  return Number.isFinite(until) ? until : undefined;
}

/** Rejects as soon as the signal fires, even if the work never settles. */
function raced<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason as Error);
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

async function readBody({ headers, body }: TransportResponse, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  const declared = /^\d+$/.test(headers["content-length"] ?? "") ? Number(headers["content-length"]) : undefined;
  if (declared !== undefined && declared > maxBytes) throw new Undetermined("too_large");
  const parts: Uint8Array[] = [];
  let size = 0;
  const iterator = body[Symbol.asyncIterator]();
  try {
    for (let next = await raced(iterator.next(), signal); !next.done; next = await raced(iterator.next(), signal)) {
      size += next.value.length;
      if (size > maxBytes) throw new Undetermined("too_large");
      parts.push(next.value);
    }
  } finally {
    // Not awaited: closing a stalled stream may itself never finish.
    iterator.return?.().catch(() => {});
  }
  if (declared !== undefined && declared !== size) throw new Undetermined("truncated");
  return Uint8Array.from(Buffer.concat(parts));
}

/** We ask for `identity`; some servers compress anyway. The hash is that of the unpacked content. */
function unpack(bytes: Uint8Array, encoding: string | undefined, maxOutputLength: number): Uint8Array {
  const name = (encoding ?? "identity").trim().toLowerCase();
  if (name === "identity" || name === "") return bytes;
  const decompress = { gzip: gunzipSync, "x-gzip": gunzipSync, deflate: inflateSync, br: brotliDecompressSync }[name];
  if (!decompress) throw new Undetermined("content_encoding");
  try {
    return Uint8Array.from(decompress(bytes, { maxOutputLength }));
  } catch (cause) {
    throw new Undetermined((cause as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE" ? "too_large" : "content_encoding", { cause });
  }
}
