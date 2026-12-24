// SPDX-License-Identifier: AGPL-3.0-only

export { type Located, locate } from "./anchor.ts";
export { CM_VERSION, type Parsed, type ParsedLine, type ParsedNode, parseBody, parseLine } from "./cm.ts";
export {
  type CheckResult, CLAIM_CHECKS, type ClaimCheck, type RunMatch, attemptsOn, checkAlgorithm, checkClaim, evidenceNumbers,
} from "./checks.ts";
export {
  ClaimCommandError, type EscalateClaim, type Kernel, type LineReport, type RetractClaim, type ReviseClaim, type WriteReport, type WriteSection,
  escalateClaim, parkClaim, recheckClaims, retractClaim, reviseClaim, viewOf, writeSection,
} from "./commands.ts";
export { type Problem, deriveClaim, lineOf, spanProblem } from "./derive.ts";
export { glossaryTerms } from "./exemptions.ts";
export { LABEL_VERSION, type LabelInput, type Labelled, type Outcome, type PremiseState, REQUIRED_CHECKS, type SourceInput, label, requiredSourceChecks } from "./label.ts";
export { type Mark, unboundMarks } from "./lint.ts";
export { type NumberToken, type RecordedNumber, compareNumbers, numberTokens, valueOf } from "./numbers.ts";
export { type Search, searchesOf } from "./searches.ts";
export { statementOf } from "./sentence.ts";
export { SEGMENTER, type Segment, type SegmentationInput, extractionProblem, segment, segmentSnapshot } from "./segment.ts";
export { type ClaimContent, type ClaimRecord, type ClaimVersion, type DocumentState, contentOf, documentState } from "./state.ts";
export { type ClaimStatus, claimObligations, isIncluded, isOwnStatement, isSigned, labelClaims, labelledClaim, ownNumbers, sourcesOf } from "./status.ts";
export { WHITESPACE, tidy } from "./text.ts";
export { type GivenVerdict, auditorOf, auditorVerdicts, firstVerdicts, isAuditFor, isTechnical, isTechnicalReason, measuringProbes, questionOf } from "./verdicts.ts";
export { DocumentView, type FragmentView, type ReadText, readFrom } from "./view.ts";
export { type BibEntry, bibEntry, bibKey } from "./bibtex.ts";
export {
  ALGORITHMS, BUILDER_VERSION, type BuildDraft, type BuildInput, type BuildResult, type OutputFile, type Rendered, type Target,
  buildDocument, builtEvent, changedBlocks, draftBuild, labelsOf, recordFacts, render,
} from "./build.ts";
export { type ClaimModel, type DocumentModel, type EvidenceEntry, type Run, type SearchAccount, type SectionModel, documentIr, documentModel, searchAccount } from "./model.ts";
export { ENCODING_BOUND, type Escaped, UNICODE_LATEX, UNICODE_LATEX_VERSION, escapeLatex } from "./latex.ts";
export { reviewStyle, unicodeStyle } from "./styles.ts";
export { type Replayed, replay } from "./replay.ts";
