// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { newUlid } from "@keraia/kernel/core";
import type { NewEvent, Ulid } from "@keraia/schema";
import { MODEL } from "../../../kernel/test/document/support/desk.ts";
import { Contradiction } from "../../src/writer/contradictions.ts";
import { READY, calls, ended, test, text } from "../sessions/support.ts";
import { duo } from "./support.ts";

test("nothing says that a question was asked whose call is not there, or has its answer already", async () => {
  const run = await duo({ script: [...READY, calls(["ask_colleague", { purpose: "find", question: "Which systems?" }]), text("Done.")], colleague: [text("All of them.")] });
  const writer = await run.planned();
  await run.say(writer, "Go.");
  await run.rests(writer, "idle");
  const [branched] = run.of("session.branched");
  const { asked: answered } = branched!.data;
  assert.ok(answered);
  const id = () => newUlid({ now: () => run.seams.clock.now(), random: run.seams.random });
  const { length } = run.events();
  for (const asked of [id(), answered as Ulid]) {
    const [branch, message]: NewEvent[] = [
      { ...branched!, session: id(), data: { ...branched!.data, asked } },
      { type: "input.received", actor: MODEL, session: branched!.session!, data: { text: run.of("input.received", branched!.session!)[0]!.data.text, mode: "queue", origin: "agent", asked } },
    ];
    for (const { type, actor, session, data } of [branch!, message!]) {
      await assert.rejects(run.core.journal.record((tx) => { tx.append({ type, actor, session, data } as NewEvent); }), Contradiction, type);
    }
  }
  assert.equal(run.events().length, length);
  await ended(run);
});
