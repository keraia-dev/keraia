// SPDX-License-Identifier: AGPL-3.0-only

// Compares what the server says with docs/api/openapi.yaml. All test traffic goes through here, so an undocumented
// field, status or code fails whatever test first meets it.

import assert from "node:assert/strict";
import { errorEntry, isErrorCode } from "../../src/codes.ts";
import { type Operation, type StreamFrame, contract } from "../../src/contract/index.ts";

const COMMON_HEADERS: Readonly<Record<string, RegExp>> = {
  "cache-control": /^(no-store|private, max-age=31536000, immutable)$/,
  "x-content-type-options": /^nosniff$/,
  "cross-origin-resource-policy": /^same-origin$/,
  "content-security-policy": /^default-src 'none'; sandbox/,
  "referrer-policy": /^no-referrer$/,
};

export function matches(schema: string, value: unknown, what: string): void {
  assert.deepEqual(contract.problems(schema, value, { closed: true }), [], `${what} does not match ${schema}: ${JSON.stringify(value)?.slice(0, 500)}`);
}

export interface ErrorView { code: string; message: string; applied: "no" | "not_by_this_attempt" | "unknown"; requestId: string; retryAfterMs?: number; details?: Record<string, unknown> }

/** `operation` is undefined for a request that names none; then only the general rules hold. */
export function checkAnswer(operation: Operation | undefined, method: string, status: number, headers: Headers, body: unknown): void {
  const what = `${operation?.id ?? "no operation"}: ${status}`;
  for (const [name, form] of Object.entries(COMMON_HEADERS)) assert.match(headers.get(name) ?? "", form, `${what}: ${name}`);
  if (status < 400) {
    assert.ok(operation, `${what}: a success without an operation`);
    if (status === 304) return assert.ok(operation.etag, `${what}: not in the contract`);
    assert.equal(status, operation.ok.status, what);
    assert.equal(headers.get("content-type")?.split(";")[0], operation.ok.media, what);
    if (operation.ok.media === "application/json") matches(operation.ok.schema!, body, what);
    return;
  }
  matches("Error", body, what);
  const { error } = body as { error: ErrorView };
  assert.ok(isErrorCode(error.code), `${what}: ${error.code} is no code`);
  const { status: expected, applied, details = [] } = errorEntry(error.code);
  assert.equal(status, expected, `${what}: ${error.code}`);
  if (operation) assert.equal(operation.errors[error.code], status, `${what}: the contract does not allow ${error.code} here`);
  assert.equal(error.applied, method === "GET" ? "no" : applied, `${what}: applied`);
  assert.deepEqual(Object.keys(error.details ?? {}).filter((field) => !(details as readonly string[]).includes(field)), [], `${what}: details`);
}

/** Fails if the frame does not match the contract, and gives it its type. */
export function checkFrame(frame: { event: string; id?: string; data: { withheld?: boolean; data?: object } }): StreamFrame {
  if (frame.event === "ledger" && frame.data.withheld) assert.deepEqual(frame.data.data, {}, "a withheld event shows data");
  matches("StreamFrame", frame, "frame");
  return frame as StreamFrame;
}
