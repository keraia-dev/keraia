// SPDX-License-Identifier: AGPL-3.0-only

// A ledger in memory, once with the events that the kernel folds and once as the model sees it. Nothing is written to
// a disk, and the schema is not asked: what the ledger refuses anyway is the business of `ledger.read`.

import type { LedgerEvent } from "../../packages/schema/src/index.ts";
import type { Random } from "./harness.ts";

export type Data = Record<string, unknown>;
/** An entry of the model. `other` stands for every event it does not know, so that positions agree. */
type Entry = Data & { type: string; session?: string };

export const KERNEL = { kind: "kernel" };
export const WRITER = { kind: "model", role: "generator", provider: "faux", model: "gen" };
export const AUDITOR = { kind: "model", role: "auditor", provider: "faux", model: "judge" };
export const PERSON = { kind: "human", username: "reader" };

export class Log {
  readonly pairs: { event: LedgerEvent; model: Entry }[] = [];
  /** The same history so far, to see what would come of it. */
  copy(): Log { const log = new Log(); log.pairs.push(...this.pairs); return log; }
  add(type: string, data: Data, model: Entry = { type: "other" }, session?: string, actor: Data = KERNEL): LedgerEvent {
    const seq = this.pairs.length;
    const event = { v: 1, seq, prev: null, hash: `hash-${seq}`, body: "", ts: "2026-12-23T00:00:00.000Z", id: `id-${seq}`, type, actor, data, ...(session !== undefined && { session }) } as unknown as LedgerEvent;
    this.pairs.push({ event, model: { ...model, ...(session !== undefined && { session }) } });
    return event;
  }
  get events(): LedgerEvent[] { return this.pairs.map(({ event }) => event); }
  get model(): Entry[] { return this.pairs.map(({ model }) => model); }
}

export const DOCUMENT = "review";
export const SESSIONS = ["s0", "s1", "s2", "s3"];

/** Sessions continue and branch from each other in every possible way, rings and positions in the future included. A new branch may be all there is of a session (`idle`). */
export function startSession(random: Random, log: Log, id: string, idle = false): void {
  const parent = () => ({ session: random.pick(SESSIONS), seq: random.int(0, log.pairs.length + 4) });
  const branch = random.next() < 0.4;
  if (branch) {
    const from = parent();
    log.add("session.branched", { document: DOCUMENT, parent: from.session, from: from.seq }, { type: "branched", parent: from }, id);
  }
  if (idle && branch && random.next() < 0.1) return;
  const continues = random.next() < (branch ? 0.1 : 0.7) ? parent() : undefined;
  log.add("session.started", { document: DOCUMENT, policy: "policy", ...(continues && { continues }), roles: {} }, { type: "started", ...(continues && { continues }) }, id);
}
