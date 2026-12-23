// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { type Request, READY, calls, ended, handleIn, said, scene, scriptedTools, test, text } from "./support.ts";

// What `read` does with its downloads and jobs when the signal fires is for SRC to show. Here is what the loop promises
// to every tool: the signal, one commit for the effect and the end, and no commit after a stop.
for (const isDeaf of [false, true]) {
  test(`RUN-12 a stop inside the second of four calls: it ends as aborted, the others never begin, and no handle is given (${isDeaf ? "the tool does not listen" : "the tool stops"})`, async () => {
    const batch = (request: Request) => calls(["find", { query: "1" }], ["read", { source: handleIn(request, "s") }], ["find", { query: "3" }], ["find", { query: "4" }]);
    const again = (request: Request) => calls(["read", { source: handleIn(request, "s") }]);
    const run = await scene({ tools: scriptedTools({ deaf: isDeaf ? ["read"] : [] }), script: [...READY, calls(["search", { query: "dense" }]), batch, again, text("Read.")] });
    const session = await run.planned();
    const reading = run.tools.hold("read");
    await run.say(session, "Go.");
    await reading.reached;
    const handles = run.of("handle.issued").length;
    assert.equal((await run.abort(session)).changed, true);
    if (isDeaf) {
      await run.quiet();
      assert.equal(run.of("tool.failed").length, 0, "it still runs, and the ledger does not say anything else");
    }
    reading.release();
    await run.rests(session, "paused", "user");

    const [, first, second, third, fourth] = run.of("tool.called").slice(-5).map(({ data }) => data.invocation);
    const endOf = (invocation: string | undefined) => run.events().find(({ type, data }) => /^tool\.(completed|failed|denied)$/.test(type) && (data as { invocation?: string }).invocation === invocation)!;
    assert.deepEqual([first, second, third, fourth].map(endOf).map(({ type, data }) => [type, (data as { reason?: string }).reason]), [["tool.completed", undefined], ["tool.failed", "aborted"], ["tool.denied", "interrupted"], ["tool.denied", "interrupted"]]);
    assert.deepEqual([run.of("handle.issued").length, run.of("snapshot.stored").length], [handles, 0]);
    assert.deepEqual(run.tools.ran.map(({ tool }) => tool), ["search", "find", "read"]);

    (await run.client.call("resumeSession", { params: { session } })).ok();
    await run.rests(session, "idle");
    assert.match(said(run.requests()[4]!).join("\n"), /The person stopped this call\. It has no result\./);
    assert.equal(run.of("snapshot.stored").length, 1, "the same call may be made again");
    await ended(run);
  });
}
