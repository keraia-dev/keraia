// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cursorOf } from "../../src/ports/index.ts";
import type { Hold } from "../support/steps.ts";
import { READY, calls, ended, scene, test, text, turnOf, wrote } from "./support.ts";

const LINES = 40;

test("RUN-13 a stop that arrives during the write of a section comes after it, and the call has its real end", async () => {
  const body = Array.from({ length: LINES }, (_, n) => `We leave out the systems of group ${"abcdefghij"[n % 10]}${"klmn"[Math.floor(n / 10)]}.`).join("\n");
  const run = await scene({ script: [...READY, calls(wrote(body), ["find", { query: "x" }]), text("Done.")] });
  const session = await run.planned();
  const writing = run.seams.steps.hold("tool.end");
  await run.say(session, "Go.");
  await writing.reached;

  // Another process sends the stop, and this one does nothing for 300 ms, with half of the events in the file.
  const turn = turnOf(run, session)!;
  const stopped = Promise.withResolvers<string>();
  let next: Hold | undefined;
  run.seams.steps.at("append.partial", () => {
    // The generator would take its time now.
    next = run.seams.steps.hold("tool.start");
    const headers = ["Content-Type: application/json", "X-Keraia-Client: other/1", "Idempotency-Key: 5f7d5e0c-7f3a-4bb1-9d0a-1f2e3d4c5b6a", `X-Keraia-Seen: ${cursorOf(run.records.history.head)}`];
    const other = spawn("curl", ["-s", "--unix-socket", run.socket, "-X", "POST", ...headers.flatMap((header) => ["-H", header]), "-d", JSON.stringify({ turn }), `http://localhost/v1/sessions/${session}/abort`], { stdio: ["ignore", "pipe", "inherit"] });
    let answer = "";
    other.stdout.on("data", (part: Buffer) => { answer += part.toString(); });
    other.on("close", () => stopped.resolve(answer));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  });
  writing.release();
  const answer = JSON.parse(await stopped.promise) as { changed?: boolean };
  assert.equal(answer.changed, true, JSON.stringify(answer));
  next!.release();
  await run.rests(session, "paused", "user");

  const asserted = run.of("claim.asserted");
  const completed = run.of("tool.completed").at(-1)!;
  assert.equal(asserted.length, LINES + 1);
  assert.ok(asserted.every(({ command }) => command!.key === completed.command!.key), "one command");
  assert.ok(completed.seq < run.of("session.paused").at(-1)!.seq);
  assert.deepEqual([run.of("tool.failed").length, run.of("tool.denied").map(({ data }) => data.reason)], [0, ["interrupted"]]);
  await ended(run);
});
