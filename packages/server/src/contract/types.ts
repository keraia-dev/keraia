// SPDX-License-Identifier: AGPL-3.0-only
// Generated from docs/api/openapi.yaml by "bun run generate" in packages/server. Do not edit.

import type * as Shared from "@keraia/schema";

declare const clean: unique symbol;

/** What a client sends has not been cleaned, whatever type the contract gives it in answers. */
export type Raw<T> = T extends DisplayText ? string : T extends object ? { [K in keyof T]: Raw<T[K]> } : T;

/** 26 characters of Crockford base32. */
export type Ulid = Shared.Ulid;

export type Sha256 = Shared.Sha256;

/** Short name the kernel issued to the model. `s:` source, `e:` fragment, `q:` search, `c:` claim. For display; requests use IDs. */
export type Handle = Shared.Handle;

/** UTC, milliseconds. For display only: order by `seq`, never by time. */
export type Timestamp = Shared.Timestamp;

export type Count = number;

export type Version = number;

/** Decimal string. The API has no floating point numbers. */
export type Probability = Shared.Probability;

export type DecimalString = Shared.DecimalString;

export type Slug = Shared.Slug;

/** Canonical ID of a work, for example `doi:10.5555/example.1`, `arxiv:0000.00001`, `file:sha256:…`, `url:https://…`. Contains `/` and `:`; percent-encode it once when it is a path segment. */
export type SourceId = Shared.SourceId;

/** What exactly was read, for example `arxiv:0000.00001v2`. */
export type ReadAs = Shared.ReadAs;

export type RegistryName = Shared.RegistryName;

/** Position in the ledger: `<seq>.<first 16 hex digits of the hash of that event>`. A client may read `seq` from it to compare two positions. The hash part lets the server notice that the client followed another history. */
export type Cursor = string;

/** Opaque. Pass it back unchanged. */
export type PageToken = string;

/** Relative to the project folder, `/` as separator. The name is spelled as the folder lists it. File names may contain control characters: escape before printing. */
export type ProjectPath = string;

/** Name of stored bytes for `getBlob`. For private content (messages, files and output of the agent) it is not the hash of that content, so never compare it with a file. Fields named `sha256` are the hash of the content itself. */
export type BlobName = Sha256;

/** True for something recorded before this ledger was accepted on this machine (README.md section 3.4). The user name in it may equal that of the present user and proves nothing. Mark it, and do not show it as an act of the person at the keyboard. */
export type Received = boolean;

/** Text cleaned for display. The server replaced every forbidden code point, every status glyph and the brackets of look-alike labels (see `Capabilities.text`) by U+FFFD, one for one, so offsets stay valid. The client cleans it again. The annotation `x-keraia-origin` on the property says who wrote the text. */
export type DisplayText = string & { readonly [clean]: true };

/** Exact code points, not cleaned, because changing them would break a hash or a quotation. The client must make control and direction characters visible before printing. */
export type VerbatimText = string;

export type TextMark = {
  start: Count;
  end: Count;
  /** What the linter found: something that looks like a fact, a reference or a quotation and is bound to nothing. */
  kind: "number" | "citation" | "quote";
};

/** Text of the work channel. Always unverified. The two constants cannot take another value; a client that draws this text without the unverified style breaks the contract. */
export type WorkText = {
  channel: "work";
  verified: false;
  text: DisplayText;
  /** Offsets in Unicode code points of `text`. */
  marks: readonly (TextMark)[];
  /** True when `text` is only the beginning; the whole text is `blob`. */
  truncated: boolean;
  blob?: BlobName;
};

export type Verdict = Shared.Verdict;

/** `pending` is an API value: the check has not finished. It never means that there is no problem. */
export type VerdictOrPending = "pass" | "fail" | "inconclusive" | "pending";

export type SourceCheckCode = Shared.SourceCheckCode;

export type CheckCode = Shared.CheckCode;

/** `cut_sentence`: the quotation is not certainly made of whole sentences of its source, or the source is known only by its record in a registry. `out_of_context`: the auditor sees that the text around a quotation takes it back or gives it another meaning. `number_typed`, `own_data`: see `NumberOrigin`. */
export type CheckReason = Shared.CheckReason;

export type SupportIssue = Shared.SupportIssue;

/** `replaced`: the retracted article has a corrected version in its place. `out_of_context`: a verdict of the auditor against a quotation stands. Its words are exact, so its label stays `verified` by `D`. `points_back`: a quotation begins with a word such as "it", "both" or "however", which means something in a sentence that the reader does not see. `number_typed`, `own_data`: a number of the author has this origin (see `NumberOrigin`). `unit_differs`: a number of the statement stands in its source only with another unit, or only with none, such as "20%" out of "top-20". It blocks nothing, because a table may have its percent sign in the head. */
export type Flag = Shared.Flag;

/** Origins of a number that no data vouch for. A person who signs has to know them. */
export type OwnNumbers = Shared.OwnNumbers;

/** What the ledger knows of a number of the author. `number_typed`: the agent had written it into a command or a file before any command printed it, so that an output has it proves nothing. `own_data`: when commands printed it, `work/` held nothing but what the agent had made, so its data are the agent's own, for example those of a simulation. `number_not_in_run`: no command has printed it. `number_in_run`: a command has printed it, and neither of the first two holds. */
export type NumberOrigin = "number_typed" | "own_data" | "number_not_in_run" | "number_in_run";

/** The five labels of `Label` in packages/schema plus `pending`, which means that a required check has not finished. Computed by the kernel. A client never computes a label and treats an unknown value as `unverified`. */
export type ClaimLabel = "verified" | "rejected" | "unverified" | "accepted_unverified" | "authorial" | "pending";

/** Class of the evidence behind the label: deterministic check, model verdict, human decision. Always present for `verified` and `rejected`. */
export type LabelBy = "D" | "M" | "H";

/** `unsigned_absence`: a statement that a search found nothing, which nobody has signed. Only a decision on the claim resolves it. `unsigned_plan`: no person has read the title of the document in a plan, or the policy wants a signature under the plan. `document_empty`: nothing is left in the document besides titles. Its `resolve` is `write`. `disputed_quote`: a quotation has the flag `out_of_context`, and nobody has signed against that verdict (README.md section 6.7). */
export type ObligationCode = Shared.ObligationCode;

export type AccessLevel = Shared.AccessLevel;

export type ClaimKind = Shared.ClaimKind;

export type ClaimLifecycle = "active" | "retracted" | "parked" | "escalated";

export type Profile = Shared.Profile;

export type Role = Shared.Role;

/** `context_too_small`: the conversation does not fit into the model, also after a fresh start from a digest. `output_truncated`: several answers in a row reached the length limit. */
export type PauseReason = "refusal" | "escalation" | "plan_confirmation" | "query_confirmation" | "step_limit" | "provider_error" | "restart" | "user" | "context_too_small" | "output_truncated";

/** `authorial`: a sentence or a section title without a source and without a number. `authorial_digits`: one with a number. Each needs the signature of a person before a release, and no setting changes that. There can be many: tui-guide.md section 6.7 says how to show them. `absence`: a statement that a search found nothing. It needs a signature, too, and `traces` of the item has the searches. `auditor_rejected`: also a quotation with the flag `out_of_context`. */
export type QueueKind = "inference" | "authorial_digits" | "authorial" | "absence" | "auditor_rejected" | "inconclusive" | "verifier_disagreement" | "parked" | "retried" | "post_audit_revision" | "flag" | "source_check" | "sample";

export type ExtractionFailure = Shared.ExtractionFailure;

/** Who caused an event. The server sets it; no request has a field for it. */
export type Actor = ({
  kind: "kernel";
  version: string;
} | {
  kind: "model";
  role: Role;
  provider: string;
  /** As the provider named it in its answer. */
  model: string;
  family: string;
} | {
  kind: "human";
  username: string;
  display?: string;
} | {
  kind: "tool";
  name: string;
  version: string;
});

/** The ULID stays the same across versions, so it never identifies a version alone. */
export type ClaimRef = {
  claim: Ulid;
  version: Version;
};

export type RoleBinding = ({
  method: "llm";
  provider: string;
  model: string;
  family: string;
  /** The address itself is private and never leaves the server. */
  endpoint: "local" | "remote";
} | {
  method: "minicheck";
  model: string;
  revision: string;
  weights: Sha256;
} | {
  method: "none";
});

export type Roles = {
  generator: RoleBinding;
  /** The model that the generator may ask. Absent where none is named. */
  colleague?: RoleBinding;
  extractor: RoleBinding;
  checker: RoleBinding;
  auditor: RoleBinding;
};

export type Sandbox = {
  active: boolean;
  kind: "sandbox-exec" | "bwrap" | "none";
  version?: string;
  /** Why there is none. Only in `getCapabilities`. */
  reason?: "not_installed" | "self_test_failed" | "unsupported_system";
};

/** Why work stands still although nothing failed. A throttled provider or registry shows here and never as an HTTP 429 of this API. */
export type Waiting = {
  on: "provider" | "registry" | "slot" | "checks" | "job" | "colleague";
  /** Provider or registry. For `colleague` the model that was asked. */
  name?: string;
  /** `job`: the running job whose results are needed, for example an audit that was started by hand before the gate. */
  job?: Ulid;
  until?: Timestamp;
  attempt?: Version;
};

export type CheckState = {
  state: VerdictOrPending;
  reason?: CheckReason;
};

export type ErrorCode = "invalid_request" | "invalid_cursor" | "idempotency_key_invalid" | "token_required" | "client_header_required" | "origin_refused" | "blob_not_served" | "not_found" | "blob_missing" | "method_not_allowed" | "command_in_progress" | "history_diverged" | "version_conflict" | "decision_conflict" | "claim_not_active" | "plan_superseded" | "plan_already_confirmed" | "slug_taken" | "session_active" | "session_ended" | "session_busy" | "settings_changed" | "already_answered" | "branch_changed" | "content_changed" | "workspace_busy" | "output_modified" | "output_blocked" | "nothing_submitted" | "release_not_ready" | "release_stale" | "release_already_signed" | "consent_changed" | "job_conflict" | "payload_too_large" | "unsupported_media_type" | "range_not_satisfiable" | "bad_host" | "idempotency_key_reused" | "claim_checks_failed" | "decision_not_allowed" | "single_decision_required" | "not_branchable" | "not_configured" | "settings_invalid" | "path_refused" | "too_many_streams" | "too_many_jobs" | "input_queue_full" | "internal" | "blob_corrupt" | "not_implemented" | "starting" | "stopping" | "read_only" | "overloaded" | "outcome_unknown";

export type Error = {
  error: {
    code: ErrorCode;
    /** One English sentence for a person. Not for parsing. Contains no text from models, sources or files, and no private value. */
    message: string;
    /** What became of the command. `no`: nothing with this key is recorded, by any attempt. `not_by_this_attempt`: this attempt did nothing; about earlier ones the server did not look or cannot tell. `unknown`: this attempt may have been recorded. Always `no` for a GET. README.md section 4.2 says what follows for a client. */
    applied: "no" | "not_by_this_attempt" | "unknown";
    requestId: Ulid;
    /** The header `Retry-After` has the same in whole seconds, rounded up. */
    retryAfterMs?: Count;
    details?: ErrorDetails;
  };
};

/** What a client can act on. The codes that carry a field are named with it; README.md section 9 has the list by code. */
export type ErrorDetails = {
  /** `invalid_request`, `settings_invalid`. */
  fields?: readonly ({
    /** JSON pointer into the body, or the name of a parameter or of a setting. */
    path: string;
    problem: string;
  })[];
  /** `starting`: events checked. */
  done?: Count;
  /** `starting`: events in the file. */
  total?: Count;
  /** `history_diverged`: present end of the ledger. */
  head?: Cursor;
  /** `version_conflict`, `claim_not_active`: the claim now. */
  current?: ClaimState;
  /** `decision_conflict`: every decision that does not match, by its index in the request. */
  conflicts?: readonly ({
    index: Count;
    /** `against_mismatch`: a negative verdict of the auditor counts that the request does not name in `against`, or it names one that does not count. Show the verdict and ask again. `origins_mismatch`: the request does not name in `origins` where the numbers of the claim come from. Show that and ask again. */
    code: "version_conflict" | "basis_changed" | "against_mismatch" | "origins_mismatch" | "already_decided" | "claim_not_active";
    /** Absent for an acknowledgement. */
    current?: ClaimState;
    /** `already_decided`: the decision in force. Name its `event` in `replaces` to change it. */
    decision?: DecisionView;
  })[];
  /** `claim_checks_failed`. */
  problems?: readonly ({
    code: CheckCode;
    verdict: Verdict;
    reason: CheckReason;
  })[];
  /** `plan_superseded`: the latest version. `plan_already_confirmed`: the plan in force. */
  plan?: Ulid;
  /** `session_active`, `session_busy`: the session in the way. */
  session?: Ulid;
  /** `already_answered`. */
  answer?: DisplayText;
  /** `branch_changed`: the active branch. */
  branch?: Ulid;
  /** `content_changed`: hash of the content of the file now, for keraia.toml its new `Settings.revision`. Absent when there is no file. */
  sha256?: Sha256;
  /** `output_modified`, `output_blocked`. */
  files?: readonly (ProjectPath)[];
  /** `release_stale`: as in `Release`. */
  staleReason?: string;
  /** `consent_changed`: hash of the present list, or of the present preview of settings; absent when that cannot be applied. Show the new one before sending it. */
  consent?: Sha256;
  /** `job_conflict`: the job in the way. */
  job?: Ulid;
  /** `single_decision_required`: the kind that goes one per request. */
  decision?: string;
  /** `payload_too_large`, `too_many_streams`, `too_many_jobs`, `input_queue_full`: the limit that was reached. */
  limit?: Count;
  /** `not_configured`: the missing key in keraia.toml, or the setting that names a variable without a value. */
  setting?: string;
  /** `settings_changed`: names of the settings, prompts or programs that differ from those of the session. Names only. */
  changed?: readonly (string)[];
};

export type CheckTarget = (ClaimRef | {
  source: SourceId;
  snapshot?: Sha256;
} | {
  snapshot: Sha256;
} | {
  document: Sha256;
} | {
  file: Sha256;
});

export type CommandResult = {
  /** False when the requested state already held and nothing was recorded. */
  changed: boolean;
  /** Ledger position after the command. Every later read includes it. Everything else in the answer is as of this position. */
  cursor: Cursor;
  /** Only in `read_only`, for a stop that took effect and could not be written down. The next start closes what is open. */
  recorded?: false;
};

export type CommandOutcome = {
  /** `recorded`: the command is in the ledger, up to `cursor`. `not_recorded`: it is not, and this key can no longer change that. A command that had nothing to change is not recorded either, and neither is one that never records anything, such as `verifyBundle`. `unknown`: the server cannot tell yet, because the command is still running, because its job has not recorded anything so far, or because the server is `read_only`. In the last case ask again when it has been restarted, so when `hello.instance` has changed. */
  state: "recorded" | "not_recorded" | "unknown";
  /** For `recorded`: last event of the command. */
  cursor?: Cursor;
  /** For `recorded`: when. */
  at?: Timestamp;
};

export type ServerStatus = {
  state: "starting" | "ready" | "read_only" | "stopping";
  /** Present for `read_only`, which ends only with a restart, also after a full disk. `project_gone` covers a volume that was removed. */
  reason?: "write_failed" | "storage_full" | "ledger_corrupt" | "ledger_replaced" | "lock_lost" | "project_moved" | "project_gone";
  /** While `starting`: events checked and events in the file. */
  progress?: {
    done: Count;
    total: Count;
  };
  warnings: readonly ({
    /** `clock_behind`: the clock of this computer shows a time before the last event, so what is recorded now, a signature included, gets a wrong time. `log_unwritable`: the server goes on, but nobody will find a `requestId` in its log. */
    code: "sandbox_unavailable" | "durability_os" | "folder_not_private" | "synced_folder" | "restart_needed" | "disk_low" | "server_busy" | "index_rebuilding" | "worker_unavailable" | "provider_unreachable" | "clock_behind" | "log_unwritable";
    message: string;
  })[];
  /** Providers and registries that are not simply available. Empty when all is well. */
  upstreams: readonly ({
    name: string;
    kind: "provider" | "registry" | "web_search";
    state: "throttled" | "unreachable" | "offline";
    until?: Timestamp;
  })[];
};

export type Health = {
  status: ServerStatus;
  version: string;
  api: ApiVersion;
  projection: ProjectionVersion;
  /** New for every server process. When it changes, live text and job progress held by the client are void. */
  instance: Ulid;
  pid: Count;
  startedAt: Timestamp;
  /** Absent while `starting`. */
  project?: {
    /** ID of event 0. */
    project: Ulid;
    name: DisplayText;
    /** Canonical path of the project folder. Compare it with your own before trusting the socket. */
    root: string;
  };
  ledger?: {
    events: Count;
    bytes: Count;
    format: string;
    /** What a commit reaches before it is acknowledged: the storage device, or only the operating system, in which case a power cut can lose the last events. */
    durability: "device" | "os";
  };
};

/** Opaque. Stands for the rules by which this server computes labels, checks and the render model. When it changes, every projection the client holds is void; the cursor is not. */
export type ProjectionVersion = string;

export type ApiVersion = {
  major: Version;
  minor: Count;
  stability: "preview" | "stable";
};

export type Capabilities = {
  version: string;
  api: ApiVersion;
  /** `operationId` of every operation this server implements. Hide a feature whose operation is missing. */
  operations: readonly (string)[];
  deprecated: readonly ({
    operation: string;
    removeIn: string;
    use?: string;
  })[];
  authentication: "none" | "token";
  /** Tools a new session would give the generator. */
  tools: readonly (string)[];
  sandbox: Sandbox;
  webSearch: "none" | "searxng" | "brave";
  /** Use these values; do not hard-code the ones in the documentation. */
  limits: {
    requestBodyBytes: Count;
    inputTextBytes: Count;
    bibliographyBytes: Count;
    pageSize: Count;
    pageSizeMax: Count;
    decisionsPerRequest: Count;
    streams: Count;
    jobsRunning: Count;
    jobsQueued: Count;
    sessionsRunning: Count;
    pendingInputs: Count;
    frameBytes: Count;
    heartbeatMs: Count;
  };
  text: {
    /** Code points the server replaces and the client replaces again, as `U+202E` or ranges `U+0080..U+009F`. README.md section 4.5 has the list. */
    replaced: readonly (string)[];
    /** Characters reserved for status marks. The server replaces them in every `DisplayText` except in segments of the styles `kernel_mark` and `status`. */
    statusGlyphs: readonly (string)[];
    /** Words that name a label. Where one of them is followed by `[D]`, `[M]` or `[H]`, the two brackets are replaced as well, in the same texts. README.md section 4.5 has the exact rule. */
    statusWords: readonly (string)[];
  };
};

export type Project = {
  project: Ulid;
  name: DisplayText;
  language: string;
  cursor: Cursor;
  /** Where the last recorded action of a person belongs: what they wrote, answered, decided, edited or signed. Open this after the start. Absent before the first one. Reading leaves no trace in the ledger, so something that was only looked at does not count. Meant for the start: no event says that it has changed. */
  lastUsed?: {
    /** `getDocument` answers `not_found` as long as no plan is confirmed. */
    document: Slug;
    /** The session of that action. For an action on the document itself the last session of its active branch. It can have ended. */
    session: Ulid;
  };
  /** Bindings a new session would use. */
  roles: Roles;
  tools: readonly (string)[];
  webSearch: "none" | "searxng" | "brave";
  confirmQueries: boolean;
  /** The policy in force for new sessions and gates. */
  policy: {
    /** Hash of the policy as recorded in `policy.recorded`. */
    hash: Sha256;
    /** Keys that policy.toml does not have, so the kernel uses its own value. Name them to the human. */
    filledIn: readonly (string)[];
    /** Present when policy.toml was changed and is not valid. The recorded policy stays in force; new sessions and gates answer `settings_invalid` until the file is corrected. */
    refused?: {
      /** Name of the key. */
      path: string;
      problem: string;
    };
  };
  /** Present when the human accepted a ledger that was not written on this machine, or was changed elsewhere. */
  received?: {
    origin: "elsewhere" | "rewritten";
    /** Everything up to here carries `received: true` where a person acted. */
    until: Cursor;
  };
  glossary: readonly (DisplayText)[];
  /** Number of documents; list them with `listDocuments`. */
  documents: Count;
  /** Sessions that have not ended. */
  sessions: readonly (SessionSummary)[];
  /** Queued and running jobs, without results. */
  jobs: readonly (Job)[];
  queue: {
    open: Count;
    /** Items of priority 1 and 2. */
    urgent: Count;
  };
  usage: readonly (RoleUsage)[];
};

/** What one role has used. There is a row for `colleague` only if one was used. The usage of a session includes its conversations. */
export type RoleUsage = {
  role: Role;
  calls: Count;
  input: Count;
  output: Count;
  cacheRead: Count;
  cacheWrite: Count;
  /** Null when no price is configured. */
  costUsd: (DecimalString | null);
  /** Calls whose usage the provider did not report, such as aborted ones, and requests that the client of a vendor sent by itself. They are not counted as zero. */
  unknownCalls: Count;
};

/** The ID of an audit or a release gate is the ID of its `audit.started` or `release.started`, so these jobs are found again after a restart. The others are forgotten when the server ends. */
export type Job = {
  job: Ulid;
  /** Rises with every change of the job, also between two events of the ledger. Of two copies the higher one is newer. */
  revision: Version;
  kind: "audit" | "build" | "release_gate" | "release_finish" | "export" | "verify_bundle" | "check_bibliography" | "library_import";
  /** `interrupted`: the server stopped while an audit or a gate ran. Start it again with a new key; finished work is in the ledger and is not repeated. */
  state: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
  document?: Slug;
  createdAt: Timestamp;
  startedAt?: Timestamp;
  endedAt?: Timestamp;
  cancelRequested: boolean;
  progress?: {
    /** For display, for example `checking claims`. */
    phase: string;
    done: Count;
    total?: Count;
    waiting?: Waiting;
  };
  error?: {
    code: string;
    message: string;
  };
  result?: JobResult;
};

/** The field named by the kind of the job; `release_finish` has `bundle` and `notWritten`. Present only when `state` is `succeeded` and only in `getJob`. */
export type JobResult = {
  audit?: AuditSummary;
  build?: Build;
  /** For `release_gate`: read the outcome with `getRelease`. */
  release?: Ulid;
  /** For `export` and `release_finish`. */
  bundle?: Bundle;
  /** For `release_finish`: files in `out/` that somebody had edited. They were left alone; the bundle has the signed bytes. */
  notWritten?: readonly (ProjectPath)[];
  verification?: Verification;
  bibliography?: BibliographyReport;
  import?: ImportReport;
};

export type AuditSummary = {
  audit: Ulid;
  document: Slug;
  trigger: "submit" | "release_gate" | "manual";
  state: "running" | "completed" | "aborted";
  startedAt: Timestamp;
  endedAt?: Timestamp;
  auditor: VerifierIdentity;
  verdicts: {
    pass: Count;
    fail: Count;
    inconclusive: Count;
  };
  /** Results that are inconclusive because of a timeout or a provider error. Another audit asks for these again, and only for these. */
  repeatable: Count;
  probes: ProbeResult;
  /** Honest statements that were mixed in as well, and how many of them the auditor rejected all the same. One that rejects most of them rejects everything, and then the share of errors that it caught says nothing. Absent while the audit runs, and if there were none. */
  controls?: {
    total: Count;
    failed: Count;
  };
  /** Of the paraphrases the checker passed, how many the auditor failed. */
  gap: {
    checkerPassed: Count;
    auditorFailed: Count;
  };
};

/** Sensitivity to synthetic distortions, not an error rate on real claims. Show it with those words. `rate`, `low` and `high` are null when `total` is 0. */
export type ProbeResult = {
  total: Count;
  caught: Count;
  rate: (Probability | null);
  low: (Probability | null);
  high: (Probability | null);
};

export type Build = {
  build: Ulid;
  document: Slug;
  profile: Profile;
  targets: readonly ("review" | "clean")[];
  documentHash: Sha256;
  files: readonly (FileRef)[];
  /** Claims left out of `clean`. */
  omitted: Count;
  pdf?: {
    state: "built" | "no_tex" | "failed";
    path?: ProjectPath;
    sha256?: Sha256;
  };
};

/** `sha256` is the hash of the file, so it can be compared with the file on disk. Built files are not private: the same value is their name for `getBlob`. */
export type FileRef = {
  path: ProjectPath;
  sha256: Sha256;
};

export type Bundle = {
  /** Under `bundles/`. The name of a draft contains `-draft`. */
  file: ProjectPath;
  sha256: Sha256;
  bytes: Count;
  format: string;
  profile: "draft" | "release" | "check-bib";
  document?: Slug;
  release?: Ulid;
  head: Cursor;
  at: Timestamp;
};

export type Verification = {
  file: ProjectPath;
  /** 0: everything checked in full. 1: integrity or a deterministic check is broken. 2: nothing is broken, but some checks need texts the bundle may not carry. Never present 2 as success. */
  exit: 0 | 1 | 2;
  steps: readonly ({
    step: string;
    outcome: "passed" | "failed" | "consistency_only" | "not_applicable";
    reason?: string;
  })[];
  assurance: readonly ({
    /** Entry of `guarantees@1`, for example `G1`. */
    id: string;
    status: "full" | "consistency" | "not_checked";
    reason?: string;
  })[];
};

export type BibliographyReport = {
  name: DisplayText;
  sha256: Sha256;
  counts: {
    pass: Count;
    fail: Count;
    inconclusive: Count;
  };
  entries: readonly ({
    key: DisplayText;
    title: DisplayText;
    verdict: Verdict;
    identity: CheckState;
    integrity: CheckState;
    newerVersion?: SourceId;
    resolved?: SourceId;
  })[];
  /** Parts of the file that could not be read, so nothing in them was checked. After any but `undefined_macro`, entries may be missing from `entries` and `counts`, and a key in `missingKeys` may be defined there. Such a report never says that everything is in order. */
  unread: readonly ({
    code: "malformed" | "unclosed" | "undefined_macro" | "too_long" | "invalid_json" | "invalid_item" | "missing_file" | "encoding" | "no_entries";
    detail: DisplayText;
    line: Count;
  })[];
  /** For `.tex`: keys that are cited and not in the bibliography. */
  missingKeys: readonly (DisplayText)[];
  bundle?: Bundle;
};

export type ImportReport = {
  imported: Count;
  sources: readonly (SourceId)[];
  refused: readonly ({
    path: ProjectPath;
    /** `agent_file`: the agent made or changed it; final. `origin_unknown`: it was last changed while a command of the agent ran, or in a time the ledger cannot account for. */
    reason: "agent_file" | "origin_unknown" | "not_pdf" | "too_large" | "extraction_failed" | "unreadable";
  })[];
  /** What online identification would send, and to whom. Show the whole list before asking for consent. Text of a PDF is never sent. After an import with consent it has what is still open because a registry did not answer, and nothing otherwise. */
  outbound: {
    /** Hash of `items`. Consent is given for exactly this list. */
    consent: Sha256;
    items: readonly ({
      path: ProjectPath;
      service: RegistryName;
      kind: "doi" | "arxiv" | "title";
      value: DisplayText;
    })[];
  };
};

export type SessionSummary = {
  session: Ulid;
  /** Reserved when the session starts. The document itself appears when its first plan is confirmed. */
  document: Slug;
  branch: Ulid;
  state: "running" | "idle" | "paused" | "ended";
  pausedFor?: PauseReason;
  startedAt: Timestamp;
  endedAt?: Timestamp;
  continues?: Ulid;
  /** Only in a conversation: the session whose generator asks, and its call of `ask_colleague` that opened it. */
  askedBy?: {
    session: Ulid;
    invocation: Ulid;
  };
};

export type Session = SessionSummary & {
  cursor: Cursor;
  /** Present while `running`. Names the stretch of work that an abort stops. */
  turn?: Ulid;
  steps: {
    used: Count;
    limit: Count;
  };
  /** True while the kernel would confirm the next plan by itself: chosen when this session was created, for its first plan only, and not inherited by a session that continues it. Show it while it is true. */
  autoConfirmPlan: boolean;
  /** The question that blocks the session, or null. */
  awaiting: (AwaitingPlan | AwaitingEscalation | AwaitingQuery | null);
  waiting?: Waiting;
  /** Recorded messages that no model request contains yet. */
  pendingInputs: readonly (PendingInput)[];
  /** Checker results still outstanding. */
  pendingChecks: Count;
  /** Text of the model call in progress, for a client that joins in the middle. */
  live: (LiveText | null);
  roles: Roles;
  tools: readonly (string)[];
  sandbox: Sandbox;
  usage: readonly (RoleUsage)[];
};

export type AwaitingPlan = {
  kind: "plan";
  plan: Ulid;
};

export type AwaitingEscalation = {
  kind: "escalation";
  escalation: Escalation;
};

export type AwaitingQuery = {
  kind: "query";
  invocation: Ulid;
  provider: string;
  query: WorkText;
};

export type PendingInput = {
  input: Ulid;
  mode: "queue" | "steer";
  receivedAt: Timestamp;
  text: DisplayText;
  /** True for a message from a received ledger. It is never delivered; the person can send the same words as a new message. */
  received?: Received;
};

export type LiveText = {
  call: Ulid;
  attempt: Version;
  /** Code points of `content.text`. The next `delta` of this call and attempt has this `offset`. */
  length: Count;
  content: WorkText;
};

export type Escalation = {
  escalation: Ulid;
  session: Ulid;
  kind: "infeasible" | "no_access" | "decision" | "question";
  message: WorkText;
  /** Written by the model. Choosing one answers the question; it never signs, confirms or overrides anything. */
  options: readonly (WorkText)[];
  claim?: ClaimRef;
  state: "open" | "answered" | "closed";
  raisedAt: Timestamp;
  answer?: DisplayText;
  option?: Count;
};

/** One entry of the conversation. `seq` is that of the event that began it, so an entry keeps its place and can be recognised when the stream delivers that event as well. Draw an unknown kind as a plain line that names it. */
export type SessionItem = (UserMessage | AgentMessage | ServiceMessage | ToolCall | PlanItem | EscalationItem | PauseItem | EpochItem);

export type UserMessage = {
  kind: "user_message";
  seq: Count;
  at: Timestamp;
  input: Ulid;
  mode: "queue" | "steer";
  text: DisplayText;
  /** True once a call to the model contained it (`model.requested.inputs`). If that call fails, the next one contains it again. */
  delivered: boolean;
  received?: Received;
};

export type AgentMessage = {
  kind: "agent_message";
  seq: Count;
  at: Timestamp;
  call: Ulid;
  content: WorkText;
  /** True when the model ended its turn with this text; false for text that came with tool calls. */
  final: boolean;
  /** True when the model reached its length limit in the middle. Not the same as `content.truncated`, where the whole text exists. */
  cut?: boolean;
};

/** A message the kernel sent to the agent. Shown so that the human sees what the agent sees; never drawn as the human's own message. With `origin: agent` it is the question of another model, and `from` says which. Such words are never verified, and no agreement between models is evidence. */
export type ServiceMessage = {
  kind: "service_message";
  seq: Count;
  at: Timestamp;
  input: Ulid;
  origin: "gate" | "checker_result" | "plan_confirmed" | "escalation_answer" | "revision_request" | "web_candidates" | "workspace_changed" | "agent";
  /** Only for `agent`: the model that asks, as it named itself in its answer. */
  from?: {
    provider: string;
    model: string;
    family: string;
  };
  text: DisplayText;
};

export type ToolCall = {
  kind: "tool_call";
  seq: Count;
  at: Timestamp;
  invocation: Ulid;
  call: Ulid;
  /** The name the model gave. It may be one that does not exist. */
  tool: DisplayText;
  state: "running" | "completed" | "failed" | "denied" | "interrupted";
  /** For `failed` and `denied`: the reason from the ledger event. */
  reason?: string;
  durationMs?: Count;
  /** One line for the activity log. It repeats arguments the model wrote, so it is work text. */
  summary: WorkText;
  refs: ToolRefs;
  /** For `write_section` and `revise`. Not in the event `tool.completed`; read the entry again. */
  diagnostics?: readonly (ClaimDiagnostic)[];
  /** For `shell`: exit code. Absent when the command was stopped or ran out of time. */
  exit?: number;
  /** For `shell`: files it changed, at most 20. */
  changed?: readonly (ProjectPath)[];
};

/** What the call produced, as IDs for the other endpoints. */
export type ToolRefs = {
  trace?: Ulid;
  source?: SourceId;
  run?: Ulid;
  plan?: Ulid;
  escalation?: Ulid;
  path?: ProjectPath;
  /** The conversation of an `ask_colleague`, also while the call runs. Read it with `getSession` and `listSessionItems`. */
  session?: Ulid;
  claims?: readonly (ClaimRef)[];
};

export type ClaimDiagnostic = {
  line: Count;
  accepted: boolean;
  claim?: Ulid;
  version?: Version;
  handle?: Handle;
  problems: readonly ({
    code: CheckCode;
    verdict: Verdict;
    reason: CheckReason;
  })[];
};

export type PlanItem = {
  kind: "plan";
  seq: Count;
  at: Timestamp;
  plan: Ulid;
  version: Version;
  state: PlanState;
};

export type EscalationItem = {
  kind: "escalation";
  seq: Count;
  at: Timestamp;
  escalation: Escalation;
};

export type PauseItem = {
  kind: "pause";
  seq: Count;
  at: Timestamp;
  reason: PauseReason;
};

/** The agent started again from a digest. The conversation the human sees does not change. */
export type EpochItem = {
  kind: "epoch";
  seq: Count;
  at: Timestamp;
  epoch: Count;
  reason: "session_started" | "size" | "plan_changed" | "session_continued" | "refusal";
};

export type PlanState = "proposed" | "confirmed" | "superseded";

export type PlanScope = {
  registries: readonly (RegistryName)[];
  yearFrom?: Count;
  yearTo?: Count;
  include: readonly (DisplayText)[];
  exclude: readonly (DisplayText)[];
};

export type PlanSection = {
  section: Slug;
  title: DisplayText;
};

/** One version of a plan. Its content never changes; an edit makes a new plan with a new ID. */
export type Plan = {
  plan: Ulid;
  document: Slug;
  version: Version;
  state: PlanState;
  question: DisplayText;
  scope: PlanScope;
  outline: readonly (PlanSection)[];
  proposedBy: Actor;
  confirmedBy?: Actor;
  /** Confirmed because of `autoConfirmPlan`, not by a person looking at it. The bundle is marked. */
  auto: boolean;
  received?: Received;
  cursor: Cursor;
};

export type LabelCounts = {
  verified: Count;
  rejected: Count;
  unverified: Count;
  accepted_unverified: Count;
  authorial: Count;
  pending: Count;
};

export type DocumentSummary = {
  document: Slug;
  title: DisplayText;
  language: string;
  /** The active branch. */
  branch: Ulid;
  /** `released` only while the current content is exactly what was signed. Any later change returns it to `draft`. */
  state: "draft" | "submitted" | "released";
  labels: LabelCounts;
  openQueue: Count;
  updatedAt: Timestamp;
};

export type Document = DocumentSummary & {
  cursor: Cursor;
  /** Hash of the document IR. */
  documentHash: Sha256;
  /** The confirmed plan in force. */
  plan: Ulid;
  sections: readonly ({
    section: Slug;
    /** If the title was rejected, `Section 2`: its number in the document, as in the PDF. The rejected words stand only in their claim. */
    title: DisplayText;
    /** In document order, heading first, including rejected claims. */
    claims: readonly (ClaimState)[];
  })[];
  /** Without conversations with colleagues. */
  branches: readonly ({
    branch: Ulid;
    active: boolean;
    parent?: Ulid;
    /** `seq` of the event where it split from `parent`. */
    from?: Count;
  })[];
  /** Who audits now. Null when the role is `none`. */
  auditor: (VerifierIdentity | null);
  /** Obligations no decision can meet and that can be known without running the gate, such as `sandbox_missing`. */
  releaseBlockers: readonly (Obligation)[];
  /** Files under `out/<document>/` compared with the last build. `none`: there is no build, or none of its files is there. `modified`: a file is none that Keraia ever built for this place, or a link is in its way. `stale`: a file is missing or comes from an earlier build, or the document has changed since, or a claim has another label or is now left out or included. `current`: all files are there and fit. `modified` wins over `stale`. */
  output: {
    state: "none" | "current" | "stale" | "modified";
    build?: Ulid;
    /** Profile of that build. `release`: these are the signed files. A draft replaces them; they stay in the bundle. */
    profile?: "draft" | "release";
    /** Files somebody changed after the build, and links in the way of one. Their text is bound to nothing. */
    modified: readonly (ProjectPath)[];
    /** Claims whose text, label or inclusion differs from the build: `out/` still shows the old state. */
    outdated: readonly (ClaimRef)[];
  };
  lastAudit?: AuditSummary;
  release?: ReleaseSummary;
  bundle?: Bundle;
};

export type RenderSegment = {
  /** `quote` and `value` are cut out of a source by the kernel, `value` being a number. `query` is a search query the agent typed. `absence`: the kernel's own sentence about a search. Only `kernel_mark` and `status` may be drawn with status glyphs or colours. An unknown style is drawn as `model_text`. */
  style: "model_text" | "query" | "quote" | "value" | "cite" | "absence" | "kernel_mark" | "status";
  text: DisplayText;
  evidence?: Ulid;
};

export type ClaimState = {
  claim: Ulid;
  version: Version;
  handle: Handle;
  kind: ClaimKind;
  state: ClaimLifecycle;
  label: ClaimLabel;
  by?: LabelBy;
  reason?: CheckReason;
  /** For `pending`: the required checks without a result that counts, or `premise`. Never empty then. */
  missing?: readonly (string)[];
  flags: readonly (Flag)[];
  /** Hash of everything the label rests on: this version, its check results, its premises with their versions and labels, the decision in force, and the projection version. An approval sends it back, so it can only apply to what was on the screen. */
  basis: Sha256;
};

export type RenderedClaim = ClaimState & {
  segments: readonly (RenderSegment)[];
};

export type Render = {
  document: Slug;
  branch: Ulid;
  documentHash: Sha256;
  cursor: Cursor;
  /** Entries of `omitted` in all sections of the document, also when only one was asked for. Not the same as `labels.rejected`, which does not count what a person took out. */
  omittedTotal?: Count;
  sections: readonly ({
    section: Slug;
    heading: RenderedClaim;
    /** Claims of this section that are not in the text, in document order: the rejected ones, and those a person took out. What the agent took back itself is part of its work and not listed. Show at least their number in the section. */
    omitted: readonly (ClaimState & {
      /** Index in `paragraphs` of this section. */
      paragraph: Count;
      /** How many of the `claims` of that paragraph stand before it, so its mark belongs between `claims[before - 1]` and `claims[before]`. Absent from a server that does not know the place: put the mark at the end of the paragraph. */
      before?: Count;
    })[];
    /** A paragraph of which nothing is left stays, with empty `claims`, as long as `omitted` has something for it. */
    paragraphs: readonly ({
      claims: readonly (RenderedClaim)[];
    })[];
  })[];
};

export type ClaimSummary = ClaimState & {
  document: Slug;
  section: Slug;
  slot: "heading" | "body";
  paragraph: Count;
  ord: Count;
  segments: readonly (RenderSegment)[];
  author: Actor;
  /** The decision in force on this version, or null. */
  decision: (DecisionView | null);
};

export type Claim = ClaimSummary & {
  cursor: Cursor;
  branch: Ulid;
  /** The line of the claim channel, for editing. */
  cm: VerbatimText;
  evidence: readonly (EvidenceView)[];
  premises: readonly ({
    claim: Ulid;
    version: Version;
    handle: Handle;
    label: ClaimLabel;
    by?: LabelBy;
    /** The premise is no longer what the inference was written on. That rejects the inference, signed or not, until it is written or edited again. */
    changed?: "revised" | "retracted";
    segments: readonly (RenderSegment)[];
  })[];
  /** For `absence`. */
  traces: readonly (SearchSummary)[];
  vector: StatusVector;
  /** All versions, newest first, the current one included. */
  versions: readonly (ClaimVersion)[];
  allowedActions: readonly (AllowedAction)[];
  attempts: {
    failed: Count;
    limit: Count;
  };
  /** Where the numbers of an authorial claim appear in recorded shell output. A hint, not evidence. */
  runs: readonly (RunMatch)[];
  /** Each number of an authorial claim once, with what the ledger knows of where it comes from. */
  numbers: readonly ({
    number: DisplayText;
    origin: NumberOrigin;
  })[];
};

export type StatusVector = {
  binding: {
    state: VerdictOrPending;
    problems: readonly (CheckView)[];
  };
  /** Source checks of every cited source. */
  source: readonly (CheckView)[];
  checker: (VerifierResult | null);
  auditor: (VerifierResult | null);
  human: (DecisionView | null);
};

export type CheckView = {
  check: Ulid;
  code: CheckCode;
  verdict: Verdict;
  reason?: CheckReason;
  flags: readonly (Flag)[];
  source?: SourceId;
  at: Timestamp;
  /** In lists of all results: whether this is the one that counts (README.md section 4.6). */
  counts?: boolean;
  /** In a status vector, which shows only the result that counts: how many others of the same check exist. Absent when there are none. */
  others?: Count;
};

export type VerifierIdentity = {
  method: "llm" | "minicheck";
  provider?: string;
  /** The model that answered, not the one that was configured. */
  model: string;
  family?: string;
  /** True when only the configuration says so, because the answer did not show it. Say "declared". */
  familyDeclared?: boolean;
  /** Its family compared with those of all models that took part: that wrote a sentence of the document, or answered in a conversation this document asked for. Show a permanent warning for `same` and `unknown`. */
  relation?: "different" | "same" | "unknown";
};

export type VerifierResult = {
  /** Absent while `state` is `pending`. */
  check?: Ulid;
  state: VerdictOrPending;
  reason?: CheckReason;
  issue?: SupportIssue;
  score?: DecimalString;
  identity: VerifierIdentity;
  /** False when the role has since been given to another verifier; the verdict then no longer counts for the label. */
  current: boolean;
  /** Other verdicts on this version that do not count. Absent when there are none. */
  others?: Count;
  at?: Timestamp;
};

export type DecisionView = {
  /** ID of the ledger event, as in `LedgerEvent.id`. Name it in `replaces` to change the decision. */
  event: Ulid;
  decision: "sign" | "reject" | "accept_unverified" | "request_revision" | "retract" | "override";
  by: {
    username: string;
    display?: DisplayText;
  };
  at: Timestamp;
  check?: SourceCheckCode;
  source?: SourceId;
  /** `check` of the auditor's verdict that a `sign` overruled. It lifts only this one. */
  against?: Ulid;
  /** What the person knew of the numbers when they signed. */
  origins?: readonly (OwnNumbers)[];
  reason?: DisplayText;
  comment?: DisplayText;
  received?: Received;
};

export type ClaimVersion = {
  version: Version;
  at: Timestamp;
  author: Actor;
  cm: VerbatimText;
  segments: readonly (RenderSegment)[];
  label: ClaimLabel;
  by?: LabelBy;
  reason?: CheckReason;
  postAudit: boolean;
  /** Every recorded result, with `counts`. */
  checks: readonly (CheckView)[];
  decision: (DecisionView | null);
};

/** A decision the kernel would accept now. Offer exactly these; do not derive them in the client. */
export type AllowedAction = {
  decision: "sign" | "reject" | "accept_unverified" | "request_revision" | "retract" | "override";
  /** Present for `sign`, which says different things. `confirms_support`: the passage supports the sentence. `accepts_conclusion`: the inference follows from its premises. `overrules_auditor`: the sentence stands although the auditor rejected it, or the quotation although the auditor sees it taken out of its context. `vouches_for_number`: a number without a source is the author's own. `vouches_for_sentence`: the author says this sentence, and it states no fact that would need a source. `vouches_for_absence`: the searches fit the statement, and none of what they returned contradicts it, as far as the author can tell. Say it in these words, not as "sign". Treat an unknown value as `overrules_auditor`. */
  meaning?: "confirms_support" | "accepts_conclusion" | "overrules_auditor" | "vouches_for_number" | "vouches_for_sentence" | "vouches_for_absence";
  /** The request needs `reason`. True for `override` and for `sign` with `overrules_auditor`. */
  reasonRequired: boolean;
  /** Present for `overrules_auditor`: `check` of the verdict that counts. Show that verdict, then send this ID back. */
  against?: Ulid;
  /** Present for `vouches_for_number` if no data vouch for a number of the claim. Show each such number of `getClaim` with what its origin means, then send this list back. */
  origins?: readonly (OwnNumbers)[];
  check?: SourceCheckCode;
  source?: SourceId;
};

export type RunMatch = {
  run: Ulid;
  command: DisplayText;
  exit?: number;
  offset: Count;
};

export type EvidenceView = {
  evidence: Ulid;
  fragment: Ulid;
  relation: "quotes" | "supportedBy" | "value";
  /** The characters the kernel cut out of the source, for `quotes` and `value`. For `quotes` always whole sentences. Absent when the anchor check did not pass. */
  quote?: VerbatimText;
  /** What the model claimed to be in the fragment. Not a quotation: draw it as model text. */
  anchor?: DisplayText;
  /** Code points within the text of the fragment, to highlight the place. */
  span?: {
    start: Count;
    end: Count;
  };
  page?: Version;
  section?: DisplayText;
  source: SourceLine;
};

export type IntegrityState = {
  /** `clean` means that the registries named here answered and listed no notice. Before that it is `unknown`. */
  state: "clean" | "retracted" | "concern" | "correction" | "withdrawn" | "unknown";
  checkedAt?: Timestamp;
  /** Registries that answered. */
  registries: readonly (RegistryName)[];
  reason?: CheckReason;
};

export type SourceLine = {
  source: SourceId;
  title: DisplayText;
  authors: readonly (DisplayText)[];
  moreAuthors: boolean;
  year?: Count;
  access: AccessLevel;
  readAs?: ReadAs;
  readVersion?: "published" | "accepted" | "preprint" | "unknown";
  identity: CheckState;
  integrity: IntegrityState;
  web: boolean;
};

export type SourceSummary = SourceLine & {
  license: string | null;
  redistributable: boolean;
  bibkey?: string;
  /** Active claims that cite it. */
  citedBy: Count;
};

export type Source = SourceSummary & {
  cursor: Cursor;
  aliases: readonly (SourceId)[];
  /** Present when this ID was merged into another; read that one. */
  mergedInto?: SourceId;
  /** The only field to build a link from. */
  url?: string;
  /** Punycode host of `url`. Show it next to a title that came from the page. */
  host?: string;
  snapshots: readonly ({
    /** Also the ID of the original bytes for `getBlob`. */
    snapshot: Sha256;
    readAs: ReadAs;
    origin: string;
    access: AccessLevel;
    contentType: string;
    bytes: Count;
    fetchedAt: Timestamp;
    fragments: Count;
    /** Start reading here with `getFragment` and follow `after`. */
    firstFragment?: Ulid;
    /** Why less than the full text was read. `unreachable`: a copy or a registry did not answer, so an open copy may exist. */
    degraded?: "no_open_access" | "extraction_failed" | "js_required" | "unreachable";
    /** Why no text could be extracted. The same extractor does not try again by itself. The human can put the file into the library folder and import it. */
    failure?: ExtractionFailure;
    /** Hidden text removed from a web page: a sign of a possible injection. */
    hidden?: {
      elements: Count;
      chars: Count;
    };
  })[];
  checks: readonly (CheckView)[];
};

export type FragmentText = {
  fragment: Ulid;
  text: VerbatimText;
};

export type Fragment = {
  fragment: Ulid;
  source: SourceId;
  snapshot: Sha256;
  readAs: ReadAs;
  text: VerbatimText;
  page?: Version;
  section?: DisplayText;
  flags: readonly (Flag)[];
  /** Up to `context` fragments, nearest last. */
  before: readonly (FragmentText)[];
  /** Up to `context` fragments, nearest first. */
  after: readonly (FragmentText)[];
};

export type SearchSummary = {
  trace: Ulid;
  handle: Handle;
  session: Ulid;
  at: Timestamp;
  query: DisplayText;
  registries: readonly ({
    registry: RegistryName;
    outcome: "ok" | "undetermined";
    /** Absent when the registry did not answer. Never show that as zero. */
    count?: Count;
    reason?: string;
  })[];
  /** What the search was limited to, for example `year_from` and `limit`: `filters` of the ledger event. Absent when there was no limit. A person who judges what a search did not find has to see them. */
  limits?: readonly ({
    name: string;
    value: DisplayText;
  })[];
  /** Web searches cannot support an `absence` claim. */
  web: boolean;
  /** Results that were read afterwards. */
  opened: Count;
};

export type Search = SearchSummary & {
  cursor: Cursor;
  results: readonly ({
    handle: Handle;
    source?: SourceId;
    url?: string;
    host?: string;
    title: DisplayText;
    authors?: readonly (DisplayText)[];
    year?: Count;
    opened: boolean;
  })[];
};

export type QueueItem = {
  item: Ulid;
  document: Slug;
  kind: QueueKind;
  /** 1 is the most urgent. */
  priority: number;
  /** Belongs to the random sample of a release gate. */
  sampled: boolean;
  claim: (ClaimSummary | null);
  vector: (StatusVector | null);
  /** For `source_check`. The claims that cite it: `listClaims?source=`. */
  source?: SourceLine;
  /** Present when the claim is of the kind `absence`, whatever the kind of the item: the searches it rests on, all of them, in the order in which it names them. The same as `traces` in `getClaim`. Show each with its limits, its time, the number of records of every registry that answered, and every registry that did not. */
  traces?: readonly (SearchSummary)[];
  allowedActions: readonly (AllowedAction)[];
  createdAt: Timestamp;
};

export type Approval = {
  decision: "sign" | "accept_unverified";
  claim: Ulid;
  version: Version;
  basis: Sha256;
  /** For `sign`, exactly when the action has `against`: the negative verdict of the auditor that the person has seen and overrules. The signature lifts only this one. Missing, or not the verdict that counts now: `decision_conflict` with `against_mismatch`. */
  against?: Ulid;
  /** For `sign`, exactly when the action has `origins`: the person has been told where these numbers come from. Missing, or another list than the action has now: `decision_conflict` with `origins_mismatch`. Never together with `against`. */
  origins?: readonly (OwnNumbers)[];
  /** Goes with `against`; one without the other is `invalid_request`. Shown in the statement of a release, never to the agent. */
  reason?: string;
  item?: Ulid;
  /** `event` of the decision this one takes the place of. */
  replaces?: Ulid;
  /** Stored in the ledger. Never shown to the agent. */
  comment?: string;
};

export type Refusal = {
  decision: "reject" | "retract" | "request_revision";
  claim: Ulid;
  version: Version;
  item?: Ulid;
  replaces?: Ulid;
  /** Stored in the ledger. Never shown to the agent, not even with `request_revision`. */
  comment?: string;
};

export type Override = {
  decision: "override";
  claim: Ulid;
  version: Version;
  basis: Sha256;
  check: SourceCheckCode;
  source: SourceId;
  reason: string;
  item?: Ulid;
  replaces?: Ulid;
};

export type Acknowledgement = {
  decision: "acknowledge";
  release: Ulid;
  /** `basis` of the obligation. It says which one is meant. */
  basis: Sha256;
  reason: string;
};

export type DecisionRequest = {
  decisions: readonly ((Approval | Refusal | Override | Acknowledgement))[];
};

export type DecisionResult = CommandResult & {
  /** One per decision, in the order of the request. */
  results: readonly ({
    event: Ulid;
    decision: string;
    claim?: Ulid;
    version?: Version;
  })[];
  /** Present after `request_revision`: when the agent gets the one message that lists the claims. `now`: it starts or goes on working. `after_question`: once the open question of the session is answered. `next_session`: there is no live session for the document. */
  delivery?: "now" | "after_question" | "next_session";
};

/** Outcome of the last gate run. `blocked` stays until the gate runs again, also when its obligations have been met meanwhile. `ready` becomes `stale` when anything the signature would cover changes. A release keeps its ID until the document itself changes. */
export type ReleaseState = "running" | "blocked" | "ready" | "stale" | "signed" | "interrupted";

export type ReleaseSummary = {
  release: Ulid;
  state: ReleaseState;
  documentHash: Sha256;
  gatedAt?: Timestamp;
  /** Present for `ready`. After this the answers of the registries about retractions are too old, and the release becomes `stale`. */
  validUntil?: Timestamp;
  signedAt?: Timestamp;
  received?: Received;
};

/** What stands between a document and its release, with everything a person has to know to accept it. */
export type ObligationFacts = {
  code: ObligationCode;
  claim?: ClaimRef;
  source?: SourceId;
  count?: Count;
  /** `flag_unresolved`. */
  flag?: Flag;
  /** `check_inconclusive`, `retraction_unchecked`. */
  check?: CheckCode;
  reason?: CheckReason;
  /** `unsigned_plan`: the plan to read. `confirmPlan` without edits signs it. */
  plan?: Ulid;
  /** `unsigned_digits`: what the signature has to name. */
  origins?: readonly (OwnNumbers)[];
  /** `weak_auditor`: over all audits of the document by this auditor. The share itself is compared with the limit of the policy, not the lower end of its interval, so a few probes prove little. Show both numbers. */
  probes?: {
    caught: Count;
    total: Count;
  };
};

export type Obligation = ObligationFacts & {
  /** `sandbox_missing`: a session that ran without one. If the text of a source was read without one, `source` names it instead. */
  session?: Ulid;
  /** `decide`: a decision on the claim, or on the `plan` if there is no claim. `acknowledge`: a decision on the obligation itself. `rerun`: start the gate again later. `configure`: cannot be solved in this release. `write`: something has to be written first, so go on in a session of the document and start the gate again afterwards. Show an unknown value as a line without a key. */
  resolve: "decide" | "acknowledge" | "rerun" | "configure" | "write";
  /** Present for `acknowledge`: hash of this obligation. An acknowledgement holds only while the gate finds an equal one. */
  basis?: Sha256;
};

/** Exists from the moment `startRelease` has answered. Until the first run of the gate ends, `obligations` and `files` are empty and `sample` is null: `running` then means that nothing is known yet. */
export type Release = ReleaseSummary & {
  document: Slug;
  /** The title as the files of this release print it, covered by `basis` and by the signature. Show this one above the statement. It differs from the title of the document when that one cites, quotes or bears a mark: then the files print the name of the document instead. Absent while there are no files. */
  title?: DisplayText;
  cursor: Cursor;
  /** Present for `ready`: hash of document, statement and files. The person types its first eight digits, and the signature sends it back. */
  basis?: Sha256;
  /** What changed since the gate, or that it is too old. The audit of the gate itself and decisions that settle its obligations are no such change. */
  staleReason?: "document_changed" | "branch_changed" | "decision_changed" | "check_changed" | "auditor_changed" | "policy_changed" | "glossary_changed" | "program_changed" | "too_old";
  obligations: readonly (Obligation)[];
  sample: ({
    /** Number of claims it was drawn from. */
    population: Count;
    claims: readonly (ClaimRef)[];
    reviewed: Count;
    /** Claims of the sample that the person answered with `reject`, `retract` or `request_revision`. A later correction does not take the error back. */
    errors: Count;
  } | null);
  statement: ReleaseStatement;
  report: ReleaseReport;
  /** The files the gate has built and stored. The signature covers these bytes, and exactly these are published. */
  files: readonly (FileRef)[];
  bundle?: Bundle;
  /** What became known after the signature, such as a retraction. A signed release never changes otherwise. */
  notices: readonly ({
    code: "source_retracted" | "source_corrected";
    source?: SourceId;
    at: Timestamp;
  })[];
};

/** Who decided, when, and why. */
export type SettledBy = {
  event: Ulid;
  by: {
    username: string;
    display?: DisplayText;
  };
  at: Timestamp;
  reason?: DisplayText;
  received?: Received;
};

/** Everything the signature covers besides the document: every decision that changed a label of this document or settled an obligation of this release, also those of weeks ago. Show all of it before the signature. An empty list says that there is none. `decision` of a claim has who, when and the reason. */
export type ReleaseStatement = {
  /** In the document, although the auditor rejected them. `auditor` is the verdict that was overruled. */
  signedAgainstAuditor: readonly (ClaimSummary & {
    auditor: VerifierResult;
  })[];
  acceptedUnverified: readonly (ClaimSummary)[];
  /** Results of source checks that were lifted for a claim. `decision` has the check, the source and the reason. */
  overrides: readonly ({
    claim: Ulid;
    version: Version;
    decision: DecisionView;
  })[];
  /** Obligations that were accepted instead of being met, for example a weak auditor. They are no longer in `obligations`. */
  acknowledged: readonly ({
    obligation: ObligationFacts;
    decision: SettledBy;
  })[];
  /** Left out of the text because they are rejected. */
  rejected: readonly (ClaimSummary)[];
  /** Taken out by a person. What the agent withdrew itself is not listed. */
  retracted: readonly (ClaimSummary)[];
  /** Terms of the glossary, such as `GPT-4`, that spared a number in the text the comparison with its source, and the claims where they did. */
  glossaryTerms: readonly ({
    term: DisplayText;
    claims: readonly (ClaimRef)[];
  })[];
  /** Sentences and section titles without a source, in the name of the author. In a `ready` release a person has signed each of them: see `decision`. */
  authorial: readonly (ClaimSummary)[];
  /** Signed without contradicting the auditor: conclusions, supported sentences, and all of `authorial` again. */
  signed: readonly (ClaimSummary)[];
  /** Only if the policy asks for a signed plan. */
  signedPlan?: {
    plan: Ulid;
    decision: SettledBy;
  };
  webSources: readonly ({
    source: SourceId;
    title: DisplayText;
    url: string;
    host: string;
    fetchedAt: Timestamp;
  })[];
};

export type ReleaseReport = {
  audits: readonly (AuditSummary)[];
  /** All audits by the current auditor together. */
  probes: ProbeResult;
  /** Upper 95% bound on the error rate among claims the auditor verified, from the human sample. */
  residual: {
    reviewed: Count;
    errors: Count;
    /** Null until something was reviewed. */
    bound: (Probability | null);
  };
  /** Families of all models that took part, colleagues included. */
  generatorFamilies: readonly (string)[];
  auditorFamilies: readonly (string)[];
  relation: "different" | "same" | "unknown" | "none";
};

/** Links and special files are listed and never followed; they have no `sha256`. */
export type WorkspaceFile = {
  path: ProjectPath;
  kind: "file" | "directory" | "symlink" | "other";
  bytes?: Count;
  /** Hash of the content now. `restoreWorkspaceFile` takes it as `expected`. */
  sha256?: Sha256;
  /** `human`: restored through this API. `unknown`: changed outside the tools; it is treated like a file of the agent. */
  changedBy?: "agent_tool" | "shell" | "human" | "unknown";
  changedSeq?: Count;
};

export type WorkspaceVersion = {
  seq: Count;
  at: Timestamp;
  /** Null when the file was deleted. */
  blob: (BlobName | null);
  /** `interrupted_run`: found after a crash, perhaps from the command `run`. `unknown`: changed outside the tools. */
  by: "ws_write" | "ws_edit" | "restore" | "shell" | "interrupted_run" | "unknown";
  run?: Ulid;
};

export type OutputHead = {
  blob: BlobName;
  /** First 2 KiB, cleaned. The raw bytes are the blob. */
  preview: DisplayText;
};

/** Shell output is never a source and never evidence. Label it so. */
export type ShellRun = {
  run: Ulid;
  session: Ulid;
  command: DisplayText;
  dir: ProjectPath;
  startedAt: Timestamp;
  /** `killed`: by a stop, a full disk or the memory limit. `interrupted`: the server died; there is no output. */
  state: "running" | "exited" | "timed_out" | "killed" | "interrupted";
  exit?: number;
  signal?: string;
  durationMs?: Count;
  changed: readonly (ProjectPath)[];
  /** Changed files that `changed` does not list. Absent when it is complete. */
  changesOmitted?: Count;
  /** Processes that outlived the command and were killed. */
  leftovers?: Count;
  stdout?: OutputHead;
  stderr?: OutputHead;
  /** The process wrote more than the kernel keeps. */
  truncated?: boolean;
};

/** One parsed frame of `text/event-stream`: the `event:` line, the `id:` line when there is one, and the JSON of the single `data:` line. Skip frames whose `event` you do not know. */
export type StreamFrame = (LedgerFrame | HelloFrame | CaughtUpFrame | BehindFrame | HeartbeatFrame | ByeFrame | DeltaFrame | ProgressFrame | SessionFrame | JobFrame | StatusFrame);

export type LedgerFrame = {
  event: "ledger";
  id: Cursor;
  data: LedgerEvent;
};

export type HelloFrame = {
  event: "hello";
  data: {
    api: string;
    projection: ProjectionVersion;
    project: Ulid;
    instance: Ulid;
    head: Cursor;
    /** Time between two heartbeats. Give the connection up after three of them. */
    heartbeatMs: Count;
  };
};

export type CaughtUpFrame = {
  event: "caught_up";
  data: {
    head: Cursor;
  };
};

/** This connection could not keep up and goes on from the ledger file. No event is lost, but until the next `caught_up` nothing says which labels change. */
export type BehindFrame = {
  event: "behind";
  data: {
    /** End of the ledger when the connection fell behind. */
    head: Cursor;
  };
};

export type HeartbeatFrame = {
  event: "heartbeat";
  data: {
    /** On a live connection the last event of the ledger. Before `caught_up` and after `behind` the last position delivered on this connection. */
    head: Cursor;
    at: Timestamp;
  };
};

export type ByeFrame = {
  event: "bye";
  data: {
    /** `stopping`: a person stopped the server; start nothing without a key press. `restarting`: a new one follows. */
    reason: "stopping" | "restarting";
  };
};

export type DeltaFrame = {
  event: "delta";
  data: {
    session: Ulid;
    call: Ulid;
    attempt: Version;
    offset: Count;
    text: DisplayText;
    channel: "work";
    verified: false;
  };
};

export type ProgressFrame = {
  event: "progress";
  data: {
    session: Ulid;
    call?: Ulid;
    invocation?: Ulid;
    phase: "thinking" | "searching" | "fetching" | "extracting" | "reading" | "checking" | "running";
    done?: Count;
    total?: Count;
  };
};

export type SessionFrame = {
  event: "session";
  data: SessionActivity;
};

/** Whole state of a live session in short form. The latest frame replaces the earlier ones. */
export type SessionActivity = {
  session: Ulid;
  state: "running" | "idle" | "paused" | "ended";
  pausedFor?: PauseReason;
  /** Present while `running`. Needed for `abortTurn`. */
  turn?: Ulid;
  waiting?: Waiting;
  steps: {
    used: Count;
    limit: Count;
  };
  /** Number of `pendingInputs` in `getSession`. */
  unreadInputs: Count;
  pendingChecks: Count;
};

export type JobFrame = {
  event: "job";
  data: Job;
};

export type StatusFrame = {
  event: "status";
  data: ServerStatus;
};

/** Claims whose label, flags, state or `basis` this event changed, also when the event does not name them: a retraction changes every claim that cites the source, a verdict changes every inference built on the claim. Only on frames after `caught_up`. */
export type Affected = {
  claims: readonly ({
    claim: Ulid;
    version: Version;
    document: Slug;
    label: ClaimLabel;
    by?: LabelBy;
  })[];
  /** True when the list was cut. Read the document again. */
  more: boolean;
};

/** Client view of one ledger event. Same `type`, same field names and types as in packages/schema, without blobs, raw traffic and long lists. `type` selects the schema of `data`. */
export type LedgerEvent = {
  seq: Count;
  id: Ulid;
  ts: Timestamp;
  type: string;
  session?: Ulid;
  actor: Actor;
  data: object;
  affected?: Affected;
  /** True when the server has no client view for the type, shows none on purpose, or could not make one that fits into a frame. `data` is then empty. In the last case `type` is `withheld.event`, a name that no event of the ledger has. Advance the cursor and go on. */
  withheld?: boolean;
} & ({
  type: "project.initialized";
  data: EventProjectInitialized;
} | {
  type: "config.recorded";
  data: EventConfigRecorded;
} | {
  type: "policy.recorded";
  data: EventPolicyRecorded;
} | {
  type: "glossary.updated";
  data: EventGlossaryUpdated;
} | {
  type: "document.created";
  data: EventDocumentCreated;
} | {
  type: "document.branch_selected";
  data: EventDocumentBranchSelected;
} | {
  type: "plan.recorded";
  data: EventPlanRecorded;
} | {
  type: "plan.confirmed";
  data: EventPlanConfirmed;
} | {
  type: "session.started";
  data: EventSessionStarted;
} | {
  type: "session.branched";
  data: EventSessionBranched;
} | {
  type: "session.paused";
  data: EventSessionPaused;
} | {
  type: "session.resumed";
  data: EventSessionResumed;
} | {
  type: "session.ended";
  data: EventSessionEnded;
} | {
  type: "context.epoch_started";
  data: EventContextEpochStarted;
} | {
  type: "input.received";
  data: EventInputReceived;
} | {
  type: "model.requested";
  data: EventModelRequested;
} | {
  type: "model.responded";
  data: EventModelResponded;
} | {
  type: "assistant.visible";
  data: EventAssistantVisible;
} | {
  type: "tool.called";
  data: EventToolCalled;
} | {
  type: "tool.completed";
  data: EventToolCompleted;
} | {
  type: "tool.failed";
  data: EventToolFailed;
} | {
  type: "tool.denied";
  data: EventToolDenied;
} | {
  type: "exec.started";
  data: EventExecStarted;
} | {
  type: "exec.completed";
  data: EventExecCompleted;
} | {
  type: "workspace.written";
  data: EventWorkspaceWritten;
} | {
  type: "workspace.observed";
  data: EventWorkspaceObserved;
} | {
  type: "search.performed";
  data: EventSearchPerformed;
} | {
  type: "source.registered";
  data: EventSourceRegistered;
} | {
  type: "source.merged";
  data: EventSourceMerged;
} | {
  type: "snapshot.stored";
  data: EventSnapshotStored;
} | {
  type: "snapshot.extracted";
  data: EventSnapshotExtracted;
} | {
  type: "fragments.segmented";
  data: EventFragmentsSegmented;
} | {
  type: "handle.issued";
  data: EventHandleIssued;
} | {
  type: "bibkey.assigned";
  data: EventBibkeyAssigned;
} | {
  type: "claim.asserted";
  data: EventClaimAsserted;
} | {
  type: "claim.revised";
  data: EventClaimRevised;
} | {
  type: "claim.retracted";
  data: EventClaimRetracted;
} | {
  type: "claim.parked";
  data: EventClaimParked;
} | {
  type: "claim.escalated";
  data: EventClaimEscalated;
} | {
  type: "check.recorded";
  data: EventCheckRecorded;
} | {
  type: "probe.recorded";
  data: EventProbeRecorded;
} | {
  type: "audit.started";
  data: EventAuditStarted;
} | {
  type: "audit.completed";
  data: EventAuditCompleted;
} | {
  type: "document.submitted";
  data: EventDocumentSubmitted;
} | {
  type: "document.built";
  data: EventDocumentBuilt;
} | {
  type: "release.started";
  data: EventReleaseStarted;
} | {
  type: "release.gated";
  data: EventReleaseGated;
} | {
  type: "release.sampled";
  data: EventReleaseSampled;
} | {
  type: "release.signed";
  data: EventReleaseSigned;
} | {
  type: "bundle.exported";
  data: EventBundleExported;
} | {
  type: "queue.item_created";
  data: EventQueueItemCreated;
} | {
  type: "human.decided";
  data: EventHumanDecided;
} | {
  type: "escalation.raised";
  data: EventEscalationRaised;
} | {
  type: "escalation.answered";
  data: EventEscalationAnswered;
} | {
  type: "ledger.lock_recovered";
  data: EventLedgerLockRecovered;
} | {
  type: "ledger.recovered";
  data: EventLedgerRecovered;
} | {
  type: string;
});

/** A project was created. Always event 0. */
export type EventProjectInitialized = {
  kind: "project" | "check-bib";
  name: string;
  format: "keraia/ledger@1";
};

/** The configuration was read. Read `getProject` for the public part. */
export type EventConfigRecorded = {
  hash: Sha256;
};

/** The policy was read. */
export type EventPolicyRecorded = {
  hash: Sha256;
};

/** Terms allowed to contain digits changed. */
export type EventGlossaryUpdated = {
  added: readonly (DisplayText)[];
  removed: readonly (DisplayText)[];
};

/** First confirmed plan of a document. */
export type EventDocumentCreated = {
  document: Slug;
  title: DisplayText;
  language: string;
  plan: Ulid;
};

/** Another branch is active. */
export type EventDocumentBranchSelected = {
  document: Slug;
  branch: Ulid;
};

/** A plan was proposed, or edited by a person. */
export type EventPlanRecorded = {
  plan: Ulid;
  document: Slug;
  version: Version;
  question: DisplayText;
};

/** A plan is in force. */
export type EventPlanConfirmed = {
  plan: Ulid;
  auto: boolean;
};

/** A session began. `autoConfirmPlan` is there only when the human chose in advance that the first plan needs no confirmation. */
export type EventSessionStarted = {
  document: Slug;
  roles: Roles;
  sandbox: Sandbox;
  tools: readonly (string)[];
  continues?: {
    session: Ulid;
    seq: Count;
  };
  autoConfirmPlan?: boolean;
};

/** A session split off at an earlier event. With `asked` it is a conversation with a colleague: a session of its own that never becomes the document and is in no list of sessions or branches. */
export type EventSessionBranched = {
  document: Slug;
  parent: Ulid;
  from: Count;
  /** The call of `ask_colleague` that this session answers. */
  asked?: Ulid;
};

/** Work stopped. Read `getSession` for what is needed. */
export type EventSessionPaused = {
  reason: PauseReason;
  escalation?: Ulid;
};

/** Work goes on. */
export type EventSessionResumed = {
  cause: "input" | "escalation_answered" | "plan_confirmed" | "query_confirmed" | "restart" | "user";
};

/** The session accepts no more input. */
export type EventSessionEnded = {
  reason: "completed" | "step_limit" | "awaiting_human" | "error" | "user" | "superseded";
};

/** The agent starts again from a digest. */
export type EventContextEpochStarted = {
  epoch: Count;
  reason: "session_started" | "size" | "plan_changed" | "session_continued" | "refusal";
};

/** A message for the agent. `input` is the event ID. Only `origin: user` is the human. With `agent` another model asks: it is the `actor`, and `asked` names its call. */
export type EventInputReceived = {
  input: Ulid;
  mode: "queue" | "steer";
  origin: "user" | "gate" | "checker_result" | "plan_confirmed" | "escalation_answer" | "revision_request" | "web_candidates" | "workspace_changed" | "agent";
  /** Only for `agent`: the call of `ask_colleague` that this message comes from. */
  asked?: Ulid;
  text: DisplayText;
  truncated: boolean;
};

/** A model call began. Checker, extractor and auditor calls appear too. `inputs` names the messages the agent reads with this call and has not read before. */
export type EventModelRequested = {
  call: Ulid;
  attempt: Version;
  role: Role;
  model: string;
  family: string;
  inputs?: readonly (Ulid)[];
};

/** A model call ended. No more deltas for this call and attempt. */
export type EventModelResponded = {
  call: Ulid;
  attempt: Version;
  outcome: "ok" | "error";
  stop?: "end" | "tool_use" | "length" | "refusal";
  model?: string;
  family?: string;
  familyDeclared?: boolean;
  usage?: {
    input: Count;
    output: Count;
    cacheRead: Count;
    cacheWrite: Count;
  };
  error?: "auth" | "quota" | "content_policy" | "invalid_request" | "rate_limited" | "server_error" | "transport" | "timeout" | "aborted" | "malformed_output" | "model_mismatch" | "not_isolated";
};

/** Text of the agent, linted. Replaces the deltas of the call. With `cut`, the model reached its length limit in the middle. */
export type EventAssistantVisible = {
  call: Ulid;
  content: WorkText;
  cut?: boolean;
};

/** A tool call began. */
export type EventToolCalled = {
  invocation: Ulid;
  call: Ulid;
  /** The name the model gave. It may be one that does not exist. */
  tool: DisplayText;
  summary: WorkText;
};

/** A tool call succeeded. */
export type EventToolCompleted = {
  invocation: Ulid;
  durationMs: Count;
  refs: ToolRefs;
};

/** A tool call had begun and failed. */
export type EventToolFailed = {
  invocation: Ulid;
  reason: "exception" | "timeout" | "aborted" | "interrupted" | "result_not_stored" | "sandbox_failed" | "network_refused" | "manifest_failed";
  durationMs?: Count;
};

/** A tool call was refused before it had any effect. */
export type EventToolDenied = {
  invocation: Ulid;
  reason: "truncated" | "unknown_tool" | "invalid_arguments" | "not_allowed" | "unknown_handle" | "wrong_handle_kind" | "plan_not_confirmed" | "limit_reached" | "claims_unresolved" | "path_forbidden" | "content_changed" | "sandbox_unavailable" | "not_configured" | "query_rejected" | "plugin_denied" | "gate_error" | "interrupted" | "awaiting_human" | "document_submitted" | "plan_changed" | "claim_changed" | "input_pending" | "refused";
  durationMs?: Count;
};

/** A shell command began in the sandbox. */
export type EventExecStarted = {
  run: Ulid;
  command: DisplayText;
  dir: ProjectPath;
  invocation?: Ulid;
};

/** A shell command ended. `changesOmitted` counts changed files that `changed` does not list; `leftovers` counts processes that had to be killed after it. */
export type EventExecCompleted = {
  run: Ulid;
  timedOut: boolean;
  durationMs: Count;
  changed: readonly (ProjectPath)[];
  truncated: boolean;
  exit?: number;
  signal?: string;
  stopped?: "timeout" | "aborted" | "disk_low" | "memory";
  leftovers?: Count;
  changesOmitted?: Count;
};

/** A file in `work/` was written by a tool or restored. `blob` is the name for `getBlob`, not the hash of the file. */
export type EventWorkspaceWritten = {
  path: ProjectPath;
  by: "ws_write" | "ws_edit" | "restore";
  blob: Sha256;
};

/** Files in `work/` changed outside the tools, and nobody knows by whom. With `at: recovery` the changes may come from the interrupted command `run`. */
export type EventWorkspaceObserved = {
  changed: readonly (ProjectPath)[];
  at: "session_start" | "before_exec" | "recovery";
  run?: Ulid;
  changesOmitted?: Count;
};

/** A search ran. A registry in `undetermined` did not answer. */
export type EventSearchPerformed = {
  trace: Ulid;
  query: DisplayText;
  registries: readonly (RegistryName)[];
  found: readonly ({
    registry: RegistryName;
    count: Count;
  })[];
  undetermined: readonly (RegistryName)[];
};

/** A work entered the project. */
export type EventSourceRegistered = {
  source: SourceId;
  title: DisplayText;
  via: "registry" | "library" | "web";
};

/** Two IDs turned out to be one work. */
export type EventSourceMerged = {
  from: SourceId;
  into: SourceId;
  reason: "published_version" | "duplicate" | "human";
};

/** Bytes of a source were stored. */
export type EventSnapshotStored = {
  snapshot: Sha256;
  source: SourceId;
  readAs: ReadAs;
  origin: "oa:acl" | "oa:unpaywall" | "oa:openalex" | "oa:arxiv-html" | "oa:arxiv-pdf" | "oa:chemrxiv" | "oa:s2" | "library:folder" | "library:zotero" | "registry:abstract" | "registry:metadata" | "web";
  access: AccessLevel;
  bytes: Count;
  degraded?: "no_open_access" | "extraction_failed" | "js_required" | "unreachable";
};

/** Text was extracted, or not. A later one for the same snapshot replaces it. */
export type EventSnapshotExtracted = {
  snapshot: Sha256;
  outcome: "ok" | "failed";
  reason?: "timeout" | "crashed" | "invalid_output" | "worker_unavailable" | "unsupported" | "too_large" | "out_of_memory";
  /** True if the file was read without a sandbox: it could have made up its own text, so a document with a claim on it gets the obligation `sandbox_missing` with this source until the file was read again in one. Otherwise absent. */
  unsandboxed?: boolean;
};

/** The text was cut into fragments. */
export type EventFragmentsSegmented = {
  snapshot: Sha256;
  count: Count;
};

/** The kernel gave the agent a handle. */
export type EventHandleIssued = {
  handle: Handle;
  kind: string;
};

/** A BibTeX key was fixed. */
export type EventBibkeyAssigned = {
  source: SourceId;
  key: string;
};

/** A claim entered the document. Its checks follow. */
export type EventClaimAsserted = {
  claim: Ulid;
  version: Version;
  document: Slug;
  section: Slug;
  slot: "heading" | "body";
  paragraph: Count;
  ord: Count;
  kind: ClaimKind;
  supersedes?: Ulid;
};

/** A claim has a new version. Decisions on the old one do not carry over. */
export type EventClaimRevised = {
  claim: Ulid;
  version: Version;
  document: Slug;
  section: Slug;
  kind: ClaimKind;
  postAudit: boolean;
};

/** A claim left the document. */
export type EventClaimRetracted = {
  claim: Ulid;
  version: Version;
  document: Slug;
  section: Slug;
  reason: "revised_away" | "section_replaced" | "human";
};

/** Attempts are used up; the human decides. */
export type EventClaimParked = {
  claim: Ulid;
  version: Version;
  document: Slug;
  section: Slug;
  attempts: Count;
};

/** The agent asked the human about a claim. */
export type EventClaimEscalated = {
  claim: Ulid;
  version: Version;
  document: Slug;
  section: Slug;
  escalation: Ulid;
};

/** A check ended. Not every result counts (README 4.6). For the human only when `code` is `M-SUPPORT-AUDIT`. */
export type EventCheckRecorded = {
  check: Ulid;
  target: CheckTarget;
  code: CheckCode;
  verdict: Verdict;
  flags: readonly (Flag)[];
  reason?: CheckReason;
  issue?: SupportIssue;
  score?: DecimalString;
  reinstated?: boolean;
};

/** One control probe was answered. Always `withheld`: the altered statement is not a claim, and the totals come with `audit.completed`. */
export type EventProbeRecorded = {
};

/** An audit was accepted and will run. `total` counts claims and probes together. The event ID is the ID of the job. */
export type EventAuditStarted = {
  audit: Ulid;
  document: Slug;
  trigger: "submit" | "release_gate" | "manual";
  total: Count;
};

/** An audit ended. */
export type EventAuditCompleted = {
  audit: Ulid;
  outcome: "completed" | "aborted";
  verdicts: {
    pass: Count;
    fail: Count;
    inconclusive: Count;
  };
  probes: {
    total: Count;
    caught: Count;
    low: Probability;
    high: Probability;
  };
  gap: {
    checkerPassed: Count;
    auditorFailed: Count;
  };
};

/** The agent handed the document in. */
export type EventDocumentSubmitted = {
  document: Slug;
  branch: Ulid;
  documentHash: Sha256;
};

/** A build is stored. A draft is written to `out/` right after this; release files only after the signature. */
export type EventDocumentBuilt = {
  build: Ulid;
  document: Slug;
  branch: Ulid;
  profile: Profile;
  targets: readonly (string)[];
  documentHash: Sha256;
};

/** A run of the release gate was accepted. The event ID is the ID of the job. Without a later `release.gated` the run was interrupted or cancelled. */
export type EventReleaseStarted = {
  release: Ulid;
  document: Slug;
};

/** A release gate ended. `obligations` is their number. */
export type EventReleaseGated = {
  release: Ulid;
  document: Slug;
  build: Ulid;
  outcome: "ready" | "blocked";
  obligations: Count;
};

/** Claims were drawn at random for the human to review: `size` out of `population`. They are added to earlier ones of the same release. */
export type EventReleaseSampled = {
  release: Ulid;
  population: Count;
  size: Count;
};

/** The human signed. The files of `build` are published as they are. */
export type EventReleaseSigned = {
  release: Ulid;
  document: Slug;
  build: Ulid;
  documentHash: Sha256;
};

/** A bundle was written to `bundles/`. */
export type EventBundleExported = {
  file: ProjectPath;
  sha256: Sha256;
  bytes: Count;
  format: string;
  profile: "draft" | "release" | "check-bib";
  document?: Slug;
  release?: Ulid;
};

/** Something needs the human. */
export type EventQueueItemCreated = {
  item: Ulid;
  document: Slug;
  priority: Count;
  kind: QueueKind;
  claim?: ClaimRef;
  source?: SourceId;
  check?: Ulid;
};

/** The human decided. Fields depend on `decision`. */
export type EventHumanDecided = {
  decision: "sign" | "reject" | "accept_unverified" | "request_revision" | "retract" | "override" | "sign_plan" | "acknowledge" | "consent_online" | "choose_models";
  claim?: Ulid;
  version?: Version;
  item?: Ulid;
  check?: SourceCheckCode;
  source?: SourceId;
  release?: Ulid;
  obligation?: ObligationFacts;
  plan?: Ulid;
  files?: Count;
  services?: readonly (RegistryName)[];
  /** `choose_models`: roles that have another model, or none, from here on. */
  roles?: readonly (Role)[];
  /** `choose_models`: what the person has allowed to be sent, and to whom. Never an address. */
  destinations?: readonly ({
    /** Name of the entry of `[models]`. */
    entry: string;
    /** ID in the catalogue. Null for an address that the person has entered. */
    service: string | null;
    roles: readonly (Role)[];
    sends: readonly (SentText)[];
  })[];
};

/** The agent asks and waits. */
export type EventEscalationRaised = {
  escalation: Ulid;
  kind: "infeasible" | "no_access" | "decision" | "question";
  message: WorkText;
  claim?: ClaimRef;
};

/** The human answered. */
export type EventEscalationAnswered = {
  escalation: Ulid;
  option?: Count;
};

/** The previous server did not stop cleanly. */
export type EventLedgerLockRecovered = {
  pid: Count;
  startedAt?: Timestamp;
};

/** The end of the ledger was repaired. With `lost`, a person accepted that confirmed events are gone: the ledger once ended at `lost.head`, and numbers from `lost.from` on are used again. With `unprovenEnd`, a person accepted that nothing proves the ledger was complete here. */
export type EventLedgerRecovered = {
  removedBytes: Count;
  lost?: {
    from: Count;
    head: Cursor;
  };
  unprovenEnd?: {
    head: string;
  };
};

export type Settings = {
  cursor: Cursor;
  /** Hash of the bytes of keraia.toml now. Every change names it. Absent when the file cannot be read. */
  revision?: Sha256;
  file: SettingsFile;
  /** What the server uses now, whatever stands in the file. */
  setup: ModelSetup;
};

/** How keraia.toml compares with what the server uses. The server never takes over an edit by itself. */
export type SettingsFile = {
  /** `edited`: somebody changed the file since, and it is valid. `invalid`, `unreadable`: `fields` says where. In all three the settings of before stay in use. */
  state: "in_force" | "edited" | "invalid" | "unreadable";
  /** Names of settings below `models` and `roles` that differ, as in `models.main.model`. A preview without `roles` shows their values, and applying it puts them in force. */
  edited: readonly (string)[];
  /** Names of all other settings that differ. They need a restart of the server. */
  needsRestart: readonly (string)[];
  fields?: readonly ({
    /** Name of a setting, or line and column. */
    path: string;
    problem: string;
  })[];
};

export type ModelSetup = {
  /** True when nobody has given the generator a model yet, or when the model it has cannot work until the person sets something up: a key, an address, a program, a sign-in. Computed, not stored. False for a role that the person has disabled and for a service that is only down. */
  needed: boolean;
  roles: {
    generator: RoleSetting;
    /** Another model that the generator may ask for sources, for a second look at a passage, or for evidence against a claim. Nobody needs one: `never_set` is a complete setting. */
    colleague?: RoleSetting;
    extractor: RoleSetting;
    checker: RoleSetting;
    auditor: RoleSetting;
  };
  /** Every entry of `[models]`, also those no role uses. `NewSession.roles` takes their names. */
  entries: readonly (ModelEntry)[];
  /** Absent without a generator or without an auditor. */
  independence?: Independence;
  problems: readonly (SettingsProblem)[];
};

export type RoleSetting = {
  /** `disabled`: keraia.toml says `none`, so somebody decided it. `never_set`: the file says nothing about the role. Nothing answers for it in either case. */
  state: "set" | "disabled" | "never_set";
  /** Name of its entry in `entries`. Absent for `minicheck`. */
  entry?: string;
  /** What a session that starts now would be bound to. Absent when that cannot be told; `problems` says why. */
  binding?: RoleBinding;
};

/** `agent`: the client of a vendor that the person has installed and signed in to. `api_key`: a provider on the internet. `local`: a model server of the person. Local servers need no key as a rule, and one can stand on another computer. */
export type ModelConnection = "agent" | "api_key" | "local";

export type ModelEntry = {
  /** Name below `models` in keraia.toml. */
  entry: string;
  /** ID as in `listServices`. Absent for an address that a person has entered. */
  service?: string;
  /** Name of the service for people. */
  name?: string;
  connection: ModelConnection;
  /** Protocol. As in `RoleBinding`. */
  provider: string;
  model: string;
  /** `unknown` when neither the catalogue nor the file says it. */
  family: string;
  /** `remote`: text leaves this computer. */
  endpoint: "local" | "remote";
  /** Host and port that get the text. Absent for an agent: its client decides that. */
  host?: string;
  /** Name of the environment variable that holds the key. Absent when none is used. */
  keyVariable?: string;
  state: ServiceState;
  pays: Payment;
  price: ModelPrice;
  usedBy: readonly (Role)[];
};

/** `ready`: a variable is set, a local server has answered, or a client says that somebody is signed in. That a key is accepted shows only after `askService`. `not_checked`: the client is installed, and nobody has asked it yet in this run of the server. `key_missing`: the server process does not have the variable. `not_isolated`: the client is there and somebody is signed in, but Keraia cannot keep something else out of its requests, so it sends it nothing. `not_running`: nothing listens there. `no_answer`: something does and is silent. */
export type ServiceState = "ready" | "not_checked" | "key_missing" | "key_refused" | "no_credit" | "address_missing" | "not_installed" | "does_not_run" | "unsupported_version" | "signed_out" | "not_isolated" | "not_running" | "no_answer" | "unreachable";

/** `plan`: counts against the subscription the client of a vendor is signed in with; the vendor may go on at extra cost when it is used up. `nothing`: the person's own computer. `unknown`: for an agent, until it was asked, because its client may also use a key. */
export type Payment = "per_token" | "plan" | "nothing" | "unknown";

/** A page of a vendor. Open it only after a key press. */
export type CatalogueLink = string;

export type Day = string;

/** From the catalogue, with its source. Null when none is known. */
export type ModelPrice = (null | {
  /** Per million tokens. */
  input: DecimalString;
  /** Per million tokens. */
  output: DecimalString;
  currency: "USD";
  source: CatalogueLink;
  /** When somebody read it there. */
  date: Day;
});

/** Computed by the server, from the settings. The auditor is compared with everybody who takes part: the generator and the colleague. What counts for a label is the model that has answered (`VerifierIdentity.relation`). */
export type Independence = {
  /** Family. */
  generator: string;
  /** Family. */
  auditor: string;
  /** Show a permanent warning for `same` and `unknown`. */
  relation: "different" | "same" | "unknown";
  /** What policy.toml says. With `forbid` nothing can be released unless the relation is `different`. */
  policy: "allow_marked" | "forbid";
  /** Unreleased documents in which a model of the auditor's family took part, by writing claims or as a colleague, although nobody of that family would now. For these the auditor is not independent. */
  documents?: readonly (Slug)[];
  message: string;
};

export type SettingsProblem = {
  role?: Role;
  entry?: string;
  code: "key_missing" | "key_refused" | "no_credit" | "address_missing" | "not_installed" | "does_not_run" | "unsupported_version" | "signed_out" | "not_isolated" | "not_running" | "no_answer" | "unreachable" | "unknown_model" | "no_tools" | "no_structured_output" | "small_context" | "terms_forbid" | "unencrypted" | "minicheck_missing" | "file_not_editable";
  /** True when it keeps the choice from being applied. Everything else is said and allowed. */
  blocks: boolean;
  /** One sentence for a person. */
  message: string;
  setUp?: SetUp;
};

/** What the person can do outside of Keraia. Print it. Never run a command, never open a page without a key press, never ask for a key. */
export type SetUp = {
  /** Variable to set in the shell from which the server is started. The server reads its environment once, so a restart follows. */
  keyVariable?: string;
  /** Where to get a key, or the program. */
  page?: CatalogueLink;
  /** Signs in to the vendor's client, for example `claude auth login`. */
  command?: string;
};

export type ServiceList = {
  services: readonly (Service)[];
  /** Advice for the present settings. Show it as advice; nothing is chosen until the person chooses it. */
  suggestions: readonly ({
    role: Role;
    service: string;
    model: string;
    message: string;
  })[];
};

export type Service = {
  service: string;
  name: string;
  connection: ModelConnection;
  /** Host that gets the text. Absent for an agent, whose client decides that, and when the person has to enter the address. */
  host?: string;
  state: ServiceState;
  /** When `askService` last had an answer, in this run of the server. */
  askedAt?: Timestamp;
  /** What it needs in any case, also when it is `ready`. */
  setUp: SetUp;
  pays: Payment;
  /** True for a service that hands the text to further providers. */
  passesOn: boolean;
  /** Whether a choice may or must name an address of its own. */
  address: "fixed" | "optional" | "required";
  /** How well Keraia knows this service. */
  checked: {
    /** `live`: a request of ours was answered. `recorded`: tested against a real answer that was kept. `documentation`: only read about. */
    how: "live" | "recorded" | "documentation";
    date: Day;
    sources: readonly (CatalogueLink)[];
  };
  terms: readonly (ServiceTerms)[];
  /** `service`: it has named them itself. */
  modelsFrom: "catalogue" | "service";
  models: readonly (ServiceModel)[];
};

/** What the provider says it does with one's text. Keraia cannot see which plan a key or an account belongs to, so show every row. */
export type ServiceTerms = {
  plan: "free" | "paid" | "any";
  /** `unknown`: no statement was found. Say that, never "no". */
  training: "yes" | "no" | "opt_out" | "opt_in" | "unknown";
  /** Whether people may read it. */
  humanReview: "yes" | "no" | "unknown";
  note: string;
  source: CatalogueLink;
  /** When somebody read it there. */
  date: Day;
};

export type ServiceModel = {
  /** What a choice names. */
  model: string;
  name: string;
  /** `unknown` is possible. */
  family: string;
  /** False: not in the catalogue. It can be chosen; Keraia assumes little about it. */
  known: boolean;
  /** For local services. Some pass a model on to a computer of their vendor; `elsewhere` is then a remote destination. */
  runsOn?: "this_computer" | "elsewhere" | "unknown";
  contextWindow?: Count;
  maxOutput?: Count;
  tools: boolean;
  /** `schema`: the service enforces the form of an answer. `tool`: through one forced call. `prompt`: only asked for. Keraia checks it in any case. */
  structuredOutput: "schema" | "tool" | "prompt" | "none";
  price: ModelPrice;
  fits: {
    generator: ModelFit;
    colleague?: ModelFit;
    extractor: ModelFit;
    checker: ModelFit;
    auditor: ModelFit;
  };
};

export type ModelFit = {
  /** `no`: a preview with it cannot be applied. `weak`: allowed, with a problem that says so. */
  fit: "yes" | "weak" | "no";
  /** Present unless `fit` is `yes`. */
  reason?: "no_tools" | "no_structured_output" | "small_context" | "terms_forbid" | "unknown_model";
};

export type ServiceAsked = CommandResult & {
  service: Service;
};

export type RoleChoice = ({
  /** Disables the role. For the generator this is how a person says that no model shall write. */
  use: "none";
} | {
  /** Only for the checker and the auditor. */
  use: "minicheck";
} | {
  use: "entry";
  /** Name of an entry of `[models]`. */
  entry: string;
} | {
  use: "service";
  service: string;
  model: ModelName;
  /** Where `Service.address` is `optional` or `required`. */
  address?: ModelAddress;
  /** Another variable than the one of the catalogue. */
  keyVariable?: KeyVariable;
} | {
  use: "address";
  address: ModelAddress;
  /** Protocol that it speaks. */
  provider: "anthropic" | "openai-chat" | "openai-responses" | "gemini";
  model: ModelName;
  /** Absent when it needs no key. */
  keyVariable?: KeyVariable;
});

/** Only the roles that change. All others stay as the file has them. */
export type RoleChoices = {
  generator?: RoleChoice;
  colleague?: RoleChoice;
  extractor?: RoleChoice;
  checker?: RoleChoice;
  auditor?: RoleChoice;
};

export type ModelName = string;

/** Without a user name, a password, a query or a fragment, because keys are put there. It is kept in keraia.toml only; answers name the host. */
export type ModelAddress = string;

/** Name of an environment variable, never a key. What looks like a key is refused with `invalid_request`, and the value is not repeated, stored or logged. So are a variable that holds the sign-in of a vendor's client, and one that the catalogue assigns to another service: a key goes only where it belongs. */
export type KeyVariable = string;

export type SettingsRequest = {
  /** `Settings.revision` the person has looked at. */
  revision: Sha256;
  roles?: RoleChoices;
};

export type SettingsApproval = {
  revision: Sha256;
  /** As in the preview. */
  roles?: RoleChoices;
  /** `SettingsPreview.consent` of what was on the screen. */
  consent: Sha256;
};

/** `conversation`: messages of the person, INSTRUCTIONS.md, the plan and what the model said. `draft`: the text that is being written. `source_texts`: passages of sources, up to whole papers, also from the library. `work_files`: files in `work/` and the output of commands. `plan_question`: the question of the plan. `sentences`: single sentences of the document, each with the passages it cites. */
export type SentText = Shared.SentText;

export type Destination = {
  /** Absent for an address that a person has entered. */
  service?: string;
  /** Name of the service, or the host. */
  name: string;
  connection: ModelConnection;
  /** Host and port. Absent for an agent: the client on this computer sends the text on, and its own settings decide where. Say that. */
  host?: string;
  /** Variable whose key goes along. */
  keyVariable?: string;
  roles: readonly (Role)[];
  sends: readonly (SentText)[];
  /** True when, under the settings in force, one of these roles does not send there. Name it before the key that applies. */
  isNew: boolean;
  /** As in `Service`. */
  passesOn: boolean;
  /** Empty for an address that a person has entered: nothing is known. */
  terms: readonly (ServiceTerms)[];
};

export type SettingsPreview = CommandResult & {
  revision: Sha256;
  /** Stands for this proposal: changes, roles, destinations, independence and terms. Send it to `applySettings` once the person has agreed. Absent when a problem blocks. The state of services is not in it, so a server that comes up meanwhile does not matter. */
  consent?: Sha256;
  /** Every setting that would change, also those somebody has edited by hand. `name = value` is a line of TOML that a person could write into the file. Empty when all is so already. */
  changes: readonly ({
    name: string;
    /** Absent for a line that somebody has removed. */
    value?: DisplayText;
    /** Value in force. Absent for a new setting. */
    was?: DisplayText;
    /** `file`: an edit by hand that would come into force along with the choice. */
    by: "choice" | "file";
    /** Name of the server on this computer that says so, for an ability of a model that the catalogue cannot know. Show it with the line: nobody has checked it. */
    reportedBy?: string;
  })[];
  /** All roles and entries as they would be. */
  setup: ModelSetup;
  /** Everybody outside this computer who would get text. Applying the preview is the consent to exactly this. */
  destinations: readonly (Destination)[];
  /** Live sessions that would go on with other models than new ones. A document changes over with a new session that `continues` the live one; until then its audits use the auditor of its session, too. */
  sessions: readonly ({
    session: Ulid;
    document: Slug;
    /** Roles that differ. */
    roles: readonly (Role)[];
  })[];
};

export type SettingsApplied = CommandResult & {
  settings: Settings;
};

/** `{}`. Every command has a JSON body, also when there is nothing to say. */
export type EmptyRequest = Record<string, never>;

export type NewSession = {
  /** Existing document to work on, or the slug to reserve for a new one. */
  document: Slug;
  /** The session to go on from: the live one, which this ends, or one that has ended. Required when the document has a live session. If another session has gone on from it already, the answer is `branch_changed`. */
  continues?: Ulid;
  /** Names of models from `[models]` in keraia.toml, `minicheck` or `none`, for this session only. */
  roles?: {
    generator?: string;
    colleague?: string;
    extractor?: string;
    checker?: string;
    auditor?: string;
  };
  /** For unattended runs. The kernel confirms the first plan of this session, not a person, and the bundle says so. Recorded with the session. Later plans need a person, and so does a session that continues this one. */
  autoConfirmPlan: boolean;
};

export type NewInput = {
  text: string;
  /** `steer`: after the tool calls of the current response. `queue`: when the agent is idle. No difference while the session is idle or paused. */
  mode: "queue" | "steer";
};

export type AbortRequest = {
  /** `turn` of the session as last seen. A turn that is already over is left alone, so a late abort cannot hit the next one. */
  turn: Ulid;
};

/** `{}` confirms the plan as it is. Any field replaces that part of the plan. */
export type PlanEdits = {
  question?: string;
  scope?: PlanScope;
  outline?: readonly (PlanSection)[];
};

export type EscalationAnswer = {
  text: string;
  /** Index in `options` when one was chosen. */
  option?: Count;
};

export type QueryDecision = {
  /** True sends the query to the web search provider; false refuses the tool call. */
  send: boolean;
};

export type BranchPoint = {
  /** `seq` of the last event to keep. */
  from: Count;
};

export type BranchSelection = {
  branch: Ulid;
  /** The branch the client saw as active. */
  expected: Ulid;
};

export type ClaimEdit = {
  /** The version that was edited. */
  version: Version;
  /** One line of the claim channel. Quotations stay `{q}` lines with an anchor, also for people. The anchor is one or more whole sentences of the source. */
  cm: string;
};

export type GlossaryChange = {
  /** Each term needs a letter: `42` alone would let every 42 pass. */
  add?: readonly (string)[];
  remove?: readonly (string)[];
};

export type BuildRequest = {
  targets: readonly ("review" | "clean")[];
  pdf: boolean;
  /** Overwrite files in `out/` that somebody changed after the last build. */
  replaceModified: boolean;
};

export type ReleaseRequest = {
  document: Slug;
};

export type SignRequest = {
  /** The full hash. The short form the person types is compared in the client. */
  documentHash: Sha256;
  basis: Sha256;
};

export type BundleRequest = {
  document: Slug;
  /** Export this signed release. Without it the present state is exported as a draft. */
  release?: Ulid;
  includeChat: boolean;
  includeModelTraffic: boolean;
  includeWork: boolean;
};

export type VerifyRequest = {
  /** A file directly under `bundles/`. For anything else use `keraia-kernel verify`, which needs no server. */
  file: ProjectPath;
  online: boolean;
};

export type BibliographyRequest = {
  name: string;
  content: string;
  /** DOIs and titles of the entries go to the registries. With false only cached answers are used. */
  consentOnline: boolean;
  bundle: boolean;
};

export type ImportRequest = {
  from: "folder" | "zotero";
  /** Subfolder of a configured library folder. Without it, all of them. */
  path?: ProjectPath;
  /** `outbound.consent` of an earlier import. Without it nothing leaves the machine. */
  consent?: Sha256;
};

export type WebUrls = {
  document: Slug;
  urls: readonly (string)[];
};

export type RestoreRequest = {
  path: ProjectPath;
  /** The version to bring back, from `getWorkspaceHistory`. */
  blob: BlobName;
  /** `sha256` of the file as `getWorkspace` showed it, or null when there was none. The server compares it with the content on disk. */
  expected: (Sha256 | null);
};

export type SessionStarted = CommandResult & {
  session: Session;
};

export type SessionChanged = CommandResult & {
  session: SessionSummary;
};

export type InputAccepted = CommandResult & {
  input: Ulid;
  /** The question that must be answered before the agent sees this message. A plan is no such question. */
  blockedBy: "escalation" | "query" | null;
};

export type PlanConfirmed = CommandResult & {
  /** The plan in force. After edits it has a new ID. */
  plan: Plan;
};

export type BranchSelected = CommandResult & {
  document: DocumentSummary;
};

export type ClaimChanged = CommandResult & {
  claim: ClaimSummary;
  /** A decision on the previous version that no longer applies. */
  droppedDecision: (DecisionView | null);
};

export type GlossaryChanged = CommandResult & {
  glossary: readonly (DisplayText)[];
  /** Claims whose number checks have to be repeated. They are `pending` until that is done. */
  affected: Affected;
};

export type JobAccepted = CommandResult & {
  /** With `changed: false` this is the equal job that was already running. */
  job: Job;
};

export type ReleaseAccepted = CommandResult & {
  job: Job;
  release: Ulid;
};

export type ReleaseSigned = CommandResult & {
  release: ReleaseSummary;
  /** `release_finish`: builds the clean text and writes the bundle. */
  job: Job;
};

export type WebUrlsAdded = CommandResult & {
  results: readonly ({
    url: string;
    accepted: boolean;
    handle?: Handle;
    /** `work`: a scholarly address, read through the registries. */
    kind?: "web" | "work";
    reason?: "invalid_url" | "address_not_public" | "blocked_domain" | "port_not_allowed";
  })[];
};

export type WorkspaceRestored = CommandResult & {
  file: WorkspaceFile;
};

export type SessionPage = {
  items: readonly (SessionSummary)[];
  nextPage: NextPage;
  cursor: Cursor;
};

export type SessionItemPage = {
  /** Newest first. */
  items: readonly (SessionItem)[];
  nextPage: NextPage;
  cursor: Cursor;
};

export type DocumentPage = {
  items: readonly (DocumentSummary)[];
  nextPage: NextPage;
  cursor: Cursor;
};

export type ClaimPage = {
  items: readonly (ClaimSummary)[];
  nextPage: NextPage;
  total: Count;
  cursor: Cursor;
};

export type SourcePage = {
  items: readonly (SourceSummary)[];
  nextPage: NextPage;
  total: Count;
  cursor: Cursor;
};

export type SearchPage = {
  items: readonly (SearchSummary)[];
  nextPage: NextPage;
  cursor: Cursor;
};

export type QueuePage = {
  items: readonly (QueueItem)[];
  nextPage: NextPage;
  total: Count;
  counts: readonly ({
    kind: QueueKind;
    count: Count;
  })[];
  cursor: Cursor;
};

export type JobPage = {
  /** Newest first, without `result`. Running jobs, the last 200 finished ones of this server process, and audits and gates that were interrupted. */
  items: readonly (Job)[];
};

export type ShellRunPage = {
  items: readonly (ShellRun)[];
  nextPage: NextPage;
  cursor: Cursor;
};

export type WorkspaceTree = {
  /** Sorted by path. */
  files: readonly (WorkspaceFile)[];
  /** True beyond 20,000 entries. */
  truncated: boolean;
  cursor: Cursor;
};

export type WorkspaceHistory = {
  path: ProjectPath;
  /** Newest first. */
  versions: readonly (WorkspaceVersion)[];
  cursor: Cursor;
};

export type LedgerPage = {
  events: readonly ({
    v: 1;
    seq: Count;
    prev: Sha256;
    type: string;
    /** Random public ID of the document, or null for events of the project. Not the slug. */
    doc: (string | null);
    id: Ulid;
    ts: Timestamp;
    session?: Ulid;
    actor: Actor;
    /** The command that wrote the event, when several events belong together. */
    command?: {
      key: string;
      fingerprint: string;
      index: Count;
      count: Version;
    };
    data: object;
    hash: Sha256;
  })[];
  /** Position of the last event of the page. Absent when the page is empty. */
  last?: Cursor;
  more: boolean;
};

/** Token for the next page, null at the end. */
export type NextPage = (PageToken | null);

/** `data` of the client view of each event type. */
export interface EventViews {
  "project.initialized": EventProjectInitialized;
  "config.recorded": EventConfigRecorded;
  "policy.recorded": EventPolicyRecorded;
  "glossary.updated": EventGlossaryUpdated;
  "document.created": EventDocumentCreated;
  "document.branch_selected": EventDocumentBranchSelected;
  "plan.recorded": EventPlanRecorded;
  "plan.confirmed": EventPlanConfirmed;
  "session.started": EventSessionStarted;
  "session.branched": EventSessionBranched;
  "session.paused": EventSessionPaused;
  "session.resumed": EventSessionResumed;
  "session.ended": EventSessionEnded;
  "context.epoch_started": EventContextEpochStarted;
  "input.received": EventInputReceived;
  "model.requested": EventModelRequested;
  "model.responded": EventModelResponded;
  "assistant.visible": EventAssistantVisible;
  "tool.called": EventToolCalled;
  "tool.completed": EventToolCompleted;
  "tool.failed": EventToolFailed;
  "tool.denied": EventToolDenied;
  "exec.started": EventExecStarted;
  "exec.completed": EventExecCompleted;
  "workspace.written": EventWorkspaceWritten;
  "workspace.observed": EventWorkspaceObserved;
  "search.performed": EventSearchPerformed;
  "source.registered": EventSourceRegistered;
  "source.merged": EventSourceMerged;
  "snapshot.stored": EventSnapshotStored;
  "snapshot.extracted": EventSnapshotExtracted;
  "fragments.segmented": EventFragmentsSegmented;
  "handle.issued": EventHandleIssued;
  "bibkey.assigned": EventBibkeyAssigned;
  "claim.asserted": EventClaimAsserted;
  "claim.revised": EventClaimRevised;
  "claim.retracted": EventClaimRetracted;
  "claim.parked": EventClaimParked;
  "claim.escalated": EventClaimEscalated;
  "check.recorded": EventCheckRecorded;
  "probe.recorded": EventProbeRecorded;
  "audit.started": EventAuditStarted;
  "audit.completed": EventAuditCompleted;
  "document.submitted": EventDocumentSubmitted;
  "document.built": EventDocumentBuilt;
  "release.started": EventReleaseStarted;
  "release.gated": EventReleaseGated;
  "release.sampled": EventReleaseSampled;
  "release.signed": EventReleaseSigned;
  "bundle.exported": EventBundleExported;
  "queue.item_created": EventQueueItemCreated;
  "human.decided": EventHumanDecided;
  "escalation.raised": EventEscalationRaised;
  "escalation.answered": EventEscalationAnswered;
  "ledger.lock_recovered": EventLedgerLockRecovered;
  "ledger.recovered": EventLedgerRecovered;
}

/** Per operation: path and query parameters after decoding, the body of the request, and the body of the successful answer. */
export interface Operations {
  getHealth: { kind: "query"; params: Record<string, never>; body: undefined; ok: Health };
  getCapabilities: { kind: "query"; params: Record<string, never>; body: undefined; ok: Capabilities };
  getProject: { kind: "query"; params: Record<string, never>; body: undefined; ok: Project };
  getCommand: { kind: "query"; params: { key: string }; body: undefined; ok: CommandOutcome };
  getSettings: { kind: "query"; params: Record<string, never>; body: undefined; ok: Settings };
  listServices: { kind: "query"; params: Record<string, never>; body: undefined; ok: ServiceList };
  askService: { kind: "command"; params: { service: string }; body: Raw<EmptyRequest>; ok: ServiceAsked };
  previewSettings: { kind: "command"; params: Record<string, never>; body: Raw<SettingsRequest>; ok: SettingsPreview };
  applySettings: { kind: "command"; params: Record<string, never>; body: Raw<SettingsApproval>; ok: SettingsApplied };
  changeGlossary: { kind: "command"; params: Record<string, never>; body: Raw<GlossaryChange>; ok: GlossaryChanged };
  streamEvents: { kind: "query"; params: { after?: (Cursor | "start") }; body: undefined; ok: Response };
  listLedgerEvents: { kind: "query"; params: { after?: (Cursor | "start"); limit: number; type?: string }; body: undefined; ok: LedgerPage };
  listSessions: { kind: "query"; params: { limit: number; page?: PageToken; document?: Slug; state?: "running" | "idle" | "paused" | "ended" }; body: undefined; ok: SessionPage };
  createSession: { kind: "command"; params: Record<string, never>; body: Raw<NewSession>; ok: SessionStarted };
  getSession: { kind: "query"; params: { session: Ulid }; body: undefined; ok: Session };
  listSessionItems: { kind: "query"; params: { session: Ulid; limit: number; page?: PageToken }; body: undefined; ok: SessionItemPage };
  sendInput: { kind: "command"; params: { session: Ulid }; body: Raw<NewInput>; ok: InputAccepted };
  abortTurn: { kind: "command"; params: { session: Ulid }; body: Raw<AbortRequest>; ok: SessionChanged };
  resumeSession: { kind: "command"; params: { session: Ulid }; body: Raw<EmptyRequest>; ok: SessionChanged };
  branchSession: { kind: "command"; params: { session: Ulid }; body: Raw<BranchPoint>; ok: SessionStarted };
  decideQuery: { kind: "command"; params: { session: Ulid; invocation: Ulid }; body: Raw<QueryDecision>; ok: SessionChanged };
  answerEscalation: { kind: "command"; params: { escalation: Ulid }; body: Raw<EscalationAnswer>; ok: SessionChanged };
  getPlan: { kind: "query"; params: { plan: Ulid }; body: undefined; ok: Plan };
  confirmPlan: { kind: "command"; params: { plan: Ulid }; body: Raw<PlanEdits>; ok: PlanConfirmed };
  listDocuments: { kind: "query"; params: { limit: number; page?: PageToken }; body: undefined; ok: DocumentPage };
  getDocument: { kind: "query"; params: { document: Slug }; body: undefined; ok: Document };
  renderDocument: { kind: "query"; params: { document: Slug; view: "terminal"; section?: Slug }; body: undefined; ok: Render };
  selectBranch: { kind: "command"; params: { document: Slug }; body: Raw<BranchSelection>; ok: BranchSelected };
  startAudit: { kind: "command"; params: { document: Slug }; body: Raw<EmptyRequest>; ok: JobAccepted };
  startBuild: { kind: "command"; params: { document: Slug }; body: Raw<BuildRequest>; ok: JobAccepted };
  listClaims: { kind: "query"; params: { limit: number; page?: PageToken; document?: Slug; label?: ClaimLabel; source?: SourceId }; body: undefined; ok: ClaimPage };
  getClaim: { kind: "query"; params: { claim: Ulid }; body: undefined; ok: Claim };
  editClaim: { kind: "command"; params: { claim: Ulid }; body: Raw<ClaimEdit>; ok: ClaimChanged };
  getFragment: { kind: "query"; params: { fragment: Ulid; context: number }; body: undefined; ok: Fragment };
  listSources: { kind: "query"; params: { limit: number; page?: PageToken; document?: Slug; attention?: boolean }; body: undefined; ok: SourcePage };
  getSource: { kind: "query"; params: { source: SourceId }; body: undefined; ok: Source };
  listSearches: { kind: "query"; params: { limit: number; page?: PageToken; document?: Slug }; body: undefined; ok: SearchPage };
  getSearch: { kind: "query"; params: { trace: Ulid }; body: undefined; ok: Search };
  getBlob: { kind: "query"; params: { sha256: Sha256 }; body: undefined; ok: Response };
  importLibrary: { kind: "command"; params: Record<string, never>; body: Raw<ImportRequest>; ok: JobAccepted };
  addWebUrls: { kind: "command"; params: Record<string, never>; body: Raw<WebUrls>; ok: WebUrlsAdded };
  listQueue: { kind: "query"; params: { limit: number; page?: PageToken; document?: Slug; kind?: QueueKind }; body: undefined; ok: QueuePage };
  recordDecisions: { kind: "command"; params: Record<string, never>; body: Raw<DecisionRequest>; ok: DecisionResult };
  startRelease: { kind: "command"; params: Record<string, never>; body: Raw<ReleaseRequest>; ok: ReleaseAccepted };
  getRelease: { kind: "query"; params: { release: Ulid }; body: undefined; ok: Release };
  signRelease: { kind: "command"; params: { release: Ulid }; body: Raw<SignRequest>; ok: ReleaseSigned };
  exportBundle: { kind: "command"; params: Record<string, never>; body: Raw<BundleRequest>; ok: JobAccepted };
  verifyBundle: { kind: "command"; params: Record<string, never>; body: Raw<VerifyRequest>; ok: JobAccepted };
  checkBibliography: { kind: "command"; params: Record<string, never>; body: Raw<BibliographyRequest>; ok: JobAccepted };
  listJobs: { kind: "query"; params: Record<string, never>; body: undefined; ok: JobPage };
  getJob: { kind: "query"; params: { job: Ulid }; body: undefined; ok: Job };
  cancelJob: { kind: "command"; params: { job: Ulid }; body: Raw<EmptyRequest>; ok: JobAccepted };
  getWorkspace: { kind: "query"; params: Record<string, never>; body: undefined; ok: WorkspaceTree };
  getWorkspaceHistory: { kind: "query"; params: { path: ProjectPath }; body: undefined; ok: WorkspaceHistory };
  restoreWorkspaceFile: { kind: "command"; params: Record<string, never>; body: Raw<RestoreRequest>; ok: WorkspaceRestored };
  listShellRuns: { kind: "query"; params: { limit: number; page?: PageToken; session?: Ulid }; body: undefined; ok: ShellRunPage };
}
