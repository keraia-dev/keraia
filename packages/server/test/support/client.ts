// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type Body, OPERATIONS, type Ok, type OperationId, type Params } from "../../src/contract/index.ts";
import { type ErrorView, checkAnswer } from "./check.ts";
import { StreamReader } from "./stream.ts";
import { within } from "./wait.ts";

export interface Answer<Op extends OperationId> {
  readonly status: number;
  readonly headers: Headers;
  /** Fails if the answer is an error. */
  ok(): Ok<Op>;
  /** Fails if the answer is not an error with this code. */
  refused(code: string): ErrorView;
}

export interface CallOptions<Op extends OperationId> {
  params?: Partial<Params<Op>>;
  /** As it is sent, so fields with a default may be missing. */
  body?: Partial<Body<Op>>;
  /** By default a new one for each call. */
  key?: string;
  /** By default the newest cursor this client has met. */
  seen?: string;
  /** Replaces or, with `null`, removes a header. */
  headers?: Readonly<Record<string, string | null>>;
}

/** Speaks to a server over its socket like a well-behaved client, and checks every answer against the contract. */
export class TestClient {
  readonly socket: string;
  #seen: string;

  constructor(socket: string, seen: string) {
    this.socket = socket;
    this.#seen = seen;
  }

  async call<Op extends OperationId>(id: Op, { params = {}, body, key = randomUUID(), seen = this.#seen, headers = {} }: CallOptions<Op> = {}): Promise<Answer<Op>> {
    const operation = OPERATIONS.get(id)!;
    const values = new Map(Object.entries(params));
    const path = operation.path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(String(values.get(name))));
    const query = new URLSearchParams(operation.params.filter((param) => param.in === "query" && values.has(param.name)).map(({ name }): [string, string] => [name, String(values.get(name))]));
    const isCommand = operation.body !== null;
    const response = await this.send(operation.method, `${path}${query.size > 0 ? `?${query}` : ""}`, {
      ...(isCommand && { "Content-Type": "application/json", "Idempotency-Key": key, "X-Keraia-Seen": seen }), ...headers,
    }, isCommand ? JSON.stringify(body ?? {}) : undefined);
    const answer: unknown = await response.json();
    checkAnswer(operation, operation.method, response.status, response.headers, answer);
    const { cursor } = answer as { cursor?: string };
    if (response.ok && cursor !== undefined) this.#seen = cursor;
    return {
      status: response.status, headers: response.headers,
      ok: () => { assert.ok(response.ok, `${id}: ${JSON.stringify(answer)}`); return answer as Ok<Op>; },
      refused(code) {
        const { error } = answer as { error?: ErrorView };
        assert.equal(error?.code, code, `${id}: ${JSON.stringify(answer)}`);
        return error!;
      },
    };
  }

  /** A request as given, for tests of what a well-behaved client does not send. */
  send(method: string, path: string, headers: Readonly<Record<string, string | null>> = {}, body?: string | Uint8Array, signal?: AbortSignal): Promise<Response> {
    const all = { "X-Keraia-Client": "keraia-test/0", ...headers };
    const sent = Object.fromEntries(Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== null));
    const init = { method, headers: sent, unix: this.socket, ...(body !== undefined && { body }), ...(signal && { signal }) };
    return within(fetch(`http://localhost${path}`, init), () => `no answer to ${method} ${path}`);
  }

  /** Follows the stream after a cursor. The reader checks each frame. */
  async stream(after: string = "start", headers: Readonly<Record<string, string>> = {}): Promise<StreamReader> {
    const abort = new AbortController();
    const response = await this.send("GET", `/v1/events?after=${after}`, headers, undefined, abort.signal);
    if (response.status !== 200) assert.fail(`streamEvents: ${await response.text()}`);
    checkAnswer(OPERATIONS.get("streamEvents")!, "GET", response.status, response.headers, undefined);
    return new StreamReader(response.body!, abort, headers["Last-Event-ID"] ?? after);
  }
}
