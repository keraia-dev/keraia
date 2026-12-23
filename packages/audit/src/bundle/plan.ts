// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from "node:crypto";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { BlobClass, BundleHead, EventType, ExcludedBlob, Included, LedgerEvent, LedgerPosition, Sha256, Slug, Ulid } from "@keraia/schema";
import { BlobError, BlobStore, LedgerError, foldEvents, jcs, redactEvent, sha256 } from "@keraia/kernel/core";
import { ChainScan, sealEvent } from "@keraia/kernel/core";
import { LedgerIndex } from "@keraia/kernel/core";
import { DocumentView, documentModel, documentState, labelsOf, readFrom, render } from "@keraia/kernel/document";
import { archiveSize, byName } from "./archive.ts";
import { type BagFile, bagFile, bagInfoOf, tagFiles } from "./bag.ts";
import { type BlobReader, blobsOf, namedBlobs, readBlobs } from "./blobs.ts";
import { BundleError } from "./error.ts";
import { EVENTS_PATH, REPORT_PATH, blobPath, madeFiles } from "./files.ts";
import { type HeadChoice, NOTHING_PRIVATE, activeBranch, headOf, historyOf } from "./head.ts";
import { LIMITS, Pace } from "./limits.ts";
import { type ChainItem, isFull } from "./refs.ts";
import { endOfCommand, visibleEvents } from "./select.ts";

/** Where to read from. Plain data, so that another process can do the work while the ledger grows. */
export interface BundleProject {
  /** `events.jsonl` of the ledger. Only the lines up to `head` are read. */
  readonly events: string;
  /** Folder of the blob store. */
  readonly blobs: string;
  /** The durable head at the moment of the request. */
  readonly head: LedgerPosition;
}

/** Without `document`: the ledger of a bibliography check. With `release`: this signed release, whatever came after it. Else a draft of the active branch. */
export interface BundleChoice {
  readonly document?: Slug;
  readonly release?: Ulid;
  /** Default: none of the private classes. */
  readonly included?: Partial<Included>;
}

/** Everything that would be in the bundle, before a byte is written. A person sees it first (BUNDLE-05). */
export interface BundlePlan {
  /** Name of the archive. */
  readonly file: string;
  readonly head: BundleHead;
  readonly digest: Sha256;
  /** Exact size of the archive, for the check of free space. */
  readonly bytes: number;
  readonly events: readonly { readonly type: EventType; readonly document: "this" | "other" | "none"; readonly full: number; readonly hidden: number }[];
  readonly blobs: readonly { readonly class: BlobClass; readonly included: number; readonly bytes: number }[];
  readonly excluded: readonly ExcludedBlob[];
  /** All files from the root of the bag, sorted. */
  readonly files: readonly BagFile[];
}

/** How to get the bytes of a file: made again, or read from the store of the project. */
export type Origin = { readonly made: () => Iterable<string | Uint8Array> } | { readonly blob: Sha256 };
interface Behind { readonly store: BlobStore; readonly origins: ReadonlyMap<string, Origin> }
const behind = new WeakMap<BundlePlan, Behind>();

/** What `writeBundle` needs to know. Only plans made here have it, so nobody can have other files written by a plan he put together. */
export function storeOf(plan: BundlePlan): Behind {
  const found = behind.get(plan);
  if (!found) throw new TypeError("this plan was not made by planBundle of this process");
  return found;
}

/** Rejects with `BundleError`. Equal projects up to the same position and equal choices give equal plans. */
export async function planBundle(project: BundleProject, choice: BundleChoice, { signal }: { readonly signal?: AbortSignal } = {}): Promise<BundlePlan> {
  try {
    return await plan(project, choice, new Pace(signal));
  } catch (error) {
    if (error instanceof LedgerError) throw new BundleError("ledger_corrupt", error.message);
    if (error instanceof BlobError) throw new BundleError(error.code === "missing" ? "blob_missing" : "blob_corrupt", error.message, error.message.match(/sha256:[0-9a-f]{64}/g) ?? []);
    throw error;
  }
}

async function plan(project: BundleProject, choice: BundleChoice, pace: Pace): Promise<BundlePlan> {
  const ledger = await readLedger(project, pace);
  const store = new BlobStore(project.blobs);
  const wanted = choose(ledger, choice);
  const events = ledger.slice(0, wanted.end);
  const items: ChainItem[] = [];
  const visible = wanted.profile === "check-bib" ? null : visibleEvents(events, wanted.doc!, historyOf(events, wanted.branch!)!);
  for (const event of events) {
    items.push(!visible || visible.has(event.seq) ? event : redactEvent(event));
    await pace.step();
  }
  const head = headOf(items, wanted);
  if (!head) throw new BundleError(wanted.profile === "check-bib" ? "wrong_ledger" : "not_built", wanted.profile === "check-bib" ? "the ledger has no bibliography" : "the branch has no build yet: build the document first");
  if (head.profile === "draft") refuseOutdated(events, head.document.branch, store);

  const { included, excluded } = blobsOf(items, head.profile === "check-bib" ? NOTHING_PRIVATE : head.included);
  const sizes = sizesOf(store, included);
  const long = [...readBlobs(items).keys()].filter((hash) => (sizes.get(hash) ?? 0) > LIMITS.parsed);
  if (long.length > 0) throw new BundleError("too_large", "texts are longer than a verifier may read them", long);
  // The blobs of the bundle and no others: its files must not show what the reader will not have.
  const blobs: BlobReader = { size: (hash) => sizes.get(hash), read: (hash) => store.get({ sha256: hash, class: "public" }) };
  const origins = new Map<string, Origin>([[EVENTS_PATH, { made: () => chainLines(items) }], ...[...madeFiles({ events: items, blobs }, head)].map(([name, made]): [string, Origin] => [name, { made }]), ...included.map((hash): [string, Origin] => [blobPath(hash), { blob: hash }])].map(([name, origin]) => [`data/${name}`, origin] as [string, Origin]));
  const payload: BagFile[] = [];
  for (const [path, origin] of origins) payload.push("made" in origin ? await measure(path, origin.made, pace) : { path, bytes: sizes.get(origin.blob)!, sha256: origin.blob });
  const tags = tagFiles(bagInfoOf(items, head)!, payload);
  const files = [...payload, ...[...tags].map(([name, text]) => bagFile(name, text))].sort(byName);
  const digest = sha256(tags.get("tagmanifest-sha256.txt")!);
  const file = `${head.profile === "check-bib" ? "check-bib" : `${head.document.slug.slice(0, 60)}${head.profile === "draft" ? "-draft" : ""}`}-${digest.slice(7, 13)}.keraia-bundle.zip`;
  const bytes = archiveSize(files.map(({ path, bytes }) => ({ name: `${topOf(file)}/${path}`, bytes })));
  if (bytes > LIMITS.archive || files.length > LIMITS.files) throw new BundleError("too_large", `the bundle would have ${files.length} files and ${bytes} bytes`);
  const made: BundlePlan = { file, head, digest, bytes, events: countEvents(items, wanted.doc), blobs: countBlobs(items, sizes), excluded, files };
  behind.set(made, { store, origins: new Map([...origins, ...[...tags].map(([name, text]): [string, Origin] => [name, { made: () => [text] }])]) });
  return made;
}

/** Name of the folder in the archive. */
export const topOf = (file: string): string => file.slice(0, -".zip".length);

const PIECE = 256 * 1024;

/** The ledger up to the head of the request. What is written behind it meanwhile does not exist here (BUNDLE-01). */
async function readLedger({ events: path, head }: BundleProject, pace: Pace): Promise<LedgerEvent[]> {
  const chain = new ChainScan(false);
  const index = new LedgerIndex();
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (cause) {
    throw new BundleError("ledger_corrupt", `cannot open the ledger: ${(cause as Error).message}`);
  }
  try {
    for (let length = PIECE, known = 0; chain.items.length <= head.seq;) {
      const bytes = new Uint8Array(length);
      const piece = bytes.subarray(0, readSync(fd, bytes, 0, length, chain.end));
      const from = chain.end;
      chain.add(piece, Math.min(200, head.seq + 1 - chain.items.length));
      for (const event of chain.items.slice(known, known = chain.items.length)) index.load(event as LedgerEvent);
      if (chain.end > LIMITS.ledger || chain.items.length > LIMITS.lines) throw new BundleError("too_large", "the ledger is larger than a bundle may be");
      if (chain.end > from) length = PIECE;
      else if (piece.length < length) throw new BundleError("ledger_corrupt", `the ledger ends before event ${head.seq}`);
      else length *= 2;
      await pace.step();
    }
  } finally {
    closeSync(fd);
  }
  if (chain.items[head.seq]!.hash !== head.hash) throw new BundleError("ledger_corrupt", `event ${head.seq} is not the one that the head names`);
  return chain.items as LedgerEvent[];
}

/** What the person asks for, in the words of the ledger, and how many events belong to it. */
function choose(events: readonly LedgerEvent[], { document, release, included }: BundleChoice): HeadChoice & { readonly end: number; readonly doc?: string } {
  const isCheck = (events[0] as LedgerEvent<"project.initialized">).data.kind === "check-bib";
  if (isCheck !== (document === undefined)) throw new BundleError("wrong_ledger", isCheck ? "this is the ledger of a bibliography check and has no documents" : "say which document: this is no ledger of a bibliography check");
  if (document === undefined) return { profile: "check-bib", end: events.length };
  const branch = activeBranch(events, document);
  const doc = events.find((event) => event.type === "session.started" && event.data.document === document)?.doc;
  if (!branch || !doc) throw new BundleError("unknown_document", `the ledger has no document ${document}`);
  const common = { doc, included: { ...NOTHING_PRIVATE, ...included } };
  if (release === undefined) return { ...common, profile: "draft", branch, end: events.length };
  if (!events.some((event) => event.type === "release.started" && event.data.release === release && event.doc === doc)) throw new BundleError("unknown_release", `the document ${document} has no release ${release}`);
  const signed = events.find((event) => event.type === "release.signed" && event.data.release === release) as LedgerEvent<"release.signed"> | undefined;
  if (!signed) throw new BundleError("release_not_ready", "nobody has signed this release");
  const built = events.findLast((event) => event.type === "document.built" && event.data.build === signed.data.build) as LedgerEvent<"document.built"> | undefined;
  if (!built) throw new BundleError("ledger_corrupt", "the ledger lacks the build that was signed");
  return { ...common, profile: "release", release, branch: built.data.branch, end: endOfCommand(signed) };
}

/** A draft shows its last build, so nothing it is made from may have changed since. */
function refuseOutdated(events: readonly LedgerEvent[], branch: Ulid, store: BlobStore): void {
  const built = events.findLast((event) => event.type === "document.built" && event.data.branch === branch) as LedgerEvent<"document.built">;
  const outdated = (why: string) => new BundleError("not_built", `${why} since the last build: build the document again`);
  const model = documentModel(new DocumentView(foldEvents(events, documentState), branch, readFrom(store)));
  if (sha256(jcs(model.ir)) !== built.data.ir.sha256) throw outdated("the document has changed");
  if (jcs(labelsOf(model.ir, model.statuses)) !== jcs(built.data.labels)) throw outdated("a label has changed");
  const files = attempt(() => render(model).files.map(({ path, text }) => [path, sha256(text)]));
  if (!files || jcs(files) !== jcs(built.data.files.map(({ path, content }) => [path, content.sha256]))) throw outdated("something in its files has changed");
}

function attempt<T>(make: () => T): T | undefined {
  try { return make(); } catch { return undefined; }
}

function sizesOf(store: BlobStore, hashes: readonly Sha256[]): Map<Sha256, number> {
  const sizes = new Map(hashes.map((hash) => [hash, statSync(store.path(hash), { throwIfNoEntry: false })?.size]));
  const missing = hashes.filter((hash) => sizes.get(hash) === undefined);
  if (missing.length > 0) throw new BundleError("blob_missing", `${missing.length} blobs that the ledger names are not in the store`, missing);
  return sizes as Map<Sha256, number>;
}

function* chainLines(items: readonly ChainItem[]): Generator<string> {
  for (const item of items) yield `${isFull(item) ? sealEvent(item).line : jcs(item)}\n`;
}

async function measure(path: string, made: () => Iterable<string | Uint8Array>, pace: Pace): Promise<BagFile> {
  const hash = createHash("sha256");
  const limit = path === `data/${EVENTS_PATH}` ? LIMITS.ledger : path === `data/${REPORT_PATH}` ? LIMITS.report : LIMITS.archive;
  let bytes = 0;
  for (const part of made()) {
    hash.update(part);
    const size = Buffer.byteLength(part);
    bytes += size;
    if (bytes > limit || (path.endsWith(".jsonl") && size > LIMITS.line)) throw new BundleError("too_large", `${path} is larger than a bundle may have it`, [path]);
    await pace.step();
  }
  return { path, bytes, sha256: `sha256:${hash.digest("hex")}` };
}

function countEvents(items: readonly ChainItem[], doc: string | undefined): BundlePlan["events"] {
  const counts = new Map<string, { type: EventType; document: "this" | "other" | "none"; full: number; hidden: number }>();
  for (const item of items) {
    const document = item.doc === null ? "none" : item.doc === doc ? "this" : "other";
    const count = counts.get(`${document} ${item.type}`) ?? { type: item.type, document, full: 0, hidden: 0 };
    count[isFull(item) ? "full" : "hidden"]++;
    counts.set(`${document} ${item.type}`, count);
  }
  return [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, count]) => count);
}

function countBlobs(items: readonly ChainItem[], sizes: ReadonlyMap<Sha256, number>): BundlePlan["blobs"] {
  const counts = new Map<BlobClass, { class: BlobClass; included: number; bytes: number }>();
  for (const [hash, [first]] of namedBlobs(items)) {
    const { class: kind } = first!.ref;
    const count = counts.get(kind) ?? { class: kind, included: 0, bytes: 0 };
    const size = sizes.get(hash);
    counts.set(kind, size === undefined ? count : { ...count, included: count.included + 1, bytes: count.bytes + size });
  }
  return [...counts.values()].sort((a, b) => (a.class < b.class ? -1 : 1));
}
