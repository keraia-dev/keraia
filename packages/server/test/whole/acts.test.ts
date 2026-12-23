// SPDX-License-Identifier: AGPL-3.0-only

// All modules together, and a person who does something while they work. Whatever the moment, the document ends as it would
// have without that, except for what the person has changed, and nobody pays for more than what the act itself brings about.

import assert from "node:assert/strict";
import type { Ulid } from "@keraia/schema";
import { ended, test, turnOf } from "../sessions/support.ts";
import { COPY, type World, documentOf, headOf, lineOf, workOf, world } from "./world.ts";

/** Every so many steps. With `KERAIA_EVERY=1` at each one, about a hundred for each act. */
const EVERY = Number(process.env["KERAIA_EVERY"] ?? 9);
/** Steps of the writer and of the socket: whoever is held there holds the act as well. */
const NOT_HERE = /^(command\.|respond\.|load\.|commit\.|append\.|sync\.|publish\.|start\.|stop\.|lock\.|recovery\.)/;

interface Act {
  /** `false`: there was nothing to do it to yet, or it came too late. */
  run(world: World, session: Ulid): Promise<boolean>;
  /** What the document says after it. */
  changes?(document: readonly string[]): string[];
  /** Requests to the generator that it may cost. */
  readonly costs: number;
}

const isAccepted = ({ status }: { status: number }): boolean => {
  assert.ok(status < 500, `the answer is ${status}`);
  return status < 300;
};
const EDITED = "We compare only systems with code.";

const ACTS: Record<string, Act> = {
  "RUN-15 wherever a person stops the session, writes and lets it go on, the document is the same": {
    costs: 3,
    async run(run, session) {
      const turn = turnOf(run, session);
      if (turn === undefined) return false;
      const stop = () => run.client.call("abortTurn", { params: { session }, body: { turn } });
      const [stopped] = await Promise.all([stop(), stop(), run.client.call("sendInput", { params: { session }, body: { text: "Think of the reader.", mode: "steer" } })]);
      return isAccepted(stopped);
    },
  },
  "RUN-08 wherever a person edits a claim, the words of the person stay": {
    costs: 3,
    async run(run) {
      const claim = run.of("claim.asserted").findLast(({ data }) => data.kind === "authorial" && data.slot !== "heading")?.data.claim;
      return claim !== undefined && isAccepted(await run.client.call("editClaim", { params: { claim }, body: { version: 1, cm: EDITED } }));
    },
    changes: (document) => document.map((line) => (line.includes("We compare") ? `results/body: ${EDITED}` : line)),
  },
  "RUN-19 wherever a person goes on in a new session, it takes over what was done": {
    costs: 4,
    run: async (run, session) => isAccepted(await run.client.call("createSession", { body: { document: "review", continues: session } })),
  },
};

for (const [name, act] of Object.entries(ACTS)) {
  test(name, async () => {
    const steps: string[] = [];
    let isOn = false;
    const plain = await world({ watch(step, before) { isOn ||= step === "start.ready"; if (isOn && !NOT_HERE.test(step)) steps.push(`${step} ${before}`); } });
    await plain.finish();
    const [document, files, asked] = [documentOf(plain), workOf(plain.root), plain.asked()];
    await ended(plain);

    let done = 0;
    for (const at of steps.filter((_, i) => i % EVERY === 0)) {
      let isDone = false;
      let acting: Promise<void> | undefined;
      let run!: World;
      run = await world({
        async watch(step, before) {
          const session = `${step} ${before}` === at && !acting ? headOf(run) : undefined;
          if (session === undefined) return;
          acting = act.run(run, session).then((was) => { isDone = was; });
          // Some acts wait for the very step that is held here.
          await Promise.race([acting, new Promise((resolve) => { setTimeout(resolve, 20); })]);
        },
      });
      await run.finish();
      await acting;
      await run.finish();
      await run.quiet();
      if (isDone) done += 1;
      const session = headOf(run)!;
      assert.ok(run.of("document.submitted").some((event) => lineOf(run, session).has(event.session!)), at);
      assert.deepEqual({ document: documentOf(run, session), files: workOf(run.root) }, { document: isDone && act.changes ? act.changes(document) : document, files }, at);
      assert.ok(run.asked()["gen"]! <= asked["gen"]! + act.costs, `${at}: ${run.asked()["gen"]} requests instead of ${asked["gen"]}`);
      assert.equal(run.net.count(COPY), 1, at);
      // Whoever was heard was heard once.
      const answered = new Set(run.of("model.responded").filter(({ data }) => data.outcome === "ok").map(({ data }) => data.call));
      const heard = run.of("model.requested").filter(({ data }) => answered.has(data.call)).flatMap(({ data }) => data.inputs ?? []);
      for (const { hash, data } of run.of("input.received")) if (data.origin === "user") assert.equal(heard.filter((input) => input === hash).length, 1, at);
      assert.deepEqual(run.seams.log.entries.filter(({ level }) => level === "error"), [], at);
      await ended(run);
    }
    assert.ok(done > 0, "at some of the steps there was something to do it to");
  });
}
