// SPDX-License-Identifier: AGPL-3.0-only

// The files of an audit bundle that are not events, and what a verifier answers. docs/bundle-format.md is the format
// itself; conformance/ has the forgeries and test vectors that every verifier has to agree on.

import { type Static, type TSchema, Type } from "@sinclair/typebox";
import { ClaimRef } from "./entities.ts";
import { type EventType, SessionCounts } from "./events.ts";
import { Guarantees } from "./guarantees.ts";
import { AlgorithmId, BlobRef, Count, DocumentId, LedgerPosition, OneOf, Probability, Sha256, Slug, SourceId, Strict, Text, Ulid } from "./primitives.ts";

export const BundleProfile = OneOf("draft", "release", "check-bib");
export type BundleProfile = Static<typeof BundleProfile>;

export const BundleFormat = Type.String({ pattern: "^bundle@[1-9]\\d*\\.\\d+$" });

/** What the current version writes. The core with a bibliography is 1.0; documents came with 1.1. */
export const BUNDLE_FORMATS: Readonly<Record<BundleProfile, string>> = { "check-bib": "bundle@1.0", draft: "bundle@1.1", release: "bundle@1.1" };

/**
 * Derived files of a bundle: each has the full events of its types in ledger order, one per line. A file without a line
 * does not exist. They repeat the ledger for people and simple programs, and decide nothing.
 */
export const DERIVED_FILES = {
  "settings.jsonl": ["project.initialized", "config.recorded", "policy.recorded", "glossary.updated"],
  "bibliography.jsonl": ["bibliography.recorded"],
  "plans.jsonl": ["document.created", "document.branch_selected", "plan.recorded", "plan.confirmed"],
  "sources.jsonl": ["search.performed", "source.registered", "source.merged", "snapshot.stored", "snapshot.extracted", "bibkey.assigned"],
  "fragments.jsonl": ["fragments.segmented"],
  "claims.jsonl": ["claim.asserted", "claim.revised", "claim.retracted", "claim.parked", "claim.escalated"],
  "checks.jsonl": ["check.recorded"],
  "probes.jsonl": ["audit.started", "probe.recorded", "audit.completed"],
  "decisions.jsonl": ["human.decided"],
  "releases.jsonl": ["release.started", "release.gated", "release.sampled", "release.signed"],
} as const satisfies Record<string, readonly EventType[]>;

export const Included = Strict({ chat: Type.Boolean(), modelTraffic: Type.Boolean(), work: Type.Boolean() });
export type Included = Static<typeof Included>;

const common = {
  format: BundleFormat,
  /** Position and hash of the last line of `ledger/events.jsonl`. */
  head: LedgerPosition,
  /** Every algorithm that a full event names, sorted, each once. A verifier that lacks one cannot compute its results again. */
  algorithms: Type.Array(AlgorithmId, { uniqueItems: true }),
  /** Version of the program text that `report.html` was made by. */
  report: AlgorithmId,
  guarantees: Guarantees,
};
const document = {
  document: Strict({
    slug: Slug,
    id: DocumentId,
    /** `ir.sha256` of the build: what a release signs. */
    hash: Sha256,
    build: Ulid,
    branch: Ulid,
  }),
  /** `partly`: some sessions of the document had a sandbox and some had none. */
  sandbox: OneOf("active", "partly", "none"),
  included: Included,
};

/** `ledger/head.json`: what the bundle is about. Everything but `profile`, `release` and `included` follows from the ledger, and a verifier computes it. */
export const BundleHead = Type.Union([
  Strict({ ...common, profile: Type.Literal("check-bib"), bibliography: Strict({ id: Ulid, file: Sha256, format: OneOf("bib", "tex", "csl-json") }) }),
  Strict({ ...common, profile: Type.Literal("draft"), ...document }),
  /** `signed` is the hash of the `release.signed` event. */
  Strict({ ...common, profile: Type.Literal("release"), ...document, release: Strict({ id: Ulid, signed: Sha256 }) }),
]);
export type BundleHead = Static<typeof BundleHead>;

/** A line of `excluded.jsonl`: a blob that a full event names and the bundle does not carry. */
export const ExcludedBlob = Strict({
  /** The reference as it stands in the first event that names the blob. */
  blob: BlobRef,
  /** `not_selected`: chat, work files or model traffic that the person did not ask for. `not_redistributable`: it has text of a source that may not be passed on. */
  reason: OneOf("not_selected", "not_redistributable"),
});
export type ExcludedBlob = Static<typeof ExcludedBlob>;

// ---- the answer of a verifier ----

/** In this order. After a failure of `container`, `manifest` or `chain` nothing behind it can be trusted, so nothing more is computed. */
export const VERIFY_STEPS = [
  "container", "manifest", "chain", "redaction", "completeness", "blobs", "derived", "registries", "claims", "labels", "document", "release", "statistics", "report", "input", "online",
] as const;
export const VerifyStep = OneOf(...VERIFY_STEPS);
export type VerifyStep = Static<typeof VerifyStep>;

/** `not_checked`: this program did not do it, whether it cannot or an earlier step failed. Never the same as `passed`. */
export const StepOutcome = OneOf("passed", "failed", "consistency_only", "not_applicable", "not_checked");
export type StepOutcome = Static<typeof StepOutcome>;

/** What a verifier can find. The list grows; a verifier never uses a code for something else. docs/bundle-format.md, section 9, says when each is given. */
export const FINDINGS = {
  container: ["not_an_archive", "not_canonical", "unsafe_name", "duplicate_name", "unknown_file", "missing_file", "limit_exceeded", "special_file"],
  manifest: ["bad_tag_file", "file_not_listed", "file_missing", "hash_mismatch"],
  chain: ["bad_line", "not_jcs", "schema", "wrong_position", "broken_link", "wrong_hash", "wrong_counts", "wrong_document", "broken_command", "wrong_head"],
  redaction: ["stub_not_allowed", "refers_to_hidden", "refers_to_nothing", "hidden_events"],
  completeness: ["no_closing_event", "events_after_end", "events_lost", "unproven_end"],
  blobs: ["blob_missing", "wrong_blob", "blob_not_named", "wrong_exclusion", "may_not_be_shared", "text_not_included"],
  derived: ["file_differs"],
  registries: ["check_differs", "other_algorithm", "check_missing", "response_missing"],
  claims: ["check_differs", "other_algorithm", "content_differs", "fragments_differ", "selector_differs", "text_missing"],
  labels: ["label_differs", "other_algorithm", "decision_not_valid"],
  document: ["build_differs", "other_algorithm", "document_differs", "text_missing"],
  release: [
    "signed_twice", "not_signed_by_person", "gate_not_ready", "gate_expired", "gate_of_other_build", "changed_after_gate", "unresolved_claim", "unsigned_claim", "statement_differs", "sample_differs", "sample_unreviewed",
    "audit_missing", "weak_auditor", "same_family_auditor", "plan_not_signed", "retraction_unchecked", "sandbox_missing", "flag_unresolved", "acknowledgement_not_valid",
  ],
  statistics: ["counts_differ", "interval_differs"],
  report: ["report_differs", "other_renderer"],
  input: ["other_file", "entries_differ", "parser_missing"],
  online: ["contradiction", "new_information", "no_answer"],
} as const satisfies Record<VerifyStep, readonly string[]>;
export type FindingCode = { [S in VerifyStep]: (typeof FINDINGS)[S][number] }[VerifyStep];

const findingOf = <S extends VerifyStep>(step: S) => Strict({
  step: Type.Literal(step),
  code: OneOf<(typeof FINDINGS)[S][number]>(...FINDINGS[step]),
  /** `breaks`: exit code 1. `opens`: the step was checked for consistency only, exit code 2. `tells`: something a reader has to know, which changes no result. */
  effect: OneOf("breaks", "opens", "tells"),
  /** Position of the event it is about. */
  seq: Type.Optional(Count),
  /** File of the bundle it is about, from the root of the bag. */
  path: Type.Optional(Text),
  claim: Type.Optional(ClaimRef),
  source: Type.Optional(SourceId),
  /** English, for people. No program may depend on it, and two verifiers need not agree in it. */
  detail: Type.Optional(Type.String()),
});
export const Finding = Type.Unsafe<Finding>(Type.Union(VERIFY_STEPS.map(findingOf) as unknown as [TSchema, TSchema]));
export type Finding = {
  [S in VerifyStep]: { step: S; code: (typeof FINDINGS)[S][number]; effect: "breaks" | "opens" | "tells"; seq?: number; path?: string; claim?: ClaimRef; source?: SourceId; detail?: string };
}[VerifyStep];

export const Assurance = Strict({
  id: Text,
  /** `unknown`: this verifier does not know the entry of the list. */
  status: OneOf("full", "consistency", "not_checked", "broken", "unknown"),
  /** The steps that kept it from `full`. */
  because: Type.Array(VerifyStep, { uniqueItems: true }),
});
export type Assurance = Static<typeof Assurance>;

const program = Strict({ name: Text, version: Text });

/** What `verify --json` prints when it reached a verdict. */
export const VerifyReport = Strict({
  format: Type.Literal("keraia/verify@1"),
  verifier: program,
  /** 0: everything was checked in full. 1: something is broken. 2: nothing is broken, but something could only be checked for consistency. */
  exit: Type.Union([Type.Literal(0), Type.Literal(1), Type.Literal(2)]),
  /** Hash of `tagmanifest-sha256.txt`: the name of the contents, whatever they are packed in. Absent if the file could not be read. */
  digest: Type.Optional(Sha256),
  /** Hash and size of the archive; absent for a folder. */
  archive: Type.Optional(Strict({ sha256: Sha256, bytes: Count })),
  /** Of the bundle; absent if it could not be read. */
  head: Type.Optional(BundleHead),
  /** One entry per step, in the order of the steps. */
  steps: Type.Array(Strict({ step: VerifyStep, outcome: StepOutcome, /** Code of the first finding that decided the outcome, or `not_reached`. */ reason: Type.Optional(Text) })),
  findings: Type.Array(Finding),
  /** Findings that were left out, because there were too many of the same kind. */
  omitted: Type.Array(Strict({ step: VerifyStep, code: Text, count: Count })),
  /** Events that stand in the bundle as stubs: how many of which type, and of whose document. */
  hidden: Type.Array(Strict({ document: OneOf("this", "other", "none"), type: Text, count: Count })),
  /** Paths of copies the reader offered that match no blob of the bundle (section 11.3). */
  ignoredCopies: Type.Optional(Type.Array(Type.String())),
  /** What the ledger says it contains, as in `session.ended`. Absent if the chain is broken. */
  recorded: Type.Optional(SessionCounts),
  /** One entry per promise of the list in the bundle. */
  assurance: Type.Array(Assurance),
  /** IDs of what is not promised, from the list in the bundle. Always print them next to a success. */
  limits: Type.Array(Text),
});
export type VerifyReport = Static<typeof VerifyReport>;

/** What `verify --json` prints with exit code 3: there is no verdict, good or bad. */
export const VerifyRefusal = Strict({
  format: Type.Literal("keraia/verify@1"),
  verifier: program,
  exit: Type.Literal(3),
  /** `unsupported_version`: a newer format. `unreadable`: the file could not be opened or read. `usage`: wrong arguments. `internal`: a defect of the verifier. */
  error: Strict({ code: OneOf("unsupported_version", "unreadable", "usage", "internal"), detail: Type.String() }),
});
export type VerifyRefusal = Static<typeof VerifyRefusal>;

/** The upper bound of the share of errors, as the report and the API give it. `null`: nothing was reviewed. */
export const ResidualError = Strict({ reviewed: Count, errors: Count, bound: Type.Union([Probability, Type.Null()]) });
export type ResidualError = Static<typeof ResidualError>;

// ---- the corpus of damage ----

export const DamageCase = Strict({
  /** Never used again for something else, also after a case is gone. */
  id: Type.String({ pattern: "^[A-Z]+-\\d{2}$" }),
  title: Text,
  /** Which correct bundles it is done to. */
  profiles: Type.Array(BundleProfile, { minItems: 1, uniqueItems: true }),
  /** What is changed, exact enough to do it. */
  change: Text,
  /**
   * What the forger puts right afterwards. `nothing`; `manifests`: sizes and hashes of the bag; `files`: also the derived files, `head.json`, the report and the metadata;
   * `chain`: also every hash from the changed event on; `history`: also every result, label, build and signature that follows from the change.
   */
  sealed: OneOf("nothing", "manifests", "files", "chain", "history"),
  /** What `verify` answers without a network and without options. */
  expect: Strict({ exit: Type.Union([Type.Literal(0), Type.Literal(1), Type.Literal(2), Type.Literal(3)]), step: Type.Optional(VerifyStep), code: Type.Optional(Text) }),
  /** What notices it if `expect` is a success. Empty: nothing does. */
  noticedBy: Type.Optional(Type.Array(OneOf("earlier_digest", "input", "online", "sources", "a_person"), { uniqueItems: true })),
  /** Why, where it is not obvious. */
  why: Type.Optional(Text),
});
export type DamageCase = Static<typeof DamageCase>;

export const DamageCorpus = Strict({ format: Type.Literal("keraia/damage@1"), cases: Type.Array(DamageCase) });
export type DamageCorpus = Static<typeof DamageCorpus>;
