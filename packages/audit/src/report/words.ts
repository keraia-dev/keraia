// SPDX-License-Identifier: AGPL-3.0-only

// What the report says in words of its own (docs/voice.md). Codes stay next to the words, because the ledger has them.

import type { Actor, CheckCode, ClaimKind, Flag, LabelledClaim, ObservedResult, SourceCheckCode, Verdict } from "@keraia/schema";
import type { Labelled } from "@keraia/kernel/document";
import { type Html, foreign, html } from "./html.ts";

/** Codes are words with `_` between them. */
export const words = (code: string): string => code.replaceAll("_", " ");
export const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;
export const when = (ts: string): Html => html`<time>${ts.slice(0, 10)} ${ts.slice(11, 19)} UTC</time>`;

const CLASSES = { D: "rule", M: "model", H: "person" } as const;
/** The look of a label: the same words wherever one stands. */
export const labelWords = ({ label, by }: Pick<LabelledClaim, "label" | "by">): string => `${words(label)}${by ? ` by ${CLASSES[by]} [${by}]` : ""}`;

/** Every label there is, and what a reader may conclude from it. */
export const LABELS: readonly (Pick<LabelledClaim, "label" | "by"> & { means: string })[] = [
  { label: "verified", by: "D", means: "The kernel compared a quotation with the stored text, character by character, or the sentence describes a recorded search." },
  { label: "verified", by: "M", means: "An auditing model judged that the passages support the sentence. This is weaker than a rule: a model can miss a difference in meaning." },
  { label: "verified", by: "H", means: "A person signed this version of the sentence." },
  { label: "authorial", means: "The author\u2019s own words. They point at no source, so nothing was compared." },
  { label: "accepted_unverified", means: "Not verified. A person kept the sentence all the same." },
  { label: "unverified", means: "Not verified: the checks do not establish that the sources support the sentence." },
  { label: "pending", means: "Not verified: a required check has no result yet." },
  { label: "rejected", by: "D", means: "Left out of every text, because a rule failed." },
  { label: "rejected", by: "M", means: "Left out of every text, because the auditing model found no support." },
  { label: "rejected", by: "H", means: "Left out of every text by a person." },
];

export const KINDS: Readonly<Record<ClaimKind, string>> = { quote: "Quotation", paraphrase: "Paraphrase", absence: "Account of a search", inference: "Conclusion", authorial: "Author\u2019s own words" };

/**
 * Why a sentence has its label, for exactly this sentence. `against`: the person who signed it knew that the auditor
 * disagreed. `lifted`: a person set a result about the source aside, so nobody may read that everything passed.
 */
export function why(kind: ClaimKind, { label, by, reason, missing = [] }: Labelled, { against, lifted }: { against: boolean; lifted: boolean }): string {
  const because = reason ? `: ${words(reason)}` : "";
  const passed = lifted ? "." : ", and every required check passed.";
  if (label === "verified") {
    if (by === "M") return `The auditor judged that the passages support the sentence${passed}`;
    if (by === "H") return kind === "inference" ? "Every statement it follows from is verified, and a person signed the conclusion." : against ? `A person signed this version against the verdict of the auditor, which found no support.${lifted ? "" : " The rules passed."}` : `A person signed this version${passed}`;
    return kind === "quote" ? `The kernel cut the words in quotation marks out of the stored text${passed}` : "The searches it describes are recorded. It does not say that nothing exists.";
  }
  if (label === "authorial") return "It points at no source, so there is nothing to compare.";
  if (label === "accepted_unverified") return "The checks did not establish support, and a person kept the sentence all the same.";
  if (label === "unverified") return `The checks do not establish support${because || (kind === "inference" ? ": nobody has signed the conclusion" : "")}.`;
  if (label === "pending") return `No result yet for ${missing.map((code) => (code === "premise" ? "a statement it follows from" : code === "M-SUPPORT-AUDIT" ? "the judgement of the auditor" : code)).join(", ")}.`;
  return `${by === "M" ? "The auditor found no support" : by === "H" ? "A person rejected it" : "A rule failed"}${because}.`;
}

const FLAGS: Partial<Record<Flag, string>> = {
  digits: "has numbers that no source stands behind", secondary_citation: "the passage reports what somebody else found", intro_or_related: "the passage is from an introduction or a survey of related work",
  abstract_only: "only the abstract was read", metadata_only: "only the registry record was read", web_source: "rests on a web page", hidden_text: "the source has text that its readers do not see", glyph_fallback: "has a character without a LaTeX form",
  numerals_unchecked: "number words of this language were not read", concern: "expression of concern about the source", correction: "the source has a correction", other_version_retracted: "another version of the source was retracted",
  post_audit_revision: "changed after an audit",
  out_of_context: "the auditor sees that the text around the passage takes it back", points_back: "begins with a word that means something in a sentence before it",
  unit_differs: "a number stands in the source with another unit, or with none", number_typed: "a number had been typed before any command printed it", own_data: "a number was computed from nothing but data that the writing agent had made",
};
export const flagWords = (flag: Flag): string => FLAGS[flag] ?? words(flag);

const VERDICTS: Readonly<Record<Verdict, string>> = { pass: "passed", fail: "failed", inconclusive: "undecided" };
export const outcomeWords = ({ verdict, reason }: ObservedResult): string => `${VERDICTS[verdict]}${reason ? `: ${words(reason)}` : ""}`;

/** The status of a source in the words of a reader. A failure and a gap name their reason behind these. */
export const SOURCE_STATUS: Readonly<Record<SourceCheckCode | "D-VERSION", Readonly<Record<Verdict | "missing", string>>>> = {
  "D-ID": { pass: "registries have this work", fail: "registries contradict this record", inconclusive: "whether this work exists is undecided", missing: "nobody asked whether this work exists" },
  "D-RETRACT": { pass: "no retraction notice found", fail: "retracted or withdrawn", inconclusive: "whether it was retracted is undecided", missing: "nobody asked for retractions" },
  "D-SNAPSHOT-ID": { pass: "the text that was read is that of this work", fail: "the text that was read is of another work", inconclusive: "whether the text is of this work is undecided", missing: "the text was not compared with this work" },
  "D-WEB-ID": { pass: "the page was read over an encrypted connection", fail: "the page cannot be identified", inconclusive: "the way to the page is not fully recorded", missing: "the way to the page was not checked" },
  "D-VERSION": { pass: "no newer version is known", fail: "another version exists", inconclusive: "whether a newer version exists is undecided", missing: "" },
};

/** What a pass of each check says. */
export const CHECKS: Readonly<Record<CheckCode, string>> = {
  "D-HANDLE": "Every reference in the line stands for a passage, a search or a statement that the project recorded.",
  "D-READ-ORDER": "The passages had been shown to the author before the sentence was written.",
  "D-ANCHOR": "The words that the author pointed at stand in the passage, at one place only.",
  "D-QUOTE-LEN": "What is taken over word for word stays within the limits of the policy.",
  "D-EVIDENCE-SECTION": "The passage is not part of a reference list.",
  "D-NUM": "Every number in the sentence occurs in the passages and not only with another unit, or it belongs to a term of the glossary.",
  "D-LINT-CITE": "The author typed no citation, and names nobody as an author whose work is not cited.",
  "D-LINT-QUOTE": "The author typed no quotation marks. Only the kernel draws them.",
  "D-GLYPH": "The author typed no mark that looks like a label, and nothing invisible.",
  "D-KIND": "The line has the form of its kind.",
  "D-MOVE": "After a failed check the author did not try the same passages again.",
  "D-ID": "Registries have the work, and its title, authors and year fit.",
  "D-SNAPSHOT-ID": "The text that was read has the title of the cited work.",
  "D-RETRACT": "No registry that was asked reports a retraction or a withdrawal.",
  "D-WEB-ID": "The page was read over an encrypted connection, and every redirect is recorded.",
  "D-ORIGIN": "The imported file was not made by the agent.",
  "D-SANDBOX": "Commands of the agent ran in a sandbox.",
  "D-BUILD": "A second build gave the same files.",
  "D-PREMISES": "Every statement that the conclusion follows from is verified.",
  "D-ACCESS": "The full text was read, or the policy accepts an abstract.",
  "D-VERSION": "No newer or published version is known. This is advice and changes no label.",
  "D-SECONDARY": "The passage does not cite somebody else for this.",
  "D-SECTION": "The passage is not from an introduction or a survey of related work.",
  "D-NUM-AUTHORIAL": "The author\u2019s own words have no numbers.",
  "D-NUM-RUN": "Looks for the numbers of the author in recorded output of commands. It never passes, because such output confirms nothing.",
  "M-SUPPORT-CHECK": "A first model judged that the passages support the sentence. It decides no label.",
  "M-SUPPORT-AUDIT": "The auditor judged that the passages support the sentence.",
  "H-SIGN-RELEASE": "A person signed the release.",
};

export const ACCESS = { full_text: "full text", abstract: "abstract only", metadata: "registry record only" } as const;
export const VERSIONS = { published: "published version", accepted: "accepted manuscript", preprint: "preprint", unknown: "version of unknown status" } as const;

/** Who did something. Names come from an account, a configuration or an answer of a provider, and none of them is proven. */
export function who(actor: Actor): Html {
  switch (actor.kind) {
    case "kernel": return html`the kernel (${foreign(actor.version)})`;
    case "model": return html`the model ${foreign(actor.model)} (${foreign(actor.provider)}, ${actor.family === "unknown" ? "family unknown" : html`family ${foreign(actor.family)}`})`;
    case "tool": return html`the program ${foreign(actor.name)} ${foreign(actor.version)}`;
    case "human": return actor.display === undefined || actor.display === actor.username ? foreign(actor.username) : html`${foreign(actor.display)} (account ${foreign(actor.username)})`;
  }
}
