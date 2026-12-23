// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EVENT_TYPES } from "../src/index.ts";
import { generateSchemas } from "../src/generate.ts";

const root = join(import.meta.dirname, "../../../schema");

test("schema/ is exactly what the generator writes (run `bun run generate:schema`)", () => {
  const files = generateSchemas();
  const onDisk = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".json"));
  assert.deepEqual(onDisk.sort(), [...files.keys()].sort());
  for (const [path, text] of files) assert.equal(readFileSync(join(root, path), "utf8"), text, path);
});

test("there is a schema for every event, and every object in it is closed", () => {
  const files = generateSchemas();
  for (const type of EVENT_TYPES) assert.ok(files.has(`events/${type}.json`));
  const open: string[] = [];
  const walk = (node: unknown, path: string) => {
    if (typeof node !== "object" || node === null) return;
    const schema = node as Record<string, unknown>;
    if (schema["type"] === "object" && schema["additionalProperties"] !== false) open.push(path);
    for (const [key, value] of Object.entries(schema)) walk(value, `${path}/${key}`);
  };
  for (const [path, text] of files) walk(JSON.parse(text), path);
  assert.deepEqual(open, []);
});
