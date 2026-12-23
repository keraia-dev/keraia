// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: a loader that takes whole lines for whole commands; a recovery that keeps them; a commit of several events
// without a command.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { Ledger, LedgerError, sha256 } from "@keraia/kernel/core";
import { retractClaim, writeSection } from "@keraia/kernel/document";
import type { Actor, LedgerEvent, Ulid } from "@keraia/schema";
import { MODEL } from "../../../kernel/test/document/support/desk.ts";
import { HumanContext, type Transaction } from "../../src/ports/index.ts";
import { currentOf, eventsOf, headOf } from "../commands/support.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { seededRandom } from "../support/seams.ts";
import { PATIENT, assertReplay, bytesOf, headFile, inChild, projectWithClaims, recover, rejectAll, scratch, withCore, withFileLimit } from "./support.ts";

const runtime = { now: () => Date.UTC(2026, 11, 4), random: seededRandom("cut"), sync: () => {} };
const codeOf = (run: () => unknown): string => {
  try {
    run();
    return "opened";
  } catch (error) {
    if (error instanceof LedgerError) return error.code;
    throw error;
  }
};
/** The arguments of a call whose parenthesis is at `open`. Enough for this code: no bracket in a string of such a call stands alone. */
function argumentsAt(text: string, open: number): string[] {
  const found: string[] = [];
  let [depth, from] = [0, open + 1];
  for (let at = open; ; at++) {
    const char = text[at]!;
    if ("([{".includes(char)) depth++;
    if (")]}".includes(char)) depth--;
    if (depth > 1 || !(char === "," || depth === 0)) continue;
    found.push(text.slice(from, at).trim());
    if (depth === 0) return found;
    from = at + 1;
  }
}
const human = HumanContext.of({ username: "reader" });
const person: Actor = human.actor;

describe("WRITER-06 only the first events of a command survive", () => {
  const project = projectWithClaims(3);
  const { session, evidence, claims } = project;
  const reject = (tx: Transaction, claim: Ulid) => {
    const { data: { version }, hash } = currentOf(tx, claim)!;
    tx.append({ type: "human.decided", actor: person, session, data: { decision: "reject", claim, version, on: hash } });
  };
  /** Commands of several events, by the kernel where it has them. */
  const commands: Record<string, (tx: Transaction) => void> = {
    "all claims rejected": (tx) => { for (const { id } of claims) reject(tx, id); },
    "a claim rejected and retracted": (tx) => {
      reject(tx, claims[1]!.id);
      retractClaim(tx.kernel, { session, actor: person, claim: claims[1]!.handle });
    },
    "a section written again": (tx) => { writeSection(tx.kernel, { session, actor: MODEL, section: "results", title: "Results", body: `Dense retrieval is better [[${evidence}]].`, mode: "replace" }); },
  };

  test("WRITER-06 a command cut anywhere is refused as torn, and the recovery removes it as a whole", PATIENT, async () => {
    const { records, stop } = await withCore({ root: project.root });
    const states: { name: string; before: Buffer; head: Buffer; after: Buffer }[] = [];
    for (const [name, decide] of Object.entries(commands)) {
      const [before, head] = [bytesOf(project.root), readFileSync(headFile(project.root))];
      const { events } = records.writer.commit(decide, { command: { key: randomUUID(), fingerprint: `hmac-${sha256(name)}` }, human });
      assert.ok(events.length > 1, `${name} is one event`);
      states.push({ name, before, head, after: bytesOf(project.root) });
    }
    await stop();

    let cuts = 0;
    const smallest = Math.min(...states.map(({ before, after }) => after.length - before.length));
    for (const { name, before, head, after } of states) {
      const lines = (bytes: Buffer) => bytes.toString().split("\n").length - 1;
      const folder = join(scratch(), "ledger");
      mkdirSync(folder);
      const file = join(folder, "events.jsonl");
      /** The head is written after the sync, so it still names the event before the command. */
      const cut = (length: number) => { for (const [path, bytes] of [[file, after.subarray(0, length)], [join(folder, "head"), head]] as const) writeFileSync(path, bytes); };
      const opened = () => { const ledger = Ledger.open(folder, { runtime }); ledger.close(); return ledger.events.length; };
      cut(after.length);
      assert.equal(opened(), lines(after), `${name}: a complete command is never cut`);

      cut(after.length);
      const ends = new Set([...after.entries()].filter(([, byte]) => byte === 10).map(([index]) => index + 1));
      // Every byte of the smallest command, and of the others every end of a line, the places next to it and some between.
      const isSmallest = after.length - before.length === smallest;
      for (let length = after.length - 1; length > before.length; length--) {
        const atEnd = [length - 1, length, length + 1].some((place) => ends.has(place));
        if (!isSmallest && !atEnd && length % 23 !== 0) continue;
        truncateSync(file, length);
        assert.equal(codeOf(opened), "torn", `${name}, cut after ${length - before.length} bytes`);
        cuts++;
        if (!atEnd && length % 101 !== 0) continue;
        const ledger = Ledger.recover(folder, { runtime });
        ledger.close();
        assert.equal(ledger.events.length, lines(before) + 1, name);
        const last = ledger.events.at(-1) as LedgerEvent<"ledger.recovered">;
        const removed = after.subarray(before.length, length);
        assert.deepEqual([last.type, last.data.removedBytes, last.data.removedSha256], ["ledger.recovered", removed.length, sha256(removed)]);
        assert.deepEqual(readFileSync(file).subarray(0, before.length), before);
        assert.equal(codeOf(() => Ledger.recover(folder, { runtime })), "nothing_to_recover");
        cut(length);
      }
      truncateSync(file, before.length);
      assert.equal(opened(), lines(before));
    }
    assert.ok(cuts > 1_000, String(cuts));
  });

  test("WRITER-06 several events without a command are not recorded", PATIENT, async () => {
    const root = newProject();
    const { records } = await withCore({ root });
    const bytes = bytesOf(root);
    const term = (name: string) => ({ type: "glossary.updated" as const, actor: person, data: { added: [name], removed: [] } });
    assert.throws(() => records.writer.commit((tx) => tx.append(term("a"), term("b")), { human }), /several events need a command/);
    assert.deepEqual(bytesOf(root), bytes);
    assert.equal(records.writer.commit((tx) => tx.append(term("a")), { human }).events[0]!.command, undefined);
  });

  test("WRITER-06 outside of the writer only a known list appends several events without a command", () => {
    const sources = join(import.meta.dirname, "../../..");
    const found: string[] = [];
    for (const name of readdirSync(sources)) {
      for (const file of readdirSync(join(sources, name, "src"), { recursive: true, encoding: "utf8" })) {
        if (!file.endsWith(".ts")) continue;
        const text = readFileSync(join(sources, name, "src", file), "utf8");
        for (const { index } of text.matchAll(/\bledger\.append\(/g)) {
          const args = argumentsAt(text, index + "ledger.append".length);
          if (args.length === 1) found.push(`${name}/src/${file}: ${args[0]}`);
        }
      }
    }
    assert.deepEqual(new Set(found), new Set([
      // Each of these facts is true alone; the build that follows computes whatever is still missing.
      "kernel/src/document/build.ts: facts",
      // One event for each lock that was taken over.
      "kernel/src/core/ledger.ts: lock.unrecorded.map((data) => ({ type: \"ledger.lock_recovered\", actor: KERNEL_ACTOR, data }))",
    ]));
  });

  test("WRITER-06 a real short write leaves half a command, which no server opens", PATIENT, async () => {
    const project = projectWithClaims(8);
    const { root } = project;
    // The first start records its settings, and the limit has to meet the command.
    await (await withCore({ root })).stop();
    const size = bytesOf(root).length;
    const server = await inChild(root, {}, withFileLimit(Math.floor(size / 1_024) + 2));
    const { client } = server;
    const command = { body: rejectAll(project), key: randomUUID(), seen: headOf(root) };
    (await client.call("recordDecisions", command)).refused("outcome_unknown");
    const { status } = (await client.call("getHealth")).ok();
    assert.deepEqual([status.state, status.reason], ["read_only", "write_failed"]);
    server.signal("SIGKILL");
    await server.exited;
    const left = bytesOf(root).subarray(size);
    assert.ok(left.includes(10) && left.length <= 2_048, `${left.length} bytes arrived, with a complete line`);

    const refused = await inChild(root);
    assert.equal(refused.line?.ok === false && refused.line.error.code, "ledger_torn", JSON.stringify(refused.line));
    recover(root);
    assert.equal(ledgerOf(root).filter(({ type }) => type === "human.decided").length, 0);
    const next = await inChild(root);
    assert.equal((await next.client.call("recordDecisions", command)).ok().results.length, 8);
    assert.deepEqual(eventsOf(root, command.key).map(({ type }) => type), Array(8).fill("human.decided"));
    await assertReplay(root, next);
  });
});
