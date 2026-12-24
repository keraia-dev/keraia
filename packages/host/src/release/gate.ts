// SPDX-License-Identifier: AGPL-3.0-only

// The gate of a release. What stands in the way follows from the ledger, and the kernel says it, for the verifier as well
// (packages/kernel/src/release). Here is what needs the outside world: fresh answers of the registries, an
// audit, and a build whose bytes a person can sign. The last step decides at one position of the ledger, so there is
// never a `ready` for a state that nobody has judged.

import { KERNEL_ACTOR, newUlid } from "@keraia/kernel/core";
import { type DocumentView, documentState } from "@keraia/kernel/document";
import { type ReleaseInput, nextSample, releaseObligations } from "@keraia/kernel/release";
import type { Actor, LedgerEvent, Obligation, Slug, Ulid } from "@keraia/schema";
import type { HostPorts, JobContext, JobRequest, State, Transaction } from "../ports.ts";
import { PRIORITY } from "../queue/index.ts";
import { Refusal } from "../refusal.ts";
import { Audits, type AuditPorts } from "../verify/audits.ts";
import { activeView } from "../verify/facts.ts";
import { type Present, citedSources, decisionsSince, groundChange, newFindings, textChanged } from "./changes.ts";
import type { Retractions } from "./retractions.ts";
import { isSameBuild } from "./signature.ts";
import { releasesState } from "./state.ts";

export interface GatePorts extends AuditPorts, Pick<HostPorts, "journal" | "steps" | "clock"> {
  /** Stores and records a build of the active branch, and writes nothing to `out/`. */
  readonly builder: { record(order: { document: Slug; profile: "release"; signal: AbortSignal }): Promise<{ readonly built: LedgerEvent<"document.built"> }> };
  readonly present: () => Present;
}

/** So often a gate judges again what somebody changed at the last moment, for example by a decision that it has asked for. */
const ROUNDS = 5;

/** One run, which does not outlive the process. */
interface Run {
  readonly release: Ulid;
  readonly document: Slug;
  /** Position of its `release.started`. */
  readonly since: number;
  readonly job: JobContext;
  /** Claims with an obligation. A decision on one of them is what the gate waits for, and no change. */
  readonly asked: Set<Ulid>;
  /** Events of its own questions to the registries. */
  readonly own: Set<string>;
}

export class Gates {
  readonly #ports: GatePorts;
  readonly #audits: Audits;
  readonly #retractions: Retractions;

  constructor(ports: GatePorts, retractions: Retractions) {
    this.#ports = ports;
    this.#audits = new Audits(ports);
    this.#retractions = retractions;
  }

  /** Records the start, before anything is asked or paid for. A release keeps its ID until the text changes. */
  open(tx: Transaction, view: DocumentView, actor: Actor): Ulid {
    const { releases, last } = tx.of(releasesState);
    const before = releases.get(last.get(view.document) ?? "");
    const release = before && !before.signed && !textChanged(tx, view, before.since) ? before.id : newUlid(tx.kernel.runtime);
    tx.append({ type: "release.started", actor, session: view.session, data: { release, document: view.document } });
    return release;
  }

  request({ id, seq, data: { release, document } }: LedgerEvent<"release.started">): JobRequest<{ release: Ulid }> {
    return { kind: "release_gate", equal: document, document, id, run: (job) => this.#run({ release, document, since: seq, job, asked: new Set(), own: new Set() }) };
  }

  async #run(run: Run): Promise<{ release: Ulid }> {
    const { journal, steps, builder } = this.#ports;
    const { document, release, job } = run;
    await steps.reach("gate.begin");
    const unchecked = journal.read((state) => this.#obligations(state, run)).flatMap(({ code, source }) => (code === "retraction_unchecked" ? [source!] : []));
    if (unchecked.length > 0) for (const id of await this.#retractions.ask(unchecked, job)) run.own.add(id);
    await steps.reach("gate.asked");
    if (journal.read((state) => this.#obligations(state, run)).some(({ code }) => code === "audit_missing")) await this.#audit(run);
    await steps.reach("gate.audited");
    for (let round = 1; ; round++) {
      job.signal.throwIfAborted();
      job.progress("building the files", 0);
      await this.#sample(run);
      const { built } = await builder.record({ document, profile: "release", signal: job.signal });
      await steps.reach("gate.built");
      job.signal.throwIfAborted();
      const { value: isOver } = await journal.record((tx) => this.#judge(tx, run, built, round === ROUNDS));
      if (isOver) return { release };
    }
  }

  /** An audit that somebody has cancelled, or an auditor who does not answer, is no end of the gate: it says what is missing. */
  async #audit({ job, document }: Run): Promise<void> {
    try {
      await this.#audits.settle(job, document);
    } catch (error) {
      if (job.signal.aborted || (error instanceof Refusal && (error.code === "read_only" || error.code === "outcome_unknown"))) throw error;
    }
  }

  /** The draw stands in the ledger before anybody has seen its result, and with it goes the work for a person. */
  async #sample(run: Run): Promise<void> {
    await this.#ports.journal.record((tx) => {
      const view = this.#view(tx, run);
      if (this.#isOvertaken(tx, run, view)) return;
      const drawn = nextSample(this.#input(tx, run, view));
      if (!drawn) return;
      tx.append({ type: "release.sampled", actor: KERNEL_ACTOR, session: view.session, data: drawn });
      for (const claim of drawn.claims) tx.append({ type: "queue.item_created", actor: KERNEL_ACTOR, session: view.session, data: { item: newUlid(tx.kernel.runtime), document: run.document, priority: PRIORITY.sample, kind: "sample", claim } });
    });
  }

  /** Whether that was the end. Otherwise something came in between that the gate has to look at again. */
  #judge(tx: Transaction, run: Run, built: LedgerEvent<"document.built">, isLast: boolean): boolean {
    const view = this.#view(tx, run);
    const { release, document } = run;
    const { build, ir } = built.data;
    const end = (outcome: "ready" | "blocked", obligations: Obligation[]): true => {
      tx.append({ type: "release.gated", actor: KERNEL_ACTOR, session: view.session, data: { release, document, ir: ir.sha256, build, outcome, obligations } });
      return true;
    };
    // The ledger shows what it was (changes.ts), and the next run judges the document as it is then.
    if (this.#isOvertaken(tx, run, view)) return end("blocked", []);
    const input = this.#input(tx, run, view);
    const obligations = releaseObligations(input);
    for (const { claim } of obligations) if (claim) run.asked.add(claim.claim);
    const isSame = isSameBuild(tx, built);
    if (!isLast && (nextSample(input) || (!isSame && tx.head.seq > built.seq))) return false;
    if (!isSame) obligations.push({ code: "build_not_deterministic" });
    return end(obligations.length > 0 ? "blocked" : "ready", obligations);
  }

  /** Whether something has changed that this gate has not asked for (RELEASE-01). */
  #isOvertaken(state: State, { since, asked, own }: Run, view: DocumentView): boolean {
    if (groundChange(state, view, since, this.#ports.present())) return true;
    const judged = (claim: Ulid) => view.checksOf(view.claims.get(claim)!.current, "M-SUPPORT-AUDIT").some(({ seq }) => seq > since);
    return decisionsSince(state.of(documentState), view, since).some((claim) => !asked.has(claim) && !judged(claim)) || newFindings(view, citedSources(view).keys(), since).some(({ id }) => !own.has(id));
  }

  #obligations(state: State, run: Run): Obligation[] {
    const obligations = releaseObligations(this.#input(state, run, this.#view(state, run)));
    for (const { claim } of obligations) if (claim) run.asked.add(claim.claim);
    return obligations;
  }

  #view(state: State, { document }: Pick<Run, "document">): DocumentView { return activeView(state, document)!; }

  #input(state: State, { release }: Run, { session }: DocumentView): ReleaseInput {
    return { of: (projection) => state.of(projection), read: () => undefined, branch: session, release, at: new Date(this.#ports.present().now).toISOString() };
  }
}
