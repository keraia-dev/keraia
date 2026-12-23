// SPDX-License-Identifier: AGPL-3.0-only

// What this client holds of the answers of the server, and which of it may be out of date by now.

import type { ClaimLabel, ClaimState, Cursor, LabelBy, LedgerEvent, Ok, Params, Ulid } from "../contract/index.ts";
import type { Clock } from "../ports/index.ts";
import { type ViewOperation, concerns } from "./after.ts";
import { seqOf } from "./fold.ts";
import type { Problem } from "./problem.ts";
import { type Reply, problemOf } from "./wire.ts";

/** Events come in bunches: a copy is read again this long after the first of them (events.md 9). */
const COLLECT_MS = 100;
/** After the server could not answer although it was asked more than once. */
const AGAIN_MS = 5_000;

export interface KnownLabel {
  readonly claim: Ulid;
  readonly version: number;
  /** One that this client does not know counts as `unverified`. */
  readonly label: ClaimLabel;
  readonly by?: LabelBy;
  /** The label may have changed, and nobody would have said so. */
  readonly isOutdated: boolean;
}

const LABELS: ReadonlySet<string> = new Set(Object.keys({
  verified: true, rejected: true, unverified: true, accepted_unverified: true, authorial: true, pending: true,
} satisfies Record<ClaimLabel, true>));

/** The answer to a query, kept up to date while it is open. */
export interface View<Op extends ViewOperation = ViewOperation> {
  readonly operation: Op;
  readonly params: Partial<Params<Op>>;
  /** Undefined until the first answer is there, if there is no such thing, and after the server has begun to compute by other rules. */
  readonly body: Ok<Op> | undefined;
  /** Why the last reading has failed. */
  readonly problem: Problem | undefined;
  /** Something may have changed. While this is so, nobody can approve what is shown here. */
  readonly isOutdated: boolean;
  close(): void;
}

class Copy implements View {
  readonly operation: ViewOperation;
  readonly params: Partial<Params<ViewOperation>>;
  readonly #copies: Copies;
  body: Ok<ViewOperation> | undefined;
  problem: Problem | undefined;
  etag: string | undefined;
  /** The position of the last answer, or -1 if there is none that counts. */
  at = -1;
  /** The last event that concerns it. */
  changedAt = -1;
  isReading = false;

  constructor(copies: Copies, operation: ViewOperation, params: Partial<Params<ViewOperation>>) {
    this.#copies = copies;
    this.operation = operation;
    this.params = params;
  }
  get isOutdated(): boolean { return this.#copies.isOutdated(this); }
  close(): void { this.#copies.close(this); }
  drop(): void {
    this.body = this.etag = undefined;
    this.at = -1;
  }
}

export interface CopiesDeps {
  readonly clock: Clock;
  readonly isConnected: () => boolean;
  readonly query: (operation: ViewOperation, params: Partial<Params<ViewOperation>>, headers: Readonly<Record<string, string>>) => Promise<Reply>;
  /** The last event that was applied. */
  readonly position: () => Cursor | undefined;
  readonly changed: () => void;
}

export class Copies {
  readonly #deps: CopiesDeps;
  readonly #copies = new Set<Copy>();
  readonly #labels = new Map<Ulid, { state: Pick<ClaimState, "claim" | "version" | "label" | "by">; at: number }>();
  #isLive = false;
  /** Up to here events may have changed labels without a word about it: they came as history, or named only some of the claims. */
  #untold = -1;
  /** Another history or other rules: answers to older questions are void. */
  #era = 0;
  #collecting: (() => void) | undefined;

  constructor(deps: CopiesDeps) {
    this.#deps = deps;
  }

  open(operation: ViewOperation, params: Partial<Params<ViewOperation>>): View {
    const copy = new Copy(this, operation, params);
    this.#copies.add(copy);
    void this.#read(copy);
    return copy;
  }
  close(copy: Copy): void { this.#copies.delete(copy); }

  isOutdated(copy: Copy): boolean { return !this.#isLive || this.#isBehind(copy); }
  #isBehind({ at, changedAt }: Copy): boolean { return at === -1 || at < Math.max(changedAt, this.#untold); }

  /** The newest that the server has said about the label of a claim, in whatever order it arrived. */
  label(claim: Ulid): KnownLabel | undefined {
    const known = this.#labels.get(claim);
    if (!known) return undefined;
    const { version, by, label } = known.state;
    return { claim, version, ...(LABELS.has(label) ? { label, ...(by && { by }) } : { label: "unverified" }), isOutdated: !this.#isLive || known.at < this.#untold };
  }

  event(event: LedgerEvent, isNow: boolean): void {
    if (!isNow || event.affected?.more) this.#untold = event.seq;
    if (!isNow) return;
    for (const state of event.affected?.claims ?? []) this.#learn(state, event.seq);
    // An answer that was made later has this event in it already.
    for (const copy of this.#copies) if (event.seq > copy.at && concerns(copy, event)) copy.changedAt = event.seq;
    this.#collect();
  }

  /** Whoever has nothing to show yet need not wait for the end of a long replay. */
  connected(): void { for (const copy of this.#copies) if (copy.at === -1) void this.#read(copy); }
  /** Now the server says again what changes. What may have changed before is read once more. */
  caughtUp(): void {
    this.#isLive = true;
    this.#refresh();
  }
  notLive(): void { this.#isLive = false; }

  /** Other rules or another ledger: nothing that was said before counts. */
  void(): void {
    this.#era++;
    this.#untold = -1;
    this.#labels.clear();
    for (const copy of this.#copies) {
      copy.drop();
      copy.changedAt = -1;
    }
    this.#refresh();
  }

  /** Something else was said about this claim before. */
  #isOther({ claim, version, label, by }: Pick<ClaimState, "claim" | "version" | "label" | "by">): boolean {
    const known = this.#labels.get(claim)?.state;
    return known !== undefined && (known.version !== version || known.label !== label || known.by !== by);
  }
  #learn({ claim, version, label, by }: Pick<ClaimState, "claim" | "version" | "label" | "by">, at: number): void {
    if ((this.#labels.get(claim)?.at ?? -1) <= at) this.#labels.set(claim, { state: { claim, version, label, ...(by && { by }) }, at });
  }

  #collect(ms = COLLECT_MS): void {
    if (this.#collecting || !this.#isLive || ![...this.#copies].some((copy) => this.#isBehind(copy))) return;
    this.#collecting = this.#deps.clock.after(ms, () => {
      this.#collecting = undefined;
      this.#refresh();
    });
  }

  #refresh(): void {
    for (const copy of this.#copies) if (this.#isBehind(copy) || copy.problem) void this.#read(copy);
  }

  /** One question at a time for each copy. */
  async #read(copy: Copy): Promise<void> {
    if (copy.isReading || !this.#deps.isConnected()) return;
    copy.isReading = true;
    const [era, asked] = [this.#era, seqOf(this.#deps.position())];
    const reply = await this.#deps.query(copy.operation, copy.params, copy.etag === undefined ? {} : { "If-None-Match": copy.etag });
    copy.isReading = false;
    if (!this.#copies.has(copy)) return;
    if (era !== this.#era) return this.#read(copy);
    this.#take(copy, reply, asked);
    this.#deps.changed();
    // It may have been overtaken by an event while it was on its way.
    this.#collect(copy.problem ? AGAIN_MS : COLLECT_MS);
  }

  #take(copy: Copy, reply: Reply, asked: number): void {
    copy.problem = reply.kind === "answer" ? undefined : problemOf(reply);
    // The server looked after everything this client had applied when it asked.
    const since = Math.max(copy.at, asked);
    if (reply.kind !== "answer") {
      if (copy.problem!.code !== "not_found") return;
      // Nothing of what is gone may stay on a screen. It is asked for again after an event that concerns it.
      copy.drop();
      copy.at = since;
      return;
    }
    if (reply.status === 304) {
      copy.at = since;
      return;
    }
    const body = reply.body as Ok<ViewOperation>;
    const at = seqOf(body.cursor);
    const claims = claimsIn(copy.operation, body);
    // Another answer may have been faster than the event that both of them would have to know.
    copy.changedAt = Math.max(copy.changedAt, ...claims.filter((state) => this.#isOther(state)).map(({ claim }) => this.#labels.get(claim)!.at));
    // Late: something newer is here already, or something has changed that this answer does not know of. It is asked for again.
    if (at < Math.max(copy.at, copy.changedAt, this.#untold)) return;
    const changed = new Set(claims.filter((state) => this.#isOther(state)).map(({ claim }) => claim));
    if (changed.size > 0) for (const other of this.#copies) if (other.body && other.at < at && claimsIn(other.operation, other.body).some(({ claim }) => changed.has(claim))) other.changedAt = Math.max(other.changedAt, at);
    copy.body = body;
    copy.at = at;
    copy.etag = reply.headers.get("etag") ?? undefined;
    for (const state of claims) this.#learn(state, at);
  }
}

/** The claims whose present label an answer names. Answers to commands are not here: a repeated one may name the label of last week (README 4.2). */
function claimsIn(operation: ViewOperation, body: Ok<ViewOperation>): readonly ClaimState[] {
  switch (operation) {
    case "getClaim": return [body as Ok<"getClaim">];
    case "listClaims": return (body as Ok<"listClaims">).items;
    case "getDocument": return (body as Ok<"getDocument">).sections.flatMap(({ claims }) => claims);
    case "renderDocument": return (body as Ok<"renderDocument">).sections.flatMap(({ heading, omitted, paragraphs }) => [heading, ...omitted, ...paragraphs.flatMap(({ claims }) => claims)]);
    case "listQueue": return (body as Ok<"listQueue">).items.flatMap(({ claim }) => claim ?? []);
    default: return [];
  }
}
