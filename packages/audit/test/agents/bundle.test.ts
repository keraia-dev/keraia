// SPDX-License-Identifier: AGPL-3.0-only

// What a bundle has to show of the conversations behind a document (docs/bundle-format.md, 6.1 and 6.2).

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { VerifyRefusal, VerifyReport } from "@keraia/schema";
import type { DeskOptions } from "../../../kernel/test/document/support/desk.ts";
import { Bench, CLOSED, writeDocument } from "../verify/support/bench.ts";
import { Forgery, type Item, isStub } from "../verify/support/forge.ts";
import { type Exchange, WORDS, ask } from "./support.ts";

interface Talk { bench: Bench; own: Exchange; other?: Exchange }

/** A draft whose writer has asked a colleague. `branch`: so has the writer of another branch, before. */
function talk({ branch = false, how = "answers", desk = {} }: { branch?: boolean; how?: "answers" | "fails" | "is stopped"; desk?: DeskOptions } = {}): Talk {
  const bench = new Bench(desk);
  writeDocument(bench);
  let other: Exchange | undefined;
  if (branch) {
    const main = bench.session;
    bench.session = bench.branch();
    other = ask(bench, { family: "faux/d", during: () => { bench.search("a question of another branch"); } });
    bench.session = main;
  }
  const own = ask(bench, { how, during: () => {
    bench.search("long questions");
    bench.work({ doi: "10.1000/closed", title: "A Closed Article About Pairs of Questions", author: "Per Strom", text: CLOSED, license: null });
  } });
  bench.otherDocument();
  bench.build();
  bench.end();
  return { bench, own, ...(other && { other }) };
}
const forge = async ({ bench }: Talk, choice?: Parameters<Bench["bundle"]>[0]) => new Forgery(await bench.bundle(choice));
const codes = (answer: VerifyReport | VerifyRefusal): string[] => (answer as VerifyReport).findings.filter(({ step }) => step === "redaction").map(({ code }) => code);
const sessionOf = (item: Item): string | undefined => (isStub(item) ? undefined : item.session);
/** The full events that belong to this conversation. */
const talkIn = (f: Forgery, { conversation }: Exchange): Item[] => f.items.filter((item) => sessionOf(item) === conversation);

describe("a bundle", () => {
  test("shows every event of the conversations that its history asked for (AGENT-44)", async () => {
    for (const how of ["answers", "fails", "is stopped"] as const) {
      const made = talk({ how });
      const f = await forge(made);
      const recorded = made.bench.ledger.events.filter(({ session }) => session === made.own.conversation);
      assert.equal(talkIn(f, made.own).length, recorded.length, how);
      const answer = await f.verify();
      assert.notEqual(answer.exit, 1, JSON.stringify((answer as VerifyReport).findings));
      assert.deepEqual(codes(answer), ["hidden_events"], how);
    }
  });

  test("hides the conversations of another branch with it, and a verifier takes no offence", async () => {
    const made = talk({ branch: true });
    const f = await forge(made);
    assert.deepEqual([talkIn(f, made.other!).length, talkIn(f, made.own).length > 5], [0, true]);
    const answer = await f.verify();
    assert.notEqual(answer.exit, 1, JSON.stringify((answer as VerifyReport).findings));
    assert.deepEqual(codes(answer), ["hidden_events"]);
  });

  test("whose conversation was hidden says so, also where another branch gives stubs an excuse (AGENT-44)", async () => {
    for (const branch of [false, true]) {
      const made = talk({ branch });
      const whole = await forge(made);
      for (const item of talkIn(whole, made.own)) whole.hide(item);
      assert.ok(codes(await whole.derived().verify()).includes("refers_to_hidden"), `${branch}`);
    }
  });

  test("cannot keep the shell of a conversation and hide who answered, or whose question it was", async () => {
    const made = talk({ branch: true });
    for (const types of [["model.responded"], ["session.branched"], ["input.received", "model.requested", "model.responded", "assistant.visible"], ["model.requested", "model.responded", "assistant.visible"]]) {
      const f = await forge(made);
      for (const item of talkIn(f, made.own)) if (types.includes(item.type)) f.hide(item);
      const answer = await f.derived().verify();
      assert.equal(answer.exit, 1, types.join());
      assert.ok(codes(answer).includes("refers_to_hidden"), `${types.join()}: ${codes(answer).join()}`);
    }
  });

  test("leaves out the words of agents and the passages in them, unless somebody asks, and those of a closed article always (AGENT-56)", async () => {
    const made = talk();
    const { bench } = made;
    // The colleague has repeated a sentence of the closed article.
    const repeated = bench.blobs.put(`It says: ${CLOSED}`, { class: "model_traffic", sources: ["doi:10.1000/closed"] });
    bench.session = made.own.conversation;
    bench.record({ type: "input.received", actor: { kind: "human", username: "reader" }, session: made.own.conversation, data: { text: repeated, mode: "queue", origin: "user" } });
    const words = (f: Forgery) => [...f.files.values()].map((content) => Buffer.from(content).toString("latin1")).join("\n");
    const plain = words(await forge(made));
    assert.ok(!plain.includes(WORDS) && !plain.includes(CLOSED.slice(0, 60)));
    const all = words(await forge(made, { included: { chat: true, modelTraffic: true, work: true } }));
    assert.ok(all.includes(WORDS));
    assert.ok(!all.includes(CLOSED.slice(0, 60)));
  });
});
