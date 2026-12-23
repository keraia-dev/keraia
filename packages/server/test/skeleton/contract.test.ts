// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { generateContract } from "../../scripts/contract-source.ts";
import { OPERATIONS, type OperationId, Validator, contract } from "../../src/contract/index.ts";
import { decodeParams } from "../../src/http/decode.ts";
import { match } from "../../src/http/router.ts";
import { checkFrame, matches } from "../support/check.ts";

const EXAMPLES = join(import.meta.dirname, "../../../../docs/api/examples");
const lines = (file: string): any[] => readFileSync(join(EXAMPLES, file), "utf8").trim().split("\n").map((line) => JSON.parse(line));
const exchanges = ["session.http.jsonl", "more.http.jsonl"].flatMap(lines);

test("the generated files are what docs/api/openapi.yaml says now", () => {
  for (const [name, text] of generateContract()) {
    const committed = readFileSync(join(import.meta.dirname, "../../src/contract", name), "utf8");
    assert.ok(committed === text, `${name} is out of date: run "bun run generate" in packages/server`);
  }
});

describe("the validator agrees with the recorded examples of the contract", () => {
  test("every request finds its operation, with valid parameters and body", () => {
    for (const { name, request } of exchanges) {
      const [path, query = ""] = request.path.split("?");
      const matched = match(request.method, path);
      if (!matched || "allow" in matched) assert.fail(`${name}: no operation`);
      if (request.body === undefined) decodeParams(matched.operation, matched.segments, query);
      else matches(matched.operation.body!, request.body, name);
    }
  });

  test("every answer is valid, with undocumented fields as errors", () => {
    const seen = new Set<OperationId>();
    for (const { name, request, response } of exchanges) {
      const matched = match(request.method, request.path.split("?")[0]);
      if (!matched || "allow" in matched) assert.fail(name);
      if (response.body === undefined || typeof response.body !== "object") continue;
      if (response.status < 400) seen.add(matched.operation.id);
      matches(response.status < 400 ? matched.operation.ok.schema! : "Error", response.body, name);
    }
    assert.ok(seen.size > 30, `only ${seen.size} operations have a recorded success`);
  });

  test("every frame is valid", () => {
    const frames = ["session.sse.jsonl", "events.sse.jsonl"].flatMap(lines);
    assert.ok(frames.length > 250);
    for (const { frame } of frames) checkFrame(frame);
  });

  test("a recorded answer with one change is refused", () => {
    let changes = 0;
    const refused = (schema: string, value: unknown, what: string) => {
      changes++;
      assert.notDeepEqual(contract.problems(schema, value, { closed: true }), [], what);
    };
    /** Visits every object, and hands out the whole answer with that one object replaced. */
    const visit = (node: unknown, put: (changed: unknown) => unknown, use: (object: Record<string, unknown>, put: (changed: unknown) => unknown) => void): void => {
      if (Array.isArray(node)) node.forEach((item, index) => visit(item, (changed) => put(node.with(index, changed)), use));
      else if (typeof node === "object" && node !== null) {
        use(node as Record<string, unknown>, put);
        for (const [key, value] of Object.entries(node)) visit(value, (changed) => put({ ...node, [key]: changed }), use);
      }
    };
    for (const { name, request, response } of exchanges) {
      const matched = match(request.method, request.path.split("?")[0]);
      if (!matched || "allow" in matched || response.status >= 400 || typeof response.body !== "object") continue;
      // Lines of the ledger as recorded: the contract leaves their `data` open.
      if (matched.operation.id === "listLedgerEvents") continue;
      const schema = matched.operation.ok.schema!;
      visit(response.body, (changed) => changed, (object, put) => {
        refused(schema, put({ ...object, undocumented: 1 }), `${name}: an undocumented field in ${JSON.stringify(object).slice(0, 80)}`);
        for (const key of Object.keys(object)) refused(schema, put({ ...object, [key]: { wrong: true } }), `${name}: ${key} is an object`);
      });
    }
    assert.ok(changes > 1_000, `${changes} changes`);
  });
});

describe("the validator", () => {
  const problems = (schema: object, value: unknown, closed = false) => new Validator({ T: schema }).problems("T", value, { closed });

  test("converts nothing and counts characters, not UTF-16 units", () => {
    assert.equal(problems({ type: "integer" }, "1").length, 1);
    assert.equal(problems({ type: "integer" }, 2 ** 53).length, 1);
    assert.equal(problems({ type: "string", maxLength: 1 }, "😀").length, 0);
    assert.equal(problems({ type: "string", minLength: 2 }, "😀").length, 1);
  });

  test("names the field, and the member that a constant selects", () => {
    const schema = { oneOf: [{ type: "object", required: ["kind", "a"], properties: { kind: { const: "a" }, a: { type: "string" } } }, { type: "object", required: ["kind"], properties: { kind: { const: "b" } } }] };
    assert.deepEqual(problems(schema, { kind: "a" }), [{ path: "/a", problem: "is missing" }]);
    assert.deepEqual(problems(schema, { kind: "c" }), [{ path: "", problem: "fits none of the alternatives" }]);
  });

  test("allows in a composition what any part describes, and nothing else", () => {
    const schema = { allOf: [{ type: "object", properties: { a: { type: "string" } } }], properties: { b: { type: "string" } } };
    assert.deepEqual(problems(schema, { a: "", b: "" }, true), []);
    assert.deepEqual(problems(schema, { a: "", c: "" }, true), [{ path: "/c", problem: "is not in the contract" }]);
    assert.deepEqual(problems(schema, { a: "", c: "" }), []);
  });

  test("does not read a property of the prototype as a field", () => {
    assert.deepEqual(problems({ type: "object", required: ["constructor"] }, {}), [{ path: "/constructor", problem: "is missing" }]);
    assert.equal(problems({ type: "object", additionalProperties: false, properties: {} }, JSON.parse('{"__proto__": 1}')).length, 1);
  });
});

test("every operation may answer that it is missing, except health", () => {
  assert.ok(OPERATIONS.size > 40);
  for (const operation of OPERATIONS.values()) if (operation.id !== "getHealth") assert.equal(operation.errors["not_implemented"], 501, operation.id);
});
