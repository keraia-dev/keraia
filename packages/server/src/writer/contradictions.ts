// SPDX-License-Identifier: AGPL-3.0-only

// An event can fit the schema and the chain and still contradict the ones before it: a second meaning of a handle, a
// check of a claim nobody made. Once it is recorded nobody can take it back, and every projection has to live with it.
// So the writer refuses it before the write, and a start refuses a ledger that has one (WRITER-15). Here are only the
// ties between events that packages/schema/EVENTS.md promises. What a command may do is for its module to decide.

import { jcs } from "@keraia/kernel/core";
import type { EventType, LedgerEvent, NewEvent } from "@keraia/schema";

type Said<T extends EventType> = Pick<Extract<LedgerEvent, { type: T }>, "type" | "data" | "session">;

interface Tie<T extends EventType> {
  /** Must have been made before. */
  needs?(event: Said<T>): readonly (string | false | undefined)[];
  /** Must have been made before, and is used up: what is called ends once. */
  ends?(event: Said<T>): string;
  /** Must not have been made before. */
  precedes?(event: Said<T>): string;
  /** With a meaning, if it may be made again with the same one. Otherwise it is made once. */
  makes?(event: Said<T>): readonly (readonly [name: string, meaning?: string])[];
}

const version = ({ claim, version: number }: { claim: string; version: number }) => `version ${number} of claim ${claim}`;
const shown = (ref: { claim: string; version: number }, hash: string) => `${version(ref)} in event ${hash}`;
/** A question to a colleague belongs to the call that asks it. That is still open then: whatever ended has its answer. */
const theQuestion = ({ asked }: { asked?: string | undefined }) => asked !== undefined && `invocation ${asked}`;
/** There is one as soon as it has begun, with its settings: a branch has none before (EVENTS.md, branches). */
const theSession = ({ session }: { session?: string | undefined }) => `session ${session}`;
const attempt = ({ call, attempt: number }: { call: string; attempt: number }) => `attempt ${number} of call ${call}`;
const again = "";

const aboutClaim = { needs: ({ data }: { data: { claim: string; version: number } }) => [version(data)] };
const endOfTool = { ends: ({ data }: { data: { invocation: string } }) => `invocation ${data.invocation}` };

const TIES: { readonly [T in EventType]?: Tie<T> } = {
  "handle.issued": { makes: ({ data }) => [[`handle ${data.handle}`, jcs(data.target)]] },

  "plan.recorded": { makes: ({ data }) => [[`plan ${data.plan}`]] },
  "plan.confirmed": { needs: ({ data }) => [`plan ${data.plan}`] },
  "document.created": { needs: ({ data }) => [`plan ${data.plan}`] },

  "config.recorded": { makes: ({ data }) => [[`configuration ${data.hash}`, again]] },
  "policy.recorded": { makes: ({ data }) => [[`policy ${data.hash}`, again]] },
  "session.started": {
    needs: ({ data }) => [`configuration ${data.config}`, `policy ${data.policy}`, data.continues && theSession(data.continues)],
    makes: (event) => [[theSession(event), again]],
  },
  "session.branched": { needs: ({ data }) => [theSession({ session: data.parent }), theQuestion(data)], precedes: theSession },
  "input.received": { needs: ({ data }) => [theQuestion(data)] },
  "document.branch_selected": { needs: ({ data }) => [theSession({ session: data.branch })] },

  "model.requested": { makes: ({ data }) => [[attempt(data)]] },
  "model.responded": { ends: ({ data }) => attempt(data) },
  "tool.called": { makes: ({ data }) => [[`invocation ${data.invocation}`]] },
  "tool.completed": endOfTool,
  "tool.failed": endOfTool,
  "tool.denied": endOfTool,
  "exec.started": { makes: ({ data }) => [[`run ${data.run}`]] },
  "exec.completed": { ends: ({ data }) => `run ${data.run}` },

  "source.registered": { makes: ({ data }) => [[`source ${data.source}`, again]] },
  "source.merged": { needs: ({ data }) => [`source ${data.into}`] },
  "bibkey.assigned": { needs: ({ data }) => [`source ${data.source}`] },
  "snapshot.stored": { makes: ({ data }) => [[`snapshot ${data.content.sha256}`, again]] },
  "snapshot.extracted": { needs: ({ data }) => [`snapshot ${data.snapshot}`] },
  "fragments.segmented": { needs: ({ data }) => [`snapshot ${data.snapshot}`] },

  "claim.asserted": { makes: ({ data }) => [[`claim ${data.claim}`], [version(data), again]] },
  // Two branches may both have a version 2, but nobody has a version 3 without one.
  "claim.revised": { needs: ({ data }) => [version({ claim: data.claim, version: data.version - 1 })], makes: ({ data }) => [[version(data), again]] },
  "claim.retracted": aboutClaim,
  "claim.parked": aboutClaim,
  "claim.escalated": { needs: ({ data }) => [version(data), `escalation ${data.escalation}`] },
  "escalation.raised": { needs: ({ data }) => [data.claim && version(data.claim)], makes: ({ data }) => [[`escalation ${data.escalation}`]] },
  "escalation.answered": { needs: ({ data }) => [`escalation ${data.escalation}`] },

  "check.recorded": { needs: ({ data: { target } }) => ["claim" in target && version(target)] },
  "audit.started": { needs: ({ data }) => data.claims.map(version), makes: ({ data }) => [[`audit ${data.audit}`]] },
  "probe.recorded": { needs: ({ data }) => [`audit ${data.audit}`, version(data.of)] },
  "audit.completed": { ends: ({ data }) => `audit ${data.audit}` },
  "queue.item_created": { needs: ({ data }) => [data.claim && version(data.claim)], makes: ({ data }) => [[`item ${data.item}`]] },
  "human.decided": {
    needs: ({ data }) => [
      "claim" in data && shown(data, data.on), data.decision === "sign_plan" && `plan ${data.plan}`, data.decision === "acknowledge" && `release ${data.release}`,
      data.decision === "choose_models" && `configuration ${data.config}`,
    ],
  },

  "document.built": { makes: ({ data }) => [[`build ${data.build}`]] },
  "release.started": { makes: ({ data }) => [[`release ${data.release}`, again]] },
  "release.gated": { needs: ({ data }) => [`release ${data.release}`, `build ${data.build}`] },
  "release.sampled": { needs: ({ data }) => [`release ${data.release}`, ...data.population.map(version)] },
  "release.signed": { needs: ({ data }) => [`release ${data.release}`, `build ${data.build}`] },
};
/** All others happen in a session that has begun, if they name one. */
const BEGINNINGS: ReadonlySet<EventType> = new Set<EventType>(["session.started", "session.branched"]);
const tieOf = (event: NewEvent | LedgerEvent) => TIES[event.type] as Tie<EventType> | undefined;

export class Contradiction extends Error {
  override readonly name = "Contradiction";
}

/** Everything that the events so far have made and that later ones may name. */
export class Ties {
  readonly #made = new Map<string, string | undefined>();

  /** Throws if one of these events contradicts the ledger or an earlier one of them. Changes nothing. */
  check(events: readonly (NewEvent | LedgerEvent)[]): void {
    const made = new Map<string, string | undefined>();
    const ended = new Set<string>();
    const isThere = (name: string) => !ended.has(name) && (made.has(name) || this.#made.has(name));
    for (const event of events) {
      const { needs, ends, makes, precedes } = tieOf(event) ?? {};
      const said = event as Said<EventType>;
      const end = ends?.(said);
      const home = event.session !== undefined && !BEGINNINGS.has(event.type) && theSession(event);
      const missing = [home, ...(needs?.(said) ?? []), end].find((name) => name && !isThere(name));
      if (missing) throw new Contradiction(`${event.type}: there is no ${missing}, or it has ended`);
      if (precedes && isThere(precedes(said))) throw new Contradiction(`${event.type}: there is a ${precedes(said)} already`);
      for (const [name, meaning] of makes?.(said) ?? []) {
        if (isThere(name) && (meaning === undefined || meaning !== (made.get(name) ?? this.#made.get(name)))) throw new Contradiction(`${event.type}: there is another ${name}`);
        made.set(name, meaning);
      }
      if (end) ended.add(end);
    }
  }

  /** For events that are recorded and were checked before. */
  learn(events: readonly LedgerEvent[]): void {
    for (const event of events) {
      const { ends, makes } = tieOf(event) ?? {};
      for (const [name, meaning] of makes?.(event as Said<EventType>) ?? []) this.#made.set(name, meaning);
      // Only now, because a decision names the hash of the event the person looked at.
      if (event.type === "claim.asserted" || event.type === "claim.revised") this.#made.set(shown(event.data, event.hash), again);
      const end = ends?.(event as Said<EventType>);
      if (end) this.#made.delete(end);
    }
  }
}
