// SPDX-License-Identifier: AGPL-3.0-only

// What everything that the server starts knows about the sandbox. That it holds is in packages/workers/test/sandbox.test.ts.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Sandbox } from "@keraia/workers";
import { createOutside } from "../../src/outside/index.ts";
import { Confined, type Found, type Look, lookHere } from "../../src/outside/sandbox.ts";
import { PATIENT, startWork } from "./support.ts";

const PAGE = { format: "html", bytes: new TextEncoder().encode(`<title>Notes</title><article><p>${"The retriever improves recall on the public questions. ".repeat(12)}</p></article>`), deadlineMs: 30_000 } as const;
const isSandbox = ({ code }: { code: string }) => code === "sandbox_unavailable";

/** A server that finds what `find` says, over the real Python. */
async function serverThatFinds(find: Look) {
  const server = await startWork({ parts: { outside: (surroundings) => createOutside(surroundings, find) } });
  return { ...server, warning: async () => (await server.client.call("getHealth")).ok().status.warnings.find(isSandbox) };
}

describe("RELEASE-11 one look at the sandbox stands for everything", () => {
  test("RELEASE-11 a file is read without a sandbox: health says it at once, and a session that starts then says the same", PATIENT, async () => {
    let looks = 0;
    const real = await lookHere();
    assert.ok(real.sandbox && real.python, "this needs a machine with a sandbox and the Python of py/");
    const found: Found[] = [{ python: real.python, missing: "leaks" }, real];
    const { core, seams, warning } = await serverThatFinds(async () => found[Math.min(looks++, 1)]!);
    assert.equal(await warning(), undefined, "nobody has looked");
    const first = await core.extractor.extract(PAGE);
    assert.deepEqual([first.ok, first.ok && first.unsandboxed], [true, true], "a draft goes on, and the text says how it was read");
    assert.match((await warning())!.message, /shell is off.*without protection.*released/);
    assert.deepEqual(await core.shell.sandbox!(), { active: false, kind: "none" });
    assert.equal((await core.checker.identity()).ok, false);
    assert.equal(looks, 1);
    assert.ok(seams.log.entries.some(({ code, facts }) => code === "sandbox_unavailable" && facts["reason"] === "leaks"));

    // Somebody has installed it. From now on a session may say that there is one, so nobody works without it any more.
    seams.clock.advance(61_000);
    const later = await core.extractor.extract(PAGE);
    assert.deepEqual([later.ok, later.ok && later.unsandboxed], [true, undefined]);
    assert.deepEqual([(await core.shell.sandbox!()).active, await warning(), looks], [true, undefined, 2]);
  });

  test("RELEASE-11 what began without a sandbox ends its work, and what comes later runs in the one that was found", async () => {
    const [sandbox, held] = [{} as Sandbox, Promise.withResolvers<void>()];
    let found: Found = { missing: "leaks" };
    const [closed, firsts]: [(Sandbox | null)[], boolean[]] = [[], []];
    const workers = new Confined(async () => found, (inside, isFirst) => { firsts.push(isFirst); return { inside, close: async () => { closed.push(inside); } }; });
    const first = workers.use(async ({ inside }) => { await held.promise; return inside; });
    assert.equal(await workers.use(async ({ inside }) => inside), null);
    found = { sandbox };
    assert.equal(await workers.use(async ({ inside }) => inside), sandbox);
    assert.deepEqual(closed, [], "one of them still works");
    assert.deepEqual(firsts, [true, false], "only the first may clear away what an earlier server has left");
    held.resolve();
    assert.equal(await first, null);
    assert.deepEqual(closed, [null]);
    await workers.close();
    assert.deepEqual(closed, [null, sandbox]);
  });
});
