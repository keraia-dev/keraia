// SPDX-License-Identifier: AGPL-3.0-only

// Every build is made again from the history before it (annex C). A label, a sentence or a mark that the ledger does not
// give is then found, however well the files around it were corrected.

import type { BundleHead, LabelledClaim, LedgerEvent, Sha256 } from "@keraia/schema";
import { hashJson, jcs, sha256 } from "@keraia/kernel/core";
import { ALGORITHMS, DocumentView, type DocumentState, documentModel, labelsOf, render } from "@keraia/kernel/document";
import { type Findings, tryTo } from "./findings.ts";
import type { Texts } from "./texts.ts";

type Built = LedgerEvent<"document.built">;

/** Files that show the words of the sources. All others need only the ledger. */
const WITH_TEXTS: ReadonlySet<string> = new Set(["review.tex", "review-redacted.tex"]);

/** `state` is that before the build. */
export function checkBuild(state: DocumentState, { seq, session, data }: Built, texts: Texts, findings: Findings): void {
  const [differs, builds] = [(detail: string) => findings.add("document", "document_differs", { seq, detail }), (detail: string) => findings.add("document", "build_differs", { seq, detail })];
  const isLabelKnown = data.algorithms["label"] === ALGORITHMS["label"];
  const isKnown = jcs(data.algorithms) === jcs(ALGORITHMS);
  if (!isLabelKnown) findings.add("labels", "other_algorithm", { seq, detail: data.algorithms["label"] ?? "no algorithm for labels is named" });
  if (!isKnown) findings.add("document", "other_algorithm", { seq, detail: Object.entries({ ...ALGORITHMS, ...data.algorithms }).filter(([name]) => data.algorithms[name] !== ALGORITHMS[name]).map(([name]) => data.algorithms[name] ?? name).join(", ") });
  if (!state.sessions.has(data.branch)) return differs("the build names a branch that never began");

  tryTo(() => {
    const view = new DocumentView(state, data.branch, texts.text);
    if (data.document !== view.document || session !== data.branch) differs("the build is not one of this document and branch");
    if (data.policy !== view.policyHash) builds("the policy is not that of the branch");
    const model = documentModel(view);
    if (isLabelKnown) compareLabels(labelsOf(model.ir, model.statuses), data.labels, seq, findings);
    if (!isKnown) return;
    const isSame = hashJson(model.ir) === data.ir.sha256;
    if (!isSame) differs("the document is not that of the ledger");

    const { files, report } = render(model, data.targets);
    const [made, listed] = [new Map(files.map((file) => [file.path, file])), new Map(data.files.map(({ path, content }) => [path, content]))];
    for (const [path, { text, sources }] of made) {
      const content = listed.get(path);
      if (content === undefined) builds(`${path} is missing`);
      else if (content.sha256 !== sha256(text)) builds(`${path} is not what the ledger gives`);
      else if (jcs(content) !== jcs({ sha256: content.sha256, ...(sources.length > 0 ? { class: "source_text", sources } : { class: "public" }) })) builds(`${path} has another class or other sources`);
      else texts.repeated.add(content.sha256);
    }
    if (listed.size !== data.files.length || data.files.some(({ path }, i) => i > 0 && path < data.files[i - 1]!.path)) builds("the files of the build are not in order, or one stands there twice");
    for (const path of listed.keys()) {
      if (made.has(path)) continue;
      if (data.targets.includes("review") && WITH_TEXTS.has(path)) findings.add("document", "text_missing", { seq, detail: `${path} cannot be made again, because it quotes texts that are not here` });
      else builds(`a build has no file ${path}`);
    }

    const recorded = texts.json(data.report) as { files?: unknown } | undefined;
    if (recorded === undefined) return builds("the build report cannot be read");
    // The list of files is compared with the build: a file that cannot be made again has only its record.
    const sizes = new Map(files.map(({ path, text }) => [path, text.length]));
    const rows = Array.isArray(recorded.files) ? recorded.files as { path: string; sha256: Sha256; bytes: number }[] : [];
    const isListed = rows.length === data.files.length && rows.every((row, i) => jcs({ ...row, bytes: 0 }) === jcs({ path: data.files[i]!.path, sha256: data.files[i]!.content.sha256, bytes: 0 }) && row.bytes === (sizes.get(row.path) ?? row.bytes));
    if (!isListed || jcs({ ...recorded, files: [] }) !== jcs({ ...report, files: [] })) builds("the build report is not what the ledger gives");
  }, builds);
}

function compareLabels(derived: readonly LabelledClaim[], recorded: readonly LabelledClaim[], seq: number, findings: Findings): void {
  if (jcs(derived) === jcs(recorded)) return;
  const wrong = derived.filter((label, i) => jcs(label) !== jcs(recorded[i] ?? null));
  if (derived.length !== recorded.length || wrong.length === 0) return findings.add("labels", "label_differs", { seq, detail: `the build has ${recorded.length} labels, and the ledger gives ${derived.length}` });
  for (const { claim, version, label, by, reason, flags } of wrong) findings.add("labels", "label_differs", { seq, claim: { claim, version }, detail: `the ledger gives ${label}${by ? ` (${by})` : ""}${reason ? ` with ${reason}` : ""}${flags.length > 0 ? `, ${flags.join(", ")}` : ""}` });
}

/** The last build of a draft has to be the document as it is now. `state` is that at the end of the chain. */
export function checkDraft(state: DocumentState, events: readonly LedgerEvent[], head: Extract<BundleHead, { profile: "draft" }>, texts: Texts, findings: Findings): void {
  const built = events.findLast((event) => event.type === "document.built" && event.data.build === head.document.build) as Built | undefined;
  if (!built || jcs(built.data.algorithms) !== jcs(ALGORITHMS)) return;
  const differs = (detail: string) => findings.add("document", "document_differs", { seq: built.seq, detail });
  tryTo(() => {
    const { ir, statuses } = documentModel(new DocumentView(state, head.document.branch, texts.text));
    if (hashJson(ir) !== head.document.hash) differs("the document was changed after its last build");
    else if (jcs(labelsOf(ir, statuses)) !== jcs(built.data.labels)) differs("a label has changed since the last build");
  }, differs);
}
