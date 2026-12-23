// SPDX-License-Identifier: AGPL-3.0-only

import type { Static, TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { LINES, type LedgerEvent, isEventType } from "./events.ts";

export class SchemaError extends Error {
  /** JSON Pointer to the first offending value. */
  readonly path: string;

  constructor(what: string, path: string, problem: string) {
    super(`${what}: ${path || "/"}: ${problem}`);
    this.name = "SchemaError";
    this.path = path;
  }
}

export type Checked<T> = { ok: true; value: T } | { ok: false; path: string; problem: string };

/** Strict validation without coercion, defaults or removal of unknown keys. */
export function check<T extends TSchema>(schema: T, value: unknown): Checked<Static<T>> {
  if (Value.Check(schema, value)) return { ok: true, value };
  const first = Value.Errors(schema, value).First();
  return { ok: false, path: first?.path ?? "", problem: first?.message ?? "does not match the schema" };
}

export function assertValid<T extends TSchema>(schema: T, value: unknown, what: string): asserts value is Static<T> {
  const result = check(schema, value);
  if (!result.ok) throw new SchemaError(what, result.path, result.problem);
}

export function assertEvent(value: unknown): asserts value is LedgerEvent {
  const type = (value as { type?: unknown } | null)?.type;
  if (!isEventType(type)) throw new SchemaError("event", "/type", `unknown event type ${JSON.stringify(type)}`);
  assertValid(LINES[type], value, type);
}
