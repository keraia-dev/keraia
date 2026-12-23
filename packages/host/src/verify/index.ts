// SPDX-License-Identifier: AGPL-3.0-only

// AUDIT: whether the sources support what the paraphrases say. The checker is asked while the agent writes, the auditor
// after it has handed the document in. The code that builds requests of the generator imports nothing from here.

import type { LedgerEvent, Slug, Ulid } from "@keraia/schema";
import type { HostPorts, Recovery } from "../ports.ts";
import { Refusal } from "../refusal.ts";
import { type AuditPorts, Audits, closeAudits, isDue } from "./audits.ts";
import { Checks } from "./checks.ts";
import { verifyState } from "./facts.ts";

export { AUDITS_PER_GATE, type AuditPorts, type Begun, type Planned, type Trigger, Audits } from "./audits.ts";
export { pendingChecks } from "./checks.ts";
export { activeView, submissionIn, verifyState } from "./facts.ts";
export { VERIFIER_PROMPT } from "./prompt.ts";
export { unaudited, unchecked } from "./select.ts";
export { type AuditSummary, type Rate, type Sensitivity, type VerifierIdentity, auditSummary, generatorFamilies, relationOf, sensitivity } from "./summary.ts";

/** The ID of the job of an audit is that of its `audit.started`. */
export const startOf = (events: readonly LedgerEvent[]): Ulid => events.find(({ type }) => type === "audit.started")!.id;

export interface Support {
  readonly audits: Audits;
  readonly checks: Checks;
  readonly recovery: readonly Recovery[];
}

/** One for each process: it begins the work that the ledger asks for. */
export function createSupport(ports: AuditPorts & Pick<HostPorts, "life">): Support {
  const { journal, jobs, life, log } = ports;
  const [audits, checks] = [new Audits(ports), new Checks(ports)];
  let leaving = false;
  life.onLeaving("jobs", () => { leaving = true; });

  /** Audits what was handed in. If an audit runs, its end is the next occasion (AUDIT-14). */
  async function audit(document: Slug): Promise<void> {
    try {
      const { value, events } = await journal.record((tx) => (isDue(tx, document) ? audits.begin(tx, document, "submit") : "nothing_to_ask"));
      if (value !== "nothing_to_ask" && "planned" in value) jobs.start(audits.request(value.planned, startOf(events)));
    } catch (error) {
      // Without an auditor every paraphrase needs a person, and with a full queue the gate audits. Both show in the labels.
      if (!(error instanceof Refusal) || error.code !== "not_configured") log.write("error", "audit_not_started", { error: error instanceof Refusal ? error.code : (error as Error).name });
    }
  }

  journal.follow((events) => {
    if (leaving) return;
    for (const { type, data } of events) {
      if (type === "document.submitted") void audit(data.document);
      if (type === "audit.completed") void audit(journal.read((state) => state.of(verifyState).audits.get(data.audit)!.started.data.document));
    }
  });
  return { audits, checks, recovery: [closeAudits] };
}
