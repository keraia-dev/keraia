// SPDX-License-Identifier: AGPL-3.0-only

// Every entry of conformance/damage.json, done to a real bundle. The text of each change stands in the corpus; what is
// here has to do just that.

import { execFileSync } from "node:child_process";
import { copyFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import type { BlobRef, BundleProfile, ClaimRef, EventData, LedgerEvent, Obligation, Sha256, VerifyRefusal, VerifyReport } from "@keraia/schema";
import { REPORT_PATH } from "../../../src/bundle/files.ts";
import { hashJson, jcs, sha256 } from "../../../../kernel/src/core/index.ts";
import { type FakeWork, settle } from "../../../../kernel/test/support/registry.ts";
import { type CslItem, deriveEntry, deriveSourceChecks, entryChecks } from "../../../../kernel/src/registry/index.ts";
import { verifyBundle } from "../../../src/verify/index.ts";
import { drawSample } from "../../../../kernel/src/release/release.ts";
import { KERNEL, MODEL, PERSON, auditor } from "../../../../kernel/test/document/support/desk.ts";
import { type Bench, CLOSED, type Made, checkBench, draftBench, releaseBench } from "./bench.ts";
import { Forgery, type Loose, type Piece, assemble, blobPath, isStub, piecesOf, verifyBytes } from "./forge.ts";

type Answer = VerifyReport | VerifyRefusal;
type Change = (f: Forgery, profile: BundleProfile) => unknown;
/** `on` names the bundle that is changed; default: the plain one of the profile. */
export interface Damage { readonly on?: keyof typeof BASES; readonly change: Change }

// ---- the bundles that are changed ----

const both = (options: Parameters<typeof draftBench>[0]) => async (profile: BundleProfile): Promise<Made> => {
  if (profile === "check-bib") return checkBench().bundle();
  if (profile === "draft") return draftBench(options).bundle();
  const bench = releaseBench(options);
  return bench.bundle({ release: bench.release });
};
const withPolicy = (policy: Record<string, Record<string, unknown>>) => async () => { const bench = releaseBench({ desk: { policy } }); return bench.bundle({ release: bench.release }); };
const included = (choice: { chat?: boolean; work?: boolean }, before: (bench: Bench) => void = () => {}) => async (profile: BundleProfile): Promise<Made> => {
  const bench = profile === "draft" ? draftBench() : releaseBench();
  before(bench);
  return bench.bundle({ ...(profile === "release" && { release: bench.release }), included: choice });
};

const BASES = {
  plain: both({}),
  /** Nothing is hidden. */
  alone: both({ noOther: true }),
  /** One source may not be passed on. */
  closed: both({ isClosed: true }),
  chat: included({ chat: true }),
  work: included({ work: true }),
  /** A draft that goes on after a release. */
  after: async () => {
    const bench = releaseBench();
    bench.continue();
    bench.build();
    bench.end();
    return bench.bundle();
  },
  /** The document has another branch, and the shown one has no end. */
  branched: async () => {
    const bench = draftBench();
    const shown = bench.session;
    const other = bench.branch();
    bench.session = other;
    bench.line("We say something else that only this branch says.");
    bench.session = shown;
    bench.continue();
    const evidence = /e:\w+/.exec([...bench.view.claims.values()].map(({ current }) => current.content.cm).join(" "))![0];
    bench.revise(bench.line(`It gains 88% [[${evidence}]].`).handle!, `It gains a lot [[${evidence}]].`);
    bench.build();
    bench.record({ type: "document.branch_selected", actor: PERSON, doc: bench.doc, data: { document: "review", branch: bench.session } });
    return bench.bundle();
  },
  signPlan: withPolicy({ human: { sample_size: 2, sign_plan: true } }),
  noSample: withPolicy({ human: { sample_size: 0 } }),
};
const known = new Map<string, Promise<Made>>();
export function baseOf(profile: BundleProfile, on: keyof typeof BASES = "plain"): Promise<Made> {
  const key = `${on} ${profile}`;
  if (!known.has(key)) known.set(key, BASES[on](profile));
  return known.get(key)!;
}

// ---- tools of a forger ----

const EVENTS = "data/ledger/events.jsonl";
const HEAD = "data/ledger/head.json";
const REPORT = `data/${REPORT_PATH}`;
const flip = (bytes: Uint8Array, at = Math.floor(bytes.length / 2)): Uint8Array => bytes.map((byte, i) => (i === at ? byte ^ 1 : byte));
const nameOf = (content: Uint8Array): string => blobPath(sha256(content));

/** Works on the bytes of the archive. */
const archive = (change: (pieces: Piece[], original: Uint8Array) => Uint8Array): Damage => ({ change: (f) => verifyBytes(change(piecesOf(f.made.bytes), f.made.bytes)) });
/** Works on the unpacked folder. */
const folder = (change: (path: string) => void): Damage => ({
  change: (f) => {
    const root = f.unpack();
    change(root);
    return verifyBundle(root);
  },
});
const files = (change: (f: Forgery) => void): Damage => ({ change: (f) => { change(f); return f.verify(); } });
const manifests = (change: (f: Forgery, profile: BundleProfile) => void, on?: Damage["on"]): Damage => ({ ...(on && { on }), change: (f, profile) => { change(f, profile); return f.manifests().verify(); } });
const derived = (change: (f: Forgery, profile: BundleProfile) => void, on?: Damage["on"]): Damage => ({ ...(on && { on }), change: (f, profile) => { change(f, profile); return f.derived().verify(); } });
const chain = (change: (f: Forgery, profile: BundleProfile) => void, on?: Damage["on"]): Damage => ({ ...(on && { on }), change: (f, profile) => { change(f, profile); return f.chain().verify(); } });
type Rest = Parameters<Forgery["history"]>[0];
const history = (change: (f: Forgery, profile: BundleProfile) => Rest | void, on?: Damage["on"]): Damage => ({ ...(on && { on }), change: (f, profile) => { const rest = change(f, profile); return f.history(rest ?? {}).verify(); } });

const isCheckOfClaim = ({ type, data }: LedgerEvent): boolean => type === "check.recorded" && "claim" in data.target;
const turnRound = (check: Loose<"check.recorded">, verdict: "pass"): void => { const { reason: _reason, ...rest } = check.data as Record<string, unknown>; check.data = { ...rest, verdict } as typeof check.data; };
const editHead = (f: Forgery, change: (head: any) => void): void => f.edit(HEAD, (old) => { const head = JSON.parse(old) as object; change(head); return jcs(head); });
const label = (words: string, wanted: Record<string, unknown>) => (f: Forgery) => { const { claim } = f.claim(words).data; return (event: Loose): void => { if (event.type === "document.built") event.data.labels = event.data.labels.map((one) => (one.claim === claim ? { claim, version: one.version, flags: one.flags, ...wanted } as typeof one : one)); }; };
const decisionOn = (f: Forgery, words: string, decision: string) => { const { claim } = f.claim(words).data; return f.last("human.decided", ({ data }) => data.decision === decision && "claim" in data && data.claim === claim); };
const isReady = (event: Loose): void => { if (event.type === "release.gated") { event.data.outcome = "ready"; event.data.obligations = []; } };
const failed = (f: Forgery) => f.one("check.recorded", ({ data }) => data.verdict === "fail" && data.code === "D-NUM");
/** Changes a file of the last build, as a blob and in the build. */
const editBuilt = (f: Forgery, path: string, change: (old: string) => string, build = f.last("document.built")): void => {
  const file = build.data.files.find((one) => one.path === path)!;
  const old = f.read(file.content)!;
  if (change(old) === old) throw new Error(`nothing changed in ${path}`);
  file.content = f.put(file.content, change(old));
};
/** Another text of a source, with the words of a quotation from it. */
const retell = (f: Forgery, from: string, to: string): void => {
  const extracted = f.one("snapshot.extracted", ({ data }) => data.outcome === "ok" && f.read(data.text)!.includes(from));
  if (extracted.data.outcome !== "ok") return;
  f.exchange(extracted.data.text, f.read(extracted.data.text)!.replace(from, to));
};
const NO_SANDBOX: EventData<"session.started">["sandbox"] = { active: false, kind: "none" };
/** Whoever turns a rejected source into a good one has to give it a key as well, because it is cited now. */
const cite = (f: Forgery, source: string): void => { const { session, doc } = f.one("session.started"); f.insert(f.items[f.items.indexOf(f.one("document.built")) - 1]!, { type: "bibkey.assigned", actor: KERNEL, session: session!, doc, data: { source, key: "somebody" } }); };
const LOST = { removedBytes: 12, removedSha256: sha256("lost") };
const recovered = (data: object) => (f: Forgery, profile: BundleProfile): void => { f.insert(f.items[profile === "check-bib" ? 1 : 2]!, { type: "ledger.recovered", actor: KERNEL, data: { ...LOST, ...data } }); };
/** Splits the words of an audit: `total` probes, of which `caught` were noticed. */
const reprobe = (f: Forgery, caught: number, total: number): void => {
  const probes = f.all("probe.recorded");
  f.remove(...probes.slice(total));
  probes.forEach((probe, i) => { probe.data.verdict = i < caught ? "fail" : "pass"; });
  f.one("audit.started").data.probes = total;
};

// ---- the corpus ----

export const DAMAGE: Readonly<Record<string, Damage>> = {
  "ARC-01": archive((_, original) => original.subarray(0, -100)),
  "ARC-02": archive((_, original) => Buffer.concat([Buffer.alloc(64), original])),
  "ARC-03": archive((pieces) => assemble(pieces, { front: 64 })),
  "ARC-04": archive((_, original) => Buffer.concat([original, Buffer.alloc(16)])),
  "ARC-05": archive((pieces) => assemble(pieces, { comment: "ok" })),
  "ARC-06": archive((pieces) => assemble(pieces.map((piece) => (piece.name.endsWith(EVENTS) ? { ...piece, method: 8, stored: deflateRawSync(piece.content) } : piece)))),
  "ARC-07": { change: async (f) => {
    const pieces = piecesOf(f.made.bytes);
    const at = pieces.findIndex(({ name }) => name.endsWith(EVENTS));
    const other = { ...pieces[at]!, content: Buffer.from("{}\n") };
    const [first, second] = [await verifyBytes(assemble(pieces.toSpliced(at + 1, 0, other))), await verifyBytes(assemble(pieces.toSpliced(at, 0, other)))];
    if (jcs(codes(first)) !== jcs(codes(second))) throw new Error("the order of two entries with one name matters");
    return first;
  } },
  "ARC-08": archive((pieces) => assemble([...pieces, { name: `${pieces[0]!.name.split("/")[0]}/data/Ledger/events.jsonl`, content: Buffer.from("{}\n") }].sort((a, b) => (a.name < b.name ? -1 : 1)))),
  "ARC-09": archive((pieces) => assemble([{ name: `${pieces[0]!.name.split("/")[0]}/../outside.txt`, content: Buffer.from("x") }, ...pieces])),
  "ARC-10": archive((pieces) => assemble([{ name: "/tmp/outside.txt", content: Buffer.from("x") }, ...pieces])),
  "ARC-11": archive((pieces) => assemble(pieces.map((piece) => (piece.name.endsWith(EVENTS) ? { ...piece, name: piece.name.replace(EVENTS, EVENTS.replaceAll("/", "\\")) } : piece)))),
  "ARC-12": archive((pieces) => assemble(pieces.map((piece, i) => (i === 3 ? { ...piece, name: piece.name.replace(/^[^/]+/, "elsewhere") } : piece)))),
  "ARC-13": archive((pieces) => assemble(pieces.map((piece) => (piece.name.endsWith(REPORT) ? { ...piece, localName: piece.name.replace("report", "rep0rt") } : piece)))),
  "ARC-14": archive((pieces) => assemble(pieces.toSpliced(3, 0, { name: "hidden.txt", content: Buffer.from("x"), isHidden: true }))),
  "ARC-15": archive((pieces) => assemble(pieces.map((piece, i) => (i === 4 ? { ...piece, content: pieces[3]!.content, sameAs: 3 } : piece)))),
  "ARC-16": archive((pieces) => assemble(pieces.map((piece, i) => (i === 3 ? { ...piece, external: 0xa1ff0000 } : piece)))),
  "ARC-17": archive((pieces) => assemble(pieces.map((piece, i) => (i === 3 ? { ...piece, date: ((2026 - 1980) << 9) | (1 << 5) | 1 } : piece)))),
  "ARC-18": archive(([first, second, ...pieces]) => assemble([second!, first!, ...pieces])),
  "ARC-19": archive((pieces) => assemble(pieces.map((piece, i) => (i === 3 ? { ...piece, size: 0xffffffff } : piece)))),
  "ARC-20": manifests((f) => f.write("data/notes.txt", "mine")),
  "ARC-21": files((f) => f.write(".DS_Store", "x")),
  "ARC-22": folder((root) => { const copy = join(root, "..", "copy"); copyFileSync(join(root, EVENTS), copy); rmSync(join(root, EVENTS)); symlinkSync(copy, join(root, EVENTS)); }),
  "ARC-23": folder((root) => { rmSync(join(root, REPORT)); execFileSync("mkfifo", [join(root, REPORT)]); }),
  "ARC-24": manifests((f) => f.edit(EVENTS, (old) => `${old}"${"x".repeat(9 * 1024 * 1024)}"\n`)),
  "ARC-25": manifests((f) => f.write(HEAD, "[".repeat(100_000))),
  "ARC-26": { change: (f) => { const pieces = piecesOf(f.made.bytes); const bytes = Uint8Array.from(f.made.bytes); const { content } = pieces.find(({ name }) => name.endsWith(REPORT))!; const at = Buffer.from(bytes).indexOf(content.subarray(0, 200)) + 100; return verifyBytes(flip(bytes, at)); } },

  "BAG-01": files((f) => f.files.set(REPORT, flip(f.files.get(REPORT)!))),
  "BAG-02": files((f) => f.files.delete(REPORT)),
  "BAG-03": files((f) => f.files.delete(someBlob(f))),
  "BAG-04": files((f) => { const content = Buffer.from("a file of my own"); f.files.set(nameOf(content), content); }),
  "BAG-05": files((f) => { const old = f.files.get(REPORT)!; f.files.set(REPORT, flip(old)); f.edit("manifest-sha256.txt", (text) => text.replace(sha256(old).slice(7), sha256(f.files.get(REPORT)!).slice(7))); }),
  "BAG-06": files((f) => { const old = f.files.get("manifest-sha256.txt")!; f.edit("manifest-sha256.txt", (text) => text.replaceAll(/^[0-9a-f]{64}/gm, (hash) => hash.toUpperCase())); f.edit("tagmanifest-sha256.txt", (text) => text.replace(sha256(old).slice(7), sha256(f.files.get("manifest-sha256.txt")!).slice(7))); }),
  "BAG-07": files((f) => editInfo(f, (text) => text.replace(/Payload-Oxum: (\d+)/, (_, bytes: string) => `Payload-Oxum: ${Number(bytes) + 1}`))),
  "BAG-08": files((f) => editInfo(f, (text) => text.replace(/External-Identifier: .*/, `External-Identifier: ${sha256("another document")}`))),
  "BAG-09": files((f) => editInfo(f, (text) => text.replace(/Bagging-Date: .*/, "Bagging-Date: 2027-01-01"))),

  "CHAIN-01": manifests((f, profile) => f.lines((lines) => lines.map((line) => line.replace(...wordOf(profile))))),
  "CHAIN-02": manifests((f, profile) => f.lines((lines) => lines.map((line) => { const now = line.replace(...wordOf(profile)); return now === line ? line : rehashed(now); }))),
  "CHAIN-03": manifests((f) => f.lines((lines) => lines.toSpliced(5, 1))),
  "CHAIN-04": manifests((f) => f.lines((lines) => lines.toSpliced(5, 1).map((line, i) => (i < 5 ? line : rehashed(line, (event) => { event["seq"] = i; }))))),
  "CHAIN-05": manifests((f) => f.lines((lines) => lines.with(5, lines[6]!).with(6, lines[5]!))),
  "CHAIN-06": manifests((f) => f.lines((lines) => lines.toSpliced(5, 0, lines[5]!))),
  "CHAIN-07": { change: (f) => f.chain({ first: `sha256:${"0".repeat(64)}` }).verify() },
  "CHAIN-08": manifests((f) => f.edit(EVENTS, (text) => text.slice(0, -1))),
  "CHAIN-09": manifests((f) => f.lines((lines) => lines.toSpliced(5, 0, ""))),
  "CHAIN-10": manifests((f) => f.edit(EVENTS, (text) => text.replaceAll("\n", "\r\n"))),
  "CHAIN-11": manifests((f) => f.lines((lines) => lines.with(3, lines[3]!.replace("\"seq\":", "\"seq\": ")))),
  "CHAIN-12": manifests((f) => f.lines((lines) => lines.with(3, lines[3]!.replace("\"seq\":3,", "\"seq\":3,\"seq\":3,")))),
  "CHAIN-13": manifests((f) => f.lines((lines) => lines.with(3, lines[3]!.replace(/"v":1\}$/, "\"v\":1e0}")))),
  "CHAIN-14": manifests((f) => f.edit(EVENTS, (text) => `\ufeff${text}`)),
  "CHAIN-15": manifests((f, profile) => { const bytes = Uint8Array.from(f.files.get(EVENTS)!); bytes[Buffer.from(bytes).indexOf(wordOf(profile)[0]) + 1] = 0xff; f.files.set(EVENTS, bytes); }),
  "CHAIN-16": { change: (f, profile) => {
    const [word] = wordOf(profile);
    f.items = f.items.map((item) => JSON.parse(JSON.stringify(item).replace(word, "\"name\":\"HALF-A-LETTER\"")) as typeof item);
    f.chain().edit(EVENTS, (text) => text.replace("HALF-A-LETTER", "\\ud800"));
    return f.manifests().verify();
  } },
  "CHAIN-17": chain((f) => { (f.items[3] as unknown as Record<string, unknown>)["note"] = "x"; }),
  "CHAIN-18": chain((f) => { (f.items[3] as { type: string }).type = "claim.approved"; }),
  "CHAIN-19": manifests((f) => f.lines((lines) => lines.map((line) => (line.includes("\"redacted\":true") && line.includes("\"search.performed\"") ? line.replace("search.performed", "model.requested") : line)))),
  "CHAIN-20": manifests((f) => f.lines((lines) => lines.map((line) => (line.includes("\"redacted\":true") && line.includes("\"search.performed\"") ? line.replace(/"doc":"[0-9a-f]+"/, `"doc":"${"d".repeat(32)}"`) : line)))),
  "CHAIN-21": chain((f) => { f.last("session.ended").data.counts.events--; }),
  "CHAIN-22": chain((f) => { f.one("search.performed").doc = "d".repeat(32); }),
  "CHAIN-23": { change: (f) => { f.remove(f.one("session.resumed")); return f.chain({ keepCommands: true }).verify(); } },
  "CHAIN-24": { change: (f) => { const [first, second] = [f.all("session.paused"), f.all("session.resumed")]; for (const event of [first[1]!, second[1]!]) event.command!.key = first[0]!.command!.key; return f.chain({ keepCommands: true }).verify(); } },
  "CHAIN-25": manifests((f) => editHead(f, (head) => { head.head.seq--; })),
  "CHAIN-26": manifests((f) => f.lines((lines) => lines.slice(0, -10))),

  "HIDE-01": { change: (f, profile) => { recovered({ unprovenEnd: { head: "missing" } })(f, profile); f.history(); f.hide(f.one("ledger.recovered")); return f.derived().verify(); } },
  "HIDE-02": derived((f) => f.hide(failed(f))),
  "HIDE-03": derived((f) => f.hide(f.one("audit.completed")), "alone"),
  "HIDE-04": derived((f) => f.hide(f.last("human.decided", ({ data }) => data.decision === "accept_unverified")), "alone"),
  "HIDE-05": derived((f) => f.hide(f.one("policy.recorded"))),
  "HIDE-06": derived((f) => f.hide(f.one("source.registered", ({ data }) => data.source === "doi:10.1000/dense"))),
  // The stub commits to a check that failed. Nobody who reads the bundle can tell, and that is what the corpus says.
  "HIDE-07": { change: (f) => {
    const check = f.last("check.recorded", ({ data }) => data.code === "D-RETRACT" && "source" in data.target && data.target.source === "doi:10.1000/dense");
    check.data = { ...check.data, verdict: "fail", reason: "retracted" } as typeof check.data;
    f.hide(check);
    return f.history().verify();
  } },
  "HIDE-08": { on: "alone", change: (f) => {
    const { hash, data } = f.claim("One machine is enough");
    data.evidence[0]!.fragment = f.id();
    return f.history({ keep: (event) => event.hash === hash }).verify();
  } },
  "HIDE-09": derived((f) => f.hide(f.one("check.recorded"))),
  "HIDE-10": chain((f) => { f.items.pop(); }),
  "HIDE-11": history((f) => { f.items = f.items.slice(0, f.items.indexOf(f.one("document.built")) + 1); }),
  "HIDE-12": history((f) => { const [stub] = f.items.filter(isStub); for (let i = 0; i < 10; i++) f.items.push({ ...stub!, body: hashJson(i), hash: hashJson([i]) }); }),
  "HIDE-13": history((f, profile) => recovered({ lost: { from: 3, head: { seq: 40, hash: sha256("the end that was") } } })(f, profile)),
  "HIDE-14": history((f, profile) => recovered({ unprovenEnd: { head: "damaged" } })(f, profile)),
  "HIDE-15": derived((f) => f.hide(f.last("check.recorded", ({ data }) => data.verdict === "fail" && data.code === "D-NUM")), "branched"),

  "BLOB-01": manifests((f) => { const path = someBlob(f); f.files.set(path, flip(f.files.get(path)!)); }),
  "BLOB-02": manifests((f) => f.files.delete(someBlob(f))),
  "BLOB-03": manifests((f) => { const { csl } = f.one("source.registered").data; f.files.delete(blobPath(csl.sha256)); f.excluded((lines) => [...lines, { blob: csl, reason: "not_selected" }]); }),
  "BLOB-04": manifests((f) => { const text = textOf(f, "doi:10.1000/dense"); f.files.delete(blobPath(text.sha256)); f.excluded((lines) => [...lines, { blob: text, reason: "not_redistributable" }]); }),
  "BLOB-05": manifests((f) => { const content = Buffer.from("a file of my own"); f.files.set(nameOf(content), content); }),
  "BLOB-06": manifests((f) => { const text = textOf(f, "doi:10.1000/closed"); f.files.set(blobPath(text.sha256), f.bytes(text.sha256)!); f.excluded((lines) => lines.filter(({ blob }) => blob.sha256 !== text.sha256)); }, "closed"),
  "BLOB-07": history((f) => { const { data } = f.one("snapshot.stored", (event) => event.data.source === "doi:10.1000/closed"); data.redistributable = true; data.license.spdx = "CC-BY-NC-4.0"; }, "closed"),
  "BLOB-08": manifests((f) => { const { text } = f.one("input.received").data; f.files.set(blobPath(text.sha256), f.bytes(text.sha256)!); f.excluded((lines) => lines.filter(({ blob }) => blob.sha256 !== text.sha256)); }),
  "BLOB-09": manifests((f) => { const path = blobPath(f.one("input.received").data.text.sha256); f.files.set(path, f.files.get(path)!.subarray(16)); }, "chat"),
  "BLOB-10": { on: "closed", change: (f) => f.verify() },

  "FILE-01": manifests((f) => f.edit("data/claims.jsonl", (text) => text.replace("One machine is enough", "One phone is enough"))),
  "FILE-02": manifests((f) => f.edit("data/checks.jsonl", (text) => { const lines = text.split("\n"); return lines.toSpliced(lines.findIndex((line) => line.includes("\"verdict\":\"fail\"")), 1).join("\n"); })),
  "FILE-03": manifests((f) => f.files.delete("data/checks.jsonl")),
  "FILE-04": { on: "after", change: (f) => { const { data, hash } = f.one("release.signed"); editHead(f, (head) => { head.profile = "release"; head.release = { id: data.release, signed: hash }; head.document.build = data.build; head.document.branch = f.one("document.built", (event) => event.data.build === data.build).data.branch; head.document.hash = data.ir; }); editInfo(f, (text) => text.replace(/External-Identifier: .*/, `External-Identifier: ${data.ir}`)); return f.manifests().verify(); } },
  "FILE-05": manifests((f) => editHead(f, (head) => { head.profile = "draft"; delete head.release; })),
  "FILE-06": { change: (f) => f.derived((head) => { head.guarantees.entries = head.guarantees.entries.filter(({ id }: { id: string }) => id !== "NC-OPERATOR"); head.guarantees.sha256 = hashJson(head.guarantees.entries); }).verify() },
  "FILE-07": manifests((f) => editHead(f, (head) => { head.algorithms.shift(); })),
  "FILE-08": { change: (f) => { for (const { data } of f.all("session.started")) data.sandbox = NO_SANDBOX; f.history({ patch: isReady }); editHead(f, (head) => { head.sandbox = "active"; }); return f.manifests().verify(); } },
  "FILE-09": manifests((f) => f.edit("data/ro-crate-metadata.json", (text) => text.replace(/"name":"[^"]*audit bundle/, "\"name\":\"Something quite different (audit bundle"))),
  "FILE-10": manifests((f) => f.edit("data/document/review.tex", (text) => text.replace("One machine is enough", "One phone is enough"))),

  "REG-01": history((f, profile) => { turnRound(f.check("D-ID", (data) => "reason" in data && data.reason === "identifier_not_found"), "pass"); if (profile !== "check-bib") cite(f, "doi:10.1000/invented"); }),
  "REG-02": history((f, profile) => { turnRound(f.check("D-RETRACT", (data) => data.verdict === "fail"), "pass"); if (profile !== "check-bib") cite(f, "doi:10.1000/retracted"); }),
  "REG-03": history((f) => {
    const [good, none] = [f.check("D-ID", (data) => data.verdict === "pass"), f.check("D-ID", (data) => data.verdict === "fail")];
    const { resolved: _resolved, ...rest } = good.data;
    good.data = { ...rest, verdict: "fail", reason: "identifier_not_found", responses: none.data.responses! };
  }),
  "REG-04": history((f) => {
    const check = f.check("D-ID", (data) => data.verdict === "pass");
    const { resolved: _resolved, ...rest } = check.data;
    check.data = { ...rest, verdict: "fail", reason: "not_found", responses: check.data.responses!.map(({ registry, fetch: { method, url, accept, at, redirects, cached } }) => ({ registry, fetch: { method, url, ...(accept !== undefined && { accept }), at, redirects, cached, outcome: "undetermined", reason: "timeout" } })) } as typeof check.data;
  }),
  "REG-05": history((f) => {
    const { responses } = f.check("D-ID", (data) => data.verdict === "pass").data;
    const { fetch } = responses!.find((one) => "body" in one.fetch && one.fetch.body && f.read(one.fetch.body)!.includes("Karpukhin"))!;
    if ("body" in fetch) fetch.body = f.put(fetch.body!, f.read(fetch.body!)!.replaceAll("Karpukhin", "Somebody"));
  }),
  "REG-06": history((f) => f.remove(f.one("check.recorded", ({ data }) => data.code === "D-RETRACT"))),
  "REG-07": history((f) => { const { data } = f.one("bibliography.recorded"); data.entries = f.put(data.entries, f.json(data.entries).slice(0, -1)); }),
  "REG-08": { change: async (f, profile) => { inventAnswers(f, profile); if (profile !== "check-bib") cite(f, "doi:10.1000/invented"); return f.history().verify(); } },
  "REG-09": history((f) => { f.check("D-ID").data.algorithm = "D-ID@2"; }),

  "CLAIM-01": history((f) => { edited(f, "within 120 ms", "within 130 ms"); return { keep: isCheckOfClaim }; }),
  "CLAIM-02": history((f) => { edited(f, "within 120 ms", "within 120 s"); return { keep: isCheckOfClaim }; }),
  "CLAIM-03": history((f) => { const { hash, data } = f.claim("The dense retriever outperforms"); data.evidence[0]!.quote = data.evidence[0]!.quote!.replace("strong", "strung"); return { keep: (event) => event.hash === hash }; }),
  "CLAIM-04": history((f) => { const { hash, data } = f.claim("The dense retriever outperforms"); const span = data.evidence[0]!.span!; data.evidence[0]!.span = { start: span.start + 1, end: span.end + 1 }; return { keep: (event) => event.hash === hash }; }),
  "CLAIM-05": history((f) => {
    const text = textOf(f, "doi:10.1000/dense").sha256;
    const { hash, data } = f.one("fragments.segmented", (event) => event.data.text === text);
    retell(f, "a strong Lucene", "a feeble Lucene");
    // A passage that is the whole text has its hash.
    f.one("fragments.segmented", (event) => event.hash === hash).data.fragments = data.fragments;
    return { keep: ({ type }) => type === "fragments.segmented" };
  }),
  "CLAIM-06": history((f) => retell(f, "a strong Lucene", "a feeble Lucene")),
  "CLAIM-07": history((f) => {
    const { hash, data } = f.one("fragments.segmented");
    const [first] = data.fragments;
    data.fragments.push({ ...first!, id: f.id(), start: first!.start + 5, exactHash: sha256("words that stand nowhere") });
    return { keep: (event) => event.hash === hash };
  }),
  "CLAIM-08": history((f) => { const { hash, data } = f.one("fragments.segmented"); const [first, ...rest] = f.json(data.selectors); data.selectors = f.put(data.selectors, [{ ...first, exact: "words that stand nowhere" }, ...rest]); return { keep: (event) => event.hash === hash }; }),
  "CLAIM-09": { change: (f) => {
    const claim = f.claim("within 120 ms");
    const handle = f.one("handle.issued", ({ data }) => data.handle === /e:\w+/.exec(claim.data.cm)![0]);
    f.remove(handle);
    f.items.splice(f.items.indexOf(f.one("document.built")), 0, handle);
    return f.chain().verify();
  } },
  "CLAIM-10": history((f) => { const { hash, data } = f.claim("One machine is enough"); data.evidence[0]!.fragment = f.claim("Dense retrieval gains").data.evidence[0]!.fragment; return { keep: (event) => event.hash === hash }; }),
  "CLAIM-11": history((f) => { const { hash, data } = f.claim("One machine is enough"); const [first] = data.ir; if (first!.t === "text") first!.s = first!.s.replace("enough", "too little"); return { keep: (event) => event.hash === hash }; }),
  "CLAIM-12": { change: (f) => {
    const { claim } = f.claim("It gains 77%").data;
    f.remove(...f.all("check.recorded", ({ data }) => data.code === "D-NUM" && "claim" in data.target && data.target.claim === claim));
    return f.history({ patch: label("It gains 77%", { label: "unverified" })(f) }).verify();
  } },
  "CLAIM-13": { change: (f) => { const built = f.last("document.built"); f.insert(f.items[f.items.indexOf(built) - 1]!, { type: "glossary.updated", actor: PERSON, data: { added: [], removed: ["Contriever-2"] } }); return f.chain().verify(); } },
  "CLAIM-14": history((f) => {
    const { hash, data } = f.claim("This closed article reports");
    const { claim } = data;
    data.evidence[0]!.quote = data.evidence[0]!.quote!.replace("vanishes", "persists");
    return { keep: (event) => event.hash === hash || (isCheckOfClaim(event) && event.type === "check.recorded" && "claim" in event.data.target && event.data.target.claim === claim) };
  }, "closed"),
  "CLAIM-15": { on: "work", change: (f) => {
    const { content } = f.one("snapshot.stored", ({ data }) => data.source === "doi:10.1000/dense").data;
    const session = f.one("session.started").session!;
    const blob = { sha256: sha256(Buffer.concat([Buffer.alloc(16, 7), f.bytes(content.sha256)!])), class: "work" as const };
    f.blobs.set(blob.sha256, Buffer.concat([Buffer.alloc(16, 7), f.bytes(content.sha256)!]));
    const written = f.insert(f.one("plan.recorded"), { type: "workspace.written", actor: MODEL, session, doc: f.one("session.started").doc, data: { path: "paper.pdf", before: null, blob, by: "ws_write" } });
    f.insert(written, { type: "check.recorded", actor: KERNEL, session, doc: f.one("session.started").doc, data: { check: f.id(), target: { file: content.sha256 }, code: "D-ORIGIN", algorithm: "D-ORIGIN@1", inputs: [], flags: [], verdict: "pass" } });
    return f.history().verify();
  } },

  "CLAIM-16": history((f) => {
    const { hash, data } = f.claim("The dense retriever outperforms");
    const [one] = data.evidence as [typeof data.evidence[number]];
    const [end, cut] = ["length of the passages is.", "passage retrieval accuracy,"];
    const quote = one.quote!.slice(0, one.quote!.indexOf(cut) + cut.length);
    data.cm = data.cm.replace(end, cut);
    data.evidence[0] = { ...one, anchor: { start: "The dense retriever outperforms", end: cut }, quote, span: { start: one.span!.start, end: one.span!.start + [...quote].length } };
    return { keep: (event) => event.hash === hash || (isCheckOfClaim(event) && event.type === "check.recorded" && "claim" in event.data.target && event.data.target.claim === data.claim) };
  }),

  "LABEL-01": chain((f) => { const one = f.one("document.built").data.labels.find(({ label }) => label === "unverified")!; one.label = "verified"; }),
  "LABEL-02": chain((f) => { const one = f.one("document.built").data.labels.find(({ label }) => label === "pending")!; one.label = "unverified"; }),
  "LABEL-03": chain((f) => { const one = f.last("document.built").data.labels.find(({ flags }) => flags.includes("concern"))!; one.flags = one.flags.filter((flag) => flag !== "concern"); }),
  "LABEL-04": chain((f) => { const { claim } = f.claim("So it is worth a try").data; const premise = f.claim("Dense retrieval gains").data.claim; const build = f.one("document.built"); if (build.data.labels.find((one) => one.claim === premise)!.label === "verified") throw new Error("the premise is verified"); Object.assign(build.data.labels.find((one) => one.claim === claim)!, { label: "verified", by: "H" }); }),
  "LABEL-05": { change: (f) => {
    const { claim } = f.claim("Nobody has to repair").data;
    f.insert(f.one("audit.completed"), { type: "check.recorded", actor: auditor(), session: f.one("session.started").session!, doc: f.one("session.started").doc, data: { check: f.id(), target: { claim, version: 1 }, code: "M-SUPPORT-AUDIT", algorithm: "support@1", inputs: [], flags: [], verdict: "pass" } });
    return f.history({ patch: label("Nobody has to repair", { label: "verified", by: "M" })(f) }).verify();
  } },
  "LABEL-06": { change: (f) => {
    const { data } = decisionOn(f, "One machine is enough", "sign") as Loose<"human.decided">;
    delete (data as Record<string, unknown>)["against"];
    delete (data as Record<string, unknown>)["reason"];
    return f.history({ patch: label("One machine is enough", { label: "verified", by: "H" })(f) }).verify();
  } },
  "LABEL-07": chain((f) => { const { hash } = f.claim("We think that this matters."); const { data } = decisionOn(f, "We think that this matters.", "sign"); if ("on" in data) data.on = hash; }),
  "LABEL-08": chain((f) => { f.last("human.decided", ({ data }) => data.decision === "accept_unverified").actor = MODEL; }),
  "LABEL-09": history((f, profile) => {
    const { claim } = f.claim("Nobody has to repair").data;
    turnRound(f.last("check.recorded", ({ data }) => data.code === "M-SUPPORT-AUDIT" && "claim" in data.target && data.target.claim === claim), "pass");
    if (profile === "release") review(f);
  }),

  "DOC-01": chain((f) => editBuilt(f, "review.tex", (text) => text.replace("\\section*{Evidence}", "Everybody agrees.\n\\section*{Evidence}"))),
  "DOC-02": chain((f) => {
    const { data } = f.last("document.built");
    const { claim } = f.claim("One machine is enough").data;
    const ir = f.json(data.ir);
    for (const section of ir.sections) for (const paragraph of section.paragraphs) paragraph.claims = paragraph.claims.filter((one: ClaimRef) => one.claim !== claim);
    data.ir = f.put(data.ir, ir);
    data.labels = data.labels.filter((one) => one.claim !== claim);
    for (const type of ["release.gated", "release.signed"] as const) for (const event of f.all(type)) event.data.ir = data.ir.sha256;
  }),
  "DOC-03": chain((f) => editBuilt(f, "review.tex", (text) => text.replace(/\\keraiamark\{unverified\}\{[^}]*\}/, ""), f.one("document.built"))),
  "DOC-04": chain((f) => editBuilt(f, "refs.bib", (text) => text.replace("Fast Search", "Slow Search"))),
  "DOC-05": history((f) => f.remove(...f.all("document.built"))),
  "DOC-06": history((f) => { const { actor, session, doc, data, ts } = f.claim("We think that this matters."); const claim = f.id(); f.insert(f.last("document.built"), { type: "claim.asserted", actor, doc, session: session!, ts, data: { ...data, claim, ord: 7 } }); }),
  "DOC-07": chain((f) => { const { data } = f.last("document.built"); const report = f.json(data.report); if (!report.withdrawn.pop()) throw new Error("nothing was withdrawn"); data.report = f.put(data.report, report); }, "branched"),

  "REL-01": history((f) => { f.items = f.items.slice(0, f.items.indexOf(f.last("release.gated")) + 1); }),
  "REL-02": chain((f) => { f.one("release.signed").actor = KERNEL; }),
  "REL-03": history(() => ({ patch: (event) => { if (event.type === "release.gated") { event.data.outcome = "blocked"; event.data.obligations = [{ code: "build_not_deterministic" }]; } } })),
  "REL-04": history((f) => { f.remove(decisionOn(f, "So it is worth a try", "sign")); return { patch: isReady }; }),
  "REL-05": history((f) => at(f, 25 * 3600)),
  "REL-06": history((f) => at(f, -1)),
  "REL-07": history((f) => { const { build } = f.one("document.built").data; return { patch: (event) => { if (event.type === "release.signed") event.data.build = build; } }; }),
  "REL-08": history((f) => { const { actor, session, doc, data } = f.claim("One machine is enough"); const { claim, kind, cm, ir, evidence, line } = data; f.insert(f.one("release.gated"), { type: "claim.revised", actor, doc, session: session!, data: { claim, version: 2, kind, cm: cm.replace("enough", "too little"), ir, evidence, line, postAudit: true } }); }),
  "REL-09": history((f) => { f.remove(decisionOn(f, "New passages can be added", "accept_unverified")); return { patch: isReady }; }),
  "REL-10": chain((f) => { const { statement } = f.one("release.signed").data; if (!statement.signedAgainstAuditor.pop()) throw new Error("nothing was signed against the auditor"); }),
  "REL-11": chain((f) => { const { statement } = f.one("release.signed").data; if (!statement.glossaryTerms.pop()) throw new Error("no term was used"); }),
  "REL-12": history((f) => { const { claims, population } = f.one("release.sampled").data; const other = population.filter((one) => !claims.some(({ claim }) => claim === one.claim)); return { patch: (event) => { if (event.type === "release.sampled") event.data.claims = [claims[0]!, other[0]!].sort((a, b) => population.findIndex(({ claim }) => claim === a.claim) - population.findIndex(({ claim }) => claim === b.claim)); } }; }),
  "REL-13": history(() => ({ patch: (event) => { if (event.type === "release.sampled") { event.data.seed = sha256("a seed that I like"); event.data.claims = drawSample(event.data.seed, event.data.population, 2); } } })),
  "REL-14": history(() => ({ patch: (event) => { if (event.type === "release.sampled") { event.data.population = event.data.population.slice(1); event.data.claims = drawSample(event.data.seed, event.data.population, 2); } } })),
  "REL-15": history((f) => { const [{ claim }] = f.one("release.sampled").data.claims as [ClaimRef]; f.remove(f.last("human.decided", ({ data }) => "claim" in data && data.claim === claim)); return { patch: isReady }; }),
  "REL-16": history((f) => { f.remove(f.one("audit.completed")); return { patch: isReady }; }),
  "REL-17": history((f) => { reprobe(f, 4, 10); relyOnAuditor(f); return { patch: isReady }; }),
  "REL-18": history((f) => { reprobe(f, 4, 10); relyOnAuditor(f); acknowledge(f, { code: "weak_auditor", probes: { caught: 7, total: 10 } }); return { patch: isReady }; }),
  "REL-19": { change: (f) => {
    for (const event of f.all("policy.recorded")) { event.data.policy.support.same_family_auditor = "forbid"; const old = event.data.hash; event.data.hash = hashJson(event.data.policy); f.items = f.items.map((item) => JSON.parse(JSON.stringify(item).replaceAll(old, hashJson(f.all("policy.recorded").at(-1)!.data.policy))) as typeof item); }
    f.items = f.items.map((item) => JSON.parse(JSON.stringify(item).replaceAll("faux/b", "faux/a")) as typeof item);
    relyOnAuditor(f);
    return f.history({ patch: isReady }).verify();
  } },
  "REL-20": history((f) => {
    const old = (time: string) => new Date(Date.parse(time) - 48 * 3_600_000).toISOString();
    for (const check of f.all("check.recorded", ({ data }) => data.code === "D-RETRACT" && "source" in data.target && data.target.source === "doi:10.1000/speed")) { check.ts = old(check.ts); for (const { fetch } of check.data.responses ?? []) fetch.at = old(fetch.at); }
    return { patch: isReady };
  }),
  "REL-21": history((f) => { f.one("session.started").data.sandbox = NO_SANDBOX; return { patch: isReady }; }),
  "REL-22": history((f) => { const [{ claim }] = f.one("release.sampled").data.claims as [ClaimRef]; f.remove(f.one("release.sampled"), f.last("human.decided", ({ data }) => "claim" in data && data.claim === claim)); return { patch: isReady }; }, "noSample"),
  "REL-23": history(() => ({ patch: isReady }), "signPlan"),
  "REL-24": history((f) => { f.remove(decisionOn(f, "We think that this matters.", "sign")); return { patch: isReady }; }),
  "REL-25": history((f) => { const { actor, doc, data } = f.one("release.signed"); f.insert(f.items.at(-1)!, { type: "release.signed", actor, doc, data }); }),
  "REL-26": history((f) => { f.remove(...f.all("human.decided", ({ data }) => data.decision === "acknowledge")); return { patch: isReady }; }),
  "REL-27": history((f) => { f.remove(decisionOn(f, "retrieval for chemistry exams", "sign")); return { patch: isReady }; }),

  "STAT-01": chain((f) => { reprobeSilently(f); f.one("audit.completed").data.probes.caught++; }),
  "STAT-02": history((f) => { reprobe(f, 19, 20); const planned = f.one("audit.started").data.probes; f.remove(f.last("probe.recorded")); f.one("audit.started").data.probes = planned; return { patch: (event) => { if (event.type === "audit.completed") event.data.outcome = "completed"; } }; }),
  "STAT-03": chain((f) => { f.one("audit.completed").data.probes.low = "0.9500"; }),
  "STAT-04": chain((f) => { f.one("audit.completed").data.verdicts.fail--; }),

  "REP-01": manifests((f) => f.edit(REPORT, (text) => { const [, sentence] = /([^<>.]*whoever writes a new history[^<>.]*\.)/i.exec(text) ?? []; return text.replace(sentence!, ""); })),
  "REP-02": manifests((f) => f.edit(REPORT, (text) => text.replace("</body>", "<script>alert(1)</script></body>"))),
  "REP-03": { on: "after", change: async (f) => { const bench = releaseBench(); f.write(REPORT, new Forgery(await bench.bundle({ release: bench.release })).text(REPORT)); return f.manifests().verify(); } },
  "REP-04": manifests((f) => { f.edit(REPORT, (text) => text.replace("</body>", "Trust me.</body>")); editHead(f, (head) => { head.report = "report@9"; }); }),

  "VER-01": manifests((f) => editHead(f, (head) => { head.format = "bundle@1.7"; })),
  "VER-02": manifests((f) => editHead(f, (head) => { head.format = "bundle@2.0"; })),
  "VER-03": manifests((f) => editHead(f, (head) => { head.format = "bundle@1.0"; })),

  "LIMIT-01": history((f, profile) => {
    if (profile === "check-bib") { const { data } = f.one("bibliography.recorded"); data.file = sha256("a file that never was"); f.one("project.initialized").data.name = "other.bib"; }
    else edited(f, "We think that this matters.", "We think that this changes everything.");
  }),
  "LIMIT-02": history((f) => { const from = f.items.indexOf(f.one("audit.started")); f.items = f.items.filter((item, i) => i < from || !["audit.started", "audit.completed", "probe.recorded", "human.decided"].includes(item.type) && !(item.type === "check.recorded" && !isStub(item) && item.data.code === "M-SUPPORT-AUDIT")); }),
  "LIMIT-03": history((f) => { f.items = f.items.map((item) => JSON.parse(JSON.stringify(item).replaceAll("\"username\":\"reader\"", "\"username\":\"somebody.else\"")) as typeof item); }),
  "LIMIT-04": history((f) => { f.items = f.items.map((item) => JSON.parse(JSON.stringify(item).replaceAll("2026-12-", "2027-12-")) as typeof item); }),
  "LIMIT-05": { change: (f) => f.verify() },
  "LIMIT-06": history((f) => retell(f, "65 GB of memory", "65 GB of storage")),
  "LIMIT-07": history((f) => { const { content } = f.one("snapshot.stored", ({ data }) => data.origin === "web").data; f.exchange(content, "<html>something that this page never said</html>"); }),
  "LIMIT-08": { change: (f) => f.verify() },
  "LIMIT-09": history((f) => { const check = f.last("check.recorded", ({ data }) => data.code === "M-SUPPORT-CHECK"); check.data = { ...check.data, verdict: "inconclusive", reason: "cannot_determine" } as typeof check.data; }),
  "LIMIT-10": archive((pieces) => assemble(pieces.map((piece) => ({ ...piece, date: ((2026 - 1980) << 9) | (12 << 5) | 23, external: 0x81a40000 })))),
};

export const codes = (answer: Answer): string[] => (answer.exit === 3 ? [answer.error.code] : [...new Set(answer.findings.map(({ step, code, effect }) => `${step}/${code} ${effect}`))]);

// ---- longer changes ----

function someBlob(f: Forgery): string { return [...f.files.keys()].find((path) => path === blobPath(f.items.flatMap((item) => (!isStub(item) && item.type === "source.registered" ? [item.data.csl.sha256] : !isStub(item) && item.type === "bibliography.recorded" ? [item.data.entries.sha256] : []))[0]!))!; }
function textOf(f: Forgery, source: string): BlobRef { const { content } = f.one("snapshot.stored", ({ data }) => data.source === source).data; const { data } = f.one("snapshot.extracted", (event) => event.data.snapshot === content.sha256); return (data as { text: BlobRef }).text; }
/** A word in the payload of an event that has no meaning for the chain, and another one of the same length. */
const wordOf = (profile: BundleProfile): [string, string] => (profile === "check-bib" ? ["\"name\":\"refs.bib\"", "\"name\":\"refz.bib\""] : ["\"name\":\"desk\"", "\"name\":\"disk\""]);
/** An event with a hash that fits. */
function rehashed(line: string, change: (event: Record<string, unknown>) => void = () => {}): string {
  const event = JSON.parse(line) as Record<string, unknown>;
  change(event);
  const { v, seq, prev, type, doc, hash: _hash, redacted, body, ...rest } = event;
  return jcs({ ...event, hash: hashJson({ v, seq, prev, type, doc, body: redacted ? body : hashJson(rest) }) });
}
/** Changes a tag file, and its line in the list of tag files. */
export function tagsAgain(f: Forgery, path: string, change: (old: string) => string): void {
  const old = f.files.get(path)!;
  f.edit(path, change);
  f.edit("tagmanifest-sha256.txt", (text) => text.replace(sha256(old).slice(7), sha256(f.files.get(path)!).slice(7)));
}
const editInfo = (f: Forgery, change: (old: string) => string): void => tagsAgain(f, "bag-info.txt", change);
/** Changes the line of a claim, in the place where it was written and in every later version. */
function edited(f: Forgery, from: string, to: string): void { for (const event of [...f.all("claim.asserted"), ...f.all("claim.revised")]) if (event.data.cm.includes(from)) event.data.cm = event.data.cm.replace(from, to); }
const at = (f: Forgery, seconds: number): void => { const gate = f.one("release.gated"); const from = f.items.indexOf(f.one("release.signed")); f.items.slice(from).forEach((item) => { if (!isStub(item)) item.ts = new Date(Date.parse(gate.ts) + seconds * 1000).toISOString(); }); };
function acknowledge(f: Forgery, obligation: Obligation): void { const { release } = f.one("release.started").data; f.insert(f.items[f.items.indexOf(f.one("release.gated")) - 1]!, { type: "human.decided", actor: PERSON, doc: f.one("release.started").doc, data: { decision: "acknowledge", release, obligation, reason: "It will do." } }); }
/** Leaves claims to the auditor: whoever signs all of them himself does not need him. */
function relyOnAuditor(f: Forgery): void {
  const { claims, population } = f.one("release.sampled").data;
  const left = new Set(population.filter((one) => !claims.some(({ claim }) => claim === one.claim)).map(({ claim }) => claim));
  f.remove(...f.all("human.decided", ({ data }) => data.decision === "sign" && left.has(data.claim)));
}
/** Signs everything that could be drawn, so that whatever the draw gives was looked at. */
function review(f: Forgery): void {
  const { claims } = f.one("release.sampled").data;
  for (const event of f.all("claim.asserted")) if (!claims.some(({ claim }) => claim === event.data.claim) && f.last("document.built").data.labels.some(({ claim, by }) => claim === event.data.claim && by === "M")) sign(f, event);
}
const sign = (f: Forgery, { hash, data: { claim, version } }: LedgerEvent<"claim.asserted">): void => { f.insert(f.one("release.sampled"), { type: "human.decided", actor: PERSON, doc: f.one("release.started").doc, data: { decision: "sign", claim, version, on: hash } }); };
/** Keeps the chain consistent but leaves room for one probe more. */
function reprobeSilently(f: Forgery): void { const { data } = f.one("audit.completed"); data.probes.total = data.probes.caught + 1; }

const INVENTED: FakeWork = { title: "A Paper That Nobody Has Ever Written Down", authors: ["Ada Nobody"], year: 2020, venue: "Journal of Retrieval", doi: "10.1000/invented" };
function inventAnswers(f: Forgery, profile: BundleProfile): void {
  const world = new Invented(f, INVENTED);
  const replace = (checks: Loose<"check.recorded">[], drafts: ReturnType<typeof entryChecks>) => { for (const check of checks) { const draft = drafts.find(({ code }) => code === check.data.code)!; check.data = { check: check.data.check, target: check.data.target, ...draft } as typeof check.data; } };
  if (profile === "check-bib") {
    const entries = f.json(f.one("bibliography.recorded").data.entries) as { csl: CslItem }[];
    const entry = entries.findIndex(({ csl }) => csl.DOI === INVENTED.doi);
    world.works.push({ ...INVENTED, year: 2021 });
    world.works.shift();
    replace(f.all("check.recorded", ({ data }) => "entry" in data.target && data.target.entry === entry), entryChecks(settle((answers) => deriveEntry(entries[entry]!.csl, answers), world)));
    return;
  }
  const source = `doi:${INVENTED.doi}` as const;
  const { csl } = f.one("source.registered", ({ data }) => data.source === source).data;
  const drafts = entryChecks(settle((answers) => { const status = deriveSourceChecks({ id: source, aliases: [], csl: f.json(csl) as CslItem }, answers); return { ...status, open: [...status.identity.open, ...status.retraction.open, ...status.version.open] }; }, world));
  replace(f.all("check.recorded", ({ data }) => "source" in data.target && data.target.source === source && ["D-ID", "D-RETRACT", "D-VERSION"].includes(data.code)), drafts);
}

import { FakeRegistries, bodies } from "../../../../kernel/test/support/registry.ts";
/** Registries that say what the forger wants, on the day of the bundle. */
class Invented extends FakeRegistries {
  readonly #f: Forgery;
  constructor(f: Forgery, ...works: FakeWork[]) { super(...works); this.#f = f; }
  override answer(question: Parameters<FakeRegistries["answer"]>[0]) {
    const answer = super.answer(question);
    const { fetch } = answer.response;
    fetch.at = (this.#f.items.find((item) => item.type === "check.recorded") as LedgerEvent).ts;
    if ("body" in fetch && fetch.body) this.#f.blobs.set(fetch.body.sha256, bodies.get(fetch.body.sha256)!);
    return answer;
  }
}

export type { EventData, Sha256 };
export { CLOSED };
