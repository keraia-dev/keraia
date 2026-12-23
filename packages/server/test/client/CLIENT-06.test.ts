// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { LIMITS, type Limits } from "../../src/limits.ts";
import { answerOf, retractionCheck } from "../read/events.ts";
import { DENSE, mixedDocument, serve } from "../read/support.ts";
import { eventually as really } from "../start/processes.ts";
import { PATIENT, scratch } from "../start/support.ts";
import { ledgerOf } from "../support/project.ts";
import { Applied } from "./state.ts";
import { follow, sleep } from "./support.ts";

/** A heartbeat of the server, and three of them are the patience of the client. */
const HEARTBEAT = 300;

interface Written { state: { count: number; label: string }; interruptions: number }

for (const [what, count, size, limits, isCut] of [
  ["little was sent meanwhile", 5, 100, {}, false],
  ["10 MB were sent meanwhile", 270, 40_000, { stalledConnectionMs: 2_000, bufferedFrames: 64 }, true],
] as const satisfies readonly [string, number, number, Partial<Limits>, boolean][]) {
  describe("CLIENT-06", () => {
    test(`CLIENT-06 a client that was stopped and goes on has what one has that was never stopped: ${what}`, PATIENT, async () => {
      const { desk, paraphrase, idOf } = mixedDocument();
      const claim = idOf(paraphrase);
      const server = await serve(desk, { limits: { published: { ...LIMITS.published, heartbeatMs: HEARTBEAT }, ...limits } });
      // The server lives in real time here, because the client does.
      let last = Date.now();
      const time = setInterval(() => { const now = Date.now(); server.seams.clock.advance(now - last); last = now; }, 20);
      after(() => { clearInterval(time); });
      const applied = new Applied();
      const never = follow(server.root, { after: "start", onEvent: (event) => applied.add(event) });
      const view = never.client.view("getClaim", { claim });
      await never.live();

      const file = join(scratch(), "state");
      const child = spawn(process.execPath, [join(import.meta.dirname, "follower-child.ts"), server.root, claim, file], { stdio: "inherit" });
      after(() => { child.kill("SIGKILL"); });
      const written = (): Written | undefined => {
        try {
          return JSON.parse(readFileSync(file, "utf8")) as Written;
        } catch {
          return undefined;
        }
      };
      await really("the child has the claim", () => written()?.state.count === ledgerOf(server.root).length);
      assert.equal(written()!.state.label, "verified");

      child.kill("SIGSTOP");
      const from = performance.now();
      const { url, ...fetched } = answerOf("crossref").fetch;
      const responses = [{ ...answerOf("crossref"), fetch: { ...fetched, url: `${url}?${"x".repeat(size)}` } } as ReturnType<typeof answerOf>];
      for (let n = 1; n <= count; n += 10) {
        await server.record(...Array.from({ length: Math.min(10, count - n + 1) }, (_, index) => retractionCheck(desk, DENSE, { responses, ...(n + index === count && { reason: "retracted" }) })));
        await sleep(1);
      }
      if (isCut) assert.ok(count * size > 10_000_000);
      // Longer than the patience of the client and the second it adds.
      while (performance.now() - from < 3 * HEARTBEAT + 1_600) await sleep(20);
      child.kill("SIGCONT");

      const { length } = ledgerOf(server.root);
      await never.until("everything here", () => applied.count === length && !view.isOutdated);
      await really("everything there", () => written()?.state.count === length && written()?.state.label === "rejected");
      assert.deepEqual(written()!.state, JSON.parse(JSON.stringify({ ...applied.with(never.client), label: view.body!.label })));
      // Behind 64 frames the server cuts anybody, on a busy machine also the one that reads all the time. It comes back like the other.
      if (isCut) return;
      assert.equal(written()!.interruptions, 0, "the watchdog fired before the bytes were read that had arrived");
      assert.equal(never.phases.filter((phase) => phase === "offline").length, 0);
    });
  });
}
