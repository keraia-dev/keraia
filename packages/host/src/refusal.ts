// SPDX-License-Identifier: AGPL-3.0-only

/**
 * "No, and here is why": the present state forbids what was asked. Not a fault, so nothing is logged.
 *
 * Thrown and not returned, because it may come from any depth: from a query, from the preparation of a command or
 * from `decide`. Whatever throws inside `decide` writes nothing, so a refusal can never leave half a command behind.
 * `code` is a code of the API contract. In packages/server, `refuse()` of codes.ts makes one with checked types.
 */
export class Refusal extends Error {
  override readonly name = "Refusal";
  readonly code: string;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(code: string, details?: Readonly<Record<string, unknown>>) {
    super(code);
    this.code = code;
    this.details = details;
  }
}
