// SPDX-License-Identifier: AGPL-3.0-only

// The work of a forger. He has a real bundle and its project, the source code of Keraia and all the time he wants, and
// puts right as much as `sealed` of the corpus says: nothing, the hashes of the bag, all derived files, every hash of
// the chain, or every result that follows from his change.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { crc32 } from "node:zlib";
import type { BlobRef, BundleHead, EventData, EventType, ExcludedBlob, LedgerEvent, RedactedEvent, Sha256, VerifyRefusal, VerifyReport } from "@keraia/schema";
import { type Files, text } from "../../../scripts/conformance/files.ts";
import { bag } from "../../../scripts/conformance/reference.ts";
import { type BlobReader, type HeadChoice, blobsOf, headOf, madeFiles } from "../../../src/bundle/index.ts";
import { GENESIS, foldEvents, hashJson, jcs, newUlid, sha256 } from "../../../../kernel/src/core/index.ts";
import { checkClaim } from "../../../../kernel/src/document/checks.ts";
import { deriveClaim } from "../../../../kernel/src/document/derive.ts";
import { ALGORITHMS, DocumentView, type DocumentState, documentModel, documentState, labelClaims, labelsOf, render, segment } from "../../../../kernel/src/document/index.ts";
import { premiseOutcome } from "../../../../kernel/src/document/label.ts";
import { foldInto } from "../../../src/verify/claims.ts";
import { type VerifyOptions, verifyBundle } from "../../../src/verify/index.ts";
import { type ReleaseInput, auditResult, nextSample, releaseObligations, releaseStatement } from "../../../../kernel/src/release/release.ts";
import { fakeRuntime, tempDir } from "../../../../kernel/test/support/env.ts";
import { hashOf, linkOf } from "../../../../kernel/test/support/events.ts";
import type { Made } from "./bench.ts";

export type Item = LedgerEvent | RedactedEvent;
export type Loose<T extends EventType = EventType> = LedgerEvent<T>;
export const isStub = (item: Item): item is RedactedEvent => "redacted" in item;

// ---- archives ----

/** An entry of an archive as a hostile writer sees it: everything that a header says can be a lie. */
export interface Piece { name: string; content: Uint8Array; localName?: string; method?: number; stored?: Uint8Array; crc?: number; size?: number; date?: number; external?: number; /** Named only at its place. */ isHidden?: boolean; /** Points at the place of another one. */ sameAs?: number }

const fields = (...parts: [2 | 4, number][]) => { const bytes = Buffer.alloc(parts.reduce((sum, [size]) => sum + size, 0)); let at = 0; for (const [size, value] of parts) at = size === 2 ? bytes.writeUInt16LE(value, at) : bytes.writeUInt32LE(value >>> 0, at); return bytes; };

export function assemble(pieces: readonly Piece[], { front = 0, moved = front, comment = "", behind = 0 }: { front?: number; moved?: number; comment?: string; behind?: number } = {}): Buffer {
  const [out, directory] = [[Buffer.alloc(front)], [] as Buffer[]];
  const places: number[] = [];
  let at = 0;
  const common = ({ content, stored = content, method = 0, crc = crc32(content), size, date = 0x21 }: Piece, name: string): [2 | 4, number][] => [[2, 20], [2, 0], [2, method], [2, 0], [2, date], [4, crc], [4, size ?? stored.length], [4, size ?? content.length], [2, name.length], [2, 0]];
  for (const piece of pieces) {
    const { name, content, stored = content, localName = name, external = 0, isHidden, sameAs } = piece;
    places.push(sameAs === undefined ? at : places[sameAs]!);
    if (sameAs === undefined) {
      const local = Buffer.concat([fields([4, 0x04034b50], ...common(piece, localName)), Buffer.from(localName), stored]);
      out.push(local);
      at += local.length;
    }
    if (!isHidden) directory.push(Buffer.concat([fields([4, 0x02014b50], [2, 20], ...common(piece, name), [2, 0], [2, 0], [2, 0], [4, external], [4, places.at(-1)! + moved]), Buffer.from(name)]));
  }
  const index = Buffer.concat(directory);
  return Buffer.concat([...out, index, fields([4, 0x06054b50], [2, 0], [2, 0], [2, directory.length], [2, directory.length], [4, index.length], [4, at + moved], [2, comment.length]), Buffer.from(comment), Buffer.alloc(behind, "x")]);
}

export function piecesOf(archive: Uint8Array): Piece[] {
  const bytes = Buffer.from(archive.buffer, archive.byteOffset, archive.length);
  const end = bytes.length - 22;
  const pieces: Piece[] = [];
  for (let at = bytes.readUInt32LE(end + 16); at < end;) {
    const [size, name, start] = [bytes.readUInt32LE(at + 24), bytes.readUInt16LE(at + 28), bytes.readUInt32LE(at + 42)];
    pieces.push({ name: bytes.toString("latin1", at + 46, at + 46 + name), content: bytes.subarray(start + 30 + name, start + 30 + name + size) });
    at += 46 + name;
  }
  return pieces;
}

// ---- forgeries ----

type Patch = (event: Loose) => void;
export interface History {
  /** Results that stay as they were recorded. */
  readonly keep?: (event: LedgerEvent) => boolean;
  /** What the forger writes over the results that come out. */
  readonly patch?: Patch;
}

export class Forgery {
  readonly made: Made;
  readonly top: string;
  /** Files from the root of the bag. */
  files: Files;
  items: Item[];
  choice: HeadChoice;
  /** Blobs that are not in the project. */
  readonly blobs = new Map<Sha256, Uint8Array>();
  readonly runtime = fakeRuntime(77);

  constructor(made: Made) {
    this.made = made;
    const pieces = piecesOf(made.bytes);
    this.top = made.plan.file.slice(0, -4);
    this.files = new Map(pieces.map(({ name, content }) => [name.slice(this.top.length + 1), Uint8Array.from(content)]));
    this.items = this.text("data/ledger/events.jsonl").trimEnd().split("\n").map((line) => JSON.parse(line) as Item);
    const { head } = made.plan;
    this.choice = head.profile === "check-bib" ? { profile: head.profile } : { profile: head.profile, branch: head.document.branch, included: head.included, ...(head.profile === "release" && { release: head.release.id }) };
  }

  // ---- looking and changing ----

  text(path: string): string { return Buffer.from(this.files.get(path) ?? (() => { throw new Error(`no file ${path}`); })()).toString(); }
  write(path: string, content: string | Uint8Array): void { this.files.set(path, bytesOf(content)); }
  edit(path: string, change: (old: string) => string): void {
    const [old, now] = [this.text(path), change(this.text(path))];
    if (old === now) throw new Error(`nothing changed in ${path}`);
    this.write(path, now);
  }
  lines(change: (lines: string[]) => string[]): void { this.edit("data/ledger/events.jsonl", (old) => `${change(old.trimEnd().split("\n")).join("\n")}\n`); }

  all<T extends EventType>(type: T, where: (event: LedgerEvent<T>) => boolean = () => true): Loose<T>[] { return this.items.filter((item) => item.type === type && !isStub(item) && where(item as LedgerEvent<T>)) as Loose<T>[]; }
  one<T extends EventType>(type: T, where?: (event: LedgerEvent<T>) => boolean): Loose<T> { const [found] = this.all(type, where); if (!found) throw new Error(`no such ${type}`); return found; }
  last<T extends EventType>(type: T, where?: (event: LedgerEvent<T>) => boolean): Loose<T> { const found = this.all(type, where).at(-1); if (!found) throw new Error(`no such ${type}`); return found; }
  /** The first version of the claim whose line has these words. */
  claim(words: string): Loose<"claim.asserted"> { return this.one("claim.asserted", ({ data }) => data.cm.includes(words)); }
  /** The check of a claim or source that has this code. */
  check(code: string, where: (data: EventData<"check.recorded">) => boolean = () => true): Loose<"check.recorded"> { return this.one("check.recorded", ({ data }) => data.code === code && where(data)); }

  remove(...events: Item[]): void { this.items = this.items.filter((item) => !events.includes(item)); }
  /** Puts an event behind another one. It gets its place in the chain when the chain is sealed. */
  insert(after: Item, event: { type: EventType; actor: LedgerEvent["actor"]; doc?: string | null; session?: string; data: unknown; ts?: string }): Loose {
    const known = this.items.slice(0, this.items.indexOf(after) + 1).findLast((item) => !isStub(item)) as LedgerEvent;
    const { type, doc = null, session, actor, data, ts = known.ts } = event;
    const full = { v: 1, seq: -1, prev: GENESIS, type, doc, hash: `new ${this.id()}`, id: this.id(), ts, ...(session && { session }), actor, data: structuredClone(data) } as unknown as Loose;
    this.items.splice(this.items.indexOf(after) + 1, 0, full);
    return full;
  }
  id(): string { return newUlid(this.runtime); }
  hide(event: Item): void { this.items = this.items.map((item) => (item === event && !isStub(item) ? { v: 1, seq: item.seq, prev: item.prev, type: item.type, doc: item.doc, body: hashJson(without(item, "v", "seq", "prev", "type", "doc", "hash")), hash: item.hash, redacted: true } as RedactedEvent : item)); }

  /** Stored bytes, wherever they are. */
  bytes(hash: Sha256): Uint8Array | undefined { return this.blobs.get(hash) ?? this.made.blobs.get(hash); }
  readonly read = ({ sha256: hash, class: kind }: Pick<BlobRef, "sha256" | "class">): string | undefined => {
    const bytes = this.bytes(hash);
    return bytes && Buffer.from(["chat", "work", "model_traffic"].includes(kind) ? bytes.subarray(16) : bytes).toString();
  };
  json(ref: BlobRef): any { return JSON.parse(this.read(ref)!); }
  /** Stores a content and returns the reference with its new hash. */
  put<T extends BlobRef>(ref: T, content: string | Uint8Array | object): T {
    const bytes = bytesOf(typeof content === "string" || content instanceof Uint8Array ? content : jcs(content));
    const hash = sha256(bytes);
    this.blobs.set(hash, bytes);
    return { ...ref, sha256: hash };
  }
  /** Puts another content in the place of a blob, wherever it is named. */
  exchange(ref: BlobRef, content: string | Uint8Array | object): BlobRef {
    const now = this.put(ref, content);
    this.items = this.items.map((item) => (isStub(item) ? item : JSON.parse(JSON.stringify(item).replaceAll(ref.sha256, now.sha256)) as Item));
    return now;
  }

  // ---- putting right ----

  /** The tag files. What the label says besides sizes stays. */
  manifests(): this {
    const [, version, date, identifier] = /^Bag-Software-Agent: (.*)\nBagging-Date: (.*)\nExternal-Identifier: (.*)\n/.exec(this.text("bag-info.txt"))!;
    const payload = new Map([...this.files].filter(([path]) => path.startsWith("data/")).map(([path, content]) => [path.slice(5), content]));
    this.files = bag(payload, { software: version!, date: date!, identifier: identifier as Sha256 }).files;
    return this;
  }

  /** Everything that is made from the chain. `head` is for a forger who wants to say something else in it. */
  derived(change: (head: any) => void = () => {}): this {
    const known = headOf(this.items, this.choice);
    if (!known) throw new Error("the chain has no head");
    const head = structuredClone(known) as BundleHead;
    change(head);
    const { included } = blobsOf(this.items, this.choice.included ?? { chat: false, modelTraffic: false, work: false });
    const reader: BlobReader = { size: (hash) => (included.includes(hash) ? this.bytes(hash)?.length : undefined), read: (hash) => this.bytes(hash)! };
    const files: Files = new Map([["data/ledger/events.jsonl", text(this.items.map((item) => `${jcs(item)}\n`).join(""))]]);
    for (const [path, parts] of madeFiles({ events: this.items, blobs: reader }, head)) {
      // Some of it cannot be made any more from what is left. Then the old file stays.
      try { files.set(`data/${path}`, Buffer.concat([...parts()].map(bytesOf))); } catch { files.set(`data/${path}`, this.files.get(`data/${path}`)!); }
    }
    for (const hash of included) { const bytes = this.bytes(hash); if (bytes) files.set(blobPath(hash), bytes); }
    files.set("bag-info.txt", text(`Bag-Software-Agent: keraia-kernel/0.1.0\nBagging-Date: ${(this.items.findLast((item) => !isStub(item)) as LedgerEvent).ts.slice(0, 10)}\nExternal-Identifier: ${head.profile === "check-bib" ? head.bibliography.file : head.document.hash}\nPayload-Oxum: 0.0\n`));
    this.files = files;
    return this.manifests();
  }

  /** Every place, link and hash, and every reference by hash. */
  chain(options: { first?: Sha256; keepCommands?: boolean } = {}): this { return this.#seal(options, () => {}).derivedIfPossible(); }

  /** Every result, label, build, number and signature that follows from what stands there now. */
  history({ keep = () => false, patch = () => {} }: History = {}): this {
    const state = documentState.init();
    const done: LedgerEvent[] = [];
    return this.#seal({}, (event, at) => {
      if (!keep(event)) this.#derive(event, state, done, at);
      patch(event);
    }, (event) => { foldInto(state, event); done.push(event); }).derivedIfPossible();
  }

  derivedIfPossible(): this {
    if (headOf(this.items, this.choice)) return this.derived();
    // Without a build or a signature there is nothing that a head could name, so the old one stays.
    this.write("data/ledger/events.jsonl", this.items.map((item) => `${jcs(item)}\n`).join(""));
    const { seq, hash } = this.items.at(-1)!;
    this.edit("data/ledger/head.json", (old) => jcs({ ...JSON.parse(old), head: { seq, hash } }));
    return this.manifests();
  }

  #seal({ first = GENESIS, keepCommands = false }: { first?: Sha256; keepCommands?: boolean }, change: (event: Loose, seq: number) => void, after: (event: LedgerEvent) => void = () => {}): this {
    const [hashes, places] = [new Map<string, string>(), new Map<number, number>()];
    const moved = (value: unknown): unknown => (typeof value === "string" ? hashes.get(value) ?? value : Array.isArray(value) ? value.map(moved) : typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, moved(item)])) : value);
    const placed = (seq: number) => { for (let one = seq; one >= 0; one--) if (places.has(one)) return places.get(one)!; return 0; };
    const sizes = Map.groupBy(this.items.filter((item): item is LedgerEvent => !isStub(item) && item.command !== undefined), ({ command }) => command!.key);
    let prev = first;
    this.items = this.items.map((item, seq) => {
      places.set(item.seq, seq);
      if (isStub(item)) {
        const stub = { ...item, seq, prev };
        stub.hash = linkOf(stub);
        hashes.set(item.hash, stub.hash);
        prev = stub.hash;
        return stub;
      }
      const event = { ...item, seq, prev, data: moved(item.data) } as Loose;
      if (event.type === "session.branched") event.data.from = placed(event.data.from);
      if (event.type === "session.started" && event.data.continues) event.data.continues.seq = placed(event.data.continues.seq);
      const group = item.command && sizes.get(item.command.key)!;
      if (group && !keepCommands) event.command = { ...item.command!, index: group.indexOf(item), count: group.length };
      change(event, seq);
      event.hash = hashOf(event as LedgerEvent);
      hashes.set(item.hash, event.hash);
      prev = event.hash;
      after(event as LedgerEvent);
      return event as LedgerEvent;
    });
    return this;
  }

  #derive(event: Loose, state: DocumentState, done: readonly LedgerEvent[], seq: number): void {
    const viewOf = (session: string) => new DocumentView(state, session, this.read);
    const release = (id: string): ReleaseInput => ({ of: (projection) => foldEvents(done, projection), read: this.read, branch: this.choice.branch!, release: id, at: event.ts });
    switch (event.type) {
      case "claim.asserted": case "claim.revised": {
        const view = viewOf(event.session!);
        const ids = event.data.evidence.map(({ id }) => id);
        const { content } = deriveClaim(view, event.data.cm, seq, event.type === "claim.asserted" ? event.data.slot : view.claims.get(event.data.claim)!.slot, () => ids.shift() ?? this.id());
        if (!content) return;
        const { premises: _premises, traces: _traces, ...rest } = event.data;
        event.data = { ...rest, ...content } as typeof event.data;
        return;
      }
      case "fragments.segmented": {
        const refs = state.texts.get(event.data.text)!;
        const words = this.read(refs.text)!;
        const chars = [...words];
        const table = segment(words, this.json(refs.structure), state.snapshots.get(event.data.snapshot)!.access);
        event.data.fragments = table.map((piece, i) => ({ id: event.data.fragments[i]?.id ?? this.id(), ...piece })) as typeof event.data.fragments;
        event.data.selectors = this.put(event.data.selectors, table.map(({ start, end }) => ({ exact: chars.slice(start, end).join(""), prefix: chars.slice(Math.max(0, start - 32), start).join(""), suffix: chars.slice(end, end + 32).join("") })));
        return;
      }
      case "check.recorded": {
        const { target, code } = event.data;
        if (event.actor.kind !== "kernel" || !("claim" in target) || !code.startsWith("D-") || !event.session) return;
        const view = viewOf(event.session);
        const version = view.claims.get(target.claim)?.versions.find((one) => one.version === target.version);
        const result = !version ? undefined : code === "D-PREMISES" ? { ...premiseOutcome(labelClaims(view).get(target.claim)!.premises), flags: [], inputs: [], runs: undefined } : checkClaim(view, version).find((one) => one.code === code);
        if (!result) return;
        const { verdict: _verdict, flags: _flags, inputs: _inputs, reason: _reason, runs: _runs, ...rest } = event.data as Record<string, unknown>;
        event.data = { ...rest, verdict: result.verdict, ...(result.reason && { reason: result.reason }), flags: result.flags, inputs: result.inputs, ...(result.runs && { runs: result.runs }) } as unknown as typeof event.data;
        return;
      }
      case "document.built": {
        const model = documentModel(viewOf(event.data.branch));
        const { ir, files, report } = render(model, event.data.targets);
        const label = (sources: string[]) => (sources.length > 0 ? { class: "source_text" as const, sources } : { class: "public" as const });
        event.data = {
          ...event.data, algorithms: ALGORITHMS, policy: model.view.policyHash, labels: labelsOf(ir, model.statuses), ir: this.put(event.data.ir, ir), report: this.put(event.data.report, report),
          files: files.map(({ path, text: body, sources }) => ({ path, content: this.put({ sha256: event.hash, ...label(sources) } as BlobRef, body) })),
        };
        return;
      }
      case "audit.completed": event.data = auditResult({ of: (projection) => foldEvents(done, projection) }, event.data.audit); return;
      case "release.sampled": event.data = nextSample(release(event.data.release)) ?? event.data; return;
      case "release.gated": {
        const built = done.findLast(({ type }) => type === "document.built") as LedgerEvent<"document.built">;
        const obligations = releaseObligations(release(event.data.release));
        event.data = { ...event.data, ir: built.data.ir.sha256, build: built.data.build, obligations, outcome: obligations.length === 0 ? "ready" : "blocked" };
        return;
      }
      case "release.signed": {
        const { ir, build } = (done.findLast(({ type }) => type === "release.gated") as LedgerEvent<"release.gated"> | undefined ?? event).data;
        event.data = { ...event.data, ir, build, statement: releaseStatement(release(event.data.release)) };
        return;
      }
      case "session.ended": {
        const own = done.filter(({ session }) => session === event.session);
        const checks = { pass: 0, fail: 0, inconclusive: 0 };
        for (const { type, data } of own) if (type === "check.recorded") checks[data.verdict]++;
        event.data = { ...event.data, counts: { events: own.length, claims: own.filter(({ type }) => type === "claim.asserted").length, checks } };
      }
    }
  }

  // ---- asking the verifier ----

  pieces(): Piece[] { return [...this.files].map(([path, content]) => ({ name: `${this.top}/${path}`, content })).sort((a, b) => (a.name < b.name ? -1 : 1)); }
  excluded(change: (lines: ExcludedBlob[]) => ExcludedBlob[]): void {
    const path = "data/excluded.jsonl";
    const now = change(this.files.has(path) ? this.text(path).trimEnd().split("\n").map((line) => JSON.parse(line) as ExcludedBlob) : []).sort((a, b) => (a.blob.sha256 < b.blob.sha256 ? -1 : 1));
    if (now.length > 0) this.write(path, now.map((line) => `${jcs(line)}\n`).join(""));
    else this.files.delete(path);
  }
  /** The folder that somebody unpacked the archive into. */
  unpack(): string {
    const root = join(tempDir(), "bundle");
    for (const [path, content] of this.files) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), content); }
    return root;
  }

  verify(options?: VerifyOptions): Promise<VerifyReport | VerifyRefusal> { return verifyBytes(assemble(this.pieces()), options); }
}

const bytesOf = (content: string | Uint8Array): Uint8Array => (typeof content === "string" ? text(content) : content);
export const blobPath = (hash: Sha256): string => `data/blobs/sha256/${hash.slice(7, 9)}/${hash.slice(9)}`;
export function verifyBytes(bytes: Uint8Array, options?: VerifyOptions): Promise<VerifyReport | VerifyRefusal> {
  const path = join(tempDir(), "some.zip");
  writeFileSync(path, bytes);
  return verifyBundle(path, options);
}
function without(value: object, ...keys: string[]): object { return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key))); }
