// SPDX-License-Identifier: AGPL-3.0-only
// Speaks the worker protocol and breaks it in the way it is asked to.
import { existsSync, readFileSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

const [first, counter] = process.argv.slice(2) as [string, string];
const starts = existsSync(counter) ? Number(readFileSync(counter, "utf8")) + 1 : 1;
writeFileSync(counter, String(starts));
// In one step: it can be killed at any moment, and an empty file would say nothing.
writeFileSync(`${counter}.${process.pid}`, String(process.pid));
renameSync(`${counter}.${process.pid}`, join(dirname(counter), "pid"));
if (first === "always dies" || (first === "dies twice" && starts < 3)) process.exit(1);

const print = (text: string | Buffer) => {
  // Synchronous, and it goes on until everything is written: the reader may be slow.
  for (let rest = Buffer.from(text as string); rest.length > 0;) {
    try {
      rest = rest.subarray(writeSync(1, rest));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
    }
  }
};
const say = (message: unknown) => print(`${JSON.stringify(message)}\n`);

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line) as { id: number; method: string; params: { what?: string } };
  const answer = (result: unknown) => say({ jsonrpc: "2.0", id, result });
  if (method === "hello") {
    if (first === "silent") continue;
    if (first === "slow") await sleep(500);
    answer({ protocol: first === "protocol 2" ? 2 : 1, version: first === "version 2" ? "2" : "1", methods: first === "no methods" ? [] : ["do"] });
    continue;
  }
  const what = params.what!;
  if (what === "pid") answer(process.pid);
  else if (what === "echo") answer(params);
  else if (what === "die") process.exit(1);
  else if (what === "die halfway through a line") { print(`{"jsonrpc":"2.0","id":${id},"res`); process.exit(0); }
  else if (what === "no JSON") print("Traceback (most recent call last):\n");
  else if (what === "not UTF-8") print(Buffer.concat([Buffer.from(`{"jsonrpc":"2.0","id":${id},"result":"`), Buffer.from([0xff]), Buffer.from('"}\n')]));
  else if (what === "another id") say({ jsonrpc: "2.0", id: id + 1, result: 1 });
  else if (what === "no id") say({ jsonrpc: "2.0", result: 1 });
  else if (what === "result and error") say({ jsonrpc: "2.0", id, result: 1, error: { code: 1, message: "x" } });
  else if (what === "neither result nor error") say({ jsonrpc: "2.0", id });
  else if (what === "an array") say([{ jsonrpc: "2.0", id, result: 1 }]);
  else if (what === "an odd error") say({ jsonrpc: "2.0", id, error: "bad" });
  else if (what === "an endless line") for (;;) print("a".repeat(1 << 15));
  else if (what.startsWith("error ")) say({ jsonrpc: "2.0", id, error: { code: Number(what.slice(6)), message: "refused" } });
  else if (what === "echo, then a second answer") { answer(1); answer(2); }
  else if (what === "take 150 ms") setTimeout(() => answer(1), 150);
  else if (what === "write a lot to stderr and die") { writeSync(2, "x".repeat(200_000)); writeSync(2, "the reason"); process.exit(1); }
}
