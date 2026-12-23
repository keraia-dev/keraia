// SPDX-License-Identifier: AGPL-3.0-only

// Closed vocabularies. Adding a value is a compatible change (append it to its line);
// renaming or removing one breaks old bundles and needs a new major format version.

import type { Static } from "@sinclair/typebox";
import { OneOf } from "./primitives.ts";

export const Verdict = OneOf("pass", "fail", "inconclusive");
export type Verdict = Static<typeof Verdict>;

/** Source checks are the only ones a human may lift with an `override` (spec 6.8). */
export const SourceCheckCode = OneOf("D-ID", "D-SNAPSHOT-ID", "D-RETRACT", "D-WEB-ID");
export type SourceCheckCode = Static<typeof SourceCheckCode>;

/** The first letter is the class: D deterministic, M model, H human. */
export const CheckCode = OneOf(
  // binding checks: invariants, nobody can lift them
  "D-HANDLE", "D-READ-ORDER", "D-ANCHOR", "D-QUOTE-LEN", "D-EVIDENCE-SECTION", "D-NUM", "D-LINT-CITE", "D-LINT-QUOTE", "D-GLYPH", "D-KIND", "D-MOVE",
  // source checks
  "D-ID", "D-SNAPSHOT-ID", "D-RETRACT", "D-WEB-ID", "D-ORIGIN",
  // document checks
  "D-SANDBOX", "D-BUILD", "D-PREMISES",
  // flags
  "D-ACCESS", "D-VERSION", "D-SECONDARY", "D-SECTION", "D-NUM-AUTHORIAL", "D-NUM-RUN",
  // models and people
  "M-SUPPORT-CHECK", "M-SUPPORT-AUDIT", "H-SIGN-RELEASE",
);
export type CheckCode = Static<typeof CheckCode>;

/** Why a check did not pass. EVENTS.md says which check uses which reason. */
export const CheckReason = OneOf(
  // could not determine, any check
  "offline", "timeout", "registry_unavailable", "text_unavailable", "extraction_failed", "worker_unavailable", "checker_error", "plugin_error",
  // handles and order
  "unknown_handle", "wrong_handle_kind", "not_read_before",
  // anchors and quotes
  "anchor_not_found", "anchor_ambiguous", "anchor_too_short", "quote_mismatch", "quote_too_long", "source_quota_exceeded", "reference_list", "anchor_splits_word", "cut_sentence",
  // numbers
  "number_missing", "unit_conflict", "digits_present", "number_in_run", "number_not_in_run", "not_a_number", "incomplete_number", "joined_number", "number_typed", "own_data",
  // linters
  "citation_like", "foreign_author", "quotation_mark", "stray_apostrophe", "status_glyph", "control_character", "unsupported_character", "mixed_scripts", "unbalanced_bracket",
  // form of a claim and allowed moves
  "malformed_line", "wrong_markers", "missing_anchor", "missing_trace", "web_trace", "missing_premise", "inactive_premise", "premise_rejected", "premise_unverified", "move_not_allowed", "attempts_exhausted", "premise_revised",
  // identity and status of a source
  "not_found", "title_mismatch", "year_mismatch", "author_mismatch", "ambiguous_match", "no_independent_record", "no_identifier", "other_work", "title_not_in_text", "retracted", "withdrawn", "newer_version", "published_version", "no_tls", "redirects_missing", "agent_file",
  "identifier_not_found", "identifier_conflict", "registries_disagree", "unrecognized_notice",
  // access and place of the evidence
  "metadata_only", "abstract_only", "secondary_citation", "intro_or_related",
  // document
  "sandbox_inactive", "output_differs",
  // support verdicts
  "not_supported", "partially_supported", "cannot_determine", "below_threshold", "between_thresholds", "malformed_output", "provider_refusal", "provider_error", "model_mismatch", "out_of_context",
);
export type CheckReason = Static<typeof CheckReason>;

/** Numbers of the author that no data vouch for: typed by the agent before a run printed them, or computed from nothing but what it had written. */
export const OwnNumbers = OneOf("number_typed", "own_data");
export type OwnNumbers = Static<typeof OwnNumbers>;

/** What a verifier model may say about a claim it does not fully support (spec 9.2). */
export const SupportIssue = OneOf("none", "number", "direction", "scope", "population", "modality", "causality", "attribution", "other");
export type SupportIssue = Static<typeof SupportIssue>;

/** Flags never change a label; they tell the reader and the human queue where to look. */
export const Flag = OneOf(
  "digits", "secondary_citation", "intro_or_related", "abstract_only", "metadata_only", "web_source", "hidden_text", "glyph_fallback",
  "numerals_unchecked", "concern", "correction", "newer_version", "published_version", "post_audit_revision",
  "title_variant", "title_missing", "year_differs", "authors_incomplete", "author_names_differ", "venue_differs", "other_version_retracted", "replaced", "out_of_context", "points_back", "number_typed", "own_data", "unit_differs",
);
export type Flag = Static<typeof Flag>;

export const Label = OneOf("verified", "rejected", "unverified", "accepted_unverified", "authorial");
export type Label = Static<typeof Label>;

/** What still stands between a document and its release (spec 10.5). */
export const ObligationCode = OneOf(
  "pending_check", "unverified_claim", "unsigned_inference", "unsigned_digits", "unsigned_authorial", "unsigned_absence", "unsigned_plan", "audit_missing", "sample_unreviewed", "weak_auditor", "same_family_auditor",
  "flag_unresolved", "retraction_unchecked", "sandbox_missing", "build_not_deterministic", "check_inconclusive", "document_empty", "disputed_quote",
);
export type ObligationCode = Static<typeof ObligationCode>;

export const AccessLevel = OneOf("full_text", "abstract", "metadata");
export type AccessLevel = Static<typeof AccessLevel>;

export const ClaimKind = OneOf("quote", "paraphrase", "absence", "inference", "authorial");
export type ClaimKind = Static<typeof ClaimKind>;

export const Profile = OneOf("draft", "release");
export type Profile = Static<typeof Profile>;
