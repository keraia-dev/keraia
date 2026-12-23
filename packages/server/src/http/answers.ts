// SPDX-License-Identifier: AGPL-3.0-only

import { errorEntry } from "../codes.ts";
import type { Error as ErrorBody, ErrorCode, ErrorDetails } from "../contract/index.ts";
import { Refusal } from "../ports/index.ts";
import { displayText } from "../text.ts";

/** On every answer, whatever it is. An answer may replace `Cache-Control` only. */
const COMMON: Readonly<Record<string, string>> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
};

export function withCommonHeaders(response: Response): Response {
  for (const [name, value] of Object.entries(COMMON)) if (name !== "Cache-Control" || !response.headers.has(name)) response.headers.set(name, value);
  return response;
}

export const json = (status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...headers } });

/** A refusal that says something in a header as well. */
export class RefusalWithHeaders extends Refusal {
  readonly headers: Readonly<Record<string, string>>;

  constructor({ code, details }: Refusal, headers: Readonly<Record<string, string>>) {
    super(code, details);
    this.headers = headers;
  }
}

/** `command` decides what the error says about the key: a query has none, so nothing can have been applied. */
export function errorAnswer(code: ErrorCode, { command, requestId, details, headers }: { command: boolean; requestId: string; details?: ErrorDetails | undefined; headers?: Readonly<Record<string, string>> | undefined }): Response {
  const { status, applied, message, retryAfterMs } = errorEntry(code);
  // Names of fields come from the request. Cut to a length, one may even end in half a character, which many parsers refuse.
  const fields = details?.fields?.map(({ path, problem }) => ({ path: displayText(path), problem: displayText(problem) }));
  const body: ErrorBody = {
    error: { code, message, applied: command ? applied : "no", requestId, ...(retryAfterMs !== undefined && { retryAfterMs }), ...(details && { details: { ...details, ...(fields && { fields }) } }) },
  };
  return json(status, body, { ...(retryAfterMs !== undefined && { "Retry-After": String(Math.ceil(retryAfterMs / 1_000)) }), ...headers });
}

/**
 * A body that fails without a word. Bun prints what a body throws to the standard error, with its text and the source
 * code around it. The client sees an end without `bye`, as after a crash.
 */
export function quietly(response: Response, onFault: (error: unknown) => void): Response {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  let hasLeft = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await reader.read().catch((error: unknown) => { onFault(error); });
      // The client went away during the read, and with it the stream that could be written to or closed.
      if (hasLeft) return;
      if (next?.value) controller.enqueue(next.value);
      else controller.close();
    },
    cancel(reason) {
      hasLeft = true;
      return reader.cancel(reason);
    },
  }, { highWaterMark: 0 });
  return new Response(body, response);
}
