// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type LedgerEvent, type NewEvent, RedactedEvent, type Sha256, check } from "@keraia/schema";
import { GENESIS, Ledger, LedgerError, jcs, readChain, redactEvent } from "../../src/core/index.ts";
import { fakeRuntime, tempDir } from "../support/env.ts";
import { KERNEL, bodyOf, glossary, hash, hashOf, linkOf, start, ulid } from "../support/events.ts";
import { type Random, forAll } from "../support/random.ts";

type Item = LedgerEvent | RedactedEvent;
type Retraction = LedgerEvent<"check.recorded">;

const SESSION = ulid(9);
const retracted: NewEvent = {
  type: "check.recorded", actor: KERNEL, doc: null,
  data: { check: ulid(50), target: { source: "acl:P19-1001" }, code: "D-RETRACT", algorithm: "D-RETRACT@1", inputs: [{ sha256: hash("a"), class: "public" }], flags: [], verdict: "fail", reason: "retracted" },
};
const audit: NewEvent = {
  type: "audit.completed", actor: KERNEL, session: SESSION,
  data: { audit: ulid(71), outcome: "completed", verdicts: { pass: 1, fail: 8, inconclusive: 0 }, probes: { total: 10, caught: 9, low: "0.6", high: "0.98" }, gap: { checkerPassed: 9, auditorFailed: 8 } },
};

function chain(first: NewEvent, ...rest: NewEvent[]): LedgerEvent[] {
  const ledger = Ledger.create(tempDir(), [first, ...rest], { runtime: fakeRuntime() });
  ledger.close();
  return [...ledger.events];
}
const encode = (items: readonly unknown[]) => new TextEncoder().encode(items.map((item) => `${jcs(item)}\n`).join(""));

/** Whether a third party that knows the head from elsewhere would accept these lines. */
function accepts(items: readonly Item[], head: Sha256): boolean {
  try {
    return readChain(encode(items), { allowRedacted: true }).at(-1)!.hash === head;
  } catch (error) {
    assert.ok(error instanceof LedgerError);
    return false;
  }
}

// What an attacker can compute, written from the format and not taken from the kernel.
const isStub = (item: Item): item is RedactedEvent => "redacted" in item;
const reseal = (item: Item, prev: Sha256): Item => (isStub(item) ? { ...item, prev, hash: linkOf({ ...item, prev }) } : { ...item, prev, hash: hashOf({ ...item, prev }) });
const relink = (item: Item, prev: Sha256): Item => ({ ...item, prev });

function acquit(event: Retraction): Retraction {
  const { reason: _, ...data } = event.data as Extract<Retraction["data"], { reason: string }>;
  return { ...event, data: { ...data, verdict: "pass" } };
}

describe("a redacted event", () => {
  test("lets nobody change what came before it under the same head", () => {
    const events = chain(retracted, glossary("private"), glossary("last"));
    const head = events[2]!.hash;
    const honest = [events[0]!, redactEvent(events[1]!), events[2]!];
    assert.ok(accepts(honest, head), "the honest bundle must be accepted, or the rest proves nothing");

    const forged = reseal(acquit(events[0] as Retraction), GENESIS);
    // The attack that worked while a stub was only {seq, prev, hash}: relink it and keep its hash.
    assert.ok(!accepts([forged, relink(honest[1]!, forged.hash), events[2]!], head));
    // Recomputing the stub moves the problem to event 2, and recomputing that changes the head.
    const stub = reseal(honest[1]!, forged.hash);
    assert.ok(!accepts([forged, stub, relink(events[2]!, stub.hash)], head));
    const consistent = [forged, stub, reseal(events[2]!, stub.hash)];
    assert.ok(!accepts(consistent, head));
    assert.ok(accepts(consistent, consistent[2]!.hash), "a consistent forgery is a valid chain: only the head gives it away");
  });

  test("shows which kind of event it hides and of which document, and neither can be relabelled", () => {
    const events = chain(start(SESSION, "survey"), audit, glossary("last"));
    const head = events[2]!.hash;
    const stub = redactEvent(events[1]!);
    assert.equal(stub.type, "audit.completed");
    assert.equal(stub.doc, events[0]!.doc);
    assert.ok(accepts([events[0]!, stub, events[2]!], head));
    for (const lie of [{ ...stub, type: "audit.started" }, { ...stub, type: "glossary.updated", doc: null }, { ...stub, doc: "f".repeat(32) }] as RedactedEvent[]) {
      assert.ok(!accepts([events[0]!, lie, events[2]!], head), "same hash");
      const sealed = reseal(lie, lie.prev);
      assert.ok(!accepts([events[0]!, sealed, relink(events[2]!, sealed.hash)], head), "recomputed hash");
    }
  });

  test("property: no change anywhere survives, wherever the attacker stops recomputing", () => {
    forAll(150, (random) => {
      const count = random.int(2, 9);
      const more = Array.from({ length: count - 1 }, (_, i) => random.pick([retracted, audit, glossary(`term ${i} ${random.string(4)}`)]));
      const events = chain(start(SESSION, "survey"), ...more);
      const head = events.at(-1)!.hash;
      const items = events.map((event): Item => (random.next() < 0.5 ? redactEvent(event) : event));
      assert.ok(accepts(items, head));

      const at = random.int(0, count - 1);
      const changed = tamper(items[at]!, random);
      // For every place to stop: seal up to there, relink the next item and keep its old hash.
      for (let stop = at; stop < count; stop++) {
        const forged = items.slice(0, at);
        let prev = changed.prev;
        for (const item of [changed, ...items.slice(at + 1, stop + 1)]) {
          const sealed = reseal(item, prev);
          forged.push(sealed);
          prev = sealed.hash;
        }
        if (stop + 1 < count) forged.push(relink(items[stop + 1]!, prev), ...items.slice(stop + 2));
        assert.ok(!accepts(forged, head), `changed ${at}, stopped at ${stop}`);
      }
      // Or change it and recompute nothing at all.
      assert.ok(!accepts(items.with(at, changed), head));
    });
  });

  test("hides everything but its header, and commits to it", () => {
    const [first, event] = chain(start(SESSION, "secret-subject"), audit) as [LedgerEvent, LedgerEvent];
    const stub = redactEvent(event);
    assert.ok(check(RedactedEvent, stub).ok);
    assert.deepEqual(stub, { v: 1, seq: 1, prev: first.hash, type: "audit.completed", doc: event.doc, body: bodyOf(event), hash: event.hash, redacted: true });
    assert.equal(linkOf(stub), event.hash);
    const shown = jcs([redactEvent(first), stub]);
    for (const secret of ["secret-subject", event.id, event.ts, SESSION]) assert.ok(!shown.includes(secret), secret);
    // A guessed content cannot be confirmed: the ULID inside has 80 random bits.
    assert.notEqual(bodyOf({ ...event, id: ulid(0) }), stub.body);
  });

  test("is accepted only where redaction is allowed, and only in its canonical, unaltered form", () => {
    const events = chain(retracted, glossary("a"), glossary("b"));
    const stub = redactEvent(events[1]!);
    const read = (middle: unknown, options?: { allowRedacted: true }) => readChain(encode([events[0], middle, events[2]]), options!);
    assert.equal(read(stub, { allowRedacted: true }).length, 3);
    const { type: _type, doc: _doc, ...unnamed } = stub;
    const altered = [
      { ...stub, body: GENESIS }, { ...stub, prev: GENESIS }, { ...stub, hash: GENESIS }, { ...stub, seq: 7 }, { ...stub, redacted: false }, { ...stub, data: {} }, unnamed,
    ];
    for (const middle of altered) assert.throws(() => read(middle, { allowRedacted: true }), LedgerError, JSON.stringify(middle));
    assert.throws(() => read(stub), LedgerError);
    const spaced = new TextDecoder().decode(encode([events[0], stub, events[2]])).replace('"redacted":true', '"redacted": true');
    assert.throws(() => readChain(new TextEncoder().encode(spaced), { allowRedacted: true }), /canonical/);
    assert.throws(() => readChain(encode([events[0], stub]).slice(0, -1), { allowRedacted: true }), LedgerError);
  });

  test("cannot stand for a recovery, nor for an audit without a document", () => {
    const stub = redactEvent(chain(glossary("a"))[0]!);
    const doc = "0".repeat(32);
    assert.ok(check(RedactedEvent, stub).ok);
    for (const bad of [{ type: "ledger.recovered" }, { type: "ledger.lock_recovered" }, { type: "audit.completed" }, { type: "glossary.updated", doc }, { type: "no.such_event" }]) {
      assert.ok(!check(RedactedEvent, { ...stub, ...bad }).ok, JSON.stringify(bad));
    }
    assert.ok(check(RedactedEvent, { ...stub, type: "audit.completed", doc }).ok);
  });
});

/** A different item that is still valid by itself: other content for events, another label or commitment for stubs. */
function tamper(item: Item, random: Random): Item {
  if (isStub(item)) {
    const lies: RedactedEvent[] = [{ ...item, body: hash(random.pick(["0", "1", "2"])) }];
    if (item.doc !== null) lies.push({ ...item, doc: "f".repeat(32) }, { ...item, type: "audit.started" });
    return random.pick(lies);
  }
  if (item.type === "check.recorded" && random.next() < 0.7) return acquit(item);
  const change = random.pick(["ts", "id", "actor", "session", "command"] as const);
  if (change === "ts") return { ...item, ts: "2020-01-01T00:00:00.000Z" };
  if (change === "id") return { ...item, id: ulid(1) };
  if (change === "actor") return { ...item, actor: { kind: "human", username: "forger" } };
  if (change === "command") return { ...item, command: { key: "k".repeat(16), fingerprint: `hmac-sha256:${"0".repeat(64)}`, index: 0, count: 1 } };
  return { ...item, session: ulid(8) };
}
