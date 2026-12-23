// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { factsOf, snapshotOrigin } from "../../src/catalog/facts.ts";
import { SERVICES } from "../../src/catalog/services.ts";
import { trimmed } from "../../src/catalog/snapshot.ts";

const model = (more: object) => ({ id: "m", name: "M", tool_call: true, structured_output: true, temperature: false, limit: { context: 100_000, output: 8_000 }, modalities: { input: ["text"], output: ["text"] }, cost: { input: 1.5, output: 7.5 }, ...more });
const catalogue = (models: Record<string, object>) => ({ google: { models }, "somebody-else": { models } });

describe("the snapshot of models.dev", () => {
  test("is the file that was checked in, byte for byte", () => {
    const bytes = readFileSync(join(import.meta.dirname, "../../src/catalog/models.json"));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), snapshotOrigin.sha256);
    assert.match(snapshotOrigin.commit, /^[0-9a-f]{40}$/);
    assert.match(snapshotOrigin.source, /^https:\/\/models\.dev\//);
    assert.equal(snapshotOrigin.license, "MIT");
  });

  test("holds only services of the catalogue, and only models that write text and are not withdrawn", () => {
    const got = trimmed(catalogue({ m: model({}), old: model({ status: "deprecated" }), painter: model({ modalities: { output: ["image"] } }), unlimited: model({ limit: { context: 0, output: 0 } }) }), ["google"]);
    assert.deepEqual(Object.keys(got), ["google"]);
    assert.deepEqual(Object.keys(got["google"]!), ["m"]);
    const known = new Set(SERVICES.map(({ id }) => id));
    for (const name of Object.keys(JSON.parse(readFileSync(join(import.meta.dirname, "../../src/catalog/models.json"), "utf8")).services)) assert.ok(known.has(name), name);
  });

  test("takes over what it says and invents nothing it leaves out", () => {
    const got = trimmed(catalogue({ full: model({ reasoning_options: [{ type: "effort", values: ["minimal", "low", "max"] }], provider: { npm: "@ai-sdk/anthropic" } }), bare: { id: "bare", name: "B", tool_call: false, limit: { context: 9_000, output: 9_000 }, modalities: { output: ["text"] } } }), ["google"])["google"]!;
    assert.deepEqual(got["full"], { name: "M", context: 100_000, output: 8_000, tools: true, schema: true, efforts: ["low", "max"], price: ["1.5", "7.5"], by: "@ai-sdk/anthropic" });
    assert.deepEqual(got["bare"], { name: "B", context: 9_000, output: 9_000 });
  });

  test("is found by the name a person writes, and a name nobody knows is not found", () => {
    assert.equal(factsOf("google", "gemini-helium")?.context, 1_048_576);
    assert.deepEqual(factsOf("google", "gemini-helium")?.price, ["1.5", "7.5"]);
    for (const name of ["no-such-model", "constructor", "__proto__", ""]) assert.equal(factsOf("google", name), undefined, name);
    assert.equal(factsOf("no-such-service", "gemini-helium"), undefined);
  });
});
