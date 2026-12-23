// SPDX-License-Identifier: AGPL-3.0-only

// Entities of spec 6.3. An entity is what a projection of the ledger produces; events record
// only the facts. The property bags below are shared by both, so the two cannot drift apart.

import { type Static, Type } from "@sinclair/typebox";
import { RegistryResponse } from "./fetch.ts";
import {
  Actor, AlgorithmId, BlobRef, Count, DecimalString, Dict, Handle, OneOf, ReadAs, RegistryName, Sha256, Slug, SourceId, Strict, Text, Timestamp, Ulid,
} from "./primitives.ts";
import { AccessLevel, CheckCode, CheckReason, ClaimKind, Flag, Label, SupportIssue, Verdict } from "./vocabulary.ts";

export const Version = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });

/** One version of a claim. The ULID stays the same across revisions, so it never identifies a version alone. */
export const ClaimRef = Strict({ claim: Ulid, version: Version });
export type ClaimRef = Static<typeof ClaimRef>;

// ---- sources ----

export const sourceFacts = {
  /** Every known external ID, including preprints and the candidate ID the model was shown. */
  aliases: Type.Array(SourceId, { uniqueItems: true }),
  /** CSL-JSON of the published version when there is one; BibTeX is built from it. */
  csl: BlobRef,
  cslOrigin: OneOf("doi-negotiation", "registry", "user-provided", "web-page"),
  versions: Type.Optional(Strict({ published: Type.Optional(SourceId), preprints: Type.Array(SourceId) })),
};

export const Source = Strict({
  id: SourceId,
  ...sourceFacts,
  identity: Type.Array(Ulid),
  integrity: Strict({ state: OneOf("clean", "retracted", "concern", "correction", "withdrawn", "unknown"), checks: Type.Array(Ulid) }),
  bibkey: Type.Optional(Text),
});
export type Source = Static<typeof Source>;

export const SnapshotOrigin = OneOf(
  "oa:acl", "oa:unpaywall", "oa:openalex", "oa:arxiv-html", "oa:arxiv-pdf", "oa:chemrxiv", "oa:s2",
  "library:folder", "library:zotero", "registry:abstract", "registry:metadata", "web",
);
export type SnapshotOrigin = Static<typeof SnapshotOrigin>;

export const snapshotFacts = {
  source: SourceId,
  readAs: ReadAs,
  readVersion: OneOf("published", "accepted", "preprint", "unknown"),
  origin: SnapshotOrigin,
  url: Type.Optional(Text),
  finalUrl: Type.Optional(Text),
  fetchedAt: Timestamp,
  contentType: Text,
  bytes: Count,
  access: AccessLevel,
  license: Strict({ spdx: Type.Union([Text, Type.Null()]), url: Type.Optional(Text), via: Text }),
  redistributable: Type.Boolean(),
};

export const Extractor = Strict({ name: Text, version: Text, params: Sha256 });
export type Extractor = Static<typeof Extractor>;

export const Snapshot = Strict({
  /** Hash of the bytes the kernel received; this is the identity of a snapshot. */
  sha256: Sha256,
  ...snapshotFacts,
  text: Type.Optional(Strict({ sha256: Sha256, structure: Sha256, extractor: Extractor })),
});
export type Snapshot = Static<typeof Snapshot>;

export const SectionKind = OneOf("abstract", "introduction", "related", "background", "method", "experiments", "results", "discussion", "conclusion", "references", "appendix", "other");
export type SectionKind = Static<typeof SectionKind>;

const Range = Type.Tuple([Count, Count]);

/**
 * Contents of a structure blob. Every offset here and in fragments counts Unicode code points of
 * the extracted NFC text, not UTF-16 units and not bytes; ranges are half-open.
 */
export const TextStructure = Strict({
  pages: Type.Array(Range),
  sections: Type.Array(Strict({ start: Count, end: Count, label: Type.String(), kind: SectionKind })),
  /** The reference list, which can never be evidence. */
  references: Type.Union([Range, Type.Null()]),
  /** Citation markers such as `[12]` or `(Author, 2020)`. */
  citations: Type.Array(Range),
});
export type TextStructure = Static<typeof TextStructure>;

/** What an extractor returns (spec 9.6). The kernel checks it before anything is recorded. */
export const ExtractionResult = Strict({
  text: Type.String(),
  ...TextStructure.properties,
  extractor: Extractor,
  /** How much text was left out because a reader of the page does not see it, a possible sign of an injection. */
  hidden: Type.Optional(Strict({ elements: Count, chars: Count })),
  /** HTML only: what the page says about itself and where it links to, as written there. */
  page: Type.Optional(Strict({
    title: Type.Optional(Text),
    base: Type.Optional(Text),
    /** `citation_doi`, `citation_arxiv_id`, `citation_title`, `dc.identifier`, `og:title`. */
    metadata: Dict("^[a-z_.:]+$", Text),
    links: Type.Array(Strict({ href: Type.String(), text: Type.String() })),
  })),
});
export type ExtractionResult = Static<typeof ExtractionResult>;

export const ExtractionFailure = OneOf("timeout", "crashed", "invalid_output", "worker_unavailable", "unsupported", "too_large", "out_of_memory");
export type ExtractionFailure = Static<typeof ExtractionFailure>;

export const fragmentFacts = {
  id: Ulid,
  start: Count,
  end: Count,
  exactHash: Sha256,
  /** Number tokens after canonicalisation, each with the canonical unit next to it; then, without a unit, rows of numbers that a reader takes for one: "1 900". */
  numbers: Type.Array(Type.Tuple([Text, Type.Union([Text, Type.Null()])])),
  page: Type.Optional(Version),
  section: Type.Optional(Strict({ label: Type.String(), kind: SectionKind })),
  flags: Type.Array(OneOf("secondary_citation", "intro_or_related", "abstract_only", "metadata_only", "hidden_text"), { uniqueItems: true }),
};
export const FragmentRecord = Strict(fragmentFacts);
export type FragmentRecord = Static<typeof FragmentRecord>;

export const Fragment = Strict({
  ...fragmentFacts,
  snapshot: Sha256,
  text: Sha256,
  /** Entry of the selector table: `{ exact, prefix, suffix }`, prefix and suffix up to 32 characters. */
  selector: Strict({ table: BlobRef, index: Count }),
});
export type Fragment = Static<typeof Fragment>;

/** Contents of a selector table blob: a JCS array in the order of the fragments. */
export const TextQuoteSelector = Strict({ exact: Type.String(), prefix: Type.String(), suffix: Type.String() });
export type TextQuoteSelector = Static<typeof TextQuoteSelector>;

export const searchFacts = {
  query: Text,
  registries: Type.Array(RegistryName, { minItems: 1 }),
  filters: Dict("^[a-z_]+$", Type.String()),
  /** `count` is what the registry says it found, `ids` are the records it returned. Only registries that answered. */
  results: Type.Array(Strict({ registry: RegistryName, count: Count, ids: Type.Array(Type.String()) })),
  responses: Type.Array(RegistryResponse),
};
export const SearchTrace = Strict({ id: Ulid, handle: Handle, session: Ulid, at: Timestamp, ...searchFacts });
export type SearchTrace = Static<typeof SearchTrace>;

/** Contents of the entries blob of `bibliography.recorded`: CSL-JSON is an external standard, so its keys are open. */
export const BibliographyEntry = Strict({ key: Type.String(), csl: Type.Object({}, { additionalProperties: true }) });
export type BibliographyEntry = Static<typeof BibliographyEntry>;

// ---- workspace ----

/**
 * Contents of a manifest blob: every regular file under `work/`, sorted by path. The only place with plain
 * hashes of work files, and safe there because the manifest itself is a salted blob.
 */
export const WorkManifest = Type.Array(Strict({ path: Text, sha256: Sha256, bytes: Count }));
export type WorkManifest = Static<typeof WorkManifest>;

/** `after: null` means the file was deleted, `before: null` that it did not exist. */
export const WorkChange = Strict({ path: Text, before: Type.Union([BlobRef, Type.Null()]), after: Type.Union([BlobRef, Type.Null()]) });
export type WorkChange = Static<typeof WorkChange>;

export const execStartFacts = {
  command: BlobRef,
  dir: Type.String(),
  sandbox: Strict({ kind: OneOf("sandbox-exec", "bwrap"), version: Text, profile: Sha256 }),
  env: Sha256,
  before: BlobRef,
  timeoutMs: Count,
  /** False where the platform cannot enforce a memory limit (macOS). */
  memoryLimited: Type.Boolean(),
};
/** Changes that the list beside it leaves out, because one event cannot hold them all. The manifests have every file. */
export const changesOmitted = Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }));
export const execEndFacts = {
  /** Absent if the files could not all be listed after the command. Then `changed` is empty, and nobody knows what has changed. */
  after: Type.Optional(BlobRef),
  changed: Type.Array(WorkChange),
  changesOmitted,
  exit: Type.Optional(Type.Integer()),
  signal: Type.Optional(Text),
  timedOut: Type.Boolean(),
  /** Why the command was ended from outside; absent if it ended by itself. */
  stopped: Type.Optional(OneOf("timeout", "aborted", "disk_low", "memory")),
  durationMs: Count,
  stdout: BlobRef,
  stderr: BlobRef,
  /** The process wrote more than the kernel keeps; the blobs hold what was kept. */
  truncated: Type.Boolean(),
  /** Bytes of both streams that were not kept. */
  dropped: Type.Optional(Count),
  /** Processes the command had left running. They were killed before `after` was taken. */
  leftovers: Type.Optional(Count),
};
export const ExecRun = Strict({ id: Ulid, session: Ulid, ...execStartFacts, ended: Type.Optional(Strict(execEndFacts)) });
export type ExecRun = Static<typeof ExecRun>;

export const WorkspaceWrite = Strict({
  path: Text,
  before: Type.Union([BlobRef, Type.Null()]),
  /** The new content. The blob is salted, so its hash is not the hash of the file. */
  blob: BlobRef,
  by: OneOf("ws_write", "ws_edit", "restore"),
});
export type WorkspaceWrite = Static<typeof WorkspaceWrite>;

// ---- plan ----

export const planContent = {
  question: Text,
  scope: Strict({
    registries: Type.Array(RegistryName),
    yearFrom: Type.Optional(Count),
    yearTo: Type.Optional(Count),
    include: Type.Array(Text),
    exclude: Type.Array(Text),
  }),
  outline: Type.Array(Strict({ section: Slug, title: Text })),
};
export const Plan = Strict({ id: Ulid, document: Slug, version: Version, ...planContent, proposedBy: Actor, confirmedBy: Type.Optional(Actor) });
export type Plan = Static<typeof Plan>;

// ---- claims ----

export const Span = Strict({ start: Count, end: Count });
export type Span = Static<typeof Span>;

/** Words of the fragment as the author of the line wrote them. They only point; what is shown is always cut out of the text. */
export const Anchor = Type.Union([Strict({ exact: Text }), Strict({ start: Text, end: Text })]);
export type Anchor = Static<typeof Anchor>;

export const Evidence = Strict({
  id: Ulid,
  fragment: Ulid,
  anchor: Type.Optional(Anchor),
  /** For values: the longer anchor that says which occurrence of the number is meant. */
  within: Type.Optional(Anchor),
  /** Computed by the kernel from the anchor: code point offsets inside the snapshot text. */
  span: Type.Optional(Span),
  /** The characters at `span`, cut out of the snapshot by the kernel (NFC). */
  quote: Type.Optional(Text),
  /** `value` is a number the kernel copies from the fragment into the sentence. */
  relation: OneOf("quotes", "supportedBy", "value"),
});
export type Evidence = Static<typeof Evidence>;

export const Inline = Type.Union([
  Strict({ t: Type.Literal("text"), s: Type.String() }),
  Strict({ t: Type.Literal("cite"), evidence: Ulid }),
  Strict({ t: Type.Literal("quote"), evidence: Ulid }),
  Strict({ t: Type.Literal("value"), evidence: Ulid }),
  Strict({ t: Type.Literal("absence"), traces: Type.Array(Ulid, { minItems: 1 }), topic: Text }),
]);
export type Inline = Static<typeof Inline>;

export const claimContent = {
  kind: ClaimKind,
  /** The line of the claim channel exactly as the model or the human wrote it. */
  cm: Text,
  ir: Type.Array(Inline),
  evidence: Type.Array(Evidence),
  premises: Type.Optional(Type.Array(Ulid, { minItems: 1 })),
  traces: Type.Optional(Type.Array(Ulid, { minItems: 1 })),
  /** Line of versions: hash of the JCS array `[document, sorted fragment ids]` (spec 9.4). */
  line: Sha256,
};
export const claimPlace = {
  document: Slug,
  section: Slug,
  /** A section title is an authorial claim in the heading slot, so it is linted and signed like any other. */
  slot: OneOf("heading", "body"),
  paragraph: Count,
  ord: Count,
};
export const Claim = Strict({
  id: Ulid,
  handle: Handle,
  version: Version,
  supersedes: Type.Optional(Ulid),
  ...claimPlace,
  ...claimContent,
  session: Ulid,
  author: Actor,
  state: OneOf("active", "retracted", "parked", "escalated"),
});
export type Claim = Static<typeof Claim>;

// ---- checks and labels ----

export const CheckTarget = Type.Union([
  ClaimRef,
  Strict({ source: SourceId, snapshot: Type.Optional(Sha256) }),
  Strict({ snapshot: Sha256 }),
  Strict({ document: Sha256 }),
  /** A file offered for import: D-ORIGIN runs before the file may become a snapshot. */
  Strict({ file: Sha256 }),
  /** An entry of a checked bibliography, by its position in the recorded entries. */
  Strict({ bibliography: Ulid, entry: Count }),
]);
export type CheckTarget = Static<typeof CheckTarget>;

/** Who exactly checked, beyond the actor of the event: enough to tell two verifiers apart. */
export const CheckMethod = Strict({
  call: Type.Optional(Ulid),
  prompt: Type.Optional(Sha256),
  params: Type.Optional(Sha256),
  revision: Type.Optional(Text),
  weights: Type.Optional(Sha256),
});
export type CheckMethod = Static<typeof CheckMethod>;

const checkCommon = {
  target: CheckTarget,
  code: CheckCode,
  algorithm: AlgorithmId,
  inputs: Type.Array(BlobRef),
  /** Raw registry answers and failures the verdict was derived from; `verify` derives it again. */
  responses: Type.Optional(Type.Array(RegistryResponse)),
  flags: Type.Array(Flag, { uniqueItems: true }),
  method: Type.Optional(CheckMethod),
  score: Type.Optional(DecimalString),
  issue: Type.Optional(SupportIssue),
  /** D-ID: the work the source or the bibliography entry resolved to. */
  resolved: Type.Optional(SourceId),
  /** D-NUM-RUN: where the numbers of the claim appear in recorded shell output. */
  runs: Type.Optional(Type.Array(Strict({ exec: Ulid, blob: Sha256, offset: Count }))),
  /** D-NUM-RUN: each number of the claim once, and what the ledger knows of where it comes from. */
  numbers: Type.Optional(Type.Array(Strict({ number: Text, origin: OneOf("number_typed", "own_data", "number_not_in_run", "number_in_run") }))),
};
const passed = {
  ...checkCommon,
  verdict: Type.Literal("pass"),
  /** D-RETRACT: a registry reports that a retraction was reversed. A pass without this does not end a retraction recorded earlier. */
  reinstated: Type.Optional(Type.Literal(true)),
};
/** Nothing fails or stays open silently: both verdicts carry a reason from the closed list. */
const notPassed = { ...checkCommon, verdict: OneOf("fail", "inconclusive"), reason: CheckReason };

export const CheckRecord = Type.Union([Strict({ check: Ulid, ...passed }), Strict({ check: Ulid, ...notPassed })]);
export type CheckRecord = Static<typeof CheckRecord>;
export const Check = Type.Union([Strict({ id: Ulid, executor: Actor, ...passed }), Strict({ id: Ulid, executor: Actor, ...notPassed })]);
export type Check = Static<typeof Check>;

/** What was seen when a human lifted a source check; a different result needs a new decision. */
export const ObservedResult = Strict({ verdict: Verdict, reason: Type.Optional(CheckReason) });
export type ObservedResult = Static<typeof ObservedResult>;

export const LabelledClaim = Strict({
  ...ClaimRef.properties,
  /** `pending` is not a label but the lack of one: a required check has no result. No release contains it. */
  label: Type.Union([Label, Type.Literal("pending")]),
  /** The class of evidence behind `verified` and `rejected`: `verified[D]`, `rejected[H]`, … */
  by: Type.Optional(OneOf("D", "M", "H")),
  reason: Type.Optional(CheckReason),
  flags: Type.Array(Flag, { uniqueItems: true }),
});
export type LabelledClaim = Static<typeof LabelledClaim>;

export const HumanDecision = OneOf("sign", "reject", "accept_unverified", "request_revision", "retract", "override");
export type HumanDecision = Static<typeof HumanDecision>;

// ---- document ----

export const SectionIR = Strict({
  slug: Slug,
  title: Text,
  heading: ClaimRef,
  paragraphs: Type.Array(Strict({ claims: Type.Array(ClaimRef, { minItems: 1 }) })),
});
export type SectionIR = Static<typeof SectionIR>;

export const DocumentIR = Strict({ slug: Slug, title: Text, language: Text, branch: Ulid, sections: Type.Array(SectionIR) });
export type DocumentIR = Static<typeof DocumentIR>;
