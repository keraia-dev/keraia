// SPDX-License-Identifier: AGPL-3.0-only

// The hash chain: `packages/kernel/src/core` against `Keraia/Model/{Json,Ledger}.lean`.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GENESIS, Ledger, LedgerError, jcs, readChain, redactEvent, sha256 } from "../../packages/kernel/src/core/index.ts";
import { bodyOf, linkOf } from "../../packages/kernel/test/support/events.ts";
import { EVENT_TYPES, type EventType, LINES, type LedgerEvent, type NewEvent, PROJECT_EVENTS, RedactedEvent, assertEvent, check } from "../../packages/schema/src/index.ts";
import { SAMPLES } from "../../packages/schema/test/samples.ts";
import { type Operation, Random, kernelOf, withKernel } from "./harness.ts";

const LEDGERS = 150;
const hex = (bytes: Uint8Array | string) => Buffer.from(bytes).toString("hex");
const ulid = (random: Random) => `01JE${String(random.int(0, 9999)).padStart(22, "0")}`;

// ---- ledgers written by the kernel ----

/** What the kernel was given, the file that it wrote, and what it read back. */
interface Written { given: NewEvent[]; bytes: Uint8Array; events: LedgerEvent[] }
const pool = new Map<number, LedgerEvent[]>();
/** One of some ledgers that many cases share. Writing one takes long, and these cases differ in the damage. */
function ledger(random: Random): LedgerEvent[] {
  const key = random.int(1, LEDGERS);
  if (!pool.has(key)) pool.set(key, write(new Random(key)).events);
  return pool.get(key)!;
}

/** The directory is thrown away at once, so nothing is synced to the disk. */
function write(random: Random): Written {
  const sessions = new Map<string, string>();
  const given: NewEvent[] = [];
  const batch = () => { const events = Array.from({ length: random.int(1, 4) }, () => newEvent(random, sessions)) as [NewEvent, ...NewEvent[]]; given.push(...events); return events; };
  const dir = mkdtempSync(join(tmpdir(), "keraia-diff-"));
  try {
    let time = Date.UTC(2026, 11, 3);
    const kernel = Ledger.create(dir, batch(), { runtime: { now: () => (time += 1000), random: (size) => random.bytes(size), sync: () => {} } });
    for (let n = random.int(0, 3); n > 0; n--) kernel.append(batch(), random.next() < 0.3 ? undefined : { key: `command-${n}`.padEnd(16, "0"), fingerprint: `hmac-sha256:${"0".repeat(64)}` });
    kernel.close();
    const bytes = readFileSync(join(dir, "events.jsonl"));
    return { given, bytes, events: readChain(bytes) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const needsDocument = (type: EventType) => !check((LINES[type] as unknown as { properties: { doc: typeof RedactedEvent } }).properties.doc, null).ok;

/** Any type of event in a place where the ledger accepts it: the first event of a session names its document. */
function newEvent(random: Random, sessions: Map<string, string>): NewEvent {
  const type = random.pick(EVENT_TYPES);
  const data = random.pick(SAMPLES[type] as { document?: string }[]);
  const actor = random.pick([{ kind: "kernel", version: "0.1.0" }, { kind: "human", username: `x${random.string(6)}` }, { kind: "tool", name: "лінт", version: "1" }] as const);
  const event = { type, actor, data };
  if (PROJECT_EVENTS.includes(type)) return event as NewEvent;
  const inSession = random.next() < 0.6;
  if (data.document !== undefined) {
    if (!sessions.has(data.document) && inSession) sessions.set(data.document, ulid(random));
    return { ...event, ...(inSession && { session: sessions.get(data.document) }) } as NewEvent;
  }
  const [session] = sessions.values();
  if (session !== undefined && (inSession || needsDocument(type))) return { ...event, session } as NewEvent;
  return needsDocument(type) ? newEvent(random, sessions) : ({ ...event, doc: null } as unknown as NewEvent);
}

// ---- damage ----

type Line = Record<string, unknown>;
const lineOf = (item: unknown) => jcs(item);
const file = (lines: readonly string[]) => lines.map((line) => `${line}\n`).join("");

/** An attacker can compute the hashes of the format, too. */
function reseal(line: Line, seq: number, prev: string): Line {
  const moved = { ...line, seq, prev } as unknown as LedgerEvent & { body: never };
  return { ...line, seq, prev, hash: linkOf({ ...moved, body: "redacted" in line ? moved.body : bodyOf(moved) }) };
}

function resealAll(lines: readonly Line[]): Line[] {
  let prev: string = GENESIS;
  return lines.map((line, seq) => {
    const sealed = reseal(line, seq, prev);
    prev = sealed["hash"] as string;
    return sealed;
  });
}

const redactSome = (random: Random, events: readonly LedgerEvent[]): Line[] => events.map((event) => (random.next() < 0.5 ? redactEvent(event) : event) as unknown as Line);

type Shape = { key: string; fingerprint: string; index: number; count: number } | undefined;
/** Commands that follow each other as they should, or do so but for one event. `index` stays below `count`: `test/diff.test.ts` has the case where it does not. */
function commands(random: Random, count: number): Shape[] {
  const all: Shape[] = [];
  const [keys, fingerprints] = [["a", "b"].map((c) => c.repeat(16)), ["0", "1"].map((c) => `hmac-sha256:${c.repeat(64)}`)];
  while (all.length < count) {
    const size = random.int(1, 3);
    const command = random.next() < 0.2 ? undefined : { key: random.pick(keys), fingerprint: random.pick(fingerprints), count: size };
    for (let index = 0; index < size; index++) all.push(command && { ...command, index });
  }
  // Mostly an event that has others next to it in its command.
  const several = all.flatMap((command, i) => (command && command.count > 1 && i < count ? [i] : []));
  const i = several.length > 0 && random.next() < 0.8 ? random.pick(several) : random.int(0, count - 1);
  const one = all[i];
  const other = (values: readonly string[], value: string) => values.find((candidate) => candidate !== value)!;
  random.pick([
    () => {}, () => { all.length = count; }, () => { all.splice(i, 1); all.push(undefined); }, () => { all.splice(i, 0, one); }, () => { all[i] = undefined; },
    () => { all[i] = one && { ...one, key: other(keys, one.key) }; }, () => { all[i] = one && { ...one, fingerprint: other(fingerprints, one.fingerprint) }; },
    () => { all[i] = one && { ...one, count: one.index + random.int(1, 3) }; }, () => { all[i] = one && { ...one, index: random.int(0, one.count - 1) }; },
  ])();
  return all.slice(0, count);
}

function change(random: Random, line: Line): Line {
  const header = () => random.pick<Line>([{ doc: "f".repeat(32) }, { doc: null }]);
  if ("redacted" in line) return { ...line, ...random.pick<Line>([{ body: sha256(random.string()) }, header(), { type: random.pick(["claim.asserted", "check.recorded", "handle.issued"]) }]) };
  const count = random.int(1, 3);
  const command = { key: "k".repeat(16), fingerprint: `hmac-sha256:${"1".repeat(64)}`, ...(line["command"] as object | undefined), index: random.int(0, count - 1), count };
  return { ...line, ...random.pick<Line>([{ ts: "2020-01-01T00:00:00.000Z" }, { id: ulid(random) }, { actor: { kind: "human", username: "forger" } }, { session: ulid(random) }, header(), { command }]) };
}

/** Ways to spell the same JSON value differently: only one of them is canonical. */
const respell: readonly ((line: string) => string)[] = [
  (line) => line.replace(":", ": "), (line) => ` ${line}`, (line) => `${line}\r`, (line) => `\ufeff${line}`,
  (line) => line.replace(/"seq":(\d+)/, '"seq":$1.0'), (line) => line.replace(/"seq":(\d+)/, '"seq":0$1'), (line) => line.replace(/"seq":0/, '"seq":-0'), (line) => line.replace(/"v":1/, '"v":1e0'),
  (line) => line.replace("kernel", "\\u006bernel"), (line) => line.replace("/", "\\/"),
  (line) => line.replace(/"seq":(\d+)/, '"seq":7,"seq":$1'), (line) => line.replace(/^\{/, '{"zz":1,'), (line) => line.replace(/,"v":1\}$/, "}"),
  (line) => { const { v, ...rest } = JSON.parse(line) as Line; return JSON.stringify({ v, ...rest }); },
  (line) => line.replace("true", "false"), (line) => line.replace(/"v":1/, '"v":2'),
];

type Damage = (random: Random, events: readonly LedgerEvent[]) => Uint8Array | string;
/** Commands of every shape, in a chain that is consistent otherwise. */
const otherCommands: Damage = (random, events) => {
  const shapes = commands(random, events.length);
  const sealed = resealAll(events.map(({ command: _, ...event }, i) => ({ ...event, ...(shapes[i] && { command: shapes[i] }) })));
  return file((random.next() < 0.3 ? redactSome(random, sealed as unknown as LedgerEvent[]) : sealed).map(lineOf));
};
const damage: readonly Damage[] = [
  otherCommands, otherCommands, otherCommands,
  (_, events) => file(events.map(lineOf)),
  (random, events) => file(redactSome(random, events).map(lineOf)),
  (random, events) => { // any byte
    const bytes = Buffer.from(file(redactSome(random, events).map(lineOf)));
    bytes[random.int(0, bytes.length - 1)] = random.int(0, 255);
    return bytes;
  },
  (random, events) => { // a missing, repeated or moved line
    const lines = events.map(lineOf);
    const i = random.int(0, lines.length - 1);
    lines.splice(i, random.int(0, 1), ...Array.from({ length: random.int(0, 2) }, () => random.pick(lines)));
    return file(lines);
  },
  (random, events) => file(events.map(lineOf)).slice(0, -random.int(1, 40)),
  (random, events) => { // other content, everything after it computed again: a valid ledger with another head
    const lines = redactSome(random, events);
    const i = random.int(0, lines.length - 1);
    return file(resealAll(lines.with(i, change(random, lines[i]!))).map(lineOf));
  },
  (random, events) => { // other content, only that line computed again
    const lines = redactSome(random, events);
    const i = random.int(0, lines.length - 1);
    const line = change(random, lines[i]!);
    return file(lines.with(i, reseal(line, i, line["prev"] as string)).map(lineOf));
  },
  (random, events) => { // other content under the old hash; for a stub, another place in the chain
    const lines = redactSome(random, events);
    const i = random.int(0, lines.length - 1);
    return file(lines.with(i, random.pick([change(random, lines[i]!), { ...lines[i]!, prev: GENESIS }, { ...lines[i]!, seq: random.int(0, 9) }])).map(lineOf));
  },
  (random, events) => { // a consistent chain with a gap in its numbers, sometimes where only stubs could tell
    let prev: string = GENESIS;
    const from = random.int(0, events.length - 1);
    const sealed = events.map((event, i) => { const line = reseal(event as unknown as Line, i < from ? i : i + 1, prev); prev = line["hash"] as string; return line; });
    return file(random.pick([sealed, redactSome(random, sealed as unknown as LedgerEvent[]), (sealed as unknown as LedgerEvent[]).map(redactEvent)]).map(lineOf));
  },
  (random, events) => { // bytes that are no UTF-8, where a lenient decoder reads the character that the hash covers
    const i = random.int(0, events.length - 1);
    const lines = resealAll(events.map((event, n) => ({ ...event, ...(n === i && { actor: { kind: "human", username: "a\ufffdb" } }) })));
    const bytes = Buffer.from(file(lines.map(lineOf)));
    const at = bytes.indexOf(Buffer.from("a\ufffdb")) + 1;
    return random.next() < 0.3 ? bytes : Buffer.concat([bytes.subarray(0, at), Buffer.from([random.pick([0x80, 0xc3, 0xff])]), bytes.subarray(at + 3)]);
  },
  (random, events) => {
    const lines = redactSome(random, events).map(lineOf);
    const i = random.int(0, lines.length - 1);
    return file(lines.with(i, random.pick(respell)(lines[i]!)));
  },
  (random) => random.pick(["", "\n", "\n\n", "{}\n", "null\n", "[]\n"]),
];

// ---- operations ----

interface ReadInput { file: string; stubs: boolean }

/** `head` and `count` of an accepted ledger, or only that it was refused. Any other error is not an answer. */
export function answerRead(input: ReadInput) {
  try {
    const items = readChain(Buffer.from(input.file, "hex"), input.stubs ? { allowRedacted: true } : undefined as never);
    return { ok: true, count: items.length, head: items.at(-1)!.hash };
  } catch (error) {
    if (!(error instanceof LedgerError)) throw error;
    return { ok: false };
  }
}

/** Whether every line is a valid event or stub by itself. The model has no schema, so it may accept what the schema refuses. */
function matchesSchema({ file: content }: ReadInput): boolean {
  try {
    for (const line of Buffer.from(content, "hex").toString().split("\n").slice(0, -1)) {
      const value: unknown = JSON.parse(line);
      if (!check(RedactedEvent, value).ok) assertEvent(value);
    }
    return true;
  } catch {
    return false;
  }
}

/** U+E000 to U+FFFF sort after astral characters by UTF-16 code units and before them by code points. */
const KEYS = ["\ufb33", "\uffff", "\ue000", "😀", "𝒳", "\ud7ff", "a", "a\u0000", ""];

const json = (random: Random): unknown => {
  const value = random.next() < 0.3 ? Object.fromEntries(Array.from({ length: 4 }, () => [random.pick(KEYS) + random.pick(KEYS), random.json(1)])) : random.json();
  return random.next() < 0.15 ? [value, random.pick([2 ** 53, -(2 ** 53), 1e20])] : value;
};

export const ledgerOperations: readonly Operation[] = [
  {
    name: "sha256",
    generate: (random) => ({ bytes: hex(random.bytes(random.int(0, 200))) }),
    kernel: ({ bytes }: { bytes: string }) => sha256(Buffer.from(bytes, "hex")),
    outcome: () => "digest", outcomes: ["digest"],
  },
  {
    name: "jcs",
    generate: (random) => ({ value: json(random) }),
    kernel: ({ value }: { value: unknown }) => { try { return jcs(value); } catch { return null; } },
    outcome: (answer) => (answer === null ? "refused" : "written"), outcomes: ["written", "refused"],
  },
  {
    name: "ledger.read",
    generate: (random): ReadInput => ({ file: hex(random.pick(damage)(random, ledger(random))), stubs: random.next() < 0.9 }),
    kernel: (input: ReadInput) => answerRead(input),
    expect: (input: ReadInput, model: { ok: boolean }) => (model.ok && !matchesSchema(input) ? { ok: false } : model),
    outcome: (answer: { ok: boolean }, input: ReadInput) => (answer.ok ? "accepted" : matchesSchema(input) ? "refused by the chain" : "refused by the schema"),
    outcomes: ["accepted", "refused by the chain", "refused by the schema"],
  },
  {
    // The kernel adds the ID, the time, the document and the place in the command. Everything else has to arrive as it was given.
    name: "ledger.seal",
    generate: (random) => {
      const { given, bytes, events } = write(random);
      const inputs = given.map(({ type, data, actor, session }, i) => {
        const { id, ts, doc, command, data: counted } = events[i]!;
        return { type, ts, ...(session !== undefined && { session }), id, doc, data: type === "session.ended" ? counted : data, ...(command && { command }), actor };
      });
      return withKernel({ events: inputs }, () => hex(bytes));
    },
    kernel: kernelOf,
    outcome: () => "written", outcomes: ["written"],
  },
  {
    name: "ledger.redact",
    generate: (random) => { const events = ledger(random); return { file: hex(file(events.map(lineOf))), hidden: events.map(({ seq }) => seq).filter(() => random.next() < 0.5) }; },
    kernel: ({ file: content, hidden }: { file: string; hidden: number[] }) => hex(file(readChain(Buffer.from(content, "hex")).map((event) => lineOf(hidden.includes(event.seq) ? redactEvent(event) : event)))),
    outcome: () => "written", outcomes: ["written"],
  },
];
