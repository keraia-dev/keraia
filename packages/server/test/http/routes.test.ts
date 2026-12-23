// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sha256 } from "@keraia/schema";
import { OPERATIONS, type OperationId } from "../../src/contract/index.ts";
import type { BlobFiles } from "../../src/ports/index.ts";
import { acquire } from "../../src/writer/index.ts";
import { startTestServer } from "../support/server.ts";
import { EVERY_ROUTE, fakes } from "./support.ts";
import { exchange, requestText } from "./wire.ts";

const ID = "01MAH21YM0CXA6HMNSRCPSAD66";
const HASH = `sha256:${"0".repeat(64)}`;
/** Values that no ID, name or hash can have. */
const HOSTILE = [
  "..%2F..%2Fledger%2Fevents.jsonl", "%2e%2e%2f%2e%2e", "%2e%2e", "..", "%252e%252e%252f", "%00", `${ID}%00`, "%ff", "%zz", "%", "%C0%AE%C0%AE", "", "%20", "%0A", "a%5C..%5Cb", "%E2%80%AE",
  ID.toLowerCase(), `${ID}%0A`, `${ID}%2F`, ID.slice(1), `x${ID}`, HASH.toUpperCase(), HASH.slice(0, -1), `${HASH}0`, `${HASH}%2F..`, HASH.replace("sha256:", ""), HASH.replace("sha256", "md5"),
];
/** Names that people and clients make up. Some of the values above are as good for them as any other. */
const CHOSEN: Record<string, RegExp> = { document: /^[a-z0-9]+$/, service: /^[a-z0-9]+$/, key: /^[\w-]{16,128}$/ };

test("HTTP-08 a value that cannot be one gets the answer of an unknown ID, on every route, and reaches nothing", async () => {
  const calls: OperationId[] = [];
  const { socket } = await startTestServer({ parts: fakes(EVERY_ROUTE, calls) });
  let tried = 0;
  for (const { method, path, params, body, errors } of OPERATIONS.values()) {
    for (const { name, in: place } of params) {
      if (place !== "path") continue;
      const right: Record<string, string> = { sha256: HASH, document: "a-review", source: "doi%3A10.5555%2Fx" };
      const address = (value: string) => path.replace(/\{(\w+)\}/g, (_, other: string) => (other === name ? value : right[other] ?? ID));
      const headers = body === null ? {} : { "Content-Type": "application/json", "Idempotency-Key": "0123456789abcdef" };
      for (const value of HOSTILE) {
        if (CHOSEN[name]?.test(value)) continue;
        const { answers: [answer] } = await exchange(socket, requestText(method, address(value), headers, body === null ? "" : "{}"));
        // `getCommand` knows about every key, so its contract has no 404. Bun takes two dots for a step up, which leads to no operation.
        const known = "not_found" in errors || /^(\.|%2e){2}$/.test(value);
        assert.deepEqual([answer?.status, answer?.code], known ? [404, "not_found"] : [400, "invalid_request"], `${method} ${address(value)}`);
        tried++;
      }
    }
  }
  assert.ok(tried > 500, String(tried));
  assert.deepEqual(calls, []);
});

test("HTTP-08 a path is compared as it is, and guards and routes see the same one", async () => {
  const calls: OperationId[] = [];
  const { socket } = await startTestServer({ parts: fakes(EVERY_ROUTE, calls) });
  const status = async (path: string, headers: Record<string, string | null> = {}) => (await exchange(socket, requestText("GET", path, headers))).answers[0]?.code ?? "ok";
  for (const { method, path, params } of OPERATIONS.values()) {
    if (method !== "GET" || params.some(({ required }) => required)) continue;
    assert.notEqual(await status(path), "not_found", path);
    for (const other of [path.replace("/v1", "/V1"), path.toUpperCase(), `/${path}`, path.replace("/v1/", "/v1//"), `${path}/`, `${path};x=1`, `${path}%20`, `${path}%00`, `${path}#x`, path.replace("v1", "%761"), path.replace("/v1/", "/v1%2F"), `/x${path}`]) {
      assert.equal(await status(other), "not_found", other);
    }
  }
  // Bun resolves dots and backslashes before anybody looks at the path, so there is one opinion about it.
  for (const path of ["/v1/nothing/../health", "/v1/nothing/%2e%2e/health", "/v1/./health", "/v1\\health"]) {
    assert.equal(await status(path), "ok", path);
    assert.equal(await status(path, { "X-Keraia-Client": null }), "client_header_required", path);
  }
});

test("HTTP-08 a query string has to be valid text", async () => {
  const calls: OperationId[] = [];
  const { socket } = await startTestServer({ parts: fakes(EVERY_ROUTE, calls) });
  const code = async (query: string) => (await exchange(socket, requestText("GET", `/v1/workspace/history?${query}`))).answers[0]?.code;
  // Decoded with replacement characters these would be names of other files.
  // One that may be missing must not be ignored when it is there twice.
  for (const query of ["limit=1&limit=2", "limit=1&limit=1", "limit=1&%6cimit=1"]) assert.equal((await exchange(socket, requestText("GET", `/v1/sessions?${query}`))).answers[0]?.code, "invalid_request", query);
  for (const query of ["path=%ff.md", "path=a%zz.md", "path=a%C3", "path=a.md&path=b.md", "path=a.md&%70ath=b.md", "path=a.md&other=1", "path=a.md&=", ""]) assert.equal(await code(query), "invalid_request", query);
  assert.deepEqual(calls, []);
  assert.equal(await code("path=notes%2F%C3%A9.md"), undefined);
  assert.deepEqual(calls, ["getWorkspaceHistory"]);
});

test("HTTP-08 no file is opened but the one of a blob the ledger names", async () => {
  const opened: string[] = [];
  const spied = (blobs: BlobFiles): BlobFiles => ({
    store: (...args) => blobs.store(...args),
    read: (blob) => { opened.push(blob.sha256); return blobs.read(blob); },
    open: (blob) => { opened.push(blob.sha256); return blobs.open(blob); },
  });
  const { socket, records } = await startTestServer({
    parts: { acquire: (...args) => { const held = acquire(...args); return { ...held, load: async (progress) => { const all = await held.load(progress); return { ...all, blobs: spied(all.blobs) }; } }; } },
  });
  const unnamed: Sha256 = (await records.blobs.store("a blob that no event names", { class: "public" })).sha256;
  for (const value of [...HOSTILE, HASH, unnamed]) assert.equal((await exchange(socket, requestText("GET", `/v1/blobs/${value}`))).answers[0]?.code, "not_found", value);
  assert.deepEqual(opened, []);
});
