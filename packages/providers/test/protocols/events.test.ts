// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { eventData } from "../../src/protocols/events.ts";

async function read(...pieces: string[]): Promise<string[]> {
  const found: string[] = [];
  for await (const data of eventData((async function* () { for (const piece of pieces) yield new TextEncoder().encode(piece); })())) found.push(data);
  return found;
}

// The rules of https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation
test("server-sent events are read as the standard says, whatever ends their lines", async () => {
  for (const end of ["\n", "\r\n", "\r"]) {
    const lines = [": a comment", "event: x", "id: 1", "data: one", "", "data:two", "data:  three", "", "event: without data", "", "data", "data: {\"a\":\"b: c\"}", ""];
    const text = lines.map((line) => `${line}${end}`).join("");
    assert.deepEqual(await read(text), ["one", "two\n three", "\n{\"a\":\"b: c\"}"], JSON.stringify(end));
    assert.deepEqual(await read(...text), ["one", "two\n three", "\n{\"a\":\"b: c\"}"], `${JSON.stringify(end)}, one by one`);
  }
});

test("an event without its empty line did not arrive", async () => {
  for (const half of ["data: half", "data: half\n", "data: half\r\n"]) assert.deepEqual(await read("data: whole\n\n", half), ["whole"]);
  assert.deepEqual(await read(), []);
});

test("a long line that arrives in many pieces takes no longer for it", { timeout: 20_000 }, async () => {
  const piece = "x".repeat(16);
  const [data] = await read("data: ", ...Array.from({ length: 200_000 }, () => piece), "\n\n");
  assert.equal(data!.length, 200_000 * 16);
});
