// SPDX-License-Identifier: AGPL-3.0-only

// Payloads of every ledger event (spec 6.5). EVENTS.md explains what the types cannot say.
// A payload never repeats the envelope: who acted is `actor`, when is `ts`, where is `session`.

import { type Static, type TSchema, Type } from "@sinclair/typebox";
import { Algorithms, Policy, RecordedConfig } from "./config.ts";
import {
  CheckRecord, ClaimRef, ExtractionFailure, ExtractionResult, Extractor, FragmentRecord, LabelledClaim, ObservedResult, Version, WorkChange, WorkspaceWrite,
  claimContent, claimPlace, execEndFacts, execStartFacts, planContent, searchFacts, snapshotFacts, sourceFacts,
} from "./entities.ts";
import { FetchRecord, RegistryResponse } from "./fetch.ts";
import {
  Actor, AlgorithmId, BlobRef, Count, Handle, LedgerPosition, OneOf, Probability, RegistryName, Role, Sha256, Slug, SourceId, Strict, Text, Timestamp, Ulid,
} from "./primitives.ts";
import { ObligationCode, Profile, SourceCheckCode, SupportIssue } from "./vocabulary.ts";

/** How a role is filled in a session. `none` leaves every paraphrase unverified (spec 9.3). */
export const RoleBinding = Type.Union([
  Strict({ method: Type.Literal("llm"), provider: Text, model: Text, family: Text, endpoint: OneOf("local", "remote") }),
  Strict({ method: Type.Literal("minicheck"), model: Text, revision: Text, weights: Sha256 }),
  Strict({ method: Type.Literal("none") }),
]);
export type RoleBinding = Static<typeof RoleBinding>;

export const Usage = Strict({ input: Count, output: Count, cacheRead: Count, cacheWrite: Count });
export type Usage = Static<typeof Usage>;

/** What a handle stands for. An `s:` handle names a candidate; see EVENTS.md on resolving it to a source. */
export const HandleTarget = Type.Union([
  Strict({ kind: Type.Literal("work"), id: SourceId }),
  Strict({ kind: Type.Literal("web"), id: SourceId, url: Text, via: OneOf("search", "user_message", "page_link", "human") }),
  Strict({ kind: Type.Literal("fragment"), fragment: Ulid, snapshot: Sha256 }),
  Strict({ kind: Type.Literal("search"), trace: Ulid }),
  Strict({ kind: Type.Literal("claim"), claim: Ulid }),
]);
export type HandleTarget = Static<typeof HandleTarget>;

/** Everything the signature under a release covers besides the document itself (spec 9.5). */
export const ReleaseStatement = Strict({
  authorial: Type.Array(ClaimRef),
  acceptedUnverified: Type.Array(ClaimRef),
  overrides: Type.Array(Ulid),
  rejected: Type.Array(LabelledClaim),
  webSources: Type.Array(Strict({ source: SourceId, url: Text, fetchedAt: Timestamp })),
});
export type ReleaseStatement = Static<typeof ReleaseStatement>;

export const Obligation = Strict({ code: ObligationCode, claim: Type.Optional(ClaimRef), source: Type.Optional(SourceId), count: Type.Optional(Count) });
export type Obligation = Static<typeof Obligation>;

/** `on` is the hash of the event that recorded the version the human looked at. */
const aboutClaim = { ...ClaimRef.properties, on: Sha256, item: Type.Optional(Ulid), comment: Type.Optional(BlobRef) };

const HumanDecided = Type.Union([
  Strict({ decision: OneOf("sign", "reject", "accept_unverified", "request_revision", "retract"), ...aboutClaim }),
  Strict({ decision: Type.Literal("override"), ...aboutClaim, check: SourceCheckCode, source: SourceId, observed: ObservedResult, reason: Text }),
  Strict({ decision: Type.Literal("sign_plan"), plan: Ulid }),
  Strict({ decision: Type.Literal("acknowledge"), release: Ulid, obligation: ObligationCode, reason: Text }),
  Strict({ decision: Type.Literal("consent_online"), files: Count, services: Type.Array(RegistryName, { minItems: 1 }) }),
]);

const toolReason = { invocation: Ulid, content: Type.Optional(BlobRef), durationMs: Type.Optional(Count) };

export const EVENTS = {
  // ---- project and document ----
  "project.initialized": Strict({ kind: OneOf("project", "check-bib"), name: Text, format: Type.Literal("keraia/ledger@1") }),
  "config.recorded": Strict({ config: RecordedConfig, hash: Sha256 }),
  "policy.recorded": Strict({ policy: Policy, hash: Sha256 }),
  "glossary.updated": Strict({ added: Type.Array(Text), removed: Type.Array(Text) }),
  "document.created": Strict({ document: Slug, title: Text, language: Text, plan: Ulid }),
  "document.branch_selected": Strict({ document: Slug, branch: Ulid }),
  "plan.recorded": Strict({ plan: Ulid, document: Slug, version: Version, ...planContent }),
  "plan.confirmed": Strict({ plan: Ulid, auto: Type.Boolean() }),

  // ---- session ----
  "session.started": Strict({
    document: Slug,
    continues: Type.Optional(Strict({ session: Ulid, seq: Count })),
    config: Sha256,
    policy: Sha256,
    instructions: Type.Optional(BlobRef),
    prompts: Strict({ generator: Type.Optional(BlobRef), extractor: Type.Optional(BlobRef), checker: Type.Optional(BlobRef), auditor: Type.Optional(BlobRef) }),
    tools: Strict({ names: Type.Array(Text), schemas: BlobRef }),
    plugins: Type.Array(Strict({ name: Text, hash: Sha256 })),
    roles: Strict({ generator: RoleBinding, extractor: RoleBinding, checker: RoleBinding, auditor: RoleBinding }),
    algorithms: Algorithms,
    sandbox: Type.Union([
      Strict({ active: Type.Literal(true), kind: OneOf("sandbox-exec", "bwrap"), version: Text }),
      Strict({ active: Type.Literal(false), kind: Type.Literal("none") }),
    ]),
  }),
  "session.branched": Strict({ document: Slug, parent: Ulid, from: Count }),
  "session.paused": Strict({ reason: OneOf("refusal", "escalation", "plan_confirmation", "query_confirmation", "step_limit", "provider_error", "user"), escalation: Type.Optional(Ulid) }),
  "session.resumed": Strict({ cause: OneOf("input", "escalation_answered", "plan_confirmed", "query_confirmed", "restart", "user") }),
  "session.ended": Strict({ reason: OneOf("completed", "step_limit", "awaiting_human", "error", "user", "superseded") }),
  "context.epoch_started": Strict({ epoch: Count, reason: OneOf("session_started", "size", "plan_changed", "session_continued"), digest: Type.Optional(BlobRef) }),

  // ---- input and model ----
  "input.received": Strict({
    text: BlobRef,
    mode: OneOf("queue", "steer"),
    /** `user` is a person's message; the rest are service messages the kernel or the host composed. */
    origin: OneOf("user", "gate", "checker_result", "plan_confirmed", "escalation_answer", "revision_request", "web_candidates", "workspace_changed"),
  }),
  "model.requested": Strict({
    call: Ulid,
    attempt: Version,
    role: Role,
    provider: Text,
    model: Text,
    family: Text,
    params: BlobRef,
    epoch: Type.Optional(Count),
  }),
  "model.responded": Type.Union([
    Strict({
      call: Ulid,
      attempt: Version,
      outcome: Type.Literal("ok"),
      stop: OneOf("end", "tool_use", "length", "refusal"),
      model: Text,
      family: Text,
      responseId: Type.Optional(Text),
      raw: BlobRef,
      usage: Usage,
    }),
    Strict({
      call: Ulid,
      attempt: Version,
      outcome: Type.Literal("error"),
      error: OneOf("auth", "quota", "content_policy", "invalid_request", "rate_limited", "server_error", "transport", "timeout", "aborted", "malformed_output", "model_mismatch"),
      status: Type.Optional(Count),
      raw: Type.Optional(BlobRef),
    }),
  ]),
  "assistant.visible": Strict({ call: Ulid, text: BlobRef, markup: BlobRef, unbound: Strict({ numbers: Count, citations: Count, quotes: Count }) }),

  // ---- tools ----
  "tool.called": Strict({ invocation: Ulid, call: Ulid, toolCallId: Text, tool: Text, arguments: BlobRef }),
  "tool.completed": Strict({ invocation: Ulid, output: BlobRef, content: BlobRef, durationMs: Count }),
  "tool.failed": Strict({ ...toolReason, reason: OneOf("exception", "timeout", "aborted", "interrupted", "result_not_stored", "sandbox_failed", "network_refused", "manifest_failed") }),
  "tool.denied": Strict({
    ...toolReason,
    reason: OneOf(
      "truncated", "unknown_tool", "invalid_arguments", "not_allowed", "unknown_handle", "wrong_handle_kind", "plan_not_confirmed", "limit_reached", "claims_unresolved",
      "path_forbidden", "content_changed", "sandbox_unavailable", "not_configured", "query_rejected", "plugin_denied", "gate_error",
    ),
  }),

  // ---- workspace ----
  "exec.started": Strict({ run: Ulid, invocation: Type.Optional(Ulid), ...execStartFacts }),
  "exec.completed": Strict({ run: Ulid, ...execEndFacts }),
  "workspace.written": WorkspaceWrite,
  "workspace.observed": Strict({ manifest: BlobRef, changes: Type.Array(WorkChange), at: OneOf("session_start", "before_exec") }),

  // ---- sources ----
  "search.performed": Strict({ trace: Ulid, ...searchFacts }),
  "source.registered": Strict({ source: SourceId, ...sourceFacts, via: OneOf("registry", "library", "web"), responses: Type.Array(RegistryResponse) }),
  "source.merged": Strict({ from: SourceId, into: SourceId, reason: OneOf("published_version", "duplicate", "human"), responses: Type.Array(RegistryResponse) }),
  "snapshot.stored": Strict({
    /** Bytes as received; `content.sha256` is the ID of the snapshot. */
    content: BlobRef,
    ...snapshotFacts,
    /** Every step of the open access chain tried for this read, in order, the successful one last. */
    attempts: Type.Array(Strict({ origin: snapshotFacts.origin, fetch: FetchRecord })),
    /** Why less than the full text was read. */
    degraded: Type.Optional(OneOf("no_open_access", "extraction_failed", "js_required")),
  }),
  "snapshot.extracted": Type.Union([
    Strict({
      snapshot: Sha256,
      outcome: Type.Literal("ok"),
      text: BlobRef,
      structure: BlobRef,
      extractor: Extractor,
      hidden: ExtractionResult.properties.hidden,
    }),
    Strict({ snapshot: Sha256, outcome: Type.Literal("failed"), reason: ExtractionFailure }),
  ]),
  "fragments.segmented": Strict({ snapshot: Sha256, text: Sha256, segmenter: AlgorithmId, selectors: BlobRef, fragments: Type.Array(FragmentRecord) }),
  "handle.issued": Strict({ handle: Handle, document: Type.Optional(Slug), target: HandleTarget }),
  "bibkey.assigned": Strict({ source: SourceId, key: Type.String({ pattern: "^[a-z][a-z0-9]*$" }) }),

  // ---- claims ----
  "claim.asserted": Strict({ claim: Ulid, version: Type.Literal(1), supersedes: Type.Optional(Ulid), ...claimPlace, ...claimContent }),
  "claim.revised": Strict({ claim: Ulid, version: Type.Integer({ minimum: 2 }), ...claimContent, postAudit: Type.Boolean() }),
  "claim.retracted": Strict({ ...ClaimRef.properties, reason: OneOf("revised_away", "section_replaced", "human") }),
  "claim.parked": Strict({ ...ClaimRef.properties, attempts: Count }),
  "claim.escalated": Strict({ ...ClaimRef.properties, escalation: Ulid }),

  // ---- checks ----
  "check.recorded": CheckRecord,
  "probe.recorded": Strict({
    probe: Ulid,
    audit: Ulid,
    kind: OneOf("fragment_swap", "number_swap", "antonym"),
    of: ClaimRef,
    /** The altered statement and the fragments it was shown with. The expected verdict is always `fail`. */
    statement: Text,
    fragments: Type.Array(Ulid, { minItems: 1 }),
    verdict: OneOf("pass", "fail", "inconclusive"),
    issue: Type.Optional(SupportIssue),
    call: Type.Optional(Ulid),
  }),
  "audit.started": Strict({
    audit: Ulid,
    document: Slug,
    trigger: OneOf("submit", "release_gate", "manual"),
    seed: Sha256,
    auditor: RoleBinding,
    prompt: Type.Optional(Sha256),
    claims: Type.Array(ClaimRef),
    probes: Count,
  }),
  "audit.completed": Strict({
    audit: Ulid,
    outcome: OneOf("completed", "aborted"),
    verdicts: Strict({ pass: Count, fail: Count, inconclusive: Count }),
    probes: Strict({ total: Count, caught: Count, low: Probability, high: Probability }),
    /** Verifier gap: of the claims the checker passed, how many the auditor failed. */
    gap: Strict({ checkerPassed: Count, auditorFailed: Count }),
  }),

  // ---- document and release ----
  "document.submitted": Strict({ document: Slug, branch: Ulid, ir: BlobRef, note: Type.Optional(BlobRef) }),
  "document.built": Strict({
    build: Ulid,
    document: Slug,
    branch: Ulid,
    profile: Profile,
    targets: Type.Array(OneOf("review", "clean"), { minItems: 1, uniqueItems: true }),
    /** `ir.sha256` is the document hash used everywhere else. */
    ir: BlobRef,
    report: BlobRef,
    files: Type.Array(Strict({ path: Text, content: BlobRef })),
    labels: Type.Array(LabelledClaim),
    policy: Sha256,
    algorithms: Algorithms,
  }),
  "release.gated": Strict({ release: Ulid, document: Slug, ir: Sha256, build: Ulid, outcome: OneOf("ready", "blocked"), obligations: Type.Array(Obligation) }),
  "release.sampled": Strict({ release: Ulid, seed: Sha256, population: Count, claims: Type.Array(ClaimRef) }),
  "release.signed": Strict({ release: Ulid, document: Slug, ir: Sha256, statement: ReleaseStatement }),
  "bundle.exported": Strict({
    file: Text,
    sha256: Sha256,
    bytes: Count,
    format: Type.String({ pattern: "^bundle@\\d+\\.\\d+$" }),
    profile: OneOf("draft", "release", "check-bib"),
    document: Type.Optional(Slug),
    release: Type.Optional(Ulid),
    /** The ledger position the bundle was made from; the export event itself comes after it. */
    head: LedgerPosition,
    included: Strict({ chat: Type.Boolean(), modelTraffic: Type.Boolean(), work: Type.Boolean() }),
  }),

  // ---- people ----
  "queue.item_created": Strict({
    item: Ulid,
    document: Slug,
    /** 1 is the most urgent; the order of spec 9.5. */
    priority: Type.Integer({ minimum: 1, maximum: 8 }),
    kind: OneOf("inference", "authorial_digits", "auditor_rejected", "inconclusive", "verifier_disagreement", "parked", "retried", "post_audit_revision", "flag", "source_check", "sample"),
    claim: Type.Optional(ClaimRef),
    source: Type.Optional(SourceId),
    check: Type.Optional(Ulid),
  }),
  "human.decided": HumanDecided,
  "escalation.raised": Strict({ escalation: Ulid, kind: OneOf("infeasible", "no_access", "decision", "question"), message: BlobRef, options: Type.Array(BlobRef), claim: Type.Optional(ClaimRef) }),
  "escalation.answered": Strict({ escalation: Ulid, answer: BlobRef, option: Type.Optional(Count) }),

  // ---- service ----
  "ledger.lock_recovered": Strict({ pid: Count, startedAt: Type.Optional(Timestamp) }),
  "ledger.recovered": Strict({ removedBytes: Count, removedSha256: Sha256 }),

  // ---- check-bib: not in the table of 6.5, see EVENTS.md ----
  "bibliography.recorded": Strict({
    bibliography: Ulid,
    file: Sha256,
    format: OneOf("bib", "tex", "csl-json"),
    parser: AlgorithmId,
    /** JCS array of `{ key, csl }` in file order. */
    entries: BlobRef,
    count: Count,
    citeKeys: Type.Optional(Type.Array(Type.String())),
  }),
} satisfies Record<string, TSchema>;

export type EventType = keyof typeof EVENTS;
export type EventData<T extends EventType> = Static<(typeof EVENTS)[T]>;

export const EVENT_TYPES = Object.keys(EVENTS) as EventType[];
export const isEventType = (type: unknown): type is EventType => typeof type === "string" && Object.hasOwn(EVENTS, type);

const envelopeOf = <T extends string, D extends TSchema>(type: T, data: D) => Strict({
  v: Type.Literal(1),
  seq: Count,
  id: Ulid,
  ts: Timestamp,
  type: Type.Literal(type),
  /** Absent for events that belong to the project and to no session. */
  session: Type.Optional(Ulid),
  actor: Actor,
  data,
  prev: Sha256,
  hash: Sha256,
});

/** Full line schema per type: what the ledger validates on every append and on load. */
export const LINES = Object.fromEntries(EVENT_TYPES.map((type) => [type, envelopeOf(type, EVENTS[type])])) as Record<string, TSchema> as Readonly<Record<EventType, TSchema>>;

interface Envelope {
  v: 1;
  seq: number;
  id: Ulid;
  ts: Timestamp;
  session?: Ulid;
  actor: Actor;
  prev: Sha256;
  hash: Sha256;
}

export type LedgerEvent<T extends EventType = EventType> = { [K in T]: Envelope & { type: K; data: EventData<K> } }[T];

/** What a caller hands to the ledger; the kernel adds position, identity, time and hashes. */
export type NewEvent<T extends EventType = EventType> = { [K in T]: { type: K; actor: Actor; session?: Ulid; data: EventData<K> } }[T];

/** Stands in a bundle for an event of another document or branch: the chain holds, the content is not disclosed. */
export const RedactedEvent = Strict({ seq: Count, prev: Sha256, hash: Sha256, redacted: Type.Literal(true) });
export type RedactedEvent = Static<typeof RedactedEvent>;
