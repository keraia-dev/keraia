<!-- Generated from openapi.yaml by tools/api-contract. Do not edit. -->
# Operations and fields

[openapi.yaml](openapi.yaml) in short: names and types without descriptions, limits and examples. `?` marks what may be missing, `&` joins the fields of several types, `|` separates alternatives.

Every request has the header `X-Keraia-Client`, every command also `Idempotency-Key` and `X-Keraia-Seen` (`README.md`, section 4). The body of every error is `Error`.

- Every operation can answer with `invalid_request`, `token_required`, `client_header_required`, `origin_refused`, `bad_host`, `internal`.
- Every command can also answer with `invalid_cursor`, `idempotency_key_invalid`, `command_in_progress`, `history_diverged`, `payload_too_large`, `unsupported_media_type`, `idempotency_key_reused`, `not_implemented`, `starting`, `stopping`, `outcome_unknown`.

The lists below name the other codes only.

## Operations

### System

```text
getHealth  GET /v1/health
  200: Health

getCapabilities  GET /v1/capabilities
  200: Capabilities
  errors: overloaded

getProject  GET /v1/project
  200: Project
  errors: overloaded

getCommand  GET /v1/commands/{key}
  200: CommandOutcome
  errors: overloaded
```

### Settings

```text
getSettings  GET /v1/settings
  200: Settings
  errors: overloaded

listServices  GET /v1/settings/services
  200: ServiceList
  errors: overloaded

askService  POST /v1/settings/services/{service}/ask
  body: EmptyRequest
  200: ServiceAsked
  errors: not_found, overloaded, read_only

previewSettings  POST /v1/settings/preview
  body: SettingsRequest
  200: SettingsPreview
  errors: content_changed, settings_invalid, overloaded, read_only

applySettings  POST /v1/settings/apply  (approval)
  body: SettingsApproval
  200: SettingsApplied
  errors: content_changed, consent_changed, settings_invalid, overloaded, read_only
```

### Events

```text
streamEvents  GET /v1/events  (has verdicts)
  query: after?: Cursor | "start"
  200: text/event-stream
  errors: too_many_streams, overloaded

listLedgerEvents  GET /v1/ledger/events  (phase 2, has verdicts)
  query: after?: Cursor | "start", limit?: integer, type?: string
  200: LedgerPage
  errors: overloaded
```

### Sessions

```text
listSessions  GET /v1/sessions
  query: limit?: integer, page?: PageToken, document?: Slug, state?: "running" | "idle" | "paused" | "ended"
  200: SessionPage
  errors: overloaded

createSession  POST /v1/sessions
  body: NewSession
  201: SessionStarted
  errors: session_active, branch_changed, slug_taken, not_configured, settings_invalid, overloaded, read_only

getSession  GET /v1/sessions/{session}
  200: Session
  errors: not_found, overloaded

listSessionItems  GET /v1/sessions/{session}/items
  query: limit?: integer, page?: PageToken
  200: SessionItemPage
  errors: not_found, blob_missing, blob_corrupt, overloaded

sendInput  POST /v1/sessions/{session}/input
  body: NewInput
  202: InputAccepted
  errors: not_found, session_ended, settings_changed, input_queue_full, overloaded, read_only

abortTurn  POST /v1/sessions/{session}/abort
  body: AbortRequest
  200: SessionChanged
  errors: not_found

resumeSession  POST /v1/sessions/{session}/resume
  body: EmptyRequest
  200: SessionChanged
  errors: not_found, session_ended, session_busy, settings_changed, overloaded, read_only

branchSession  POST /v1/sessions/{session}/branch  (phase 2)
  body: BranchPoint
  201: SessionStarted
  errors: not_found, session_busy, not_branchable, overloaded, read_only

decideQuery  POST /v1/sessions/{session}/queries/{invocation}
  body: QueryDecision
  200: SessionChanged
  errors: not_found, already_answered, session_ended, settings_changed, overloaded, read_only

answerEscalation  POST /v1/escalations/{escalation}/answer
  body: EscalationAnswer
  200: SessionChanged
  errors: not_found, already_answered, session_ended, settings_changed, overloaded, read_only

getPlan  GET /v1/plans/{plan}
  200: Plan
  errors: not_found, overloaded

confirmPlan  POST /v1/plans/{plan}/confirm  (approval)
  body: PlanEdits
  200: PlanConfirmed
  errors: not_found, plan_superseded, plan_already_confirmed, session_ended, slug_taken, settings_changed, overloaded, read_only
```

### Documents

```text
listDocuments  GET /v1/documents
  query: limit?: integer, page?: PageToken
  200: DocumentPage
  304: no body
  errors: overloaded

getDocument  GET /v1/documents/{document}  (has verdicts)
  200: Document
  304: no body
  errors: not_found, overloaded

renderDocument  GET /v1/documents/{document}/render  (has verdicts)
  query: view?: "terminal", section?: Slug
  200: Render
  304: no body
  errors: not_found, overloaded

selectBranch  POST /v1/documents/{document}/branch  (phase 2)
  body: BranchSelection
  200: BranchSelected
  errors: not_found, branch_changed, session_busy, overloaded, read_only

startAudit  POST /v1/documents/{document}/audit
  body: EmptyRequest
  202: JobAccepted
  errors: not_found, nothing_submitted, not_configured, too_many_jobs, overloaded, read_only

startBuild  POST /v1/documents/{document}/build
  body: BuildRequest
  202: JobAccepted
  errors: not_found, output_modified, output_blocked, job_conflict, too_many_jobs, overloaded, read_only
```

### Claims

```text
listClaims  GET /v1/claims  (has verdicts)
  query: limit?: integer, page?: PageToken, document?: Slug, label?: ClaimLabel, source?: SourceId
  200: ClaimPage
  304: no body
  errors: overloaded

getClaim  GET /v1/claims/{claim}  (has verdicts)
  200: Claim
  304: no body
  errors: not_found, overloaded

editClaim  PATCH /v1/claims/{claim}  (phase 2)
  body: ClaimEdit
  200: ClaimChanged
  errors: not_found, version_conflict, claim_not_active, claim_checks_failed, overloaded, read_only
```

### Sources

```text
getFragment  GET /v1/fragments/{fragment}
  query: context?: integer
  200: Fragment
  errors: not_found, blob_missing, blob_corrupt, overloaded

listSources  GET /v1/sources
  query: limit?: integer, page?: PageToken, document?: Slug, attention?: boolean
  200: SourcePage
  304: no body
  errors: overloaded

getSource  GET /v1/sources/{source}
  200: Source
  304: no body
  errors: not_found, overloaded

listSearches  GET /v1/searches  (phase 2)
  query: limit?: integer, page?: PageToken, document?: Slug
  200: SearchPage
  errors: overloaded

getSearch  GET /v1/searches/{trace}
  200: Search
  errors: not_found, overloaded

getBlob  GET /v1/blobs/{sha256}
  200: application/octet-stream
  206: application/octet-stream
  errors: blob_not_served, not_found, blob_missing, range_not_satisfiable, blob_corrupt, overloaded

importLibrary  POST /v1/library/import  (phase 2)
  body: ImportRequest
  202: JobAccepted
  errors: consent_changed, job_conflict, not_configured, path_refused, too_many_jobs, overloaded, read_only

addWebUrls  POST /v1/web/urls  (phase 2)
  body: WebUrls
  200: WebUrlsAdded
  errors: not_found, overloaded, read_only
```

### Review

```text
changeGlossary  POST /v1/glossary  (phase 2)
  body: GlossaryChange
  200: GlossaryChanged
  errors: overloaded, read_only

listQueue  GET /v1/queue  (has verdicts)
  query: limit?: integer, page?: PageToken, document?: Slug, kind?: QueueKind
  200: QueuePage
  304: no body
  errors: overloaded

recordDecisions  POST /v1/human/decisions  (approval)
  body: DecisionRequest
  200: DecisionResult
  errors: not_found, decision_conflict, decision_not_allowed, single_decision_required, overloaded, read_only
```

### Release

```text
startRelease  POST /v1/releases
  body: ReleaseRequest
  202: ReleaseAccepted
  errors: not_found, nothing_submitted, session_busy, settings_invalid, too_many_jobs, overloaded, read_only

getRelease  GET /v1/releases/{release}  (has verdicts)
  200: Release
  errors: not_found, overloaded

signRelease  POST /v1/releases/{release}/sign  (approval)
  body: SignRequest
  200: ReleaseSigned
  errors: not_found, release_not_ready, release_stale, release_already_signed, overloaded, read_only

exportBundle  POST /v1/bundles
  body: BundleRequest
  202: JobAccepted
  errors: not_found, release_not_ready, job_conflict, too_many_jobs, overloaded, read_only

verifyBundle  POST /v1/bundles/verify  (phase 2)
  body: VerifyRequest
  202: JobAccepted
  errors: not_found, path_refused, too_many_jobs, overloaded, read_only

checkBibliography  POST /v1/bibliographies/check  (phase 2)
  body: BibliographyRequest
  202: JobAccepted
  errors: too_many_jobs, overloaded, read_only
```

### Jobs

```text
listJobs  GET /v1/jobs
  200: JobPage
  errors: overloaded

getJob  GET /v1/jobs/{job}  (has verdicts)
  200: Job
  errors: not_found, overloaded

cancelJob  POST /v1/jobs/{job}/cancel
  body: EmptyRequest
  200: JobAccepted
  errors: not_found, job_conflict
```

### Workspace

```text
getWorkspace  GET /v1/workspace  (phase 2)
  200: WorkspaceTree
  errors: overloaded

getWorkspaceHistory  GET /v1/workspace/history  (phase 2)
  query: path: ProjectPath
  200: WorkspaceHistory
  errors: not_found, path_refused, overloaded

restoreWorkspaceFile  POST /v1/workspace/restore  (phase 2)
  body: RestoreRequest
  200: WorkspaceRestored
  errors: not_found, blob_missing, content_changed, workspace_busy, path_refused, blob_corrupt, overloaded, read_only

listShellRuns  GET /v1/workspace/runs  (phase 2)
  query: limit?: integer, page?: PageToken, session?: Ulid
  200: ShellRunPage
  errors: overloaded
```

## Types

```text
AbortRequest = {turn: Ulid}

AccessLevel = "full_text" | "abstract" | "metadata"

Acknowledgement = {decision: "acknowledge", release: Ulid, basis: Sha256, reason: string}

Actor =
  KernelActor
    kind: "kernel"
    version: string
  | ModelActor
    kind: "model"
    role: Role
    provider: string
    model: string
    family: string
  | HumanActor
    kind: "human"
    username: string
    display?: string
  | ToolActor
    kind: "tool"
    name: string
    version: string

Affected = {claims: {claim: Ulid, version: Version, document: Slug, label: ClaimLabel, by?: LabelBy}[], more: boolean}

AgentMessage
  kind: "agent_message"
  seq: Count
  at: Timestamp
  call: Ulid
  content: WorkText
  final: boolean
  cut?: boolean

AllowedAction
  decision: "sign" | "reject" | "accept_unverified" | "request_revision" | "retract" | "override"
  meaning?: "confirms_support" | "accepts_conclusion" | "overrules_auditor" | "vouches_for_number" | "vouches_for_sentence" | "vouches_for_absence"
  reasonRequired: boolean
  against?: Ulid
  origins?: OwnNumbers[]
  check?: SourceCheckCode
  source?: SourceId

ApiVersion = {major: Version, minor: Count, stability: "preview" | "stable"}

Approval
  decision: "sign" | "accept_unverified"
  claim: Ulid
  version: Version
  basis: Sha256
  against?: Ulid
  origins?: OwnNumbers[]
  reason?: string
  item?: Ulid
  replaces?: Ulid
  comment?: string

AuditSummary
  audit: Ulid
  document: Slug
  trigger: "submit" | "release_gate" | "manual"
  state: "running" | "completed" | "aborted"
  startedAt: Timestamp
  endedAt?: Timestamp
  auditor: VerifierIdentity
  verdicts: {pass: Count, fail: Count, inconclusive: Count}
  repeatable: Count
  probes: ProbeResult
  controls?: {total: Count, failed: Count}
  gap: {checkerPassed: Count, auditorFailed: Count}

AwaitingEscalation = {kind: "escalation", escalation: Escalation}

AwaitingPlan = {kind: "plan", plan: Ulid}

AwaitingQuery = {kind: "query", invocation: Ulid, provider: string, query: WorkText}

BehindFrame = {event: "behind", data: {head: Cursor}}

BibliographyReport
  name: DisplayText
  sha256: Sha256
  counts: {pass: Count, fail: Count, inconclusive: Count}
  entries: {key: DisplayText, title: DisplayText, verdict: Verdict, identity: CheckState, integrity: CheckState, newerVersion?: SourceId, resolved?: SourceId}[]
  unread: {code: "malformed" | "unclosed" | "undefined_macro" | "too_long" | "invalid_json" | "invalid_item" | "missing_file" | "encoding" | "no_entries", detail: DisplayText, line: Count}[]
  missingKeys: DisplayText[]
  bundle?: Bundle

BibliographyRequest = {name: string, content: string, consentOnline: boolean, bundle?: boolean}

BlobName = Sha256

BranchPoint = {from: Count}

BranchSelected = CommandResult & {document: DocumentSummary}

BranchSelection = {branch: Ulid, expected: Ulid}

Build
  build: Ulid
  document: Slug
  profile: Profile
  targets: ("review" | "clean")[]
  documentHash: Sha256
  files: FileRef[]
  omitted: Count
  pdf?: {state: "built" | "no_tex" | "failed", path?: ProjectPath, sha256?: Sha256}

BuildRequest = {targets?: ("review" | "clean")[], pdf?: boolean, replaceModified?: boolean}

Bundle
  file: ProjectPath
  sha256: Sha256
  bytes: Count
  format: string
  profile: "draft" | "release" | "check-bib"
  document?: Slug
  release?: Ulid
  head: Cursor
  at: Timestamp

BundleRequest
  document: Slug
  release?: Ulid
  includeChat?: boolean
  includeModelTraffic?: boolean
  includeWork?: boolean

ByeFrame = {event: "bye", data: {reason: "stopping" | "restarting"}}

Capabilities
  version: string
  api: ApiVersion
  operations: string[]
  deprecated: {operation: string, removeIn: string, use?: string}[]
  authentication: "none" | "token"
  tools: string[]
  sandbox: Sandbox
  webSearch: "none" | "searxng" | "brave"
  limits: {requestBodyBytes: Count, inputTextBytes: Count, bibliographyBytes: Count, pageSize: Count, pageSizeMax: Count, decisionsPerRequest: Count, streams: Count, jobsRunning: Count, jobsQueued: Count, sessionsRunning: Count, pendingInputs: Count, frameBytes: Count, heartbeatMs: Count}
  text: {replaced: string[], statusGlyphs: string[], statusWords: string[]}

CatalogueLink = string

CaughtUpFrame = {event: "caught_up", data: {head: Cursor}}

CheckCode = "D-HANDLE" | "D-READ-ORDER" | "D-ANCHOR" | "D-QUOTE-LEN" | "D-EVIDENCE-SECTION" | "D-NUM" | "D-LINT-CITE" | "D-LINT-QUOTE" | "D-GLYPH" | "D-KIND" | "D-MOVE" | "D-ID" | "D-SNAPSHOT-ID" | "D-RETRACT" | "D-WEB-ID" | "D-ORIGIN" | "D-SANDBOX" | "D-BUILD" | "D-PREMISES" | "D-ACCESS" | "D-VERSION" | "D-SECONDARY" | "D-SECTION" | "D-NUM-AUTHORIAL" | "D-NUM-RUN" | "M-SUPPORT-CHECK" | "M-SUPPORT-AUDIT" | "H-SIGN-RELEASE"

CheckReason = "offline" | "timeout" | "registry_unavailable" | "text_unavailable" | "extraction_failed" | "worker_unavailable" | "checker_error" | "plugin_error" | "unknown_handle" | "wrong_handle_kind" | "not_read_before" | "anchor_not_found" | "anchor_ambiguous" | "anchor_too_short" | "quote_mismatch" | "quote_too_long" | "source_quota_exceeded" | "reference_list" | "anchor_splits_word" | "cut_sentence" | "number_missing" | "unit_conflict" | "digits_present" | "number_in_run" | "number_not_in_run" | "number_typed" | "own_data" | "not_a_number" | "incomplete_number" | "joined_number" | "citation_like" | "foreign_author" | "quotation_mark" | "stray_apostrophe" | "status_glyph" | "control_character" | "unsupported_character" | "mixed_scripts" | "unbalanced_bracket" | "malformed_line" | "wrong_markers" | "missing_anchor" | "missing_trace" | "web_trace" | "missing_premise" | "inactive_premise" | "premise_rejected" | "premise_unverified" | "move_not_allowed" | "attempts_exhausted" | "premise_revised" | "not_found" | "title_mismatch" | "year_mismatch" | "author_mismatch" | "ambiguous_match" | "no_independent_record" | "no_identifier" | "other_work" | "title_not_in_text" | "retracted" | "withdrawn" | "newer_version" | "published_version" | "no_tls" | "redirects_missing" | "agent_file" | "identifier_not_found" | "identifier_conflict" | "registries_disagree" | "unrecognized_notice" | "metadata_only" | "abstract_only" | "secondary_citation" | "intro_or_related" | "sandbox_inactive" | "output_differs" | "not_supported" | "partially_supported" | "cannot_determine" | "out_of_context" | "below_threshold" | "between_thresholds" | "malformed_output" | "provider_refusal" | "provider_error" | "model_mismatch"

CheckState = {state: VerdictOrPending, reason?: CheckReason}

CheckTarget =
  ClaimRef
  | SourceTarget
    source: SourceId
    snapshot?: Sha256
  | SnapshotTarget
    snapshot: Sha256
  | DocumentTarget
    document: Sha256
  | FileTarget
    file: Sha256

CheckView
  check: Ulid
  code: CheckCode
  verdict: Verdict
  reason?: CheckReason
  flags: Flag[]
  source?: SourceId
  at: Timestamp
  counts?: boolean
  others?: Count

Claim =
  ClaimSummary
  &
    cursor: Cursor
    branch: Ulid
    cm: VerbatimText
    evidence: EvidenceView[]
    premises: {claim: Ulid, version: Version, handle: Handle, label: ClaimLabel, by?: LabelBy, changed?: "revised" | "retracted", segments: RenderSegment[]}[]
    traces: SearchSummary[]
    vector: StatusVector
    versions: ClaimVersion[]
    allowedActions: AllowedAction[]
    attempts: {failed: Count, limit: Count}
    runs: RunMatch[]
    numbers: {number: DisplayText, origin: NumberOrigin}[]

ClaimChanged = CommandResult & {claim: ClaimSummary, droppedDecision: DecisionView | null}

ClaimDiagnostic
  line: Count
  accepted: boolean
  claim?: Ulid
  version?: Version
  handle?: Handle
  problems: {code: CheckCode, verdict: Verdict, reason: CheckReason}[]

ClaimEdit = {version: Version, cm: string}

ClaimKind = "quote" | "paraphrase" | "absence" | "inference" | "authorial"

ClaimLabel = "verified" | "rejected" | "unverified" | "accepted_unverified" | "authorial" | "pending"

ClaimLifecycle = "active" | "retracted" | "parked" | "escalated"

ClaimPage = {items: ClaimSummary[], nextPage: NextPage, total: Count, cursor: Cursor}

ClaimRef = {claim: Ulid, version: Version}

ClaimState
  claim: Ulid
  version: Version
  handle: Handle
  kind: ClaimKind
  state: ClaimLifecycle
  label: ClaimLabel
  by?: LabelBy
  reason?: CheckReason
  missing?: string[]
  flags: Flag[]
  basis: Sha256

ClaimSummary =
  ClaimState
  &
    document: Slug
    section: Slug
    slot: "heading" | "body"
    paragraph: Count
    ord: Count
    segments: RenderSegment[]
    author: Actor
    decision: DecisionView | null

ClaimVersion
  version: Version
  at: Timestamp
  author: Actor
  cm: VerbatimText
  segments: RenderSegment[]
  label: ClaimLabel
  by?: LabelBy
  reason?: CheckReason
  postAudit: boolean
  checks: CheckView[]
  decision: DecisionView | null

CommandOutcome = {state: "recorded" | "not_recorded" | "unknown", cursor?: Cursor, at?: Timestamp}

CommandResult = {changed: boolean, cursor: Cursor, recorded?: false}

Count = integer

Cursor = string

Day = string

DecimalString = string

DecisionRequest = {decisions: (Approval | Refusal | Override | Acknowledgement)[]}

DecisionResult =
  CommandResult
  &
    results: {event: Ulid, decision: string, claim?: Ulid, version?: Version}[]
    delivery?: "now" | "after_question" | "next_session"

DecisionView
  event: Ulid
  decision: "sign" | "reject" | "accept_unverified" | "request_revision" | "retract" | "override"
  by: {username: string, display?: DisplayText}
  at: Timestamp
  check?: SourceCheckCode
  source?: SourceId
  against?: Ulid
  origins?: OwnNumbers[]
  reason?: DisplayText
  comment?: DisplayText
  received?: Received

DeltaFrame
  event: "delta"
  data: {session: Ulid, call: Ulid, attempt: Version, offset: Count, text: DisplayText, channel: "work", verified: false}

Destination
  service?: string
  name: string
  connection: ModelConnection
  host?: string
  keyVariable?: string
  roles: Role[]
  sends: SentText[]
  isNew: boolean
  passesOn: boolean
  terms: ServiceTerms[]

DisplayText = string

Document =
  DocumentSummary
  &
    cursor: Cursor
    documentHash: Sha256
    plan: Ulid
    sections: {section: Slug, title: DisplayText, claims: ClaimState[]}[]
    branches: {branch: Ulid, active: boolean, parent?: Ulid, from?: Count}[]
    auditor: VerifierIdentity | null
    releaseBlockers: Obligation[]
    output: {state: "none" | "current" | "stale" | "modified", build?: Ulid, profile?: "draft" | "release", modified: ProjectPath[], outdated: ClaimRef[]}
    lastAudit?: AuditSummary
    release?: ReleaseSummary
    bundle?: Bundle

DocumentPage = {items: DocumentSummary[], nextPage: NextPage, cursor: Cursor}

DocumentSummary
  document: Slug
  title: DisplayText
  language: string
  branch: Ulid
  state: "draft" | "submitted" | "released"
  labels: LabelCounts
  openQueue: Count
  updatedAt: Timestamp

EmptyRequest = {}

EpochItem
  kind: "epoch"
  seq: Count
  at: Timestamp
  epoch: Count
  reason: "session_started" | "size" | "plan_changed" | "session_continued" | "refusal"

Error
  error: {code: ErrorCode, message: string, applied: "no" | "not_by_this_attempt" | "unknown", requestId: Ulid, retryAfterMs?: Count, details?: ErrorDetails}

ErrorCode = "invalid_request" | "invalid_cursor" | "idempotency_key_invalid" | "token_required" | "client_header_required" | "origin_refused" | "blob_not_served" | "not_found" | "blob_missing" | "method_not_allowed" | "command_in_progress" | "history_diverged" | "version_conflict" | "decision_conflict" | "claim_not_active" | "plan_superseded" | "plan_already_confirmed" | "slug_taken" | "session_active" | "session_ended" | "session_busy" | "settings_changed" | "already_answered" | "branch_changed" | "content_changed" | "workspace_busy" | "output_modified" | "output_blocked" | "nothing_submitted" | "release_not_ready" | "release_stale" | "release_already_signed" | "consent_changed" | "job_conflict" | "payload_too_large" | "unsupported_media_type" | "range_not_satisfiable" | "bad_host" | "idempotency_key_reused" | "claim_checks_failed" | "decision_not_allowed" | "single_decision_required" | "not_branchable" | "not_configured" | "settings_invalid" | "path_refused" | "too_many_streams" | "too_many_jobs" | "input_queue_full" | "internal" | "blob_corrupt" | "not_implemented" | "starting" | "stopping" | "read_only" | "overloaded" | "outcome_unknown"

ErrorDetails
  fields?: {path: string, problem: string}[]
  done?: Count
  total?: Count
  head?: Cursor
  current?: ClaimState
  conflicts?: {index: Count, code: "version_conflict" | "basis_changed" | "against_mismatch" | "origins_mismatch" | "already_decided" | "claim_not_active", current?: ClaimState, decision?: DecisionView}[]
  problems?: {code: CheckCode, verdict: Verdict, reason: CheckReason}[]
  plan?: Ulid
  session?: Ulid
  answer?: DisplayText
  branch?: Ulid
  sha256?: Sha256
  files?: ProjectPath[]
  staleReason?: string
  consent?: Sha256
  job?: Ulid
  decision?: string
  limit?: Count
  setting?: string
  changed?: string[]

Escalation
  escalation: Ulid
  session: Ulid
  kind: "infeasible" | "no_access" | "decision" | "question"
  message: WorkText
  options: WorkText[]
  claim?: ClaimRef
  state: "open" | "answered" | "closed"
  raisedAt: Timestamp
  answer?: DisplayText
  option?: Count

EscalationAnswer = {text: string, option?: Count}

EscalationItem = {kind: "escalation", seq: Count, at: Timestamp, escalation: Escalation}

EvidenceView
  evidence: Ulid
  fragment: Ulid
  relation: "quotes" | "supportedBy" | "value"
  quote?: VerbatimText
  anchor?: DisplayText
  span?: {start: Count, end: Count}
  page?: Version
  section?: DisplayText
  source: SourceLine

ExtractionFailure = "timeout" | "crashed" | "invalid_output" | "worker_unavailable" | "unsupported" | "too_large" | "out_of_memory"

FileRef = {path: ProjectPath, sha256: Sha256}

Flag = "digits" | "secondary_citation" | "intro_or_related" | "abstract_only" | "metadata_only" | "web_source" | "hidden_text" | "glyph_fallback" | "numerals_unchecked" | "concern" | "correction" | "newer_version" | "published_version" | "post_audit_revision" | "title_variant" | "title_missing" | "year_differs" | "authors_incomplete" | "author_names_differ" | "venue_differs" | "other_version_retracted" | "replaced" | "out_of_context" | "points_back" | "number_typed" | "own_data" | "unit_differs"

Fragment
  fragment: Ulid
  source: SourceId
  snapshot: Sha256
  readAs: ReadAs
  text: VerbatimText
  page?: Version
  section?: DisplayText
  flags: Flag[]
  before: FragmentText[]
  after: FragmentText[]

FragmentText = {fragment: Ulid, text: VerbatimText}

GlossaryChange = {add?: string[], remove?: string[]}

GlossaryChanged = CommandResult & {glossary: DisplayText[], affected: Affected}

Handle = string

Health
  status: ServerStatus
  version: string
  api: ApiVersion
  projection: ProjectionVersion
  instance: Ulid
  pid: Count
  startedAt: Timestamp
  project?: {project: Ulid, name: DisplayText, root: string}
  ledger?: {events: Count, bytes: Count, format: string, durability: "device" | "os"}

HeartbeatFrame = {event: "heartbeat", data: {head: Cursor, at: Timestamp}}

HelloFrame
  event: "hello"
  data: {api: string, projection: ProjectionVersion, project: Ulid, instance: Ulid, head: Cursor, heartbeatMs: Count}

ImportReport
  imported: Count
  sources: SourceId[]
  refused: {path: ProjectPath, reason: "agent_file" | "origin_unknown" | "not_pdf" | "too_large" | "extraction_failed" | "unreadable"}[]
  outbound: {consent: Sha256, items: {path: ProjectPath, service: RegistryName, kind: "doi" | "arxiv" | "title", value: DisplayText}[]}

ImportRequest = {from: "folder" | "zotero", path?: ProjectPath, consent?: Sha256}

Independence
  generator: string
  auditor: string
  relation: "different" | "same" | "unknown"
  policy: "allow_marked" | "forbid"
  documents?: Slug[]
  message: string

InputAccepted = CommandResult & {input: Ulid, blockedBy: "escalation" | "query" | null}

IntegrityState
  state: "clean" | "retracted" | "concern" | "correction" | "withdrawn" | "unknown"
  checkedAt?: Timestamp
  registries: RegistryName[]
  reason?: CheckReason

Job
  job: Ulid
  revision: Version
  kind: "audit" | "build" | "release_gate" | "release_finish" | "export" | "verify_bundle" | "check_bibliography" | "library_import"
  state: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted"
  document?: Slug
  createdAt: Timestamp
  startedAt?: Timestamp
  endedAt?: Timestamp
  cancelRequested: boolean
  progress?: {phase: string, done: Count, total?: Count, waiting?: Waiting}
  error?: {code: string, message: string}
  result?: JobResult

JobAccepted = CommandResult & {job: Job}

JobFrame = {event: "job", data: Job}

JobPage = {items: Job[]}

JobResult
  audit?: AuditSummary
  build?: Build
  release?: Ulid
  bundle?: Bundle
  notWritten?: ProjectPath[]
  verification?: Verification
  bibliography?: BibliographyReport
  import?: ImportReport

KeyVariable = string

LabelBy = "D" | "M" | "H"

LabelCounts
  verified: Count
  rejected: Count
  unverified: Count
  accepted_unverified: Count
  authorial: Count
  pending: Count

LedgerEvent =
  EventProjectInitializedLine
    type: "project.initialized"
    data: EventProjectInitialized
  | EventConfigRecordedLine
    type: "config.recorded"
    data: EventConfigRecorded
  | EventPolicyRecordedLine
    type: "policy.recorded"
    data: EventPolicyRecorded
  | EventGlossaryUpdatedLine
    type: "glossary.updated"
    data: EventGlossaryUpdated
  | EventDocumentCreatedLine
    type: "document.created"
    data: EventDocumentCreated
  | EventDocumentBranchSelectedLine
    type: "document.branch_selected"
    data: EventDocumentBranchSelected
  | EventPlanRecordedLine
    type: "plan.recorded"
    data: EventPlanRecorded
  | EventPlanConfirmedLine
    type: "plan.confirmed"
    data: EventPlanConfirmed
  | EventSessionStartedLine
    type: "session.started"
    data: EventSessionStarted
  | EventSessionBranchedLine
    type: "session.branched"
    data: EventSessionBranched
  | EventSessionPausedLine
    type: "session.paused"
    data: EventSessionPaused
  | EventSessionResumedLine
    type: "session.resumed"
    data: EventSessionResumed
  | EventSessionEndedLine
    type: "session.ended"
    data: EventSessionEnded
  | EventContextEpochStartedLine
    type: "context.epoch_started"
    data: EventContextEpochStarted
  | EventInputReceivedLine
    type: "input.received"
    data: EventInputReceived
  | EventModelRequestedLine
    type: "model.requested"
    data: EventModelRequested
  | EventModelRespondedLine
    type: "model.responded"
    data: EventModelResponded
  | EventAssistantVisibleLine
    type: "assistant.visible"
    data: EventAssistantVisible
  | EventToolCalledLine
    type: "tool.called"
    data: EventToolCalled
  | EventToolCompletedLine
    type: "tool.completed"
    data: EventToolCompleted
  | EventToolFailedLine
    type: "tool.failed"
    data: EventToolFailed
  | EventToolDeniedLine
    type: "tool.denied"
    data: EventToolDenied
  | EventExecStartedLine
    type: "exec.started"
    data: EventExecStarted
  | EventExecCompletedLine
    type: "exec.completed"
    data: EventExecCompleted
  | EventWorkspaceWrittenLine
    type: "workspace.written"
    data: EventWorkspaceWritten
  | EventWorkspaceObservedLine
    type: "workspace.observed"
    data: EventWorkspaceObserved
  | EventSearchPerformedLine
    type: "search.performed"
    data: EventSearchPerformed
  | EventSourceRegisteredLine
    type: "source.registered"
    data: EventSourceRegistered
  | EventSourceMergedLine
    type: "source.merged"
    data: EventSourceMerged
  | EventSnapshotStoredLine
    type: "snapshot.stored"
    data: EventSnapshotStored
  | EventSnapshotExtractedLine
    type: "snapshot.extracted"
    data: EventSnapshotExtracted
  | EventFragmentsSegmentedLine
    type: "fragments.segmented"
    data: EventFragmentsSegmented
  | EventHandleIssuedLine
    type: "handle.issued"
    data: EventHandleIssued
  | EventBibkeyAssignedLine
    type: "bibkey.assigned"
    data: EventBibkeyAssigned
  | EventClaimAssertedLine
    type: "claim.asserted"
    data: EventClaimAsserted
  | EventClaimRevisedLine
    type: "claim.revised"
    data: EventClaimRevised
  | EventClaimRetractedLine
    type: "claim.retracted"
    data: EventClaimRetracted
  | EventClaimParkedLine
    type: "claim.parked"
    data: EventClaimParked
  | EventClaimEscalatedLine
    type: "claim.escalated"
    data: EventClaimEscalated
  | EventCheckRecordedLine
    type: "check.recorded"
    data: EventCheckRecorded
  | EventProbeRecordedLine
    type: "probe.recorded"
    data: EventProbeRecorded
  | EventAuditStartedLine
    type: "audit.started"
    data: EventAuditStarted
  | EventAuditCompletedLine
    type: "audit.completed"
    data: EventAuditCompleted
  | EventDocumentSubmittedLine
    type: "document.submitted"
    data: EventDocumentSubmitted
  | EventDocumentBuiltLine
    type: "document.built"
    data: EventDocumentBuilt
  | EventReleaseStartedLine
    type: "release.started"
    data: EventReleaseStarted
  | EventReleaseGatedLine
    type: "release.gated"
    data: EventReleaseGated
  | EventReleaseSampledLine
    type: "release.sampled"
    data: EventReleaseSampled
  | EventReleaseSignedLine
    type: "release.signed"
    data: EventReleaseSigned
  | EventBundleExportedLine
    type: "bundle.exported"
    data: EventBundleExported
  | EventQueueItemCreatedLine
    type: "queue.item_created"
    data: EventQueueItemCreated
  | EventHumanDecidedLine
    type: "human.decided"
    data: EventHumanDecided
  | EventEscalationRaisedLine
    type: "escalation.raised"
    data: EventEscalationRaised
  | EventEscalationAnsweredLine
    type: "escalation.answered"
    data: EventEscalationAnswered
  | EventLedgerLockRecoveredLine
    type: "ledger.lock_recovered"
    data: EventLedgerLockRecovered
  | EventLedgerRecoveredLine
    type: "ledger.recovered"
    data: EventLedgerRecovered
  | UnknownLine
    type: string
  seq: Count
  id: Ulid
  ts: Timestamp
  type: string
  session?: Ulid
  actor: Actor
  data: {}
  affected?: Affected
  withheld?: boolean

LedgerFrame = {event: "ledger", id: Cursor, data: LedgerEvent}

LedgerPage
  events: {v: 1, seq: Count, prev: Sha256, type: string, doc: string | null, id: Ulid, ts: Timestamp, session?: Ulid, actor: Actor, command?: {key: string, fingerprint: string, index: Count, count: Version}, data: {}, hash: Sha256}[]
  last?: Cursor
  more: boolean

LiveText = {call: Ulid, attempt: Version, length: Count, content: WorkText}

ModelAddress = string

ModelConnection = "agent" | "api_key" | "local"

ModelEntry
  entry: string
  service?: string
  name?: string
  connection: ModelConnection
  provider: string
  model: string
  family: string
  endpoint: "local" | "remote"
  host?: string
  keyVariable?: string
  state: ServiceState
  pays: Payment
  price: ModelPrice
  usedBy: Role[]

ModelFit
  fit: "yes" | "weak" | "no"
  reason?: "no_tools" | "no_structured_output" | "small_context" | "terms_forbid" | "unknown_model"

ModelName = string

ModelPrice = null | {input: DecimalString, output: DecimalString, currency: "USD", source: CatalogueLink, date: Day}

ModelSetup
  needed: boolean
  roles: {generator: RoleSetting, colleague?: RoleSetting, extractor: RoleSetting, checker: RoleSetting, auditor: RoleSetting}
  entries: ModelEntry[]
  independence?: Independence
  problems: SettingsProblem[]

NewInput = {text: string, mode: "queue" | "steer"}

NewSession
  document: Slug
  continues?: Ulid
  roles?: {generator?: string, colleague?: string, extractor?: string, checker?: string, auditor?: string}
  autoConfirmPlan?: boolean

NextPage = PageToken | null

NumberOrigin = "number_typed" | "own_data" | "number_not_in_run" | "number_in_run"

Obligation =
  ObligationFacts
  &
    session?: Ulid
    resolve: "decide" | "acknowledge" | "rerun" | "configure" | "write"
    basis?: Sha256

ObligationCode = "pending_check" | "unverified_claim" | "unsigned_inference" | "unsigned_digits" | "unsigned_authorial" | "unsigned_absence" | "unsigned_plan" | "audit_missing" | "sample_unreviewed" | "weak_auditor" | "same_family_auditor" | "flag_unresolved" | "retraction_unchecked" | "sandbox_missing" | "build_not_deterministic" | "check_inconclusive" | "document_empty" | "disputed_quote"

ObligationFacts
  code: ObligationCode
  claim?: ClaimRef
  source?: SourceId
  count?: Count
  flag?: Flag
  check?: CheckCode
  reason?: CheckReason
  plan?: Ulid
  origins?: OwnNumbers[]
  probes?: {caught: Count, total: Count}

OutputHead = {blob: BlobName, preview: DisplayText}

Override
  decision: "override"
  claim: Ulid
  version: Version
  basis: Sha256
  check: SourceCheckCode
  source: SourceId
  reason: string
  item?: Ulid
  replaces?: Ulid

OwnNumbers = "number_typed" | "own_data"

PageToken = string

PauseItem = {kind: "pause", seq: Count, at: Timestamp, reason: PauseReason}

PauseReason = "refusal" | "escalation" | "plan_confirmation" | "query_confirmation" | "step_limit" | "provider_error" | "restart" | "user" | "context_too_small" | "output_truncated"

Payment = "per_token" | "plan" | "nothing" | "unknown"

PendingInput = {input: Ulid, mode: "queue" | "steer", receivedAt: Timestamp, text: DisplayText, received?: Received}

Plan
  plan: Ulid
  document: Slug
  version: Version
  state: PlanState
  question: DisplayText
  scope: PlanScope
  outline: PlanSection[]
  proposedBy: Actor
  confirmedBy?: Actor
  auto: boolean
  received?: Received
  cursor: Cursor

PlanConfirmed = CommandResult & {plan: Plan}

PlanEdits = {question?: string, scope?: PlanScope, outline?: PlanSection[]}

PlanItem = {kind: "plan", seq: Count, at: Timestamp, plan: Ulid, version: Version, state: PlanState}

PlanScope
  registries: RegistryName[]
  yearFrom?: Count
  yearTo?: Count
  include: DisplayText[]
  exclude: DisplayText[]

PlanSection = {section: Slug, title: DisplayText}

PlanState = "proposed" | "confirmed" | "superseded"

Probability = string

ProbeResult = {total: Count, caught: Count, rate: Probability | null, low: Probability | null, high: Probability | null}

Profile = "draft" | "release"

ProgressFrame
  event: "progress"
  data: {session: Ulid, call?: Ulid, invocation?: Ulid, phase: "thinking" | "searching" | "fetching" | "extracting" | "reading" | "checking" | "running", done?: Count, total?: Count}

Project
  project: Ulid
  name: DisplayText
  language: string
  cursor: Cursor
  lastUsed?: {document: Slug, session: Ulid}
  roles: Roles
  tools: string[]
  webSearch: "none" | "searxng" | "brave"
  confirmQueries: boolean
  policy: {hash: Sha256, filledIn: string[], refused?: {path: string, problem: string}}
  received?: {origin: "elsewhere" | "rewritten", until: Cursor}
  glossary: DisplayText[]
  documents: Count
  sessions: SessionSummary[]
  jobs: Job[]
  queue: {open: Count, urgent: Count}
  usage: RoleUsage[]

ProjectPath = string

ProjectionVersion = string

QueryDecision = {send: boolean}

QueueItem
  item: Ulid
  document: Slug
  kind: QueueKind
  priority: integer
  sampled: boolean
  claim: ClaimSummary | null
  vector: StatusVector | null
  source?: SourceLine
  traces?: SearchSummary[]
  allowedActions: AllowedAction[]
  createdAt: Timestamp

QueueKind = "inference" | "authorial_digits" | "authorial" | "absence" | "auditor_rejected" | "inconclusive" | "verifier_disagreement" | "parked" | "retried" | "post_audit_revision" | "flag" | "source_check" | "sample"

QueuePage
  items: QueueItem[]
  nextPage: NextPage
  total: Count
  counts: {kind: QueueKind, count: Count}[]
  cursor: Cursor

ReadAs = string

Received = boolean

Refusal
  decision: "reject" | "retract" | "request_revision"
  claim: Ulid
  version: Version
  item?: Ulid
  replaces?: Ulid
  comment?: string

RegistryName = string

Release =
  ReleaseSummary
  &
    document: Slug
    title?: DisplayText
    cursor: Cursor
    basis?: Sha256
    staleReason?: "document_changed" | "branch_changed" | "decision_changed" | "check_changed" | "auditor_changed" | "policy_changed" | "glossary_changed" | "program_changed" | "too_old"
    obligations: Obligation[]
    sample: {population: Count, claims: ClaimRef[], reviewed: Count, errors: Count} | null
    statement: ReleaseStatement
    report: ReleaseReport
    files: FileRef[]
    bundle?: Bundle
    notices: {code: "source_retracted" | "source_corrected", source?: SourceId, at: Timestamp}[]

ReleaseAccepted = CommandResult & {job: Job, release: Ulid}

ReleaseReport
  audits: AuditSummary[]
  probes: ProbeResult
  residual: {reviewed: Count, errors: Count, bound: Probability | null}
  generatorFamilies: string[]
  auditorFamilies: string[]
  relation: "different" | "same" | "unknown" | "none"

ReleaseRequest = {document: Slug}

ReleaseSigned = CommandResult & {release: ReleaseSummary, job: Job}

ReleaseState = "running" | "blocked" | "ready" | "stale" | "signed" | "interrupted"

ReleaseStatement
  signedAgainstAuditor: (ClaimSummary & {auditor: VerifierResult})[]
  acceptedUnverified: ClaimSummary[]
  overrides: {claim: Ulid, version: Version, decision: DecisionView}[]
  acknowledged: {obligation: ObligationFacts, decision: SettledBy}[]
  rejected: ClaimSummary[]
  retracted: ClaimSummary[]
  glossaryTerms: {term: DisplayText, claims: ClaimRef[]}[]
  authorial: ClaimSummary[]
  signed: ClaimSummary[]
  signedPlan?: {plan: Ulid, decision: SettledBy}
  webSources: {source: SourceId, title: DisplayText, url: string, host: string, fetchedAt: Timestamp}[]

ReleaseSummary
  release: Ulid
  state: ReleaseState
  documentHash: Sha256
  gatedAt?: Timestamp
  validUntil?: Timestamp
  signedAt?: Timestamp
  received?: Received

Render
  document: Slug
  branch: Ulid
  documentHash: Sha256
  cursor: Cursor
  omittedTotal?: Count
  sections: {section: Slug, heading: RenderedClaim, omitted: (ClaimState & {paragraph: Count, before?: Count})[], paragraphs: {claims: RenderedClaim[]}[]}[]

RenderSegment
  style: "model_text" | "query" | "quote" | "value" | "cite" | "absence" | "kernel_mark" | "status"
  text: DisplayText
  evidence?: Ulid

RenderedClaim = ClaimState & {segments: RenderSegment[]}

RestoreRequest = {path: ProjectPath, blob: BlobName, expected: Sha256 | null}

Role = "generator" | "colleague" | "extractor" | "checker" | "auditor"

RoleBinding =
  LlmBinding
    method: "llm"
    provider: string
    model: string
    family: string
    endpoint: "local" | "remote"
  | MinicheckBinding
    method: "minicheck"
    model: string
    revision: string
    weights: Sha256
  | NoBinding
    method: "none"

RoleChoice =
  NoModel
    use: "none"
  | MinicheckChoice
    use: "minicheck"
  | EntryChoice
    use: "entry"
    entry: string
  | ServiceChoice
    use: "service"
    service: string
    model: ModelName
    address?: ModelAddress
    keyVariable?: KeyVariable
  | AddressChoice
    use: "address"
    address: ModelAddress
    provider: "anthropic" | "openai-chat" | "openai-responses" | "gemini"
    model: ModelName
    keyVariable?: KeyVariable

RoleChoices
  generator?: RoleChoice
  colleague?: RoleChoice
  extractor?: RoleChoice
  checker?: RoleChoice
  auditor?: RoleChoice

RoleSetting = {state: "set" | "disabled" | "never_set", entry?: string, binding?: RoleBinding}

RoleUsage
  role: Role
  calls: Count
  input: Count
  output: Count
  cacheRead: Count
  cacheWrite: Count
  costUsd: DecimalString | null
  unknownCalls: Count

Roles
  generator: RoleBinding
  colleague?: RoleBinding
  extractor: RoleBinding
  checker: RoleBinding
  auditor: RoleBinding

RunMatch = {run: Ulid, command: DisplayText, exit?: integer, offset: Count}

Sandbox
  active: boolean
  kind: "sandbox-exec" | "bwrap" | "none"
  version?: string
  reason?: "not_installed" | "self_test_failed" | "unsupported_system"

Search =
  SearchSummary
  &
    cursor: Cursor
    results: {handle: Handle, source?: SourceId, url?: string, host?: string, title: DisplayText, authors?: DisplayText[], year?: Count, opened: boolean}[]

SearchPage = {items: SearchSummary[], nextPage: NextPage, cursor: Cursor}

SearchSummary
  trace: Ulid
  handle: Handle
  session: Ulid
  at: Timestamp
  query: DisplayText
  registries: {registry: RegistryName, outcome: "ok" | "undetermined", count?: Count, reason?: string}[]
  limits?: {name: string, value: DisplayText}[]
  web: boolean
  opened: Count

SentText = "conversation" | "draft" | "source_texts" | "work_files" | "plan_question" | "sentences"

ServerStatus
  state: "starting" | "ready" | "read_only" | "stopping"
  reason?: "write_failed" | "storage_full" | "ledger_corrupt" | "ledger_replaced" | "lock_lost" | "project_moved" | "project_gone"
  progress?: {done: Count, total: Count}
  warnings: {code: "sandbox_unavailable" | "durability_os" | "folder_not_private" | "synced_folder" | "restart_needed" | "disk_low" | "server_busy" | "index_rebuilding" | "worker_unavailable" | "provider_unreachable" | "clock_behind" | "log_unwritable", message: string}[]
  upstreams: {name: string, kind: "provider" | "registry" | "web_search", state: "throttled" | "unreachable" | "offline", until?: Timestamp}[]

Service
  service: string
  name: string
  connection: ModelConnection
  host?: string
  state: ServiceState
  askedAt?: Timestamp
  setUp: SetUp
  pays: Payment
  passesOn: boolean
  address: "fixed" | "optional" | "required"
  checked: {how: "live" | "recorded" | "documentation", date: Day, sources: CatalogueLink[]}
  terms: ServiceTerms[]
  modelsFrom: "catalogue" | "service"
  models: ServiceModel[]

ServiceAsked = CommandResult & {service: Service}

ServiceList = {services: Service[], suggestions: {role: Role, service: string, model: string, message: string}[]}

ServiceMessage
  kind: "service_message"
  seq: Count
  at: Timestamp
  input: Ulid
  origin: "gate" | "checker_result" | "plan_confirmed" | "escalation_answer" | "revision_request" | "web_candidates" | "workspace_changed" | "agent"
  from?: {provider: string, model: string, family: string}
  text: DisplayText

ServiceModel
  model: string
  name: string
  family: string
  known: boolean
  runsOn?: "this_computer" | "elsewhere" | "unknown"
  contextWindow?: Count
  maxOutput?: Count
  tools: boolean
  structuredOutput: "schema" | "tool" | "prompt" | "none"
  price: ModelPrice
  fits: {generator: ModelFit, colleague?: ModelFit, extractor: ModelFit, checker: ModelFit, auditor: ModelFit}

ServiceState = "ready" | "not_checked" | "key_missing" | "key_refused" | "no_credit" | "address_missing" | "not_installed" | "does_not_run" | "unsupported_version" | "signed_out" | "not_isolated" | "not_running" | "no_answer" | "unreachable"

ServiceTerms
  plan: "free" | "paid" | "any"
  training: "yes" | "no" | "opt_out" | "opt_in" | "unknown"
  humanReview: "yes" | "no" | "unknown"
  note: string
  source: CatalogueLink
  date: Day

Session =
  SessionSummary
  &
    cursor: Cursor
    turn?: Ulid
    steps: {used: Count, limit: Count}
    autoConfirmPlan: boolean
    awaiting: AwaitingPlan | AwaitingEscalation | AwaitingQuery | null
    waiting?: Waiting
    pendingInputs: PendingInput[]
    pendingChecks: Count
    live: LiveText | null
    roles: Roles
    tools: string[]
    sandbox: Sandbox
    usage: RoleUsage[]

SessionActivity
  session: Ulid
  state: "running" | "idle" | "paused" | "ended"
  pausedFor?: PauseReason
  turn?: Ulid
  waiting?: Waiting
  steps: {used: Count, limit: Count}
  unreadInputs: Count
  pendingChecks: Count

SessionChanged = CommandResult & {session: SessionSummary}

SessionFrame = {event: "session", data: SessionActivity}

SessionItem = UserMessage | AgentMessage | ServiceMessage | ToolCall | PlanItem | EscalationItem | PauseItem | EpochItem

SessionItemPage = {items: SessionItem[], nextPage: NextPage, cursor: Cursor}

SessionPage = {items: SessionSummary[], nextPage: NextPage, cursor: Cursor}

SessionStarted = CommandResult & {session: Session}

SessionSummary
  session: Ulid
  document: Slug
  branch: Ulid
  state: "running" | "idle" | "paused" | "ended"
  pausedFor?: PauseReason
  startedAt: Timestamp
  endedAt?: Timestamp
  continues?: Ulid
  askedBy?: {session: Ulid, invocation: Ulid}

SetUp = {keyVariable?: string, page?: CatalogueLink, command?: string}

Settings = {cursor: Cursor, revision?: Sha256, file: SettingsFile, setup: ModelSetup}

SettingsApplied = CommandResult & {settings: Settings}

SettingsApproval = {revision: Sha256, roles?: RoleChoices, consent: Sha256}

SettingsFile
  state: "in_force" | "edited" | "invalid" | "unreadable"
  edited: string[]
  needsRestart: string[]
  fields?: {path: string, problem: string}[]

SettingsPreview =
  CommandResult
  &
    revision: Sha256
    consent?: Sha256
    changes: {name: string, value?: DisplayText, was?: DisplayText, by: "choice" | "file", reportedBy?: string}[]
    setup: ModelSetup
    destinations: Destination[]
    sessions: {session: Ulid, document: Slug, roles: Role[]}[]

SettingsProblem
  role?: Role
  entry?: string
  code: "key_missing" | "key_refused" | "no_credit" | "address_missing" | "not_installed" | "does_not_run" | "unsupported_version" | "signed_out" | "not_isolated" | "not_running" | "no_answer" | "unreachable" | "unknown_model" | "no_tools" | "no_structured_output" | "small_context" | "terms_forbid" | "unencrypted" | "minicheck_missing" | "file_not_editable"
  blocks: boolean
  message: string
  setUp?: SetUp

SettingsRequest = {revision: Sha256, roles?: RoleChoices}

SettledBy
  event: Ulid
  by: {username: string, display?: DisplayText}
  at: Timestamp
  reason?: DisplayText
  received?: Received

Sha256 = string

ShellRun
  run: Ulid
  session: Ulid
  command: DisplayText
  dir: ProjectPath
  startedAt: Timestamp
  state: "running" | "exited" | "timed_out" | "killed" | "interrupted"
  exit?: integer
  signal?: string
  durationMs?: Count
  changed: ProjectPath[]
  changesOmitted?: Count
  leftovers?: Count
  stdout?: OutputHead
  stderr?: OutputHead
  truncated?: boolean

ShellRunPage = {items: ShellRun[], nextPage: NextPage, cursor: Cursor}

SignRequest = {documentHash: Sha256, basis: Sha256}

Slug = string

Source =
  SourceSummary
  &
    cursor: Cursor
    aliases: SourceId[]
    mergedInto?: SourceId
    url?: string
    host?: string
    snapshots: {snapshot: Sha256, readAs: ReadAs, origin: string, access: AccessLevel, contentType: string, bytes: Count, fetchedAt: Timestamp, fragments: Count, firstFragment?: Ulid, degraded?: "no_open_access" | "extraction_failed" | "js_required" | "unreachable", failure?: ExtractionFailure, hidden?: {elements: Count, chars: Count}}[]
    checks: CheckView[]

SourceCheckCode = "D-ID" | "D-SNAPSHOT-ID" | "D-RETRACT" | "D-WEB-ID"

SourceId = string

SourceLine
  source: SourceId
  title: DisplayText
  authors: DisplayText[]
  moreAuthors: boolean
  year?: Count
  access: AccessLevel
  readAs?: ReadAs
  readVersion?: "published" | "accepted" | "preprint" | "unknown"
  identity: CheckState
  integrity: IntegrityState
  web: boolean

SourcePage = {items: SourceSummary[], nextPage: NextPage, total: Count, cursor: Cursor}

SourceSummary = SourceLine & {license: string | null, redistributable: boolean, bibkey?: string, citedBy: Count}

StatusFrame = {event: "status", data: ServerStatus}

StatusVector
  binding: {state: VerdictOrPending, problems: CheckView[]}
  source: CheckView[]
  checker: VerifierResult | null
  auditor: VerifierResult | null
  human: DecisionView | null

StreamFrame = LedgerFrame | HelloFrame | CaughtUpFrame | BehindFrame | HeartbeatFrame | ByeFrame | DeltaFrame | ProgressFrame | SessionFrame | JobFrame | StatusFrame

SupportIssue = "none" | "number" | "direction" | "scope" | "population" | "modality" | "causality" | "attribution" | "other"

TextMark = {start: Count, end: Count, kind: "number" | "citation" | "quote"}

Timestamp = string

ToolCall
  kind: "tool_call"
  seq: Count
  at: Timestamp
  invocation: Ulid
  call: Ulid
  tool: DisplayText
  state: "running" | "completed" | "failed" | "denied" | "interrupted"
  reason?: string
  durationMs?: Count
  summary: WorkText
  refs: ToolRefs
  diagnostics?: ClaimDiagnostic[]
  exit?: integer
  changed?: ProjectPath[]

ToolRefs
  trace?: Ulid
  source?: SourceId
  run?: Ulid
  plan?: Ulid
  escalation?: Ulid
  path?: ProjectPath
  session?: Ulid
  claims?: ClaimRef[]

Ulid = string

UserMessage
  kind: "user_message"
  seq: Count
  at: Timestamp
  input: Ulid
  mode: "queue" | "steer"
  text: DisplayText
  delivered: boolean
  received?: Received

VerbatimText = string

Verdict = "pass" | "fail" | "inconclusive"

VerdictOrPending = "pass" | "fail" | "inconclusive" | "pending"

Verification
  file: ProjectPath
  exit: 0 | 1 | 2
  steps: {step: string, outcome: "passed" | "failed" | "consistency_only" | "not_applicable", reason?: string}[]
  assurance: {id: string, status: "full" | "consistency" | "not_checked", reason?: string}[]

VerifierIdentity
  method: "llm" | "minicheck"
  provider?: string
  model: string
  family?: string
  familyDeclared?: boolean
  relation?: "different" | "same" | "unknown"

VerifierResult
  check?: Ulid
  state: VerdictOrPending
  reason?: CheckReason
  issue?: SupportIssue
  score?: DecimalString
  identity: VerifierIdentity
  current: boolean
  others?: Count
  at?: Timestamp

VerifyRequest = {file: ProjectPath, online?: boolean}

Version = integer

Waiting
  on: "provider" | "registry" | "slot" | "checks" | "job" | "colleague"
  name?: string
  job?: Ulid
  until?: Timestamp
  attempt?: Version

WebUrls = {document: Slug, urls: string[]}

WebUrlsAdded =
  CommandResult
  &
    results: {url: string, accepted: boolean, handle?: Handle, kind?: "web" | "work", reason?: "invalid_url" | "address_not_public" | "blocked_domain" | "port_not_allowed"}[]

WorkText = {channel: "work", verified: false, text: DisplayText, marks: TextMark[], truncated: boolean, blob?: BlobName}

WorkspaceFile
  path: ProjectPath
  kind: "file" | "directory" | "symlink" | "other"
  bytes?: Count
  sha256?: Sha256
  changedBy?: "agent_tool" | "shell" | "human" | "unknown"
  changedSeq?: Count

WorkspaceHistory = {path: ProjectPath, versions: WorkspaceVersion[], cursor: Cursor}

WorkspaceRestored = CommandResult & {file: WorkspaceFile}

WorkspaceTree = {files: WorkspaceFile[], truncated: boolean, cursor: Cursor}

WorkspaceVersion
  seq: Count
  at: Timestamp
  blob: BlobName | null
  by: "ws_write" | "ws_edit" | "restore" | "shell" | "interrupted_run" | "unknown"
  run?: Ulid
```

The fields of the events are in `events.md`, section 8.
