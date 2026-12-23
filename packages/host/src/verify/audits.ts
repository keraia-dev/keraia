// SPDX-License-Identifier: AGPL-3.0-only

// Audits: the auditor judges every paraphrase that has no verdict of his yet, and whether a quotation stands for what its
// authors say, mixed with probes that say how much he notices (spec 9.3). What is asked is fixed when an audit starts and stands in the ledger; what comes out is recorded
// answer by answer. So a crash loses at most the questions in flight, and a revision in between changes nothing.

import { KERNEL_ACTOR, newUlid } from "@keraia/kernel/core";
import { type ClaimVersion, auditorVerdicts, documentState, isTechnicalReason, readFrom, statementOf } from "@keraia/kernel/document";
import { auditResult } from "@keraia/kernel/release";
import type { ClaimRef, DocumentId, EventData, NewEvent, RoleBinding, Sha256, Slug, Ulid } from "@keraia/schema";
import type { HostPorts, JobContext, JobRequest, Recovery, State, Transaction, Waiting } from "../ports.ts";
import { Refusal } from "../refusal.ts";
import { oppositeOf } from "./alter.ts";
import type { Judgement } from "./answer.ts";
import { type Answered, Cancelled, type Verifier } from "./ask.ts";
import { Draw } from "./draw.ts";
import { activeView, homeOf, submissionIn, verifyState, viewIn } from "./facts.ts";
import { type Probe, contextProbesFor, drawProbes, probesFor } from "./probes.ts";
import type { Asked } from "./question.ts";
import { type VerifyPorts, verifierOf } from "./roles.ts";
import { auditable, checkerVerdict, unaudited } from "./select.ts";
import { type AuditSummary, auditSummary } from "./summary.ts";

export type Trigger = EventData<"audit.started">["trigger"];
export type AuditPorts = VerifyPorts & Pick<HostPorts, "steps" | "jobs">;

/** Questions that are asked at the same time (AUDIT-17). */
export const AT_ONCE = 4;
/**
 * Audits of one gate. A second one is needed if the auditor turns out to be another model behind the same name, whose
 * verdicts replace all earlier ones. If the name keeps changing its meaning, the gate gives up (AUDIT-15).
 */
export const AUDITS_PER_GATE = 2;

export const SUPPORT_ALGORITHM = "support@1";

interface ClaimQuestion extends Asked {
  readonly of: ClaimRef;
  readonly hash: Sha256;
  /** Asked only if the claim itself passes. */
  readonly opposite?: string;
  /** Its words stand in the source, so all that can be wrong is what they are torn from. */
  readonly isQuotation?: true;
}
type Item = ClaimQuestion | Probe;
const isProbe = (item: Item): item is Probe => "kind" in item;

/** An audit that is recorded and has asked nothing yet. */
export interface Planned {
  readonly audit: Ulid;
  readonly document: Slug;
  readonly session: Ulid;
  readonly auditor: RoleBinding;
  readonly items: readonly Item[];
}

export type Begun = { readonly planned: Planned } | { /** `audit.started` of the audit that runs already. */ readonly running: Ulid; readonly audit: Ulid } | "nothing_to_ask";

/** The ledger says whether an audit of the document runs, so to JOB two audits are never the same work, also while the first job is still ending. */
const equalOf = (document: Slug, audit: Ulid): string => `${document}:${audit}`;

export class Audits {
  readonly #ports: AuditPorts;

  constructor(ports: AuditPorts) {
    this.#ports = ports;
  }

  /**
   * Plans an audit of the active branch and appends its `audit.started`. There is one audit of a document at a time, so a
   * second start finds the first (AUDIT-13). Throws `Refusal("not_configured")` if there is no auditor, and those of
   * `Jobs.admit`, except for a gate: that has a place already.
   */
  begin(tx: Transaction, document: Slug, trigger: Trigger): Begun {
    const running = [...tx.of(verifyState).open.values()].find(({ started }) => started.data.document === document);
    if (running) return { running: running.started.id, audit: running.started.data.audit };
    const read = readFrom(tx.kernel.blobs);
    const view = activeView(tx, document, read);
    const doc = tx.of(verifyState).docs.get(document);
    if (!view || !doc || !verifierOf(this.#ports, view, "auditor", view.auditor, doc)) throw new Refusal("not_configured", { setting: "roles.auditor" });

    const { missing, unread, unsettled } = unaudited(view);
    const submitted = submissionIn(tx, view);
    // What was written after the submission is not handed in yet, and waits for the next audit.
    const handedIn = ({ seq }: ClaimVersion) => trigger !== "submit" || (submitted !== undefined && seq < submitted.seq);
    const [paraphrases, quoted] = [missing.filter(handedIn), unread.filter(handedIn)];
    const claims = [...paraphrases, ...quoted];
    // A person who asks gets an audit with an end, if only an empty one, because the answer names it.
    const wanted = trigger === "manual" && ![...tx.of(verifyState).audits.values()].some(({ started, ended }) => started.data.document === document && ended?.data.outcome === "completed");
    if (claims.length === 0 && !unsettled && !wanted) return "nothing_to_ask";

    // Everything that is drawn follows from an event that was there before, so nobody can draw until he likes the result.
    const cause = { submit: submitted, release_gate: tx.of(verifyState).gates.get(document), manual: undefined }[trigger];
    const seed = cause?.hash ?? tx.head.hash;
    const verdictOn = auditorVerdicts(view);
    const failed = (version: ClaimVersion) => checkerVerdict(tx, view, version)?.data.verdict === "fail" || verdictOn(version)?.event.data.verdict === "fail";
    // Altered paraphrases say nothing about quotations. An audit of quotations alone does not pay for them.
    const isAboutQuotations = quoted.length > 0 && paraphrases.length === 0 && !unsettled;
    const probes = drawProbes(view, {
      claims: auditable(view).filter((version) => !failed(version)), probes: isAboutQuotations ? 0 : probesFor(view.policy, paraphrases.length), context: contextProbesFor(view.policy, quoted.length),
    }, new Draw(seed, "probes"), read);
    const audit = newUlid(tx.kernel.runtime);
    if (trigger !== "release_gate") this.#ports.jobs.admit("audit", equalOf(document, audit), document);
    const items: Item[] = [...claims.map((version): ClaimQuestion => {
      const [statement, fragments] = [statementOf(version.content), [...new Set(version.content.evidence.map(({ fragment }) => fragment))]];
      if (version.content.kind === "quote") return { of: { claim: version.claim, version: version.version }, hash: version.hash, statement, fragments, isQuotation: true };
      const opposite = oppositeOf(statement, fragments.map((id) => view.fragment(id)?.chars?.join("") ?? "").join("\n"));
      return { of: { claim: version.claim, version: version.version }, hash: version.hash, statement, fragments, ...(opposite !== undefined && { opposite }) };
    }), ...probes];
    // With its session, so that it belongs to the branches that go on from here and to no other.
    tx.append({
      type: "audit.started", actor: KERNEL_ACTOR, session: view.session,
      data: { audit, document, trigger, seed, auditor: view.auditor, ...(view.auditorPrompt && { prompt: view.auditorPrompt }), claims: claims.map(({ claim, version }) => ({ claim, version })), probes: probes.length },
    });
    return { planned: { audit, document, session: view.session, auditor: view.auditor, items: new Draw(seed, "order").shuffled(items) } };
  }

  /** The job that does what `begin` has planned. Its ID is that of `audit.started`, so it is found again after a restart. */
  request(planned: Planned, id: Ulid): JobRequest<{ audit: AuditSummary }> {
    const { audit, document } = planned;
    return { kind: "audit", equal: equalOf(document, audit), document, id, run: (job) => this.#run(planned, job) };
  }

  /**
   * For the gate of a release, on its slot: audits until every paraphrase has a verdict that counts, but not for ever. What
   * is missing afterwards is for the gate to say. Rejects if the audit was cancelled or the auditor cannot be reached.
   */
  async settle(gate: JobContext, document: Slug): Promise<void> {
    // An audit that somebody else began is waited for, and is none of ours.
    for (let [own, round] = [0, 0]; own < AUDITS_PER_GATE && round < 2 * AUDITS_PER_GATE; round += 1) {
      const { value: begun, events } = await this.#ports.journal.record((tx) => this.begin(tx, document, "release_gate"));
      if (begun === "nothing_to_ask") return;
      if ("running" in begun) await this.#ports.jobs.inside(gate, { kind: "audit", equal: equalOf(document, begun.audit), document, id: begun.running, run: async () => {} });
      else {
        own += 1;
        await this.#ports.jobs.inside(gate, this.request(begun.planned, events.find(({ type }) => type === "audit.started")!.id));
      }
    }
  }

  async #run(planned: Planned, job: Pick<JobContext, "signal" | "progress" | "waiting">): Promise<{ audit: AuditSummary }> {
    const { journal, steps } = this.#ports;
    const { audit, items } = planned;
    const [stop, total] = [new AbortController(), items.length];
    const signal = AbortSignal.any([job.signal, stop.signal]);
    let [done, fault] = [0, undefined as unknown];
    try {
      const { doc, verifier } = journal.read((state) => this.#verifier(state, planned, (on) => job.waiting(on)));
      const show = () => job.progress("checking claims", done, total);
      show();
      const queue = items.values();
      const ask = async () => {
        for (const item of queue) {
          if (signal.aborted) return;
          await (isProbe(item) ? this.#probe(planned, doc, verifier, item, signal) : this.#claim(planned, doc, verifier, item, signal));
          done += 1;
          show();
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, () => ask().catch((error: unknown) => {
        fault ??= error;
        stop.abort();
      })));
      await steps.reach("audit.end");
    } catch (error) {
      fault = error;
    }
    // Whatever happened, an audit gets its end, unless nothing can be recorded any more. Then the next start writes it.
    try {
      await journal.record((tx) => { end(tx, audit); });
    } catch (error) {
      throw fault ?? error;
    }
    if (fault) throw fault;
    const summary = journal.read((state) => auditSummary(state, audit))!;
    if (summary.state !== "completed") throw new Cancelled();
    return { audit: summary };
  }

  #verifier(state: State, { audit, session, auditor }: Planned, waiting: (on: Waiting | null) => void): { doc: DocumentId; verifier: Verifier } {
    const doc = state.of(verifyState).audits.get(audit)!.started.doc!;
    return { doc, verifier: verifierOf(this.#ports, viewIn(state, session), "auditor", auditor, doc, waiting)! };
  }

  async #claim(planned: Planned, doc: DocumentId, verifier: Verifier, item: ClaimQuestion, signal: AbortSignal): Promise<void> {
    const { opposite } = item;
    const passed = ({ judgement }: Answered) => judgement.verdict === "pass" && opposite !== undefined;
    const first = await verifier.ask(item, signal, (tx, answer) => { if (!passed(answer)) recordVerdict(tx, planned, item, answer); });
    if (!passed(first)) return;
    // Who also accepts the opposite has read neither. This is known only now, so until now no verdict was recorded.
    const asked: Probe = { kind: "opposite", of: item.of, statement: opposite!, fragments: item.fragments };
    await verifier.ask(asked, signal, (tx, second) => {
      recordProbe(tx, planned.audit, doc, asked, second);
      recordVerdict(tx, planned, item, { ...first, judgement: together(first.judgement, second.judgement) });
    });
  }

  async #probe({ audit }: Planned, doc: DocumentId, verifier: Verifier, probe: Probe, signal: AbortSignal): Promise<void> {
    await verifier.ask(probe, signal, (tx, answer) => { recordProbe(tx, audit, doc, probe, answer); });
  }
}

/** A pass stands if the opposite was not accepted as well. Without an answer to that, nothing is known yet. */
function together(claim: Judgement, opposite: Judgement): Judgement {
  if (opposite.verdict === "pass") return { verdict: "inconclusive", reason: "cannot_determine" };
  return opposite.verdict === "inconclusive" && isTechnicalReason(opposite.reason) ? opposite : claim;
}

function recordVerdict(tx: Transaction, { session, audit }: Planned, { of, hash, isQuotation }: ClaimQuestion, { judgement, ...answer }: Answered): void {
  // Whatever the auditor calls it, words that stand in their source can fail for one reason only.
  const verdict: Judgement = isQuotation && judgement.verdict === "fail" ? { ...judgement, reason: "out_of_context" } : judgement;
  tx.append(verdictEvent(tx, "M-SUPPORT-AUDIT", homeOf(tx, session, of, hash, tx.of(verifyState).audits.get(audit)!.started), of, { ...answer, judgement: verdict }));
}

/**
 * Only what has no verdict in force is asked about, so a verifier says something again only after a technical failure, or
 * after another model has answered in its name (AUDIT-15). Then its first word counts, not this one: the kernel sees to that.
 */
export function verdictEvent(tx: Transaction, code: "M-SUPPORT-AUDIT" | "M-SUPPORT-CHECK", session: Ulid, { claim, version }: ClaimRef, { judgement, actor, method, inputs }: Answered): NewEvent<"check.recorded"> {
  return { type: "check.recorded", actor, session, data: { check: newUlid(tx.kernel.runtime), target: { claim, version }, code, algorithm: SUPPORT_ALGORITHM, inputs, flags: [], ...(method && { method }), ...judgement } };
}

function recordProbe(tx: Transaction, audit: Ulid, doc: DocumentId, { kind, control, of, statement, fragments }: Probe, { judgement: { verdict, issue }, actor, call }: Answered): void {
  tx.append({
    type: "probe.recorded", actor, doc,
    data: { probe: newUlid(tx.kernel.runtime), audit, kind, ...(control && { control }), of, statement, fragments: [...fragments], verdict, ...(issue && { issue }), ...(call !== undefined && { call }) },
  });
}

function end(tx: Transaction, id: Ulid): void {
  const audit = tx.of(verifyState).audits.get(id)!;
  tx.append({ type: "audit.completed", actor: KERNEL_ACTOR, doc: audit.started.doc!, data: auditResult(tx, id) });
}

/** After a crash: an audit whose results are all there is complete, and any other was broken off. After MODEL has closed the calls. */
export const closeAudits: Recovery = {
  name: "audits",
  order: 30,
  closing(tx) {
    for (const { started } of tx.of(verifyState).open.values()) end(tx, started.data.audit);
  },
};

/** Whether a document was handed in after its last audit began, so that another one is due. */
export function isDue(state: State, document: Slug): boolean {
  const { audits, submitted } = state.of(verifyState);
  const last = [...audits.values()].findLast(({ started }) => started.data.document === document);
  const handedIn = submitted.get(document)?.at(-1);
  return handedIn !== undefined && (!last || handedIn.seq > last.started.seq) && state.of(documentState).documents.has(document);
}
