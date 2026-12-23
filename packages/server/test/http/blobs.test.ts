// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { globSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { BlobLabel, BlobRef, NewEvent, SourceId, Ulid } from "@keraia/schema";
import type { BlobFiles } from "../../src/ports/index.ts";
import { acquire } from "../../src/writer/index.ts";
import { type ErrorView, checkAnswer } from "../support/check.ts";
import { OPERATIONS } from "../../src/contract/index.ts";
import { RawClient } from "../support/raw.ts";
import { type TestServer, startTestServer } from "../support/server.ts";
import { IN_BROWSER, browse, page, until } from "./browser.ts";
import { requestText } from "./wire.ts";

const SOURCE = "doi:10.5555/x" as SourceId;
const ID = "01MAH21YM0CXA6HMNSRCPSAD66" as Ulid;
const SCRIPT = `fetch("/v1/human/decisions", { method: "POST", body: "{}" })`;
const MIB = 2 ** 20;
/** A page that opens the stored files in every way it has, and then the same files as they came from their source. */
const OPENS = page({}, `
const add = (name, more) => new Promise((resolve) => { const element = Object.assign(document.createElement(name), more, { onload: resolve, onerror: resolve }); document.body.append(element); setTimeout(resolve, 1_500); });
const open = (place) => ["page", "picture", "xhtml"].map((kind) => add("iframe", { src: "/" + place + "/" + kind }));
await Promise.all([
  ...open("stored"), ...["page", "picture", "xhtml"].flatMap((kind) => [add("object", { data: "/stored/" + kind }), add("embed", { src: "/stored/" + kind })]),
  add("img", { src: "/stored/picture" }), add("script", { src: "/stored/program" }), add("script", { type: "module", src: "/stored/program" }), add("iframe", { src: "/stored/program" }),
]);
await Promise.all([...open("bare"), add("script", { src: "/bare/program" })]);`);

/** Bytes that differ everywhere, so that a wrong offset cannot go unnoticed. */
function pattern(size: number): Uint8Array {
  const words = new Uint32Array(Math.ceil(size / 4));
  for (let index = 0; index < words.length; index++) words[index] = Math.imul(index + 1, 2654435761);
  return new Uint8Array(words.buffer, 0, size);
}

const record = (server: TestServer, ...events: NewEvent[]) => server.commands.journal.record((tx) => { tx.append(...events.map((event) => ({ doc: null, ...event }) as NewEvent)); });

/** An original as `read` stores it. `fetched` is an answer of a registry on the way to it. */
async function original(server: TestServer, content: Uint8Array | string, { contentType = "application/pdf", origin = "oa:arxiv-pdf", fetched }: { contentType?: string; origin?: "oa:arxiv-pdf" | "web" | "registry:abstract"; fetched?: BlobRef } = {}): Promise<BlobRef> {
  const label: BlobLabel = { class: "source_text", sources: [SOURCE] };
  const blob = await server.records.blobs.store(content, label);
  const at = "2026-12-23T00:00:00.000Z";
  await record(server, {
    type: "snapshot.stored", actor: KERNEL_ACTOR,
    data: {
      content: blob, source: SOURCE, readAs: SOURCE, readVersion: "published", origin, fetchedAt: at, contentType, bytes: Buffer.byteLength(content), access: "full_text",
      license: { spdx: null, via: "none" }, redistributable: false,
      attempts: fetched ? [{ origin, fetch: { method: "GET", url: "https://registry.example.org/x", at, redirects: [], cached: false, status: 200, sha256: fetched.sha256, bytes: 1, body: fetched, outcome: "ok" } }] : [],
    },
  });
  return blob;
}

async function workFile(server: TestServer, path: string, content: Uint8Array | string): Promise<BlobRef> {
  const blob = await server.records.blobs.store(content, { class: "work" });
  await record(server, { type: "workspace.written", actor: KERNEL_ACTOR, data: { path, before: null, blob, by: "ws_write" } });
  return blob;
}

async function load({ client }: TestServer, blob: Pick<BlobRef, "sha256">, headers: Record<string, string> = {}): Promise<{ status: number; headers: Headers; bytes: Uint8Array; error: ErrorView | undefined }> {
  const response = await client.send("GET", `/v1/blobs/${blob.sha256}`, headers);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const error = response.ok ? undefined : (JSON.parse(Buffer.from(bytes).toString()) as { error: ErrorView }).error;
  if (response.status !== 206) checkAnswer(OPERATIONS.get("getBlob"), "GET", response.status, response.headers, error && { error });
  return { status: response.status, headers: response.headers, bytes, error };
}

const fileOf = ({ root }: TestServer, { sha256 }: Pick<BlobRef, "sha256">) => join(root, ".keraia/blobs/sha256", sha256.slice(7, 9), sha256.slice(9));

describe("HTTP-12 stored bytes are never sent as what they are", () => {
  test("a page, a picture with a script and a file with a hostile name go out as an attachment without a type", async () => {
    const server = await startTestServer();
    const pages: [BlobRef, content: string, mediaType: string][] = [];
    for (const [contentType, content] of [
      ["text/html; charset=utf-8", `<!doctype html><script>${SCRIPT}</script>`],
      ["image/svg+xml", `<svg xmlns="http://www.w3.org/2000/svg"><script>${SCRIPT}</script></svg>`],
      ["application/xhtml+xml", `<html xmlns="http://www.w3.org/1999/xhtml"><script>${SCRIPT}</script></html>`],
      ["text/javascript", SCRIPT],
    ] as const) pages.push([await original(server, content, { contentType, origin: "web" }), content, contentType]);
    // A type that cannot stand in a header must not turn the source into an error.
    for (const contentType of ["text/html\u202e", "text/html\r\nSet-Cookie: a=b", "\u00fc", "x".repeat(5_000)]) pages.push([await original(server, contentType, { contentType, origin: "web" }), contentType, "application/octet-stream"]);
    pages.push([await workFile(server, "page\u202elmth.html", `<script>${SCRIPT}</script>`), `<script>${SCRIPT}</script>`, "application/octet-stream"]);

    for (const [blob, content, mediaType] of pages) {
      for (const headers of [{}, { Range: `bytes=0-${Buffer.byteLength(content) - 1}` }, { Range: "bytes=0-0", "If-Range": '"x"' }] as Record<string, string>[]) {
        const answer = await load(server, blob, headers);
        assert.deepEqual(answer.bytes, new Uint8Array(Buffer.from(content)), mediaType);
        const sent = Object.fromEntries(answer.headers);
        for (const name of ["date", "content-length", "content-range", "transfer-encoding"]) delete sent[name];
        assert.deepEqual(sent, {
          "accept-ranges": "bytes", "cache-control": "private, max-age=31536000, immutable", "content-disposition": `attachment; filename="${blob.sha256}"`,
          "content-security-policy": "default-src 'none'; sandbox; frame-ancestors 'none'", "content-type": "application/octet-stream", "cross-origin-resource-policy": "same-origin",
          etag: `"${blob.sha256}"`, "keraia-media-type": mediaType, "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
        }, `${mediaType} ${JSON.stringify(headers)}`);
      }
    }
  });

  test("no answer but this one is made from a file", () => {
    const src = join(import.meta.dirname, "../../src");
    const users = globSync("**/*.ts", { cwd: src }).filter((path) => readFileSync(join(src, path), "utf8").includes("Bun.file("));
    assert.deepEqual(users, ["writer/blobs.ts"], "getBlob gets its files from there");
  });

  // Mutations: the type of the source; no `nosniff`. For documents `attachment` and the policy are a net below these.
  test("a real browser runs none of their scripts, however it opens them", IN_BROWSER, async () => {
    const server = await startTestServer();
    const stored: [kind: string, contentType: string, content: string][] = [
      ["page", "text/html", `<!doctype html><script>${SCRIPT}</script>`],
      ["picture", "image/svg+xml", `<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><script>${SCRIPT}</script></svg>`],
      ["xhtml", "application/xhtml+xml", `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title><script>${SCRIPT}</script></head></html>`],
      ["program", "text/javascript", SCRIPT],
    ];
    const blobs = new Map<string, Response>();
    for (const [kind, contentType, content] of stored) blobs.set(kind, await server.client.send("GET", `/v1/blobs/${(await original(server, content, { contentType, origin: "web" })).sha256}`));

    // No page can send our headers, so this stands for a program that forwards the socket and adds them. It changes nothing in an answer.
    const asked: string[] = [];
    let ran = 0;
    let ranBefore = -1;
    const forwarding = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(request) {
        const [, place, kind = ""] = new URL(request.url).pathname.split("/");
        if (request.method === "POST") { ran++; return new Response("{}"); }
        const known = stored.find(([name]) => name === kind);
        if (!known) return new Response(OPENS, { headers: { "Content-Type": "text/html" } });
        // The same bytes as the source sent them.
        if (place === "bare") { if (ranBefore < 0) ranBefore = ran; return new Response(known[2], { headers: { "Content-Type": known[1] } }); }
        asked.push(kind);
        const answer = blobs.get(kind)!.clone();
        return new Response(answer.body, { status: answer.status, headers: answer.headers });
      },
    });
    after(() => forwarding.stop(true));
    browse(`http://files.example:${forwarding.port}/`);
    await until(() => ran >= 4, () => `${ran} scripts, asked for ${asked.join(", ")}`);
    assert.deepEqual([ranBefore, ran], [0, 4], "a stored script ran");
    assert.deepEqual([...new Set(asked)].sort(), ["page", "picture", "program", "xhtml"]);
  });

  test("what is never served is refused by name, and an unknown name says no more than that", async () => {
    const server = await startTestServer();
    const { blobs } = server.records;
    const raw = await blobs.store('{"choices":[]}', { class: "model_traffic", sources: [] });
    const answered = await blobs.store('{"message":{}}', { class: "public" });
    const params = await blobs.store("a request", { class: "model_traffic", sources: [] });
    const model = { provider: "p", model: "m", family: "f" };
    await record(server, { type: "model.requested", actor: KERNEL_ACTOR, data: { call: ID, attempt: 1, role: "generator", ...model, params } }, { type: "model.responded", actor: KERNEL_ACTOR, data: { call: ID, attempt: 1, outcome: "error", error: "server_error", status: 500, raw } });
    const abstract = await original(server, "an abstract as the registry sent it", { origin: "registry:abstract", fetched: answered });
    for (const blob of [raw, params, answered, abstract]) assert.deepEqual([(await load(server, blob)).status, (await load(server, blob)).error?.code], [403, "blob_not_served"]);
    const orphan = await blobs.store("named by no event", { class: "public" });
    for (const blob of [orphan, { sha256: `sha256:${"0".repeat(64)}` as const }]) assert.equal((await load(server, blob)).error?.code, "not_found");
    // The same bytes in a place that is served are served.
    await original(server, '{"message":{}}', { origin: "web" });
    const [again] = [await blobs.store('{"message":{}}', { class: "public" })];
    assert.equal((await load(server, again)).status, 200);
  });
});

describe("HTTP-13 large blobs and parts of them", () => {
  test("a part is a slice of the content, also of a private blob, whose salt nobody sees", async () => {
    const server = await startTestServer();
    const content = pattern(300_001);
    const size = content.length;
    const [plain, salted, empty] = [await original(server, content), await workFile(server, "data.bin", content), await workFile(server, "empty.txt", "")];
    assert.notEqual(salted.sha256, plain.sha256);
    const parts: [range: string, from: number, to: number][] = [
      ["bytes=0-0", 0, 1], ["bytes=0-9", 0, 10], ["bytes=5-9", 5, 10], ["bytes=100000-", 100_000, size], ["bytes=-1", size - 1, size], ["bytes=-70000", size - 70_000, size], ["bytes=0-", 0, size],
      [`bytes=0-${size - 1}`, 0, size], [`bytes=${size - 1}-${size + 500}`, size - 1, size], [`bytes=-${size + 5}`, 0, size], ["bytes=16-31", 16, 32], ["Bytes=5-9", 5, 10],
    ];
    // Bun would cut the answer for some of these by itself.
    const whole = ["bytes=0-1,5-9", "bytes=0-1, -1", "bytes=9-5", "bytes=-", "bytes=a-b", "bytes=1", "items=0-5", "0-5", "bytes=0x1-5", "bytes=+1-5", "", "bytes= 0-9", "bytes=0 -9"];
    for (const blob of [plain, salted]) {
      for (const [Range, from, to] of parts) {
        for (const conditional of [{}, { "If-Range": `"${blob.sha256}"` }]) {
          const { status, headers, bytes } = await load(server, blob, { Range, ...conditional });
          assert.deepEqual([status, headers.get("content-range"), headers.get("content-length")], [206, `bytes ${from}-${to - 1}/${size}`, String(to - from)], Range);
          assert.ok(Buffer.from(bytes).equals(content.subarray(from, to)), `${Range}: other bytes`);
        }
      }
      for (const headers of [{}, ...whole.map((Range) => ({ Range })), ...['"another"', `W/"${blob.sha256}"`, "Wed, 23 Dec 2026 00:00:00 GMT", ""].map((tag) => ({ Range: "bytes=0-9", "If-Range": tag }))]) {
        const answer = await load(server, blob, headers);
        assert.deepEqual([answer.status, answer.headers.get("content-range")], [200, null], JSON.stringify(headers));
        assert.ok(Buffer.from(answer.bytes).equals(content), `${JSON.stringify(headers)}: other bytes`);
      }
      for (const Range of [`bytes=${size}-`, `bytes=${size + 10}-${size + 20}`, "bytes=-0"]) {
        const { error, headers } = await load(server, blob, { Range });
        assert.deepEqual([error?.code, headers.get("content-range"), headers.get("cache-control")], ["range_not_satisfiable", `bytes */${size}`, "no-store"], Range);
      }
    }
    assert.deepEqual([(await load(server, empty)).status, (await load(server, empty)).bytes.length], [200, 0]);
    assert.equal((await load(server, empty, { Range: "bytes=0-" })).error?.code, "range_not_satisfiable");
  });

  test("a blob that is not what the ledger names is refused, whole and in parts", async () => {
    const server = await startTestServer();
    const damage: [string, (path: string) => void, code: string][] = [
      ["shortened", (path) => truncateSync(path, 60_000), "blob_corrupt"],
      ["longer", (path) => writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.alloc(10)])), "blob_corrupt"],
      ["one bit", (path) => { const bytes = readFileSync(path); bytes[50_000]! ^= 1; writeFileSync(path, bytes); }, "blob_corrupt"],
      ["empty", (path) => truncateSync(path, 0), "blob_corrupt"],
      ["gone", (path) => rmSync(path), "blob_missing"],
    ];
    for (const [index, [what, act, code]] of damage.entries()) {
      for (const blob of [await original(server, pattern(100_000 + index)), await workFile(server, "data.bin", pattern(100_000 + index))]) {
        // Read before, so an answer from memory would be a good one.
        assert.equal((await load(server, blob)).status, 200);
        act(fileOf(server, blob));
        assert.equal((await load(server, blob)).error?.code, code, `${what}, ${blob.class}`);
        assert.equal((await load(server, blob, { Range: "bytes=0-9" })).error?.code, code, `a part, ${what}, ${blob.class}`);
      }
    }
    assert.deepEqual(server.seams.log.entries, []);
  });

  test("whoever loads a file in many parts has it checked once a minute", async () => {
    let checks = 0;
    const counting = (blobs: BlobFiles): BlobFiles => ({
      ...blobs,
      async open(blob) {
        const file = await blobs.open(blob);
        return { ...file, slice: (from, to) => { if (from === 0 && to === file.size) checks++; return file.slice(from, to); } };
      },
    });
    const server = await startTestServer({ parts: { acquire: (...args) => { const held = acquire(...args); return { ...held, load: async (progress) => { const all = await held.load(progress); return { ...all, blobs: counting(all.blobs) }; } }; } } });
    const blob = await original(server, pattern(100_000));
    for (let part = 0; part < 20; part++) assert.equal((await load(server, blob, { Range: `bytes=${part * 100}-${part * 100 + 99}` })).status, 206);
    assert.equal(checks, 1);
    const path = fileOf(server, blob);
    const bytes = readFileSync(path);
    bytes[0]! ^= 1;
    writeFileSync(path, bytes);
    server.seams.clock.advance(60_000);
    assert.equal((await load(server, blob, { Range: "bytes=500-599" })).error?.code, "blob_corrupt");
  });

  test("eight readers of 50 MB that stop reading cost next to nothing and are cut off in the end", { timeout: 60_000 }, async () => {
    // Bun looks at idle connections every four seconds, in real time, so 8 s are at least 4. The first answer needs up to one,
    // in which the server reads the 50 MB and nothing moves.
    const server = await startTestServer({ limits: { stalledConnectionMs: 8_000 } });
    const content = pattern(50 * MIB);
    const blob = await original(server, content);
    assert.equal(createHash("sha256").update((await load(server, blob)).bytes).digest("hex"), blob.sha256.slice(7));
    const settle = async () => { for (let round = 0; round < 3; round++) { Bun.gc(true); await new Promise((resolve) => { setTimeout(resolve, 50); }); } return process.memoryUsage.rss(); };
    const before = await settle();
    const readers = await Promise.all(Array.from({ length: 8 }, () => RawClient.open(server.socket)));
    for (const [index, reader] of readers.entries()) {
      reader.stall();
      reader.send(requestText("GET", `/v1/blobs/${blob.sha256}`, index % 2 === 0 ? {} : { Range: "bytes=1000-" }));
    }
    // Everybody else is served meanwhile.
    for (let round = 0; round < 20; round++) (await server.client.call("getHealth")).ok();
    const grown = ((await settle()) - before) / MIB;
    assert.ok(grown < 10, `${grown.toFixed(1)} MB more`);
    await new Promise((resolve) => { setTimeout(resolve, 13_000); });
    for (const reader of readers) {
      reader.resume();
      await assert.rejects(reader.readTo("this is not in the content"), /the server closed the connection/);
    }
  });
});
