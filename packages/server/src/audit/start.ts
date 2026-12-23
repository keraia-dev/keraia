// SPDX-License-Identifier: AGPL-3.0-only

import { type Audits, verifyState } from "@keraia/host";
import { documentState } from "@keraia/kernel/document";
import type { LedgerEvent, Ulid } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { Job } from "../contract/index.ts";
import type { CommandHandler, Core, State } from "../ports/index.ts";
import { jobOf, lastCompleted } from "./jobs.ts";

type Planned = Parameters<Audits["request"]>[0];

/** A person asks for an audit. Every submission and every gate has one without that, so mostly this repeats what failed. */
export function startAudit(audits: Audits, { jobs }: Pick<Core, "jobs">): CommandHandler<"startAudit"> {
  /** From `decide` to `committed` of the same command. The ledger has the audit, and only its order of questions is here. */
  let planned: Planned | undefined;
  return {
    decide(tx, { params: { document } }) {
      planned = undefined;
      if (!tx.of(documentState).documents.has(document)) throw refuse("not_found");
      if (!tx.of(verifyState).submitted.has(document)) throw refuse("nothing_submitted");
      const begun = audits.begin(tx, document, "manual");
      if (begun === "nothing_to_ask") return { changed: false, body: { job: jobOf(lastCompleted(tx, document)!) } };
      if ("running" in begun) return { changed: false, body: { job: viewOf(tx, begun.running) } };
      planned = begun.planned;
      return undefined;
    },
    committed(events) { jobs.start(audits.request(planned!, started(events))); },
    answer: (events, state) => ({ job: viewOf(state, started(events)) }),
  };

  function viewOf(state: State, id: Ulid): Job {
    return jobs.view(id) ?? jobOf([...state.of(verifyState).audits.values()].find((audit) => audit.started.id === id)!);
  }
}

const started = (events: readonly LedgerEvent[]): Ulid => events.find(({ type }) => type === "audit.started")!.id;
