// SPDX-License-Identifier: AGPL-3.0-only

// Every error the server may answer, and every reason why it may refuse to start. test/skeleton/tables.test.ts compares
// both with docs/api. Changed only together with the contract, by the owner of src/ports.

import { Refusal } from "@keraia/host";
import type { Error as ErrorBody, ErrorCode, ErrorDetails } from "./contract/index.ts";

type Applied = ErrorBody["error"]["applied"];

interface ErrorEntry {
  readonly status: number;
  /**
   * What became of a command that gets this answer (README 4.2). `no`: no attempt with its key is recorded.
   * `not_by_this_attempt`: this one did nothing, and an earlier one was not looked for or cannot be judged. `unknown`:
   * this one may be recorded.
   */
  readonly applied: Applied;
  /** One sentence for a person. Fixed, so that nothing from a model, a file or an exception can get into it. */
  readonly message: string;
  /** Fields of `details` that come with the code. */
  readonly details?: readonly (keyof ErrorDetails)[];
  /** When it makes sense to try again. */
  readonly retryAfterMs?: number;
}

export const ERRORS = {
  invalid_request: { status: 400, applied: "no", message: "The request does not match the contract of this API.", details: ["fields"] },
  invalid_cursor: { status: 400, applied: "no", message: "The position in the ledger is missing or has the wrong form." },
  idempotency_key_invalid: { status: 400, applied: "no", message: "The Idempotency-Key is missing or has the wrong form." },
  token_required: { status: 401, applied: "not_by_this_attempt", message: "This port needs the token of the running server." },
  client_header_required: { status: 403, applied: "not_by_this_attempt", message: "The header X-Keraia-Client is missing or has the wrong form." },
  origin_refused: { status: 403, applied: "not_by_this_attempt", message: "Requests from web pages of other origins are refused." },
  blob_not_served: { status: 403, applied: "no", message: "Stored bytes of this kind are never served." },
  not_found: { status: 404, applied: "no", message: "There is no such object in this project." },
  blob_missing: { status: 404, applied: "no", message: "The ledger names these bytes, but the file is gone." },
  method_not_allowed: { status: 405, applied: "no", message: "This path does not have that method." },
  command_in_progress: { status: 409, applied: "unknown", message: "The first request with this key is still running.", retryAfterMs: 1_000 },
  history_diverged: { status: 409, applied: "no", message: "This ledger does not have the event at that position.", details: ["head"] },
  version_conflict: { status: 409, applied: "no", message: "The claim has a newer version.", details: ["current"] },
  decision_conflict: { status: 409, applied: "no", message: "Nothing was recorded: at least one decision no longer matches what was shown.", details: ["conflicts"] },
  claim_not_active: { status: 409, applied: "no", message: "The claim is no longer part of the document.", details: ["current"] },
  plan_superseded: { status: 409, applied: "no", message: "There is a newer version of this plan.", details: ["plan"] },
  plan_already_confirmed: { status: 409, applied: "no", message: "A plan was confirmed before.", details: ["plan"] },
  slug_taken: { status: 409, applied: "no", message: "Another document has this name." },
  session_active: { status: 409, applied: "no", message: "The document already has a live session.", details: ["session"] },
  session_ended: { status: 409, applied: "no", message: "The session has ended and accepts nothing more." },
  session_busy: { status: 409, applied: "no", message: "The state of a session does not allow this now.", details: ["session"] },
  settings_changed: { status: 409, applied: "no", message: "The settings are not those the session began with. Nothing was recorded.", details: ["changed"] },
  already_answered: { status: 409, applied: "no", message: "The question was answered before.", details: ["answer"] },
  branch_changed: { status: 409, applied: "no", message: "Another branch has become active.", details: ["branch"] },
  content_changed: { status: 409, applied: "no", message: "The file is not the one that was shown.", details: ["sha256"] },
  workspace_busy: { status: 409, applied: "no", message: "A shell command is running in the workspace." },
  output_modified: { status: 409, applied: "no", message: "Files of the last build were changed by hand.", details: ["files"] },
  output_blocked: { status: 409, applied: "no", message: "A link, or something else than a folder, is in the way of the build.", details: ["files"] },
  nothing_submitted: { status: 409, applied: "no", message: "The document has not been handed in yet." },
  release_not_ready: { status: 409, applied: "no", message: "The release gate has not passed." },
  release_stale: { status: 409, applied: "no", message: "Something this signature would cover has changed since the gate.", details: ["staleReason"] },
  release_already_signed: { status: 409, applied: "no", message: "The release is already signed." },
  consent_changed: { status: 409, applied: "no", message: "The list of what would be sent is not the one that was shown.", details: ["consent"] },
  job_conflict: { status: 409, applied: "no", message: "Another job of this kind is in the way, or this job cannot be cancelled.", details: ["job"] },
  payload_too_large: { status: 413, applied: "no", message: "The request, or what it would record, is too large.", details: ["limit"] },
  unsupported_media_type: { status: 415, applied: "no", message: "The body must be application/json in UTF-8." },
  range_not_satisfiable: { status: 416, applied: "no", message: "The range lies outside the content." },
  bad_host: { status: 421, applied: "not_by_this_attempt", message: "The Host header does not name this server." },
  idempotency_key_reused: { status: 422, applied: "not_by_this_attempt", message: "This key belongs to another request." },
  claim_checks_failed: { status: 422, applied: "no", message: "The text fails a binding check. Nothing was recorded.", details: ["problems"] },
  decision_not_allowed: { status: 422, applied: "no", message: "The rules do not allow this decision here." },
  single_decision_required: { status: 422, applied: "no", message: "A decision of this kind has to be sent alone.", details: ["decision"] },
  not_branchable: { status: 422, applied: "no", message: "A session cannot split at this event." },
  not_configured: { status: 422, applied: "no", message: "A setting this needs is missing in the running server.", details: ["setting"] },
  settings_invalid: { status: 422, applied: "no", message: "keraia.toml or policy.toml is not valid.", details: ["fields"] },
  path_refused: { status: 422, applied: "no", message: "The path leaves the allowed folder or names no regular file." },
  too_many_streams: { status: 429, applied: "no", message: "All places for event streams are taken.", details: ["limit"], retryAfterMs: 1_000 },
  too_many_jobs: { status: 429, applied: "no", message: "The queue of jobs is full.", details: ["limit"], retryAfterMs: 1_000 },
  input_queue_full: { status: 429, applied: "no", message: "Too many messages are waiting for the agent.", details: ["limit"], retryAfterMs: 1_000 },
  internal: { status: 500, applied: "unknown", message: "The server made a mistake. Its log has the entry with this request ID." },
  blob_corrupt: { status: 500, applied: "no", message: "The stored bytes do not match their hash." },
  not_implemented: { status: 501, applied: "no", message: "This server does not have this operation yet." },
  starting: { status: 503, applied: "not_by_this_attempt", message: "The server is checking the ledger.", details: ["done", "total"], retryAfterMs: 500 },
  stopping: { status: 503, applied: "not_by_this_attempt", message: "The server is going down. This attempt was not started.", retryAfterMs: 1_000 },
  read_only: { status: 503, applied: "not_by_this_attempt", message: "The ledger cannot be written until the server is restarted. This command was not recorded." },
  overloaded: { status: 503, applied: "not_by_this_attempt", message: "Too many requests are waiting. This attempt was not started.", retryAfterMs: 1_000 },
  outcome_unknown: { status: 503, applied: "unknown", message: "Writing to the ledger failed. The command may have been recorded." },
} as const satisfies Readonly<Record<ErrorCode, ErrorEntry>>;

type DetailsOf<C extends ErrorCode> = (typeof ERRORS)[C] extends { details: readonly (infer F extends keyof ErrorDetails)[] } ? F : never;

export const isErrorCode = (code: string): code is ErrorCode => Object.hasOwn(ERRORS, code);
export const errorEntry = (code: ErrorCode): ErrorEntry => ERRORS[code];

/** Makes a refusal with the details that belong to its code. Throw the result. */
export const refuse = <C extends ErrorCode>(code: C, ...details: [DetailsOf<C>] extends [never] ? [] : [Pick<ErrorDetails, DetailsOf<C>>]): Refusal => new Refusal(code, details[0]);

/** Codes of the launcher (README 3.1) with the fields of their `details`. */
export const START_CODES = {
  locked: ["pid", "command"],
  locked_by_other_host: ["pid", "host", "startedAt", "command"],
  server_unresponsive: ["pid"],
  project_not_trusted: ["settings"],
  ledger_not_accepted: ["origin", "last"],
  project_nested: ["root", "inside"],
  settings_invalid: ["file", "fields"],
  ledger_missing: [],
  ledger_torn: ["line", "tailBytes"],
  ledger_truncated: ["expected", "found"],
  ledger_head_mismatch: ["head"],
  ledger_corrupt: ["line"],
  ledger_inconsistent: ["seq"],
  ledger_too_new: ["line", "type"],
  ledger_unreadable: ["path"],
  storage_full: ["freeBytes", "neededBytes"],
  project_read_only: ["path"],
  unsupported_volume: ["path"],
  unsafe_layout: ["entries"],
  unsafe_runtime_dir: ["path"],
  socket_path_occupied: ["path"],
  no_socket_location: [],
  port_in_use: ["port"],
  running_as_root: [],
  stopping: [],
  internal: [],
} as const satisfies Readonly<Record<string, readonly string[]>>;
export type StartCode = keyof typeof START_CODES;

/** Why a start ended before the server was ready. `message` is for a person and names nothing private. */
export class StartError extends Error {
  override readonly name = "StartError";
  readonly code: StartCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(code: StartCode, message: string, details: Readonly<Record<string, unknown>> = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}
