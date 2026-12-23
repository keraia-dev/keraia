// SPDX-License-Identifier: AGPL-3.0-only

// Commands that arrive one after the other and prepare for different times.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import type { CommandOperation } from "../../src/contract/index.ts";
import type { CommandHandler, Routes } from "../../src/ports/index.ts";
import { type CoreServer, EXAMPLES, type Example, claimRoutes, decision, eventsOf, everyCommand, projectWithClaim, serve } from "../commands/support.ts";
import { ledgerOf } from "../support/project.ts";
import { within } from "../support/wait.ts";

/** The routes of the tests of CMD, whose commands prepare until the test lets them go, in the order it wants. */
async function slowly() {
  const project = projectWithClaim();
  const waiting: { readonly operation: CommandOperation; release(error?: Error): void }[] = [];
  const server = await serve((core) => Object.fromEntries(Object.entries(claimRoutes(core)).map(([operation, route]) => {
    const { command } = route as { command: CommandHandler<CommandOperation, unknown> };
    return [operation, { command: { ...command, async prepare(request) {
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      waiting.push({ operation: operation as CommandOperation, release: (error) => (error ? reject(error) : resolve()) });
      await promise;
      return command.prepare?.(request);
    } } satisfies CommandHandler<CommandOperation, unknown> }];
  })) as Routes, { root: project.root });
  /** Resolves when so many commands prepare, so that the next one is sent after they have arrived. */
  const preparing = (count: number) => within((async () => { while (waiting.length < count) await server.seams.clock.turn(); })(), () => `${waiting.length} of ${count} commands prepare`);
  return { server, project, waiting, preparing };
}
const settle = async ({ seams: { clock } }: CoreServer) => { for (let turns = 0; turns < 10; turns++) await clock.turn(); };

describe("commands are decided in the order in which they arrived", () => {
  test("WRITER-18 the messages of one session keep their order, however long each of them prepares", async () => {
    const { server, project: { root, session }, waiting, preparing } = await slowly();
    const texts = ["first", "second", "third"];
    const answers = [];
    for (const text of texts) {
      answers.push(server.client.call("sendInput", { params: { session }, body: { text, mode: "queue" } }));
      await preparing(answers.length);
    }
    for (const { release } of waiting.toReversed()) {
      release();
      await settle(server);
    }
    const inputs = (await Promise.all(answers)).map((answer) => answer.ok().input);
    assert.deepEqual(ledgerOf(root).filter(({ type }) => type === "input.received").map(({ id }) => id), inputs);
  });

  test("HTTP-16 of two decisions about one claim the first one counts, even if the second is ready before it", async () => {
    const { server, project, waiting, preparing } = await slowly();
    const [first, second] = [randomUUID(), randomUUID()];
    const rejected = server.client.call("recordDecisions", { key: first, body: decision("reject", project, 1) });
    await preparing(1);
    const signed = server.client.call("recordDecisions", { key: second, body: decision("sign", project, 1) });
    await preparing(2);
    waiting[1]!.release();
    await settle(server);
    assert.equal(eventsOf(project.root, second).length, 0, "the second has overtaken the first");
    waiting[0]!.release();
    await rejected;
    await signed;
    const decided = ledgerOf(project.root).filter(({ type }) => type === "human.decided");
    assert.equal(decided[0]!.command!.key, first);
  });

  test("WRITER-18 one that is refused, and one that fails, hold up nobody, and those behind them keep their order", async () => {
    const { server, project: { root, session }, waiting, preparing } = await slowly();
    const send = (body: object) => server.client.call("sendInput", { params: { session }, body: body as never });
    const slow = send({ text: "slow", mode: "queue" });
    await preparing(1);
    const failing = send({ text: "failing", mode: "queue" });
    await preparing(2);
    // Refused at once. Whoever comes after it still has to wait for the slow one.
    (await send({ text: "no mode" })).refused("invalid_request");
    const last = send({ text: "last", mode: "queue" });
    await preparing(3);
    waiting[1]!.release(new Error("this one breaks"));
    (await failing).refused("internal");
    waiting[2]!.release();
    await settle(server);
    waiting[0]!.release();
    const inputs = [(await slow).ok().input, (await last).ok().input];
    assert.deepEqual(ledgerOf(root).filter(({ type }) => type === "input.received").map(({ id }) => id), inputs);
  });

  // What a new session needs may be a model that takes a minute to load.
  test("HTTP-16 a stop does not wait for a branch of the same session that still prepares", async () => {
    const [arrived, branching] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const { client } = await serve(everyCommand(({ operation, answer }) => ({
      prepare: async () => { if (operation === "branchSession") { arrived.resolve(); await branching.promise; } },
      decide: () => ({ changed: false, body: answer }),
      answer: () => answer,
    })));
    const [branch, stop] = (["branchSession", "abortTurn"] as const).map((operation) => EXAMPLES.find((example) => example.operation === operation)!) as [Example<"branchSession">, Example<"abortTurn">];
    const { params } = stop;
    const branched = client.call("branchSession", { params, body: branch.body });
    await arrived.promise;
    (await within(client.call("abortTurn", { params, body: stop.body }), () => "the stop waits for the branch")).ok();
    branching.resolve();
    (await branched).ok();
  });

  test("WRITER-18 a decision does not wait for a message that still prepares", async () => {
    const { server, project, waiting, preparing } = await slowly();
    const message = server.client.call("sendInput", { params: { session: project.session }, body: { text: "slow", mode: "queue" } });
    await preparing(1);
    const decided = server.client.call("recordDecisions", { body: decision("reject", project, 1) });
    await preparing(2);
    waiting[1]!.release();
    (await decided).ok();
    waiting[0]!.release();
    (await message).ok();
  });
});
