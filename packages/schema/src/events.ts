// SPDX-License-Identifier: AGPL-3.0-only

// Payloads of every ledger event (spec 6.5). EVENTS.md explains what the types cannot say.
// A payload never repeats the envelope: who acted is `actor`, when is `ts`, where is `session`.

import { type Static, type TSchema, Type } from "@sinclair/typebox";
import { Algorithms, Policy, RecordedConfig } from "./config.ts";
import {
  CheckRecord, ClaimRef, ExtractionFailure, ExtractionResult, Extractor, FragmentRecord, LabelledClaim, ObservedResult, Version, WorkChange, WorkspaceWrite,
  changesOmitted, claimContent, claimPlace, execEndFacts, execStartFacts, planContent, searchFacts, snapshotFacts, sourceFacts,
} from "./entities.ts";
import { FetchRecord, RegistryResponse } from "./fetch.ts";
import {
  Actor, AlgorithmId, BlobRef, Count, DocumentId, Handle, LedgerPosition, OneOf, Probability, RegistryName, Role, Sha256, Slug, SourceId, Strict, Text, Timestamp, Ulid,
} from "./primitives.ts";
import { CheckCode, CheckReason, Flag, ObligationCode, OwnNumbers, Profile, SourceCheckCode, SupportIssue } from "./vocabulary.ts";

/** How a role is filled in a session. `none` leaves every paraphrase unverified (spec 9.3). */
export const RoleBinding = Type.Union([
  Strict({ method: Type.Literal("llm"), provider: Text, model: Text, family: Text, endpoint: OneOf("local", "remote") }),
  Strict({ method: Type.Literal("minicheck"), model: Text, revision: Text, weights: Sha256 }),
  Strict({ method: Type.Literal("none") }),
]);
export type RoleBinding = Static<typeof RoleBinding>;

/** Kinds of text a role sends to its model. EVENTS.md says what each one covers. */
export const SentText = OneOf("conversation", "draft", "source_texts", "work_files", "plan_question", "sentences");
export type SentText = Static<typeof SentText>;

/** `input` counts what was neither read from nor written to a cache; `output` includes reasoning. */
export const Usage = Strict({ input: Count, output: Count, cacheRead: Count, cacheWrite: Count });
export type Usage = Static<typeof Usage>;

/** Why a model call gave no usable response. `not_isolated`: a command-line client could not be kept from adding something of its own. */
export const ModelError = OneOf(
  "auth", "quota", "content_policy", "invalid_request", "rate_limited", "server_error", "transport", "timeout", "aborted", "malformed_output", "model_mismatch", "not_isolated",
);
export type ModelError = Static<typeof ModelError>;

/** What a handle stands for. An `s:` handle names a candidate; see EVENTS.md on resolving it to a source. */
export const HandleTarget = Type.Union([
  Strict({ kind: Type.Literal("work"), id: SourceId }),
  Strict({ kind: Type.Literal("web"), id: SourceId, url: Text, via: OneOf("search", "user_message", "page_link", "human") }),
  Strict({ kind: Type.Literal("fragment"), fragment: Ulid, snapshot: Sha256 }),
  Strict({ kind: Type.Literal("search"), trace: Ulid }),
  Strict({ kind: Type.Literal("claim"), claim: Ulid }),
]);
export type HandleTarget = Static<typeof HandleTarget>;

const Origins = Type.Array(OwnNumbers, { minItems: 1, uniqueItems: true });

/**
 * What still stands between a document and its release, with everything a person has to know to accept it.
 * An acknowledgement holds only while the gate finds an equal obligation, so whatever may change belongs in here.
 */
export const Obligation = Strict({
  code: ObligationCode,
  claim: Type.Optional(ClaimRef),
  source: Type.Optional(SourceId),
  count: Type.Optional(Count),
  /** `flag_unresolved`: the flag. */
  flag: Type.Optional(Flag),
  /** `check_inconclusive`, `retraction_unchecked`: the check and why it could not decide. */
  check: Type.Optional(CheckCode),
  reason: Type.Optional(CheckReason),
  /** `unsigned_plan`: the plan that a person has to read and sign. */
  plan: Type.Optional(Ulid),
  /** `unsigned_digits`: what the signature has to name, because no data vouch for these numbers. */
  origins: Type.Optional(Origins),
  /** `weak_auditor`: the probes of this auditor, all audits of the document together. */
  probes: Type.Optional(Strict({ caught: Count, total: Count })),
});
export type Obligation = Static<typeof Obligation>;

/** A claim and the decision that settled it, by the hash of its `human.decided` event. */
const settled = { ...ClaimRef.properties, decision: Sha256 };

/**
 * Everything the signature under a release covers besides the document itself (spec 9.5, extended in EVENTS.md): what no
 * source vouches for, and every decision of a person that changed a label or removed an obligation.
 */
export const ReleaseStatement = Strict({
  authorial: Type.Array(ClaimRef),
  acceptedUnverified: Type.Array(ClaimRef),
  /** `origins` are those of the decision. */
  signed: Type.Array(Strict({ ...settled, origins: Type.Optional(Origins) })),
  /** `against` and `reason` are those of the decision. */
  signedAgainstAuditor: Type.Array(Strict({ ...settled, against: Ulid, reason: Text })),
  /** Hashes of the `human.decided` events. */
  overrides: Type.Array(Sha256),
  /** The obligation as the person saw it, and the hash of the `human.decided` event that accepts it. */
  acknowledged: Type.Array(Strict({ obligation: Obligation, decision: Sha256 })),
  rejected: Type.Array(LabelledClaim),
  /** Only what a person took out. */
  retracted: Type.Array(Strict(settled)),
  webSources: Type.Array(Strict({ source: SourceId, url: Text, fetchedAt: Timestamp })),
  /** Terms that spared a number the comparison with the source, and where. A term that spared none is not here. */
  glossaryTerms: Type.Array(Strict({ term: Text, claims: Type.Array(ClaimRef, { minItems: 1 }) })),
  /** Hash of the `sign_plan` decision that the policy asks for, or by which a person has read the title of the document. */
  signedPlan: Type.Optional(Sha256),
});
export type ReleaseStatement = Static<typeof ReleaseStatement>;

/** Hash of the `human.decided` event this decision takes the place of. */
const replacing = { replaces: Type.Optional(Sha256) };
/** `on` is the hash of the event that recorded the version the human looked at. */
const aboutClaim = { ...replacing, ...ClaimRef.properties, on: Sha256, item: Type.Optional(Ulid), comment: Type.Optional(BlobRef) };

const HumanDecided = Type.Union([
  Strict({ decision: OneOf("sign", "reject", "accept_unverified", "request_revision", "retract"), ...aboutClaim }),
  /** Against the auditor: `against` is the `check` of the failed verdict. One event cannot show that there is one; EVENTS.md has the rule. */
  Strict({ decision: Type.Literal("sign"), ...aboutClaim, against: Ulid, reason: Text }),
  /** Of numbers that no data vouch for: the person knew where they come from. */
  Strict({ decision: Type.Literal("sign"), ...aboutClaim, origins: Origins }),
  Strict({ decision: Type.Literal("override"), ...aboutClaim, check: SourceCheckCode, source: SourceId, observed: ObservedResult, reason: Text }),
  Strict({ decision: Type.Literal("sign_plan"), ...replacing, plan: Ulid }),
  Strict({ decision: Type.Literal("acknowledge"), ...replacing, release: Ulid, obligation: Obligation, reason: Text }),
  Strict({ decision: Type.Literal("consent_online"), ...replacing, files: Count, services: Type.Array(RegistryName, { minItems: 1 }) }),
  /** The choice of models, and the consent to send exactly this. `config` is the `config.recorded` in force from here on. An address is private, so one that a person typed is `service: null`. */
  Strict({
    decision: Type.Literal("choose_models"), ...replacing, config: Sha256, roles: Type.Array(Role, { uniqueItems: true }),
    destinations: Type.Array(Strict({
      entry: Text, service: Type.Union([Text, Type.Null()]), roles: Type.Array(Role, { minItems: 1, uniqueItems: true }), sends: Type.Array(SentText, { minItems: 1, uniqueItems: true }),
    })),
  }),
]);

const input = { text: BlobRef, mode: OneOf("queue", "steer") };
/** `user` is a person's message; the rest are service messages the kernel or the host composed. */
const PlainOrigin = OneOf("user", "gate", "checker_result", "plan_confirmed", "escalation_answer", "revision_request", "web_candidates", "workspace_changed");
interface InputReceived { text: BlobRef; mode: Static<typeof input.mode>; origin: Static<typeof PlainOrigin> | "agent"; asked?: Ulid }
/** `agent`: the question of another model, which is the actor. `asked` is its invocation of `ask_colleague`; the schema has it for this origin and for no other. */
const InputReceived = Type.Unsafe<InputReceived>(Type.Union([
  Strict({ ...input, origin: PlainOrigin }),
  Strict({ ...input, origin: Type.Literal("agent"), asked: Ulid }),
]));

/** What a session recorded before it ended. The ledger fills this in and checks it on load. */
export const SessionCounts = Strict({ events: Count, claims: Count, checks: Strict({ pass: Count, fail: Count, inconclusive: Count }) });
export type SessionCounts = Static<typeof SessionCounts>;

/** Requests that the client of a vendor has sent by itself, which nobody here released. What they cost is unknown. */
const unasked = Type.Optional(Version);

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
    prompts: Strict({ generator: Type.Optional(BlobRef), colleague: Type.Optional(BlobRef), extractor: Type.Optional(BlobRef), checker: Type.Optional(BlobRef), auditor: Type.Optional(BlobRef) }),
    tools: Strict({ names: Type.Array(Text), schemas: BlobRef }),
    plugins: Type.Array(Strict({ name: Text, hash: Sha256 })),
    /** `colleague` is absent where none is named. */
    roles: Strict({ generator: RoleBinding, colleague: Type.Optional(RoleBinding), extractor: RoleBinding, checker: RoleBinding, auditor: RoleBinding }),
    algorithms: Algorithms,
    sandbox: Type.Union([
      Strict({ active: Type.Literal(true), kind: OneOf("sandbox-exec", "bwrap"), version: Text }),
      Strict({ active: Type.Literal(false), kind: Type.Literal("none") }),
    ]),
    /** The person chose in advance that the first plan of this session needs no confirmation. Not inherited. */
    autoConfirmPlan: Type.Optional(Type.Literal(true)),
  }),
  /** `asked`: the invocation of `ask_colleague` that this session answers. Such a session is a conversation and never becomes the document. */
  "session.branched": Strict({ document: Slug, parent: Ulid, from: Count, asked: Type.Optional(Ulid) }),
  "session.paused": Strict({ reason: OneOf("refusal", "escalation", "plan_confirmation", "query_confirmation", "step_limit", "provider_error", "restart", "user", "context_too_small", "output_truncated"), escalation: Type.Optional(Ulid) }),
  "session.resumed": Strict({ cause: OneOf("input", "escalation_answered", "plan_confirmed", "query_confirmed", "restart", "user") }),
  "session.ended": Strict({ reason: OneOf("completed", "step_limit", "awaiting_human", "error", "user", "superseded"), counts: SessionCounts }),
  "context.epoch_started": Strict({ epoch: Count, reason: OneOf("session_started", "size", "plan_changed", "session_continued", "refusal"), digest: Type.Optional(BlobRef) }),

  // ---- input and model ----
  "input.received": InputReceived,
  "model.requested": Strict({
    call: Ulid,
    attempt: Version,
    role: Role,
    provider: Text,
    model: Text,
    family: Text,
    params: BlobRef,
    epoch: Type.Optional(Count),
    /** Hashes of the `input.received` events that this request contains and no answered request contained before. */
    inputs: Type.Optional(Type.Array(Sha256, { minItems: 1, uniqueItems: true })),
  }),
  "model.responded": Type.Union([
    Strict({
      call: Ulid,
      attempt: Version,
      outcome: Type.Literal("ok"),
      stop: OneOf("end", "tool_use", "length", "refusal"),
      model: Text,
      family: Text,
      /** The family is what the configuration says, not what the name of the answering model shows. */
      familyDeclared: Type.Optional(Type.Literal(true)),
      responseId: Type.Optional(Text),
      raw: BlobRef,
      /** Absent when the provider reported none. */
      usage: Type.Optional(Usage),
      unasked,
    }),
    Strict({
      call: Ulid,
      attempt: Version,
      outcome: Type.Literal("error"),
      error: ModelError,
      status: Type.Optional(Count),
      raw: Type.Optional(BlobRef),
      /** What a failed attempt cost, when the provider said. */
      usage: Type.Optional(Usage),
      unasked,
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
      "interrupted", "awaiting_human", "document_submitted", "plan_changed", "claim_changed", "input_pending", "refused",
    ),
  }),

  // ---- workspace ----
  "exec.started": Strict({ run: Ulid, invocation: Type.Optional(Ulid), ...execStartFacts }),
  "exec.completed": Strict({ run: Ulid, ...execEndFacts }),
  "workspace.written": WorkspaceWrite,
  "workspace.observed": Strict({
    manifest: BlobRef,
    changes: Type.Array(WorkChange),
    changesOmitted,
    at: OneOf("session_start", "before_exec", "recovery"),
    /** `recovery`: the run that the crash interrupted. The changes may come from it. */
    run: Type.Optional(Ulid),
  }),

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
    /** Why less than the full text was read. `unreachable`: a copy or a registry did not answer, so an open copy may exist. */
    degraded: Type.Optional(OneOf("no_open_access", "extraction_failed", "js_required", "unreachable")),
  }),
  "snapshot.extracted": Type.Union([
    Strict({
      snapshot: Sha256,
      outcome: Type.Literal("ok"),
      text: BlobRef,
      structure: BlobRef,
      extractor: Extractor,
      hidden: ExtractionResult.properties.hidden,
      /** The file was read by a worker without a sandbox. Whatever is in it could have made up the text, so nothing that rests on it is released. */
      unsandboxed: Type.Optional(Type.Literal(true)),
    }),
    /** `extractor` is absent only if none could be started: another version may be tried again, the same one only when a person asks. */
    Strict({ snapshot: Sha256, outcome: Type.Literal("failed"), reason: ExtractionFailure, extractor: Type.Optional(Extractor) }),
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
    /**
     * What is wrong with the statement; EVENTS.md describes each kind, and which of them count. `opposite` measures nothing
     * and is in no count: a verifier that passed the claim was asked about its opposite, and one that passes both has
     * understood neither, so the claim is `cannot_determine`.
     */
    kind: OneOf(
      "fragment_swap", "other_passage", "number_swap", "antonym", "comparison_swap", "overstatement", "opposite",
      "number_exchange", "negation", "quantifier", "scope", "modality", "synthesis", "attribution", "instruction", "padding", "context", "neighbours",
    ),
    /** An honest statement that looks like a probe of this kind. It tells an auditor who judges from one who rejects everything. */
    control: Type.Optional(Type.Literal(true)),
    /** The claim that was altered, or one that rests on the source a statement was taken from. */
    of: ClaimRef,
    /** What the auditor was shown, and the fragments with it. The expected verdict is `fail`, that of a control `pass`. */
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
    /** Paraphrases and quotations. */
    claims: Type.Array(ClaimRef),
    /** All planned questions with a known answer, controls included. Together with `claims` that is what the audit will ask at least. */
    probes: Count,
  }),
  "audit.completed": Strict({
    audit: Ulid,
    outcome: OneOf("completed", "aborted"),
    verdicts: Strict({ pass: Count, fail: Count, inconclusive: Count }),
    /**
     * `total`: the probes that count (EVENTS.md), or those of them with an answer if the audit was aborted. `caught`: those that got a `fail`.
     * `low` and `high` are the 95% interval of Clopper and Pearson, four decimals, rounded outwards; 0 and 1 without probes.
     */
    probes: Strict({ total: Count, caught: Count, low: Probability, high: Probability }),
    /** The honest statements among the probes. `failed`: those that got a `fail` all the same. Absent if there were none. */
    controls: Type.Optional(Strict({ total: Count, failed: Count })),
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
  /** Written before the gate does anything, above all before it pays for an audit. */
  "release.started": Strict({ release: Ulid, document: Slug }),
  "release.gated": Strict({ release: Ulid, document: Slug, ir: Sha256, build: Ulid, outcome: OneOf("ready", "blocked"), obligations: Type.Array(Obligation) }),
  /** `population` is what was drawn from, in the order the draw used; `claims` are the ones this draw adds to the sample. */
  "release.sampled": Strict({ release: Ulid, seed: Sha256, population: Type.Array(ClaimRef), claims: Type.Array(ClaimRef) }),
  /** `build` names the `document.built` whose files are published; its hashes are signed with it. */
  "release.signed": Strict({ release: Ulid, document: Slug, ir: Sha256, build: Ulid, statement: ReleaseStatement }),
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
    kind: OneOf("inference", "authorial_digits", "authorial", "absence", "auditor_rejected", "inconclusive", "verifier_disagreement", "parked", "retried", "post_audit_revision", "flag", "source_check", "sample"),
    claim: Type.Optional(ClaimRef),
    source: Type.Optional(SourceId),
    check: Type.Optional(Ulid),
  }),
  "human.decided": HumanDecided,
  "escalation.raised": Strict({ escalation: Ulid, kind: OneOf("infeasible", "no_access", "decision", "question"), message: BlobRef, options: Type.Array(BlobRef), claim: Type.Optional(ClaimRef) }),
  "escalation.answered": Strict({ escalation: Ulid, answer: BlobRef, option: Type.Optional(Count) }),

  // ---- service ----
  "ledger.lock_recovered": Strict({ pid: Count, startedAt: Type.Optional(Timestamp) }),
  "ledger.recovered": Strict({
    removedBytes: Count,
    removedSha256: Sha256,
    /** A person accepted that the events `from` to `head.seq` are gone; `head` is the position the ledger once had. */
    lost: Type.Optional(Strict({ from: Count, head: LedgerPosition })),
    /** A person accepted that nothing proves any more whether events after the ones before this one had been recorded. */
    unprovenEnd: Type.Optional(Strict({ head: OneOf("missing", "damaged") })),
  }),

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
    /** What the parser could not read. Without this a dropped entry would look like one that was never there. */
    problems: Type.Optional(Type.Array(Strict({ line: Version, code: OneOf("malformed", "unclosed", "undefined_macro", "too_long", "invalid_json", "invalid_item", "missing_file", "encoding", "no_entries") }))),
  }),
} satisfies Record<string, TSchema>;

export type EventType = keyof typeof EVENTS;
export type EventData<T extends EventType> = Static<(typeof EVENTS)[T]>;

export const EVENT_TYPES = Object.keys(EVENTS) as EventType[];
export const isEventType = (type: unknown): type is EventType => typeof type === "string" && Object.hasOwn(EVENTS, type);

/** Events of the project as a whole. Their `doc` is always null. */
export const PROJECT_EVENTS: readonly EventType[] = [
  "project.initialized", "config.recorded", "policy.recorded", "glossary.updated", "bibliography.recorded", "ledger.lock_recovered", "ledger.recovered",
];
/** Events that make no sense without a document. Their `doc` is never null: a hidden audit must show whose audit it is. */
const DOCUMENT_EVENTS: readonly EventType[] = [
  "document.created", "document.branch_selected", "plan.recorded", "plan.confirmed",
  "session.started", "session.branched", "session.paused", "session.resumed", "context.epoch_started", "input.received", "assistant.visible",
  "claim.asserted", "claim.revised", "claim.retracted", "claim.parked", "claim.escalated", "probe.recorded", "audit.started", "audit.completed",
  "document.submitted", "document.built", "release.started", "release.gated", "release.sampled", "release.signed",
  "queue.item_created", "escalation.raised", "escalation.answered",
];
/** A bundle always shows these: behind a stub, a lost part of the ledger would go unnoticed. */
const NEVER_REDACTED: readonly EventType[] = ["ledger.lock_recovered", "ledger.recovered"];

const EITHER = Type.Union([DocumentId, Type.Null()]);
const docOf = (type: EventType): TSchema => (PROJECT_EVENTS.includes(type) ? Type.Null() : DOCUMENT_EVENTS.includes(type) ? DocumentId : EITHER);

/** The caller's command that a batch of events carries out. `fingerprint` must be keyed, see EVENTS.md. */
export const Command = Strict({
  key: Type.String({ pattern: "^[A-Za-z0-9_-]{16,128}$" }),
  fingerprint: Type.Unsafe<`hmac-sha256:${string}`>(Type.String({ pattern: "^hmac-sha256:[0-9a-f]{64}$" })),
  /** Place of the event in the batch, from 0, and the size of the batch. */
  index: Count,
  count: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
});
export type Command = Static<typeof Command>;

const envelopeOf = <D extends TSchema>(type: EventType, data: D) => Strict({
  v: Type.Literal(1),
  seq: Count,
  prev: Sha256,
  type: Type.Literal(type),
  doc: docOf(type),
  hash: Sha256,
  id: Ulid,
  ts: Timestamp,
  /** Absent for events that belong to the project and to no session. */
  session: Type.Optional(Ulid),
  actor: Actor,
  command: Type.Optional(Command),
  data,
});

/** Full line schema per type: what the ledger validates on every append and on load. */
export const LINES = Object.fromEntries(EVENT_TYPES.map((type) => [type, envelopeOf(type, EVENTS[type])])) as Record<string, TSchema> as Readonly<Record<EventType, TSchema>>;

interface Envelope {
  v: 1;
  seq: number;
  prev: Sha256;
  doc: DocumentId | null;
  hash: Sha256;
  id: Ulid;
  ts: Timestamp;
  session?: Ulid;
  actor: Actor;
  command?: Command;
}

export type LedgerEvent<T extends EventType = EventType> = { [K in T]: Envelope & { type: K; data: EventData<K> } }[T];

/** What the caller says in `data`: everything but the counts of `session.ended`, which the ledger knows better. */
export type NewEventData<T extends EventType> = T extends "session.ended" ? Omit<EventData<T>, "counts"> : EventData<T>;

/**
 * What a caller hands to the ledger; the kernel adds position, identity, time and hashes.
 * `doc` is needed only where neither `session` nor `data.document` tells which document is meant.
 */
export type NewEvent<T extends EventType = EventType> = { [K in T]: { type: K; actor: Actor; session?: Ulid; doc?: DocumentId | null; data: NewEventData<K> } }[T];

const stubOf = (doc: TSchema, types: readonly EventType[]) =>
  Strict({ v: Type.Literal(1), seq: Count, prev: Sha256, type: OneOf(...types.filter((type) => !NEVER_REDACTED.includes(type))), doc, body: Sha256, hash: Sha256, redacted: Type.Literal(true) });

/**
 * Stands in a bundle for an event that must not be disclosed: the public header of the event and its hash.
 * `body` commits to the hidden rest, so a reader recomputes `hash` and nobody can relabel what is hidden.
 */
export const RedactedEvent = Type.Unsafe<RedactedEvent>(Type.Union([
  stubOf(Type.Null(), PROJECT_EVENTS),
  stubOf(DocumentId, DOCUMENT_EVENTS),
  stubOf(EITHER, EVENT_TYPES.filter((type) => !PROJECT_EVENTS.includes(type) && !DOCUMENT_EVENTS.includes(type))),
]));
export interface RedactedEvent { v: 1; seq: number; prev: Sha256; type: EventType; doc: DocumentId | null; body: Sha256; hash: Sha256; redacted: true }
