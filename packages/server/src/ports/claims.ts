// SPDX-License-Identifier: AGPL-3.0-only

// What a person may be shown and asked about a claim. READ prints it and REVIEW holds a decision against it, so both have
// to compute it the same way: a basis made in two places would refuse decisions that nobody else changed.

import { hashJson } from "@keraia/kernel/core";
import { type ClaimStatus, type ClaimVersion, type DocumentView, REQUIRED_CHECKS, auditorOf, isSigned, ownNumbers, requiredSourceChecks } from "@keraia/kernel/document";
import type { CheckCode, LedgerEvent, Sha256, SourceCheckCode, SourceId, Ulid } from "@keraia/schema";
import type { AllowedAction, LabelBy } from "../contract/index.ts";

type CheckEvent = LedgerEvent<"check.recorded">;
type Decision = LedgerEvent<"human.decided"> & { data: { decision: "sign" | "reject" | "accept_unverified" | "request_revision" | "retract" } };

/** A check that a cited source needs, and the result that counts. */
export interface SourceCheck {
  readonly code: SourceCheckCode;
  readonly source: SourceId;
  readonly result?: CheckEvent;
  /** A person has lifted exactly this result for this version of the claim. */
  readonly lifted: boolean;
}

const reasonOf = ({ data }: CheckEvent) => ("reason" in data ? data.reason : undefined);

/** One look at a document. Valid as long as its view, which means for one position of the ledger. */
export class ClaimRules {
  readonly #view: DocumentView;
  readonly #projection: string;
  readonly #verdictOn: (version: ClaimVersion) => CheckEvent | null;
  #withdrawn: ReadonlySet<Ulid> | undefined;

  /** `projection` is that of `Queries`: an approval must not outlive the rules under which the label was shown. */
  constructor(view: DocumentView, projection: string) {
    this.#view = view;
    this.#projection = projection;
    this.#verdictOn = auditorOf(view);
  }

  /** The verdict of the auditor that counts for the label. */
  verdict(version: ClaimVersion): CheckEvent | null { return this.#verdictOn(version); }

  /** The decision in force: the last one of a person on this version, overrides aside. */
  decision(version: ClaimVersion): Decision | undefined {
    return this.#view.decisionsOn(version).findLast((event): event is Decision => event.data.decision !== "override");
  }

  /** Whether a person took the claim out, and not the agent that wrote it. */
  tookOut({ claim, version }: Pick<ClaimStatus, "claim" | "version">): boolean {
    this.#withdrawn ??= new Set((this.#view.state.claimEvents.get(this.#view.document) ?? []).flatMap((event) => (event.type === "claim.retracted" && event.data.reason === "human" ? [event.data.claim] : [])));
    return this.decision(version)?.data.decision === "retract" || this.#withdrawn.has(claim.id);
  }

  /** Whose word the label is. A claim that was taken out has no label; then it is who took it out. */
  by(status: ClaimStatus): LabelBy | undefined {
    return status.result.label !== "none" ? status.result.by : this.tookOut(status) ? "H" : "D";
  }

  /**
   * Hash of everything the label rests on. The kernel covers the version, the results, the premises with theirs and what
   * was lifted; here come the rules and the decision itself, because the kernel leaves out a decision without effect.
   */
  basis(status: ClaimStatus): Sha256 {
    return hashJson({ projection: this.#projection, claim: status.basis, decision: this.decision(status.version)?.hash ?? null });
  }

  /** Every source check a version needs, once for each source. */
  sources(version: ClaimVersion): SourceCheck[] {
    const found = new Map<string, SourceCheck>();
    const overrides = this.#view.decisionsOn(version).flatMap(({ data }) => (data.decision === "override" ? [data] : []));
    for (const { fragment } of version.content.evidence) {
      const place = this.#view.fragment(fragment);
      if (!place) continue;
      const { source, snapshot, facts } = place;
      const web = facts.origin === "web";
      const registry = facts.origin.startsWith("registry:");
      for (const code of new Set<SourceCheckCode>([...requiredSourceChecks({ web, registry }), ...(web ? [] : (["D-SNAPSHOT-ID"] as const))])) {
        const ofFile = code === "D-SNAPSHOT-ID" || code === "D-WEB-ID";
        const result = ofFile
          ? [facts.source, source].flatMap((id) => this.#view.sourceCheck(id, code, snapshot) ?? []).toSorted((a, b) => a.seq - b.seq).at(-1)
          : (this.#view.sourceCheck(source, code) ?? undefined);
        // Nobody has to ask whether the record of a registry is the work it describes.
        if (!result && registry && code === "D-SNAPSHOT-ID") continue;
        const lifted = result !== undefined && overrides.some(({ check, source: of, observed }) => check === code && of === source && observed.verdict === result.data.verdict && observed.reason === reasonOf(result));
        found.set(`${code} ${source} ${ofFile ? snapshot : ""}`, { code, source, ...(result && { result }), lifted });
      }
    }
    return [...found.values()];
  }

  /**
   * The decisions the kernel would accept now. An approval is offered only if the label follows it: a signature under a
   * claim that stays `unverified` would look like a success (REVIEW-09).
   */
  actions(status: ClaimStatus): AllowedAction[] {
    const { version, result, premises, flags } = status;
    if (result.label === "none") return [];
    const { kind, evidence } = version.content;
    const now = this.decision(version)?.data;
    const sources = this.sources(version);
    const verdict = this.verdict(version);

    const binding = this.bindingChecks(version).filter(({ code }) => code !== "D-NUM-AUTHORIAL");
    const open = sources.filter(({ lifted }) => !lifted);
    const verdicts = [...binding.map(({ result }) => result?.data.verdict), ...open.map(({ result }) => result?.data.verdict)];
    // Without a failure and without a gap; what a check could not decide is `open` and may be accepted, but not signed.
    const sound = !verdicts.includes("fail") && !verdicts.includes(undefined) && !premises.some((premise) => premise === "rejected" || premise === "retracted" || premise === "revised");
    const undecided = verdicts.includes("inconclusive");
    const access = evidence.map(({ fragment }) => this.#view.fragment(fragment)?.facts.access ?? "metadata");
    const poor = access.includes("metadata") || (access.includes("abstract") && !this.#view.policy.support.allow_abstract_support);
    const refused = verdict?.data.verdict === "fail" ? verdict.data.check : undefined;

    const origins = ownNumbers(status);

    const actions: AllowedAction[] = [];
    const plain = (decision: AllowedAction["decision"]) => { if (now?.decision !== decision) actions.push({ decision, reasonRequired: false }); };
    if (sound && !undecided && !isSigned(this.#view, status)) {
      // The words of a quotation need nobody. A person is asked only whether its source takes it back, where the auditor says so.
      if (refused !== undefined && (kind === "quote" || (kind === "paraphrase" && !poor))) actions.push({ decision: "sign", meaning: "overrules_auditor", reasonRequired: true, against: refused });
      else if (kind === "paraphrase" && !poor) actions.push({ decision: "sign", meaning: "confirms_support", reasonRequired: false });
      // A premise that is still judged may turn out well, and then the signature counts. Any other that is not verified undoes it.
      else if (kind === "inference" && premises.every((premise) => premise === "verified" || premise === "pending")) actions.push({ decision: "sign", meaning: "accepts_conclusion", reasonRequired: false });
      // The kernel wrote the sentence, but the agent chose what to search for. So this asks about the searches.
      // Without a session a search has no place where a person could look at it, and they vouch for all of them.
      else if (kind === "absence" && version.content.traces?.every((trace) => this.#view.state.traces.get(trace)?.session !== undefined)) actions.push({ decision: "sign", meaning: "vouches_for_absence", reasonRequired: false });
      // Where no data vouch for a number the person is told so, and the signature repeats it.
      else if (kind === "authorial") actions.push({ decision: "sign", meaning: flags.includes("digits") ? "vouches_for_number" : "vouches_for_sentence", reasonRequired: false, ...(origins.length > 0 && { origins }) });
    }
    plain("reject");
    const unverified = undecided || (kind === "inference" ? !premises.includes("pending") : kind === "paraphrase" && (poor || (verdict ? verdict.data.verdict === "inconclusive" : this.#view.auditor.method === "none")));
    if (sound && unverified && kind !== "authorial") plain("accept_unverified");
    plain("request_revision");
    // A section needs a title, so a title can be rejected but not taken away.
    if (version.slot === "body") plain("retract");
    for (const { code, source, result } of open) if (result && result.data.verdict !== "pass") actions.push({ decision: "override", reasonRequired: true, check: code, source });
    return actions;
  }

  /** The checks on the text that a version needs, each with the result that counts. */
  bindingChecks(version: ClaimVersion): { code: CheckCode; result: CheckEvent | undefined }[] {
    const last = new Map(this.#view.checksOf(version).map((event) => [event.data.code, event]));
    return REQUIRED_CHECKS[version.content.kind].map((code) => ({ code, result: last.get(code) }));
  }
}
