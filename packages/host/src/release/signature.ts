// SPDX-License-Identifier: AGPL-3.0-only

// The signature of a person under a release. It names the build whose bytes are published and everything that the person
// was shown, and `basis` is the one hash over all of it: the answer of getRelease has it, the request sends it back, and
// it is computed again in the command that signs (RELEASE-02, RELEASE-08, RELEASE-10).

import { hashJson, sha256 } from "@keraia/kernel/core";
import { type DocumentView, type ReadText, documentModel, documentState, draftBuild, readFrom } from "@keraia/kernel/document";
import { type ReleaseInput, releaseStatement } from "@keraia/kernel/release";
import type { Actor, CheckCode, LedgerEvent, ReleaseStatement, Sha256, Ulid } from "@keraia/schema";
import type { State, Transaction } from "../ports.ts";
import { Refusal } from "../refusal.ts";
import { activeView } from "../verify/facts.ts";
import { type Present, citedSources, standingOfRelease } from "./changes.ts";
import { type ReleaseRecord, releasesState } from "./state.ts";

const SOURCE_CHECKS: readonly CheckCode[] = ["D-ID", "D-SNAPSHOT-ID", "D-WEB-ID", "D-RETRACT", "D-VERSION"];

/** What a signature given now would say. Of a release that is signed, `release.signed` has it. */
export function statementOf(state: State, { id, document, gate, started }: ReleaseRecord, read: ReadText): ReleaseStatement {
  return releaseStatement(inputOf(state, activeView(state, document)!, id, gate?.gated.ts ?? started.ts, read));
}
const inputOf = (state: State, { session }: DocumentView, release: Ulid, at: string, read: ReadText): ReleaseInput => ({ of: (projection) => state.of(projection), read, branch: session, release, at });

/** One hash over what a person signs, for a release that is `ready`. */
export function basisOf(state: State, record: ReleaseRecord, read: ReadText, statement = statementOf(state, record, read)): Sha256 {
  const { gated, built } = record.gate!;
  const view = activeView(state, record.document, read)!;
  const { decisions, glossary, audits, auditEnds } = state.of(documentState);
  const { build, files, report, labels, policy, algorithms, branch, targets } = built!.data;
  return hashJson({
    release: record.id, document: record.document, title: documentModel(view).title, ir: gated.data.ir, labels, statement, branch, policy, algorithms,
    build, targets, report: report.sha256, files: files.map(({ path, content }) => [path, content.sha256]),
    auditor: [view.auditor, view.auditorPrompt ?? null, audits.filter((event) => view.has(event)).map(({ data }) => auditEnds.get(data.audit)?.hash ?? null)],
    glossary: glossary.filter((event) => view.has(event)).map(({ hash }) => hash),
    decisions: [...view.claims.keys()].map((claim) => (decisions.get(claim) ?? []).filter((event) => view.has(event)).map(({ hash }) => hash)),
    // What was found, and not when: the same answer to the same question changes nothing.
    sources: [...new Set(citedSources(view).values())].sort().map((source) => [source, SOURCE_CHECKS.map((code) => {
      const data = view.sourceCheck(source, code)?.data;
      return data ? [data.verdict, "reason" in data ? (data.reason ?? null) : null, data.flags] : null;
    })]),
    sample: record.samples.map(({ data }) => data),
  });
}

/** Whether a build at this position would give what that one gave: every byte, every label, the same text. */
export function isSameBuild(tx: Transaction, { data }: LedgerEvent<"document.built">): boolean {
  const { files, labels, ir } = draftBuild(tx.kernel, activeView(tx, data.document)!.session, data.targets);
  return hashJson(ir) === data.ir.sha256 && hashJson(labels) === hashJson(data.labels)
    && hashJson(files.map(({ path, text }) => [path, sha256(text)])) === hashJson(data.files.map(({ path, content }) => [path, content.sha256]));
}

/** Records the signature, or refuses it with the word of the contract. */
export function sign(tx: Transaction, release: Ulid, shown: { readonly documentHash: Sha256; readonly basis: Sha256 }, actor: Actor, present: Present, isRunning: (job: Ulid) => boolean): void {
  const record = tx.of(releasesState).releases.get(release);
  if (!record) throw new Refusal("not_found");
  const { state, staleReason } = standingOfRelease(tx, record, present, isRunning);
  if (state === "signed") throw new Refusal("release_already_signed");
  if (staleReason) throw new Refusal("release_stale", { staleReason });
  if (state !== "ready") throw new Refusal("release_not_ready");
  const { gated, built } = record.gate!;
  if (shown.documentHash !== gated.data.ir) throw new Refusal("release_stale", { staleReason: "document_changed" });
  const read = readFrom(tx.kernel.blobs);
  const statement = statementOf(tx, record, read);
  // The answer that was shown is of another run of the gate. Between two runs of one release only decisions and checks change.
  if (shown.basis !== basisOf(tx, record, read, statement)) throw new Refusal("release_stale", { staleReason: "decision_changed" });
  if (!isSameBuild(tx, built!)) throw new Refusal("release_stale", { staleReason: "check_changed" });
  tx.append({ type: "release.signed", actor, session: built!.data.branch, data: { release, document: record.document, ir: gated.data.ir, build: built!.data.build, statement } });
}
