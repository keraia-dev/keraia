<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# Annex D. Interfaces inside Keraia

Not part of the format. These are the exact signatures that `packages/audit/src/bundle`, `packages/audit/src/report` and `packages/audit/src/verify` offer, so that they, the server and the command line can be written at the same time. Imports go one way: `report` knows neither of the others, `bundle` uses `report`, `verify` uses both. A folder is reached as `@keraia/kernel/bundle` and so on.

Rules for all three: only `node:*`, `@keraia/schema` and other folders of the kernel; no clock, no environment, no network; nothing is written except by `writeBundle` and `publishBundle`; `planBundle`, `writeBundle` and `verifyBundle` read in pieces and give the event loop a turn at least every 50 ms, because the server has one thread (BUNDLE-01); whatever comes out of a bundle is untrusted.

## `@keraia/kernel/bundle`

```ts
import type { BlobClass, BundleHead, BundleProfile, EventType, ExcludedBlob, Included, LedgerEvent, LedgerPosition, RedactedEvent, Sha256, Slug, Ulid } from "@keraia/schema";
import type { Runtime } from "@keraia/kernel/core";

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

export type BundleErrorCode =
  /** The ledger does not know the document or the release, or it is the other kind of ledger. */
  | "unknown_document" | "unknown_release" | "wrong_ledger"
  /** The release has no signature. */
  | "release_not_ready"
  /** The branch has no build, or claims, labels or facts have changed since the last one: build first. */
  | "not_built"
  /** An event about a source of the document would become a stub (6.1). */
  | "source_would_be_hidden"
  | "blob_missing" | "blob_corrupt" | "ledger_corrupt"
  /** Above a limit of section 12. */
  | "too_large"
  /** `publishBundle`: another file has the name. */
  | "exists";

export class BundleError extends Error {
  readonly code: BundleErrorCode;
  /** Blobs, sources or files it is about. */
  readonly items: readonly string[];
  constructor(code: BundleErrorCode, message: string, items?: readonly string[]);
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
  readonly files: readonly { readonly path: string; readonly bytes: number; readonly sha256: Sha256 }[];
}

/** Rejects with `BundleError`. Equal projects up to the same position and equal choices give equal plans. */
export function planBundle(project: BundleProject, choice: BundleChoice, options?: { readonly signal?: AbortSignal }): Promise<BundlePlan>;

export interface WrittenBundle { readonly sha256: Sha256; readonly bytes: number }

/**
 * Writes the archive to `file`, which must not exist, and syncs it. Blobs are streamed and hashed on the way; one whose
 * hash is wrong ends it with `blob_corrupt`. After an error or an abort the file is removed. Only takes a plan of `planBundle` of this process.
 */
export function writeBundle(plan: BundlePlan, file: string, options?: { readonly signal?: AbortSignal; readonly sync?: Runtime["sync"]; readonly onProgress?: (bytes: number) => void }): Promise<WrittenBundle>;

/** Gives a written and verified file its final name without ever replacing another one. `same`: a file with these bytes was there already. */
export function publishBundle(file: string, to: string, options?: { readonly sync?: Runtime["sync"] }): "published" | "same";

// ---- what the verifier and the report share with the exporter ----

/** Stored bytes by their hash, salts included. */
export interface BlobReader {
  /** `undefined`: it is not there. */
  size(hash: Sha256): number | undefined;
  /** The stored bytes. Throws for a blob that is not there or has another hash. */
  read(hash: Sha256): Uint8Array;
}

/** A chain with what belongs to it. The chain has been checked. */
export interface BundleContent {
  readonly events: readonly (LedgerEvent | RedactedEvent)[];
  readonly blobs: BlobReader;
}

/** The choices that no event tells. */
export interface HeadChoice { readonly profile: BundleProfile; readonly release?: Ulid; readonly branch?: Ulid; readonly included?: Included }

/** `ledger/head.json` (5.5). `null` if the chain has no such build, release or bibliography. */
export function headOf(events: BundleContent["events"], choice: HeadChoice): BundleHead | null;

/** Which blobs belong in and which are left out (7.2, 7.3), sorted by hash. */
export function blobsOf(events: BundleContent["events"], included: Included): { readonly included: readonly Sha256[]; readonly excluded: readonly ExcludedBlob[] };

/** Every file below `data/` that is made from the chain, by its name there, `report.html` and the description included, the chain and the blobs left out. The parts of a file are made one after the other. */
export function madeFiles(content: BundleContent, head: BundleHead): ReadonlyMap<string, () => Iterable<string | Uint8Array>>;
```

## `@keraia/kernel/report`

```ts
import type { AlgorithmId, BundleHead, ExcludedBlob, LedgerEvent, RedactedEvent, Sha256 } from "@keraia/schema";

/** `report@1`. Changes with every change of a byte that the same input gives. */
export const REPORT_VERSION: AlgorithmId;

export interface ReportInput {
  readonly head: BundleHead;
  readonly events: readonly (LedgerEvent | RedactedEvent)[];
  readonly excluded: readonly ExcludedBlob[];
  /** The text of a public or `source_text` blob; `undefined` if the bundle does not carry it. The report never shows private blobs. */
  readonly text: (hash: Sha256) => string | undefined;
}

/** `report.html` in parts; together, as UTF-8, they are the file. Pure: the same input gives the same bytes on every machine. */
export function renderReport(input: ReportInput): Iterable<string>;
```

## `@keraia/kernel/verify`

```ts
import type { AlgorithmId, BibliographyEntry, ClaimRef, EventData, LedgerEvent, Obligation, Policy, Probability, ReleaseStatement, ResidualError, Sha256, Ulid, VerifyRefusal, VerifyReport, VerifyStep } from "@keraia/schema";
import type { Projection, TextExtractor } from "@keraia/kernel/core";
import type { DocumentView, ReadText } from "@keraia/kernel/document";
import type { Answer, Question } from "@keraia/kernel/registry";

/** Reads the file of a bibliography. `@keraia/sources` has it: `read: (file, open) => bibliographyRecord(readBibliography(file, open))`. */
export interface BibliographyPort {
  readonly parser: AlgorithmId;
  read(file: { readonly path: string; readonly content: Uint8Array }, open: (path: string) => Uint8Array | undefined): { readonly facts: Omit<EventData<"bibliography.recorded">, "bibliography" | "entries">; readonly entries: readonly BibliographyEntry[] };
}

/** Asks a registry now. Silence is an answer with `silence`; it rejects only if it was aborted. */
export interface RegistryPort { ask(question: Question, signal?: AbortSignal): Promise<Answer> }

export interface VerifyOptions {
  /** 11.1. `open` gives the files that a `.tex` names. */
  readonly input?: { readonly path: string; readonly content: Uint8Array; readonly open?: (path: string) => Uint8Array | undefined; readonly bibliography?: BibliographyPort };
  /** 11.2. Its presence is the consent to send identifiers and titles. */
  readonly online?: RegistryPort;
  /** 11.3. Paths of files that the reader has. */
  readonly copies?: { readonly files: readonly string[]; readonly extractor?: TextExtractor };
  readonly onProgress?: (step: VerifyStep, done: number, total: number) => void;
  readonly signal?: AbortSignal;
}

/**
 * Checks an archive or an unpacked folder. Never throws for what is in it, and writes nothing. Rejects only with the
 * reason of `signal`. A defect of its own is a refusal with `internal` and never a verdict.
 */
export function verifyBundle(path: string, options?: VerifyOptions): Promise<VerifyReport | VerifyRefusal>;

/** The answer for a terminal, with the limits next to every success. Texts from the bundle are made harmless. */
export function verifyText(answer: VerifyReport | VerifyRefusal): string;

// ---- what the gate of a release computes and the verifier repeats: one implementation for both ----

/**
 * A position of a ledger, seen from the head of a branch. `of` folds a projection over the full events before it: a verifier
 * gives `(p) => foldEvents(events, p)`, the server `(p) => state.of(p)`. It took the place of a list of events, because the
 * server has none outside of a command, and folding the whole ledger for every look at a release would hold up its writer.
 */
export interface ReleaseInput {
  readonly of: <S extends object>(projection: Projection<S>) => Readonly<S>;
  readonly read: ReadText;
  /** Session at the head of the branch. */
  readonly branch: Ulid;
  readonly release: Ulid;
  /** Time by which ages are measured: that of the gate. */
  readonly at: string;
}

/** 8.3: everything that is neither met nor accepted. `ready` is an empty list. `build_not_deterministic` is the gate's own business. */
export function releaseObligations(input: ReleaseInput): Obligation[];
/** Whether a person may accept it (`acknowledge`) instead of meeting it. */
export function isAcceptable(obligation: Obligation, policy: Policy): boolean;
/** The sessions behind `sandbox_missing`, whose obligation has only their number. */
export function unsandboxedSessions(input: ReleaseInput): Ulid[];
/** 8.4 */
export function releaseStatement(input: ReleaseInput): ReleaseStatement;
/** 8.6: the draw that has to follow at this position, or `null`. */
export function nextSample(input: ReleaseInput): EventData<"release.sampled"> | null;
export function drawSample(seed: Sha256, population: readonly ClaimRef[], size: number): ClaimRef[];

/** 8.1: how an audit ended, from what the ledger has of it. */
export function auditResult(input: Pick<ReleaseInput, "of">, audit: Ulid): EventData<"audit.completed">;
// The next three stand in `report/statistics.ts`, because the report says them as well; `@keraia/kernel/report` exports them.
/** 8.1: over all completed audits of the document by the auditor in office, which is that of `view`. */
export function catchRate(events: Iterable<LedgerEvent>, view: DocumentView): { readonly caught: number; readonly total: number };
/** 8.7 */
export function clopperPearson(caught: number, total: number): { readonly low: Probability; readonly high: Probability };
export function residualError(errors: number, reviewed: number): ResidualError;
```

## How they are used

**Export** (server and `check-bib --bundle`): `planBundle` with the durable head; show the plan; compare `plan.bytes` with the free space; `writeBundle` to a new name below `.keraia/tmp`; `verifyBundle` of this file; publish only if `exit` is 0 or 2; `publishBundle` to `bundles/‹plan.file›` or the path the person gave; then record `bundle.exported` with `plan.head`. A repeated export of the same release ends with `same` and records nothing new. A crash in between leaves a file in `tmp` and nothing else.

**The API.** `Verification` is made from a `VerifyReport`: `file`, `exit`, `steps` and `assurance` as they are, except that the contract 1.0 has no `not_checked` for a step and no `broken` and `unknown` for a promise. Until it has them, a step `not_checked` is sent as `not_applicable` with its `reason` (`not_reached` or `not_checked`), `broken` and `unknown` as `not_checked` with the first step in `because` as the reason. `VerifyRefusal` becomes an error of the API: `unsupported_version` and `unreadable` the fault of the request, `internal` that of the server.

**Errors of the API**: `release_not_ready` and `path_refused` exist; `not_built` leads to a build first, which the server does itself for a draft; `source_would_be_hidden`, `blob_missing`, `blob_corrupt` and `ledger_corrupt` are faults of the project that a person has to see with their `items`.

**The host**: the gate and the audit call `releaseObligations`, `releaseStatement`, `nextSample`, `auditResult`, `catchRate` and `clopperPearson` from here and have no formulas of their own. What the gate computes and what the verifier computes can then not drift apart.
