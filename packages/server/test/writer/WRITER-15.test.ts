// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: no check before the append; a rule taken out of the table; no check while loading.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { KERNEL_ACTOR, Ledger, LedgerError, foldEvents, handleIndex, jcs, readChain } from "@keraia/kernel/core";
import { documentState } from "@keraia/kernel/document";
import { EVENT_TYPES, type EventType, type LedgerEvent, type NewEvent, SchemaError } from "@keraia/schema";
import { hashOf } from "../../../kernel/test/support/events.ts";
import { SAMPLES, ulid } from "../../../schema/test/samples.ts";
import { Contradiction } from "../../src/writer/contradictions.ts";
import { cursorOf } from "../../src/ports/index.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { seededRandom, testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";
import { modules } from "./modules.ts";
import { bytesOf, copyOf, eventsFile, headFile, projectWithClaims, withCore } from "./support.ts";

const { continues: _, ...BEGINNING } = SAMPLES["session.started"][0]!;
/** A ledger with one session, which belongs to a document as every event of a session does, and to the settings it names. */
async function withSession() {
  const root = newProject();
  const server = await startTestServer({ root });
  for (const type of ["config.recorded", "policy.recorded"] as const) server.records.writer.commit((tx) => tx.append({ type, actor: KERNEL_ACTOR, data: SAMPLES[type][0] } as NewEvent));
  server.records.writer.commit((tx) => tx.append({ type: "session.started", actor: KERNEL_ACTOR, session: ulid(3), data: BEGINNING }));
  return { ...server, root };
}
/** The next server on a copy. It must not make the IDs of the first one again. */
const openCopy = (root: string) => startTestServer({ root, seams: testSeams(root) });
/** Adds events with correct hashes and asks nobody whether they fit, as a program with a bug or an attacker would. */
function plant(root: string, events: readonly NewEvent[]): number {
  const ledger = ledgerOf(root);
  const { doc } = ledger.at(-1)!;
  for (const [index, { type, actor, session, data }] of events.entries()) {
    const { seq, hash: prev, ts } = ledger.at(-1)!;
    const planted = { v: 1, seq: seq + 1, id: ulid(5_000 + index), ts, type, doc, session, actor, data, prev, hash: prev } as LedgerEvent;
    ledger.push({ ...planted, hash: hashOf(planted) } as LedgerEvent);
  }
  writeFileSync(eventsFile(root), ledger.map((event) => `${jcs(event)}\n`).join(""));
  const { seq, hash } = ledger.at(-1)!;
  writeFileSync(headFile(root), JSON.stringify({ hash, seq }));
  return seq;
}

const event = (type: EventType, sample = 0, changes: object = {}): NewEvent => ({ type, actor: KERNEL_ACTOR, session: ulid(3), data: { ...SAMPLES[type][sample], ...changes } }) as NewEvent;
const NOWHERE = `sha256:${"e".repeat(64)}`;
/** By which sample. Each names something that nobody has made in a new project. */
const NAMES_NOTHING: readonly (readonly [EventType, sample: number])[] = [
  ["plan.confirmed", 0], ["document.created", 0], ["document.branch_selected", 0],
  ["model.responded", 0], ["tool.completed", 0], ["tool.failed", 0], ["tool.denied", 0], ["exec.completed", 0],
  ["source.merged", 0], ["bibkey.assigned", 0], ["snapshot.extracted", 0], ["fragments.segmented", 0],
  ["claim.revised", 0], ["claim.retracted", 0], ["claim.parked", 0], ["claim.escalated", 0], ["escalation.raised", 0], ["escalation.answered", 0],
  ["check.recorded", 0], ["audit.started", 0], ["probe.recorded", 0], ["audit.completed", 0], ["queue.item_created", 0],
  ...SAMPLES["human.decided"].flatMap(({ decision }, sample): [EventType, number][] => (decision === "consent_online" ? [] : [["human.decided", sample]])),
  ["release.gated", 0], ["release.sampled", 0], ["release.signed", 0],
];
/** Each is made once; or it may be said again, but not with another meaning. */
const MADE_TWICE: readonly (readonly NewEvent[])[] = [
  ...(["plan.recorded", "model.requested", "tool.called", "exec.started", "claim.asserted", "document.built"] as const).map((type) => [event(type), event(type)]),
  [event("handle.issued"), event("handle.issued", 0, { target: { kind: "claim", claim: ulid(999) } })],
];
/** A branch, and that it begins. */
const BRANCH: readonly NewEvent[] = [{ ...event("session.branched"), session: ulid(4) }, { ...event("session.started"), session: ulid(4), data: BEGINNING } as NewEvent];
const contradictions: readonly (readonly NewEvent[])[] = [
  ...NAMES_NOTHING.map(([type, sample]) => [event(type, sample)]), ...MADE_TWICE,
  // A session has settings and a beginning. Whoever follows the ledger relies on both, and an error there ends the server.
  [{ ...event("session.branched", 0, { parent: ulid(998) }), session: ulid(4) }],
  [event("session.branched")],
  ...[{ continues: { session: ulid(998), seq: 0 } }, { config: NOWHERE }, { policy: NOWHERE }].map((wrong) => [{ ...event("session.started"), session: ulid(4), data: { ...BEGINNING, ...wrong } } as NewEvent]),
  ...([["session.resumed", 4], ["document.branch_selected", 3], ["session.branched", 5]] as const).map(([type, session]) => [
    BRANCH[0]!,
    { ...event(type, 0, type === "document.branch_selected" ? { branch: ulid(4) } : type === "session.branched" ? { parent: ulid(4) } : {}), session: ulid(session) } as NewEvent,
  ]),
  // This one the index of the kernel finds.
  [{ ...event("session.resumed"), session: ulid(998) }],
];
const isContradiction = (error: unknown): boolean => error instanceof Contradiction || (error instanceof LedgerError && ["wrong_document", "corrupt"].includes(error.code));
/** Nothing in EVENTS.md ties these to earlier events, except that a session they happen in has begun. */
const FREE: readonly EventType[] = [
  "project.initialized", "config.recorded", "policy.recorded", "glossary.updated", "bibliography.recorded", "ledger.lock_recovered", "ledger.recovered",
  "session.paused", "session.resumed", "context.epoch_started", "assistant.visible", "input.received", "workspace.observed", "workspace.written",
  "search.performed", "source.registered", "snapshot.stored", "document.submitted", "release.started", "bundle.exported",
  // Its counts are those of the kernel, whatever the event says.
  "session.ended",
];
const nameOf = (events: readonly NewEvent[]) => `${events.at(-1)!.type}${"decision" in events[0]!.data ? ` ${events[0]!.data.decision}` : ""}`;

describe("WRITER-15 a valid event that nobody can fold closes the project for good", () => {
  test("WRITER-15 every event type is tied to earlier events, or is on the list of those that are free", () => {
    const tied = new Set<EventType>(contradictions.map((events) => events.at(-1)!.type));
    assert.deepEqual([...new Set([...tied, ...FREE])].toSorted(), [...EVENT_TYPES].toSorted());
  });

  test("WRITER-15 the writer refuses each contradiction before it writes, and goes on", async () => {
    const { records, root } = await withSession();
    const command = (index: number) => ({ command: { key: `contradiction-${String(index).padStart(4, "0")}`, fingerprint: `hmac-sha256:${"0".repeat(64)}` } as const });
    for (const [index, events] of contradictions.entries()) {
      const bytes = bytesOf(root);
      assert.throws(() => records.writer.commit((tx) => tx.append(...events), command(index)), isContradiction, nameOf(events));
      assert.deepEqual(bytesOf(root), bytes, nameOf(events));
      assert.equal(records.history.head.seq, ledgerOf(root).length - 1);
    }
    // Also if the first of the two is recorded already.
    for (const [index, [first, second]] of MADE_TWICE.entries()) {
      records.writer.commit((tx) => tx.append(first!), command(1_000 + index));
      assert.throws(() => records.writer.commit((tx) => tx.append(second!), command(2_000 + index)), isContradiction, nameOf([second!]));
    }
  });

  test("WRITER-15 over HTTP a contradiction is a fault of the server: 500, nothing recorded, and the next command works", async () => {
    const { root, session } = projectWithClaims(1);
    let isWrong = true;
    const { client, seams } = await withCore({
      root, parts: {
        modules: {
          ...modules,
          sessions: ({ blobs }) => ({ routes: { sendInput: { command: {
            prepare: ({ body }) => blobs.store(body.text, { class: "chat" }),
            decide: (tx, { params, body, actor }, text) => {
              tx.append({ type: "input.received", actor, session: params.session, data: { text, mode: body.mode, origin: "user" } });
              if (isWrong) tx.append({ ...event("session.resumed"), actor }, { ...event("handle.issued", 0, { handle: "e:zzzzz" }), actor: KERNEL_ACTOR }, { ...event("handle.issued", 0, { handle: "e:zzzzz", target: { kind: "claim", claim: ulid(5) } }) });
            },
            answer: ([received]) => ({ input: received!.id, blockedBy: null }),
          } } } }),
        },
      },
    });
    const [bytes, message] = [bytesOf(root), { params: { session }, body: { text: "Go on.", mode: "queue" as const } }];
    (await client.call("sendInput", message)).refused("internal");
    assert.deepEqual(bytesOf(root), bytes);
    assert.ok(seams.log.entries.some(({ facts }) => JSON.stringify(facts).includes("Contradiction")));
    isWrong = false;
    (await client.call("sendInput", message)).ok();
  });

  test("WRITER-15 a ledger that already has such an event does not open, says where, and can still be read", async () => {
    const { root: base, stop } = await withSession();
    await stop();
    // The writer cannot record wrong counts, because the kernel counts itself.
    for (const events of [...contradictions, [event("session.ended")]]) {
      const root = copyOf(base);
      const seq = plant(root, events);
      const bytes = bytesOf(root);
      await assert.rejects(startTestServer({ root }), { name: "StartError", code: "ledger_inconsistent", details: { seq } }, nameOf(events));
      assert.deepEqual(bytesOf(root), bytes);
      assert.equal(readChain(bytes).length, seq + 1, "the chain is intact, and whoever reads it is not kept out");
      assert.equal(Ledger.read(join(root, ".keraia/ledger")).length, seq + 1);
    }
    // The same way of planting makes a ledger that opens, if nothing contradicts. A branch may be alone at the end.
    for (const events of [[event("session.paused", 1), ...BRANCH, { ...event("session.paused", 1), session: ulid(4) }, event("document.branch_selected", 0, { branch: ulid(4) })], BRANCH.slice(0, 1)]) {
      const root = copyOf(base);
      plant(root, events);
      await openCopy(root);
    }
  });

  test("WRITER-15 whatever the writer has accepted can be folded and opened again", async () => {
    const random = seededRandom("events");
    const pick = <T>(items: readonly T[]): T => items[random(4).reduce((sum, byte) => sum * 256 + byte, 0) % items.length]!;
    /** Few names, so that most of them mean something: each ID becomes one of three. */
    const shuffled = (value: unknown): unknown => {
      if (typeof value === "string" && /^01JE\d{22}$/.test(value)) return ulid(pick([1, 2, 3]));
      if (Array.isArray(value)) return value.map(shuffled);
      return typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, key === "version" ? 1 : shuffled(inner)])) : value;
    };
    const types = EVENT_TYPES.filter((type) => type !== "project.initialized");
    const { records, root, stop } = await withSession();
    const counts = { accepted: 0, refused: 0 };
    for (let count = 0; count < 3_000; count++) {
      const type = pick(types);
      const candidate = { type, actor: KERNEL_ACTOR, session: ulid(pick([3, 3, 3, 4])), data: shuffled(pick<unknown>(SAMPLES[type])) } as NewEvent;
      try {
        records.writer.commit((tx) => tx.append(candidate));
        counts.accepted++;
      } catch (error) {
        assert.ok(isContradiction(error) || error instanceof SchemaError, String(error));
        counts.refused++;
      }
    }
    assert.ok(counts.accepted > 300 && counts.refused > 300, JSON.stringify(counts));
    const { head } = records.history;
    await stop();
    foldEvents(ledgerOf(root), documentState);
    foldEvents(ledgerOf(root), handleIndex);
    const next = await startTestServer({ root });
    assert.deepEqual(next.records.history.find(cursorOf(head)), head);
  });
});
