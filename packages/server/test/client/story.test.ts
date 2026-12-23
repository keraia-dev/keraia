// SPDX-License-Identifier: AGPL-3.0-only

// The library against docs/api/examples/mock.ts: the recorded session from its beginning to the signature, once without
// and then with every fault the mock can play. Whatever happens, each event arrives once and in order, and each command
// is done once.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { type Fault, Mock } from "../../../../docs/api/examples/mock.ts";
import { APPROVALS, type Outcome } from "../../src/client/sending.ts";
import { type CommandOperation, OPERATIONS } from "../../src/contract/index.ts";
import { seqOf } from "../../src/client/fold.ts";
import { examples, folder } from "./scripted.ts";
import { type Followed, follow, seqs, upTo } from "./support.ts";

const PATIENT = { timeout: 120_000 };
const frames = examples("session.sse.jsonl");
const LAST = Math.max(...frames.flatMap(({ frame: { event, id } }) => (event === "ledger" ? [Number(id.split(".")[0])] : [])));
const commands = examples("session.http.jsonl").filter(({ request }) => request.method !== "GET").map(({ n, name, request, response }) => {
  for (const { id, method, path } of OPERATIONS.values()) {
    const found = method === request.method && new RegExp(`^${path.replace(/\{(\w+)\}/g, "(?<$1>[^/]+)")}$`).exec(request.path);
    if (found) return {
      name: name as string, operation: id as CommandOperation, params: { ...found.groups }, body: request.body,
      seen: Number(request.headers["X-Keraia-Seen"].split(".")[0]),
      // Until then the agent works. A command in the middle of that makes the mock play the first event of the next one as well.
      rest: frames.findIndex(({ by, after: behind }) => (by ?? behind ?? 0) >= n), code: response.body.error?.code as string | undefined,
    };
  }
  throw new Error(`no operation for ${request.path}`);
});

async function play(): Promise<{ mock: Mock; seen: Followed; root: string }> {
  const root = folder();
  writeFileSync(join(root, "keraia.toml"), "");
  const mock = new Mock({ root, speed: 300 });
  await mock.listen();
  after(() => mock.close());
  return { mock, root, seen: follow(root, { after: "start" }) };
}
/** Sends the next command of the story as soon as its person has seen enough. */
async function send({ mock, seen }: { mock: Mock; seen: Followed }, { name, operation, params, body, seen: needed, rest }: (typeof commands)[number], during: (sent: Promise<unknown>) => Promise<unknown> = async () => {}): Promise<Outcome<CommandOperation>> {
  const { client } = seen;
  await seen.until(`the moment for ${name}`, () => client.phase === "live" && mock.position >= rest && seqOf(client.cursor) >= needed && client.blocks(operation) === undefined, 20);
  let made: Outcome<CommandOperation> | undefined;
  const sent = client.send(operation, { params, body } as never).then((given) => { made = given as Outcome<CommandOperation>; });
  await during(sent);
  await seen.until(`the outcome of ${name}`, () => made !== undefined, 20);
  return made!;
}
const codeOf = (made: Outcome<CommandOperation>): string | undefined => (made.state === "not_recorded" ? made.error?.code ?? "lost" : made.state === "done" ? undefined : made.state);

describe("the recorded session", () => {
  test("from the first message to the signature", PATIENT, async () => {
    const { mock, seen } = await play();
    for (const command of commands) {
      const made = await send({ mock, seen }, command);
      assert.equal(codeOf(made), command.code, `${command.name}: ${JSON.stringify(made)}`);
    }
    await seen.until("the end of the story", () => seqOf(seen.client.cursor) === LAST, 20);
    assert.deepEqual(seqs(seen), upTo(LAST));
  });

  // Before each command another fault, so that every one of them meets approvals and other commands.
  const FAULTS: readonly Fault[] = ["lose", "drop", "busy", "cut", "behind", "restart", "update"];
  for (const [shift, first] of FAULTS.entries()) {
    test(`with a fault before each command, beginning with ${first}`, PATIENT, async () => {
      const { mock, seen } = await play();
      for (const [index, command] of commands.entries()) {
        const fault = FAULTS[(shift + index) % FAULTS.length]!;
        await seen.until("the connection", () => seen.client.phase === "live" && seqOf(seen.client.cursor) >= command.seen, 20);
        await mock.fault(fault);
        let made = await send({ mock, seen }, command);
        // The mock is busy twice, and an approval is sent once for each key press.
        for (let press = 0; press < 2 && codeOf(made) === "overloaded"; press++) {
          assert.ok(APPROVALS.has(command.operation));
          made = await send({ mock, seen }, command);
        }
        assert.equal(codeOf(made), command.code, `${command.name} after ${fault}`);
      }
      await seen.until("the end of the story", () => seqOf(seen.client.cursor) === LAST, 20);
      assert.deepEqual(seqs(seen), upTo(LAST));
    });
  }

  for (const [fault, isRecorded] of [["fail", true], ["forget", false]] as const) {
    test(`a write that fails (${fault}): the outcome is unclear until the server was restarted, and then it is certain`, PATIENT, async () => {
      const { mock, seen } = await play();
      const [create, input, confirm] = commands;
      assert.equal(codeOf(await send({ mock, seen }, create!)), undefined);
      await mock.fault(fault);
      const during = async () => {
        await seen.until("the doubt", () => [...seen.client.commands.values()].some(({ isUnclear }) => isUnclear) && seen.client.status?.state === "read_only", 20);
        await mock.fault("restart");
      };
      const made = await send({ mock, seen }, input!, during);
      assert.equal(codeOf(made), isRecorded ? undefined : "lost");
      // Not recorded is final for that key. The next key press makes another one.
      if (!isRecorded) assert.equal(codeOf(await send({ mock, seen }, input!)), undefined);
      assert.equal(codeOf(await send({ mock, seen }, confirm!)), undefined);
    });
  }

  test("a server that falls silent is left after three heartbeats, and one that begins again with an older ledger is another history", PATIENT, async () => {
    const { mock, seen } = await play();
    const { client } = seen;
    for (const command of commands.slice(0, 2)) assert.equal(codeOf(await send({ mock, seen }, command)), undefined);
    await seen.until("the plan", () => client.questions.size === 1, 20);
    const before = client.cursor;
    await mock.fault("silence");
    await seen.until("the end of the patience", () => client.interruption?.why === "silent", 1_000);
    await seen.live();
    assert.equal(client.cursor, before);
    await mock.fault("restore");
    await seen.until("another ledger", () => seen.replaced === 1 && client.phase === "live", 20);
    assert.equal(client.questions.size, 0);
    assert.ok(seqOf(client.cursor) < seqOf(before));
  });

  test("after `stop` nothing goes on by itself", PATIENT, async () => {
    const { mock, seen } = await play();
    await seen.live();
    await mock.fault("stop");
    await seen.until("the end", () => seen.client.phase === "failed");
    assert.equal(seen.client.problem!.code, "stopped");
  });
});
