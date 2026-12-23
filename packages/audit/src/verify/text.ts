// SPDX-License-Identifier: AGPL-3.0-only

// The answer in plain words. It says three things and never mixes them: what was proven, what could only be compared with
// other records, and what no check of a bundle can prove. The last stands next to every success.

import { type BundleHead, GUARANTEES, type Finding, type VerifyRefusal, type VerifyReport, type VerifyStep } from "@keraia/schema";

const STEPS: Readonly<Record<VerifyStep, string>> = {
  container: "archive and file names", manifest: "hashes of all files", chain: "chain of events", redaction: "what is hidden", completeness: "end of the ledger", blobs: "stored texts and answers", derived: "files made from the ledger",
  registries: "answers of registries", claims: "claims against their sources", labels: "labels and decisions", document: "document and its files", release: "conditions of the release", statistics: "measurement of the auditor", report: "report", input: "the checked file", online: "registries today",
};

const WORDS: { readonly [S in VerifyStep]: Readonly<Record<Extract<Finding, { step: S }>["code"], string>> } = {
  container: {
    not_an_archive: "This is no archive that can be read, or a part of it is missing.", not_canonical: "The archive is not the one that was written: it was packed again or changed.", unsafe_name: "A file has a name that could lead out of the folder.", duplicate_name: "Two files have the same name.",
    unknown_file: "There is a file that does not belong in a bundle.", missing_file: "A file that every bundle has is missing.", limit_exceeded: "Something is larger or nested deeper than a bundle may have it.", special_file: "There is a link or a device instead of a file.",
  },
  manifest: { bad_tag_file: "The label of the bundle does not agree with its content.", file_not_listed: "A file is not in the list of files.", file_missing: "A file of the list is missing.", hash_mismatch: "A file was changed after the bundle had been made." },
  chain: {
    bad_line: "A line of the ledger is no event.", not_jcs: "A line of the ledger was written in another form.", schema: "An event has something that this format does not know.", wrong_position: "Events are missing, exchanged or doubled.", broken_link: "An event does not follow the one before it: something was changed, taken out or put in.",
    wrong_hash: "An event was changed after it had been recorded.", wrong_counts: "A session counted more or fewer events than there are.", wrong_document: "An event belongs to another document than it says.", broken_command: "A part of a command is missing.", wrong_head: "What the bundle says it is about is not what its ledger gives.",
  },
  redaction: { stub_not_allowed: "Something is hidden that may not be hidden.", refers_to_hidden: "An event rests on something that is hidden.", refers_to_nothing: "An event names something that was never recorded.", hidden_events: "Events of other documents or branches are hidden. Their hashes are here, so nobody can put others in their place." },
  completeness: { no_closing_event: "The last session has no end, so events may have been cut off.", events_after_end: "There are events behind the one that has to be the last.", events_lost: "A part of the ledger was lost, and a person accepted it.", unproven_end: "Nothing proves that the ledger was complete when it was repaired." },
  blobs: {
    blob_missing: "A text or an answer is missing, and the bundle does not say why.", wrong_blob: "A stored text or answer was changed.", blob_not_named: "There is a stored file that no event names.", wrong_exclusion: "The bundle gives a wrong reason for something it leaves out.",
    may_not_be_shared: "The bundle passes on a text without a license for it.", text_not_included: "The text of a source may not be passed on, so only its hash is here. With a copy of your own it can be compared.",
  },
  derived: { file_differs: "A file is not what the ledger gives." },
  registries: { check_differs: "The recorded result is not the one that the recorded answers give.", other_algorithm: "The result was computed by a rule that this program does not have.", check_missing: "An entry was not checked, or checked twice.", response_missing: "An answer is not in the bundle, so its result cannot be computed again." },
  claims: {
    check_differs: "The recorded result of a check is not the one that comes out now.", other_algorithm: "The result was computed by a rule that this program does not have.", content_differs: "What is recorded of a claim is not what its line and its source give.", fragments_differ: "The passages of a source are not those of its text.",
    selector_differs: "The quoted words around a passage are not those of the text.", text_missing: "A claim could only be compared with the record of its source, because the text is not here.",
  },
  labels: { label_differs: "A claim has a label that the ledger does not give it.", other_algorithm: "The labels were given by a rule that this program does not have.", decision_not_valid: "A decision does not count: it is not one of a person, or not about this version." },
  document: { build_differs: "A file of the document is not what the ledger gives.", other_algorithm: "The files were built by a program that this one cannot repeat.", document_differs: "The document is not the one of the ledger.", text_missing: "A file quotes texts that are not here, so it cannot be made again." },
  release: {
    signed_twice: "The release was signed more than once.", not_signed_by_person: "No person signed the release.", gate_not_ready: "The release was signed although its conditions were not met.", gate_expired: "The signature is not from the day after the last look at the conditions.",
    gate_of_other_build: "What was signed is not what was looked at.", changed_after_gate: "Something changed between the last look at the conditions and the signature.", unresolved_claim: "A claim that is not verified stands in the release without a decision.", unsigned_claim: "A statement that needs a signature has none.",
    statement_differs: "The statement does not say everything that the person takes responsibility for.", sample_differs: "The sample that a person had to read was not drawn by the rule.", sample_unreviewed: "Nobody read a claim of the sample.", audit_missing: "A paraphrase has no verdict of the auditor.",
    weak_auditor: "The auditor noticed too few made-up errors, and nobody accepted that.", same_family_auditor: "The auditor is of the family of a model that wrote the text, and nobody accepted that.", plan_not_signed: "Nobody signed the plan.", retraction_unchecked: "Whether a source was retracted was not looked up in time.",
    sandbox_missing: "A session ran without a sandbox, or the text of a cited source was read without one.", flag_unresolved: "There is a warning about a source, and nobody accepted it.", acknowledgement_not_valid: "A person accepted something else than what is open.",
  },
  statistics: { counts_differ: "The numbers of an audit are not those of its records.", interval_differs: "The interval for the auditor is not the one that its numbers give." },
  report: { report_differs: "The report is not the one that the ledger gives.", other_renderer: "The report was made by a program that this one cannot repeat." },
  input: { other_file: "The bundle is about another file.", entries_differ: "The file has other entries than the bundle says.", parser_missing: "This program cannot read the file as it was read then, so its entries were not compared." },
  online: { contradiction: "A registry says something that must have been true then, and the bundle says otherwise.", new_information: "A registry says something new.", no_answer: "A registry did not answer." },
};

/** Texts of a bundle come from anybody. What a terminal would obey, or what nobody sees, is replaced. */
const harmless = (text: string, most = 300): string => {
  const clean = text.replace(/[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]+/gu, "\u{fffd}");
  return clean.length > most ? `${clean.slice(0, most).toWellFormed()}\u2026` : clean;
};
const number = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

const SUBJECT = (head: BundleHead): string => (head.profile === "check-bib" ? `check of a bibliography, file ${head.bibliography.file}` : `${head.profile} of the document ${head.document.slug}, ${head.document.hash}`);

const VERDICTS = {
  0: "PASSED. Everything that can be computed from this bundle was computed again, and it agrees with what the bundle says.",
  1: "BROKEN. This bundle contradicts itself. Do not rely on it.",
  2: "NOT FULLY CHECKED. Nothing in this bundle contradicts itself, but a part of it could only be compared with its own records. This is no pass.",
} as const;
const STATUS = {
  full: "Checked in full", consistency: "Checked for consistency only", broken: "BROKEN", not_checked: "Not checked", unknown: "Unknown to this program",
} as const;
const EFFECTS = { breaks: "What is broken", opens: "What could not be checked in full", tells: "What you should know" } as const;

const MOST_PLACES = 5;

function placeOf({ seq, path, claim, source, detail }: Finding): string {
  const where = [seq !== undefined && `event ${seq}`, claim && `claim ${claim.claim} version ${claim.version}`, source, path].filter((part) => typeof part === "string").join(", ");
  return [where, detail].filter(Boolean).map((part) => harmless(part!)).join(": ");
}

/** The answer for a terminal, with the limits next to every success. */
export function verifyText(answer: VerifyReport | VerifyRefusal): string {
  if (answer.exit === 3) return `NO VERDICT. This says nothing about the bundle, good or bad.\n${harmless(answer.error.detail, 1000)}\n`;
  const { exit, head, digest, archive, findings, omitted, steps, hidden, recorded, assurance, limits, ignoredCopies = [] } = answer;
  const lines = [VERDICTS[exit], ""];
  if (head) lines.push(`Subject: ${harmless(SUBJECT(head))}`, `Last event: ${head.head.seq}, ${head.head.hash}`);
  if (digest) lines.push(`Digest of the content: ${digest}`);
  if (archive) lines.push(`Archive: ${archive.sha256}, ${number(archive.bytes, "byte")}`);
  if (recorded) lines.push(`Recorded: ${number(recorded.events, "event")}, ${number(recorded.claims, "claim")}, ${number(recorded.checks.pass + recorded.checks.fail + recorded.checks.inconclusive, "check")} (${recorded.checks.fail} failed, ${recorded.checks.inconclusive} without a result)`);

  for (const effect of ["breaks", "opens", "tells"] as const) {
    const groups = Map.groupBy(findings.filter((finding) => finding.effect === effect), ({ step, code }) => `${step} ${code}`);
    if (groups.size > 0) lines.push("", `${EFFECTS[effect]}:`);
    for (const [key, group] of groups) {
      const { step, code } = group[0]!;
      const count = group.length + (omitted.find((one) => `${one.step} ${one.code}` === key)?.count ?? 0);
      const places = group.map(placeOf).filter((place) => place !== "");
      lines.push(`- ${(WORDS[step] as Record<string, string>)[code] ?? code}${count > 1 ? ` (${count} times)` : ""} [${step}/${code}]`, ...places.slice(0, MOST_PLACES).map((place) => `    ${place}`), ...(count > MOST_PLACES && places.length > MOST_PLACES ? [`    and ${count - MOST_PLACES} more`] : []));
    }
  }
  for (const { document, type, count } of hidden) if (document === "this") lines.push(`    hidden of this document: ${count} ${harmless(type)}`);
  if (ignoredCopies.length > 0) lines.push("", "These files of yours match nothing in the bundle and were ignored:", ...ignoredCopies.map((path) => `- ${harmless(path)}`));

  lines.push("", "Steps:");
  for (const { step, outcome, reason } of steps) if (outcome !== "not_applicable") lines.push(`  ${outcome === "consistency_only" ? "partly" : outcome === "not_checked" ? "not checked" : outcome}`.padEnd(15) + `${STEPS[step]}${reason && outcome !== "passed" ? ` (${reason})` : ""}`);

  // The words are ours: a bundle could have any text under the same name.
  const textOf = (id: string): string => GUARANTEES.find((one) => one.id === id)?.text ?? "a promise that this program does not know";
  if (assurance.length > 0) lines.push("", "What this check says about each promise:", ...assurance.flatMap(({ id, status, because }) => [`- ${harmless(id)}: ${STATUS[status]}${because.length > 0 ? ` (${because.join(", ")})` : ""}.`, `    ${textOf(id)}`]));
  if (exit !== 1) lines.push("", "What no check of a bundle can prove, this one neither:", ...limits.map((id) => `- ${textOf(id)}`));
  if (exit !== 1) lines.push(...(head?.profile === "check-bib" && !steps.some(({ step, outcome }) => step === "input" && outcome !== "not_applicable") ? ["- That the entries are those of your file: nobody has compared them with it."] : []));
  return `${lines.join("\n")}\n`;
}
