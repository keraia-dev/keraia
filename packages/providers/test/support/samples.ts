// SPDX-License-Identifier: AGPL-3.0-only

// Random schemas with values for them: what a model means, and what a strict decoder lets it write.

import type { JsonSchema } from "../../src/index.ts";

export const closed = (properties: Record<string, JsonSchema>, required = Object.keys(properties)): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });

/** The same numbers in every run. */
export function seeded(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

export interface Sample {
  schema: JsonSchema;
  /** In `sent` every absent key is null. */
  write(): { meant: unknown; sent: unknown };
}

const constant = (schema: JsonSchema, value: unknown): Sample => ({ schema, write: () => ({ meant: value, sent: value }) });
const SCALARS = [
  constant({ type: "string" }, "x"), constant({ type: "integer" }, 3), constant({ const: true }, true), constant({ anyOf: [{ const: "p" }, { const: "q" }] }, "p"),
];
const NULL = constant({ type: "null" }, null);

/** An object with keys that may be absent; with `kind`, a constant names it within a union. */
export function objectSample(random: () => number, depth: number, kind?: string): Sample {
  const keys = ["a", "b", "c"].map((name) => ({ name, optional: random() < 0.6, inner: sample(random, depth - 1) }));
  const named = kind === undefined ? {} : { kind };
  return {
    schema: closed(
      { ...(kind !== undefined && { kind: { const: kind } }), ...Object.fromEntries(keys.map(({ name, inner }) => [name, inner.schema])) },
      [...Object.keys(named), ...keys.filter(({ optional }) => !optional).map(({ name }) => name)],
    ),
    write() {
      const [meant, sent]: Record<string, unknown>[] = [{ ...named }, { ...named }];
      for (const { name, optional, inner } of keys) {
        const absent = optional && random() < 0.5;
        const value = inner.write();
        if (!absent) meant![name] = value.meant;
        sent![name] = absent ? null : value.sent;
      }
      return { meant, sent };
    },
  };
}

function sample(random: () => number, depth: number): Sample {
  const pick = <T>(choices: readonly T[]): T => choices[Math.floor(random() * choices.length)]!;
  const union = (...options: Sample[]): Sample => ({ schema: { anyOf: options.map(({ schema }) => schema) }, write: () => pick(options).write() });
  if (depth === 0) return pick(SCALARS);
  switch (pick(["object", "union", "list", "nullable"])) {
    case "object": return objectSample(random, depth);
    case "union": return union(objectSample(random, depth, "x"), objectSample(random, depth, "y"));
    case "list": {
      const item = sample(random, depth - 1);
      return { schema: { type: "array", items: item.schema }, write: () => { const [one, two] = [item.write(), item.write()]; return { meant: [one.meant, two.meant], sent: [one.sent, two.sent] }; } };
    }
    default: {
      // Under a required key: where a key is optional, null cannot also be a value of its own.
      const inner = union(objectSample(random, depth), NULL);
      return { schema: closed({ only: inner.schema }), write: () => { const { meant, sent } = inner.write(); return { meant: { only: meant }, sent: { only: sent } }; } };
    }
  }
}
