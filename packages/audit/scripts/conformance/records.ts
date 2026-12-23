// SPDX-License-Identifier: AGPL-3.0-only

// Vectors for what is not text: the chain with its stubs, salted blobs, the label of a claim, the container, the sample.

import type { Actor, CheckCode, ClaimKind, ClaimRef, EventData, LedgerEvent, Sha256, SourceCheckCode, Ulid } from "@keraia/schema";
import { GENESIS, LedgerError, hashJson, readChain, redactEvent, sha256 } from "../../../kernel/src/core/index.ts";
import { sealEvent } from "../../../kernel/src/core/chain.ts";
import { LedgerIndex } from "../../../kernel/src/core/ledger-index.ts";
import { type LabelInput, type Outcome, type PremiseState, REQUIRED_CHECKS, type SourceInput, label } from "../../../kernel/src/document/index.ts";
import { premiseOutcome } from "../../../kernel/src/document/label.ts";
import { type Files, pretty, text } from "./files.ts";
import { archive, bag, draw, interval, residual, sizeOf } from "./reference.ts";

const id = (n: number): Ulid => `01JE${String(n).padStart(22, "0")}`;
const KERNEL: Actor = { kind: "kernel", version: "0.1.0" };
const DOC = "0123456789abcdef0123456789abcdef";
const OTHER = "fedcba9876543210fedcba9876543210";

// ---- the chain ----

type Draft = Pick<LedgerEvent, "type" | "data"> & { doc?: string; session?: Ulid; command?: LedgerEvent["command"]; actor?: Actor };

function chainOf(drafts: readonly Draft[]): LedgerEvent[] {
  let prev: Sha256 = GENESIS;
  return drafts.map((draft, seq) => {
    const event = { v: 1, seq, id: id(seq), ts: `2026-12-03T10:00:0${seq}.000Z`, actor: KERNEL, doc: null, prev, ...draft } as LedgerEvent;
    event.hash = prev = sealEvent(event).hash;
    return event;
  });
}

const command = (index: number, count: number) => ({ key: "01JE0000000000000000000000", fingerprint: `hmac-sha256:${"a".repeat(64)}` as const, index, count });
const handle = (n: number, document: string): EventData<"handle.issued"> => ({ handle: `e:0000${n}`, document, target: { kind: "fragment", fragment: id(50 + n), snapshot: GENESIS } });
const counts = (events: number): EventData<"session.ended"> => ({ reason: "completed", counts: { events, claims: 0, checks: { pass: 0, fail: 0, inconclusive: 0 } } });

const DRAFTS: Draft[] = [
  { type: "project.initialized", data: { kind: "project", name: "Ünïcode \u2028 \u{1d11e}", format: "keraia/ledger@1" } },
  { type: "ledger.recovered", data: { removedBytes: 12, removedSha256: GENESIS } },
  { type: "handle.issued", doc: DOC, session: id(90), data: handle(1, "review") },
  { type: "handle.issued", doc: OTHER, session: id(91), command: command(0, 3), data: handle(2, "other") },
  { type: "handle.issued", doc: OTHER, session: id(91), command: command(1, 3), data: handle(3, "other") },
  { type: "handle.issued", doc: OTHER, session: id(91), command: command(2, 3), data: handle(4, "other") },
  { type: "glossary.updated", actor: { kind: "human", username: "reader" }, data: { added: ["GPT-4"], removed: [] } },
  { type: "session.ended", doc: DOC, session: id(90), data: counts(1) },
];

type Item = number | { stub: number } | { text: string };

function chain(): Record<string, unknown> {
  const events = chainOf(DRAFTS);
  const lines = events.map((event) => sealEvent(event).line);
  const stubs = events.map((event) => sealJson(redactEvent(event)));
  const all: Item[] = events.map(({ seq }) => seq);
  const only = (seq: number, item: Item): Item[] => all.map((known) => (known === seq ? item : known));
  const changed = (seq: number, change: (line: string) => string): Item[] => only(seq, { text: change(lines[seq]!) });
  const stubsAt = (...at: number[]): Item[] => all.map((seq) => (at.includes(seq as number) ? { stub: seq as number } : seq));
  const forged = (seq: number, change: (event: LedgerEvent) => void) => { const event = structuredClone(events[seq]!); change(event); return sealJson({ ...event, hash: sealEvent(event).hash }); };
  const stubWith = (seq: number, change: Record<string, unknown>): Item[] => only(seq, { text: sealJson({ ...redactEvent(events[seq]!), ...change }) });

  const cases: { id: string; what: string; lines: Item[]; bytes?: Uint8Array }[] = [
    { id: "whole", what: "all events in full", lines: all },
    { id: "stubs", what: "everything of the other document is hidden", lines: stubsAt(3, 4, 5) },
    { id: "stub-in-command", what: "one event of a command is hidden; the others leave room for it", lines: stubsAt(4) },
    { id: "stub-first-of-command", what: "the first event of a command is hidden", lines: stubsAt(3) },
    { id: "stub-of-glossary", what: "the chain allows it; the rules for a bundle do not", lines: stubsAt(6) },
    { id: "stub-of-recovery", what: "a type that may never be hidden", lines: stubsAt(1) },
    { id: "empty", what: "no line at all", lines: [] },
    { id: "line-missing", what: "event 6 is left out", lines: all.filter((seq) => seq !== 6) },
    { id: "lines-swapped", what: "events 1 and 2 change places", lines: [0, 2, 1, 3, 4, 5, 6, 7] },
    { id: "line-twice", what: "event 1 stands there twice", lines: [0, 1, 1, 2, 3, 4, 5, 6, 7] },
    { id: "end-missing", what: "the last event is left out; only the head tells", lines: all.slice(0, -1) },
    { id: "command-cut", what: "the file ends inside a command", lines: all.slice(0, 5) },
    { id: "command-cut-behind-stub", what: "the file ends with a stub where the command needs two more events", lines: [0, 1, 2, 3, { stub: 4 }] },
    { id: "stub-body-changed", what: "a stub with another body", lines: stubWith(4, { body: GENESIS }) },
    { id: "stub-type-changed", what: "a stub that says it hides something else", lines: stubWith(4, { type: "snapshot.stored" }) },
    { id: "stub-document-changed", what: "a stub that says it belongs to another document", lines: stubWith(4, { doc: DOC }) },
    { id: "stub-not-redacted", what: "`redacted` is false", lines: stubWith(4, { redacted: false }) },
    { id: "value-changed", what: "one letter in the data, the hash as it was", lines: changed(6, (line) => line.replace("GPT-4", "GPT-5")) },
    { id: "hash-changed", what: "the hash of an event is another one", lines: changed(6, (line) => line.replace(/"hash":"sha256:./, '"hash":"sha256:0').replace(/("hash":"sha256:)0(0*)/, "$1f$2")) },
    { id: "sealed-again", what: "changed data under a new hash; the next event still names the old one", lines: only(6, { text: forged(6, (event) => { (event.data as { added: string[] }).added = ["GPT-5"]; }) }) },
    { id: "keys-in-another-order", what: "the same value, not in canonical form", lines: changed(6, (line) => line.replace(/^\{("actor":\{[^}]*\}),("data":\{[^}]*\})/, "{$2,$1")) },
    { id: "space-in-line", what: "one space after a comma", lines: changed(6, (line) => line.replace(",", ", ")) },
    { id: "escaped-letter", what: "a letter written as an escape", lines: changed(6, (line) => line.replace("GPT", "\\u0047PT")) },
    { id: "number-as-fraction", what: "6.0 for 6", lines: changed(6, (line) => line.replace('"seq":6', '"seq":6.0')) },
    { id: "key-twice", what: "a key stands there twice with the same value", lines: changed(6, (line) => line.replace('"v":1', '"v":1,"v":1')) },
    { id: "unknown-key", what: "one more key under a right hash", lines: only(6, { text: forged(6, (event) => { (event.data as Record<string, unknown>)["note"] = "x"; }) }) },
    { id: "unknown-type", what: "a type that this version does not know, under a right hash", lines: only(6, { text: forged(6, (event) => { (event as { type: string }).type = "glossary.imported"; }) }) },
    { id: "wrong-counts", what: "`session.ended` counts one event more than there are", lines: only(7, { text: forged(7, (event) => { (event.data as ReturnType<typeof counts>).counts.events = 2; }) }) },
    { id: "session-not-started", what: "an event names a session that nothing began", lines: only(7, { text: forged(7, (event) => { event.session = id(92); }) }) },
    { id: "document-of-other", what: "an event of one document bears the ID of another", lines: only(7, { text: forged(7, (event) => { event.doc = OTHER; }) }) },
  ];
  const [whole] = cases;
  const file = (items: readonly Item[]) => text(items.map((item) => `${typeof item === "number" ? lines[item] : "stub" in item ? stubs[item.stub] : item.text}\n`).join(""));
  const bytes = file(whole!.lines);
  const raw: { id: string; what: string; base64: string }[] = ([
    ["no-last-line-feed", "the last line feed is missing", bytes.slice(0, -1)],
    ["empty-line", "one more line feed at the end", joinBytes(bytes, [0x0a])],
    ["carriage-returns", "lines end with CR LF", text(new TextDecoder().decode(bytes).replaceAll("\n", "\r\n"))],
    ["byte-order-mark", "the file begins with EF BB BF", joinBytes([0xef, 0xbb, 0xbf], bytes)],
    ["not-utf-8", "a letter in Latin-1", bytes.map((byte, i) => (byte === 0x47 && bytes[i + 1] === 0x50 ? 0xe9 : byte))],
  ] as [string, string, Uint8Array][]).map(([id, what, content]) => ({ id, what, base64: Buffer.from(content).toString("base64") }));

  return {
    about: "`lines` of a case: a number is that line of `events`, {stub} the stub of that line, {text} another line. Every line ends with a line feed. `refused` names the first line that a reader refuses, from 0, or `end` if the file as a whole is wrong. `layer`: `chain` for the lines and their hashes, `records` for what full events say about each other (section 5.4).",
    genesis: { text: "keraia:ledger:v1", sha256: GENESIS },
    events: lines, bodies: events.map((event) => sealEvent(event).body), stubs,
    cases: cases.map(({ id, what, lines }) => ({ id, what, lines, ...verdictOn(file(lines)) })),
    files: raw.map((entry) => ({ ...entry, ...verdictOn(Buffer.from(entry.base64, "base64")) })),
  };
}

const joinBytes = (...parts: ArrayLike<number>[]): Uint8Array => Uint8Array.from(parts.flatMap((part) => Array.from(part)));
/** The keys of an event and of a stub are never nested in another order than JCS wants, except here, where they are put together by hand. */
const sealJson = (value: object): string => JSON.stringify(sorted(value));
const sorted = (value: unknown): unknown => (Array.isArray(value) ? value.map(sorted) : typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, item]) => [key, sorted(item)])) : value);

function verdictOn(bytes: Uint8Array): Record<string, unknown> {
  const refusal = (layer: string, error: unknown) => {
    if (!(error instanceof LedgerError)) throw error;
    return { refused: error.line ?? "end", layer, ...(error.code === "too_new" && { newer: true }) };
  };
  let items: ReturnType<typeof readChain>;
  try {
    items = readChain(bytes, { allowRedacted: true }) as ReturnType<typeof readChain>;
  } catch (error) { return refusal("chain", error); }
  try {
    LedgerIndex.of((items as LedgerEvent[]).filter((item) => !("redacted" in item)));
  } catch (error) { return refusal("records", error); }
  return { head: items.at(-1)!.hash };
}

// ---- blobs ----

function blobs(): Record<string, unknown> {
  const salt = Uint8Array.from({ length: 16 }, (_, i) => i * 16);
  const row = (kind: string, content: string) => {
    const stored = ["chat", "work", "model_traffic"].includes(kind) ? joinBytes(salt, text(content)) : text(content);
    const hash = sha256(stored);
    return { class: kind, content, stored: Buffer.from(stored).toString("hex"), sha256: hash, path: `blobs/sha256/${hash.slice(7, 9)}/${hash.slice(9)}` };
  };
  return {
    about: "`stored` is the file of the blob in hexadecimal digits. Blobs of three classes begin with 16 random bytes that belong to the hash and not to the content.",
    blobs: [row("public", ""), row("public", "yes, delete it"), row("source_text", "Ein Text\n"), row("chat", "yes, delete it"), row("work", ""), row("model_traffic", "{}")],
  };
}

// ---- labels ----

const DECISIONS = [null, "sign", "reject", "accept_unverified"] as const;
const outcomes: Outcome[] = [{ verdict: "pass" }, { verdict: "fail", reason: "not_supported" }, { verdict: "inconclusive", reason: "cannot_determine" }];

function labels(): Record<string, unknown> {
  const good: SourceInput = { access: "full_text", web: false, registry: false, checks: { "D-ID": { verdict: "pass" }, "D-RETRACT": { verdict: "pass" }, "D-SNAPSHOT-ID": { verdict: "pass" } }, overrides: [] };
  const base = (kind: ClaimKind): LabelInput => ({
    kind, retracted: false, checks: Object.fromEntries(REQUIRED_CHECKS[kind].map((code) => [code, { verdict: "pass" }])) as LabelInput["checks"], sources: kind === "quote" || kind === "paraphrase" ? [good] : [],
    premises: kind === "inference" ? ["verified"] : [], decision: null, auditor: "required", auditorVerdict: kind === "paraphrase" ? { verdict: "pass" } : null, allowAbstract: false,
  });
  const inputs: LabelInput[] = [];
  const add = (kind: ClaimKind, change: Partial<LabelInput> = {}) => inputs.push({ ...base(kind), ...change });
  const source = (change: Partial<SourceInput>, checks: Partial<Record<SourceCheckCode, Outcome | undefined>> = {}): SourceInput => ({ ...good, ...change, checks: withoutAbsent({ ...good.checks, ...checks }) });

  for (const kind of ["quote", "paraphrase", "absence", "inference", "authorial"] as const) {
    for (const decision of DECISIONS) add(kind, { decision });
    add(kind, { retracted: true });
    for (const code of ["D-KIND", "D-GLYPH", "D-NUM", "D-ANCHOR", "D-MOVE"] as const) {
      add(kind, { checks: { ...base(kind).checks, [code]: { verdict: "fail", reason: "checker_error" } } });
      add(kind, { checks: { ...base(kind).checks, [code]: { verdict: "inconclusive", reason: "text_unavailable" } }, decision: "sign" });
      add(kind, { checks: withoutAbsent({ ...base(kind).checks, [code]: undefined }) as LabelInput["checks"], decision: "accept_unverified" });
    }
  }
  for (const kind of ["quote", "paraphrase"] as const) {
    for (const decision of ["sign", "accept_unverified"] as const) {
      for (const code of ["D-ID", "D-RETRACT", "D-SNAPSHOT-ID"] as const) {
        for (const outcome of [undefined, { verdict: "fail", reason: "retracted" }, { verdict: "inconclusive", reason: "ambiguous_match" }] as (Outcome | undefined)[]) {
          add(kind, { decision, sources: [good, source({}, { [code]: outcome })] });
          add(kind, { decision, sources: [source({ overrides: [code] }, { [code]: outcome })] });
        }
      }
    }
    for (const access of ["abstract", "metadata"] as const) for (const allowAbstract of [false, true]) for (const decision of [null, "sign"] as const) add(kind, { sources: [good, source({ access })], allowAbstract, decision });
    add(kind, { sources: [] });
    add(kind, { sources: [{ ...good, web: true, checks: { "D-WEB-ID": { verdict: "pass" } } }] });
    add(kind, { sources: [{ ...good, web: true, checks: { "D-WEB-ID": { verdict: "inconclusive", reason: "no_tls" } } }] });
    add(kind, { sources: [{ ...good, web: true }] });
    add(kind, { sources: [{ ...good, registry: true, checks: { "D-ID": { verdict: "pass" }, "D-RETRACT": { verdict: "pass" } } }] });
  }
  for (const auditorVerdict of [null, ...outcomes]) for (const auditor of ["required", "none"] as const) for (const decision of DECISIONS) add("paraphrase", { auditorVerdict, auditor, decision });
  const states: PremiseState[] = ["verified", "rejected", "unverified", "accepted_unverified", "authorial", "pending", "retracted", "revised"];
  for (const state of states) for (const decision of [null, "sign", "accept_unverified"] as const) add("inference", { premises: ["verified", state], decision });
  add("inference", { premises: [], decision: "sign" });
  add("inference", { premises: ["revised", "retracted", "rejected"] });
  add("inference", { premises: ["revised", "retracted"] });
  add("inference", { premises: ["pending", "revised"] });
  // Several things at once: what comes first decides.
  const { "D-KIND": _, ...unread } = base("paraphrase").checks;
  add("paraphrase", { checks: { ...unread, "D-NUM": { verdict: "fail", reason: "number_missing" } }, decision: "reject" });
  add("paraphrase", { checks: { ...base("paraphrase").checks, "D-NUM": { verdict: "fail", reason: "number_missing" }, "D-ANCHOR": { verdict: "fail", reason: "anchor_not_found" } } });
  add("paraphrase", { sources: [source({}, { "D-ID": undefined, "D-RETRACT": { verdict: "fail", reason: "retracted" } })], auditorVerdict: outcomes[1]! });
  add("paraphrase", { sources: [source({}, { "D-ID": undefined })], auditorVerdict: outcomes[1]! });
  add("paraphrase", { sources: [source({}, { "D-ID": { verdict: "inconclusive", reason: "ambiguous_match" } })], auditorVerdict: outcomes[1]! });
  add("paraphrase", { sources: [source({ access: "metadata" })], auditorVerdict: outcomes[1]!, decision: "sign" });

  const distinct = new Map(inputs.map((input) => [hashJson(JSON.parse(JSON.stringify(input))), input]));
  const premiseLists: PremiseState[][] = [[], ...states.map((state) => [state]), ["verified", "verified"], ["unverified", "pending"], ["rejected", "retracted", "revised"]];
  return {
    about: "The function `label@1`. A check that is absent from `checks` has no result. The order of `sources` and of the checks of a source is that of docs/bundle-format/claims.md; the first reason in that order is the one that is given.",
    requiredChecks: REQUIRED_CHECKS satisfies Record<ClaimKind, readonly CheckCode[]>,
    cases: [...distinct.values()].map((input) => ({ input, output: label(input) })),
    premises: premiseLists.map((premises) => ({ premises, outcome: premiseOutcome(premises) })),
  };
}

const withoutAbsent = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;

// ---- container, sample, bounds ----

function container(): Record<string, unknown> {
  const payload: Files = new Map([["report.html", text("<!doctype html>\n")], ["ledger/head.json", text("{}")], ["ledger/events.jsonl", text("{}\n")]]);
  const info = { software: "keraia-kernel/0.1.0", date: "2026-12-03", identifier: GENESIS };
  const { files, digest } = bag(payload, info);
  const top = "example-draft.keraia-bundle";
  const packed = archive(new Map([...files].map(([path, content]) => [`${top}/${path}`, content])));
  return {
    about: "A bag with three files and the archive of it, byte for byte. It is no valid bundle: only sections 2 and 3 of the document apply.",
    payload: Object.fromEntries([...payload].map(([path, content]) => [path, new TextDecoder().decode(content)])), info,
    tagFiles: Object.fromEntries([...files].filter(([path]) => !path.startsWith("data/")).map(([path, content]) => [path, new TextDecoder().decode(content)])),
    digest, folder: top, archive: { sha256: sha256(packed), bytes: packed.length, base64: Buffer.from(packed).toString("base64") },
  };
}

function statistics(): Record<string, unknown> {
  const population = Array.from({ length: 12 }, (_, i): ClaimRef => ({ claim: id(200 + i), version: 1 + (i % 3 === 0 ? 1 : 0) }));
  const added = Array.from({ length: 5 }, (_, i): ClaimRef => ({ claim: id(300 + i), version: 1 }));
  const seedOf = (audit: string) => hashJson([sha256(audit), sha256("the document")]);
  const drawn = (audit: string, claims: ClaimRef[], sample: number, first?: { population: number; claims: number }) => {
    const [seed, size] = [seedOf(audit), sizeOf(claims.length, sample, first)];
    return { audit: sha256(audit), ir: sha256("the document"), seed, population: claims, sample, ...(first && { first }), size, claims: draw(seed, claims, size) };
  };
  const pairs = [[0, 0], [0, 1], [1, 1], [0, 10], [1, 10], [3, 10], [7, 10], [10, 10], [0, 30], [1, 30], [3, 30], [30, 30], [16, 20], [45, 59], [0, 200], [199, 200]] as const;
  return {
    about: "`draws`: the claims that `sample@1` takes. `sample` is `human.sample_size`; `first` has the sizes of the first draw of the release and of its population, for a later one. `bounds`: [seen, total, upper bound of the share of errors, low and high of the interval for caught probes].",
    draws: [drawn("one", population, 4), drawn("one", population, 30), drawn("one", population, 0), drawn("two", added, 4, { population: 12, claims: 4 }), drawn("two", added.slice(4), 4, { population: 12, claims: 4 })],
    bounds: pairs.map(([seen, total]) => { const { low, high } = interval(seen, total); return [seen, total, residual(seen, total), low, high]; }),
  };
}

export const recordVectors = (): Files => new Map([
  ["vectors/chain.json", pretty(chain())], ["vectors/blobs.json", pretty(blobs())], ["vectors/labels.json", pretty(labels())], ["vectors/container.json", pretty(container())], ["vectors/statistics.json", pretty(statistics())],
]);
