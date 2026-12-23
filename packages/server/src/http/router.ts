// SPDX-License-Identifier: AGPL-3.0-only

import { OPERATIONS, type Operation, type OperationId } from "../contract/index.ts";

interface Pattern {
  /** `undefined` stands for a parameter. */
  readonly segments: readonly (string | undefined)[];
  readonly names: readonly string[];
  readonly methods: ReadonlyMap<string, Operation>;
}

export type Match =
  | { readonly operation: Operation & { id: OperationId }; readonly segments: Readonly<Record<string, string>> }
  | { readonly allow: string }
  | undefined;

const patterns: readonly Pattern[] = [...Map.groupBy(OPERATIONS.values(), ({ path }) => path)].map(([path, operations]): Pattern => {
  const segments = path.split("/");
  return {
    segments: segments.map((segment) => (segment.startsWith("{") ? undefined : segment)),
    names: segments.filter((segment) => segment.startsWith("{")).map((segment) => segment.slice(1, -1)),
    methods: new Map(operations.map((operation) => [operation.method, operation])),
  };
  // A fixed segment wins over a parameter, whatever the order in the contract.
}).sort((a, b) => a.names.length - b.names.length);

/**
 * Compares the path as Bun hands it over: `.` and `..`, also as `%2e`, and backslashes are resolved by then, and nothing
 * else is decoded or changed in case. No other part of the server reads the path, so there is no second opinion about
 * which operation is meant. The values of parameters are still percent-encoded.
 */
export function match(method: string, path: string): Match {
  const sent = path.split("/");
  const pattern = patterns.find(({ segments }) => segments.length === sent.length && segments.every((segment, index) => segment === undefined || segment === sent[index]));
  if (!pattern) return undefined;
  const operation = pattern.methods.get(method) as (Operation & { id: OperationId }) | undefined;
  if (!operation) return { allow: [...pattern.methods.keys()].join(", ") };
  const values = sent.filter((_, index) => pattern.segments[index] === undefined);
  return { operation, segments: Object.fromEntries(pattern.names.map((name, index) => [name, values[index]!])) };
}
