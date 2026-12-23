// SPDX-License-Identifier: AGPL-3.0-only

// One request over the socket of the server. Always over a new connection: a kept one may lead to the server that was
// behind this path before, and Bun would repeat a request by itself if a kept connection turns out to be dead, which an
// approval must never be (README 4.2).

import { errorEntry, isErrorCode } from "../codes.ts";
import { OPERATIONS, type OperationId } from "../contract/index.ts";
import type { Clock } from "../ports/index.ts";
import type { ApiError, Problem } from "./problem.ts";

export interface Request {
  readonly method: string;
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

/** Why there is no answer. `refused`: nobody listens there. `silent`: not in this time. `cut`: the connection ended, or what came cannot be read. */
export type NoAnswer = { readonly kind: "none"; readonly why: "refused" | "silent" | "cut" };
export type Reply =
  | { readonly kind: "answer"; readonly status: number; readonly headers: Headers; readonly body: unknown }
  | { readonly kind: "error"; readonly error: ApiError }
  | NoAnswer;

export function requestOf(operation: OperationId, params: Readonly<Record<string, unknown>> = {}): Request {
  const { method, path, params: known } = OPERATIONS.get(operation)!;
  const query = new URLSearchParams(known.filter((param) => param.in === "query" && params[param.name] !== undefined).map(({ name }): [string, string] => [name, String(params[name])]));
  return { method, path: path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(String(params[name]))) + (query.size > 0 ? `?${query}` : "") };
}

export class Wire {
  readonly #name: string;
  readonly #clock: Clock;

  /** `name` goes into X-Keraia-Client, as `<name>/<version>`. */
  constructor(name: string, clock: Clock) {
    this.#name = name;
    this.#clock = clock;
  }

  /** One request and its whole answer, at most `waitMs` later. */
  async ask(socket: string, request: Request, waitMs: number, signal?: AbortSignal): Promise<Reply> {
    const abort = new AbortController();
    let late = false;
    const cancel = this.#clock.after(waitMs, async () => {
      // A machine that slept wakes up with this timer, although the answer may be there.
      await this.#clock.turn();
      late = true;
      abort.abort();
    });
    const leave = () => abort.abort();
    signal?.addEventListener("abort", leave);
    try {
      const response = await this.open(socket, request, signal?.aborted ? signal : abort.signal);
      const text = await response.text();
      return response.ok || response.status === 304 ? { kind: "answer", status: response.status, headers: response.headers, body: text === "" ? undefined : JSON.parse(text) as unknown } : refusalOf(response.status, text);
    } catch (error) {
      return { kind: "none", why: late ? "silent" : whyNot(error) };
    } finally {
      cancel();
      signal?.removeEventListener("abort", leave);
    }
  }

  /** For the stream, whose answer has no end. */
  open(socket: string, { method, path, headers, body }: Request, signal: AbortSignal): Promise<Response> {
    return fetch(`http://localhost${path}`, { method, unix: socket, keepalive: false, signal, headers: { "X-Keraia-Client": this.#name, ...headers }, ...(body !== undefined && { body }) });
  }
}

/** The last one is that of a path at which something else than a socket lies. */
const NOBODY_LISTENS = ["ENOENT", "ECONNREFUSED", "ENOTSOCK"];
export const whyNot = (error: unknown): NoAnswer["why"] => (NOBODY_LISTENS.includes((error as NodeJS.ErrnoException).code ?? "") ? "refused" : "cut");

const SILENCE: Readonly<Record<NoAnswer["why"], string>> = { refused: "No server listens for this project.", silent: "The server did not answer in time.", cut: "The connection ended before the answer was complete." };
export const problemOf = (reply: Exclude<Reply, { kind: "answer" }>): Problem => (reply.kind === "error" ? reply.error : { code: "no_answer", message: SILENCE[reply.why] });

const APPLIED: readonly unknown[] = ["no", "not_by_this_attempt", "unknown"];

/** Without a readable error, and with a code nobody knows and no word about the command, it is no answer. Only a 413 may come without a body (README 4.2). */
export function refusalOf(status: number, text: string): Reply {
  try {
    const { error } = JSON.parse(text) as { error: ApiError };
    const applied = error.applied ?? (isErrorCode(error.code) ? errorEntry(error.code).applied : undefined);
    if (typeof error.code === "string" && APPLIED.includes(applied)) return { kind: "error", error: { ...error, applied } };
  } catch {
    // See below.
  }
  if (status !== 413) return { kind: "none", why: "cut" };
  const { applied, message } = errorEntry("payload_too_large");
  return { kind: "error", error: { code: "payload_too_large", applied, message, requestId: "" } };
}
