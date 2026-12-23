// SPDX-License-Identifier: AGPL-3.0-only

// There is no snapshot of a projection: every answer comes from the ledger that this start has read and checked line by
// line. These tests hold that, so that whoever adds one has to answer the case first.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hostileProject } from "./hostile.ts";
import { type Reading, mixedDocument, serve } from "./support.ts";

const indexOf = (root: string): string => join(root, ".keraia/index");

async function bodies(server: Reading, calls: ReturnType<typeof hostileProject>["calls"]): Promise<string[]> {
  const found: string[] = [];
  for (const [operation, params] of calls) found.push(JSON.stringify((await server.client.call(operation as never, { params } as never)).ok()));
  return found;
}

test("READ-08 every answer is the same with the index there, deleted under the server, old, foreign or garbage", async () => {
  const { desk, calls } = hostileProject();
  const { root } = desk.project.paths;
  const first = await serve(desk);
  const right = await bodies(first, calls);
  rmSync(indexOf(root), { recursive: true, force: true });
  assert.deepEqual(await bodies(first, calls), right, "deleted under a running server");
  await first.stop();

  const forged = JSON.parse(right[2]!) as object;
  const contents = ["", "{", "\0".repeat(4_096), JSON.stringify({ algorithm: "label@0", head: { seq: 3, hash: "sha256:0" }, documents: [forged] })];
  for (const content of contents) {
    mkdirSync(indexOf(root), { recursive: true });
    for (const name of ["projections.json", "documents.json", "labels", "ledger.idx", "read.sqlite"]) writeFileSync(join(indexOf(root), name), content);
    const server = await serve(root);
    assert.deepEqual(await bodies(server, calls), right, JSON.stringify(content.slice(0, 20)));
    await server.stop();
  }
});

test("READ-08 one changed byte in an old line stops the start, whatever lies in the index", async () => {
  const { desk } = mixedDocument();
  const { root } = desk.project.paths;
  await (await serve(desk)).stop();
  mkdirSync(indexOf(root), { recursive: true });
  const file = join(root, ".keraia/ledger/events.jsonl");
  assert.ok(existsSync(file));
  const lines = readFileSync(file, "utf8").split("\n");
  const at = lines.findIndex((line) => line.includes('"claim.asserted"') && line.includes("It is better"));
  assert.ok(at > 0 && at < lines.length - 5, "an old line");
  writeFileSync(join(indexOf(root), "projections.json"), JSON.stringify({ head: (JSON.parse(lines.at(-2)!) as { hash: string }).hash }));
  // The same length and the same last line.
  writeFileSync(file, lines.with(at, lines[at]!.replace("It is better", "It is bettor")).join("\n"));
  await assert.rejects(serve(root), (error: { code?: string }) => error.code === "ledger_corrupt");
});
