// SPDX-License-Identifier: AGPL-3.0-only

// What the frames of the stream say, put together (events.md). No I/O and no time in here: the same frames give the same
// state, in whatever portions and over however many connections they came.

import type { Cursor, HelloFrame, Job, LedgerEvent, ProgressFrame, ServerStatus, SessionActivity, StreamFrame, Ulid } from "../contract/index.ts";

/** Text the agent is writing now. Never verified. */
export interface LiveWords {
  readonly session: Ulid;
  readonly call: Ulid;
  readonly attempt: number;
  readonly text: string;
  /** In code points. */
  readonly length: number;
  /** False if a part of it did not arrive. The whole text comes with `assistant.visible`, or from `getSession`. */
  readonly whole: boolean;
}

export type Server = Pick<HelloFrame["data"], "project" | "instance" | "projection">;

/** What became of a frame. `gap`: an event is missing before it. `other_history`: another ledger than the one this client followed. */
export type Taken = "ok" | "gap" | "other_history";

export interface FoldListener {
  /** Each event once and in order. `isNow` is false for history, which nobody may act on. The cursor moves when this has returned. */
  event(event: LedgerEvent, isNow: boolean): void;
  /** Everything up to the present is there; what follows happens now. */
  caughtUp(): void;
  /** Labels are computed by other rules, so everything the server has said before is void. */
  otherRules(): void;
}

export const seqOf = (cursor: Cursor | undefined): number => (cursor === undefined ? -1 : Number(cursor.split(".")[0]));

export class Fold {
  readonly #listener: FoldListener;
  /** The last event that was applied, or the position of the snapshot this client began with. */
  cursor: Cursor | undefined;
  server: Server | undefined;
  isLive = false;
  heartbeatMs: number | undefined;
  status: ServerStatus | undefined;
  /** Why the server ends, once it has said so. */
  bye: "stopping" | "restarting" | undefined;
  /** How often this client was brought up to the present. */
  catchUps = 0;
  readonly sessions = new Map<Ulid, SessionActivity>();
  readonly jobs = new Map<Ulid, Job>();
  /** By call. */
  readonly words = new Map<Ulid, LiveWords>();
  /** What a session is doing right now. For a spinner. */
  readonly doing = new Map<Ulid, ProgressFrame["data"]>();

  constructor(listener: FoldListener) {
    this.#listener = listener;
  }

  take(frame: StreamFrame): Taken {
    switch (frame.event) {
      case "hello": return this.#hello(frame.data);
      case "ledger": return this.#ledger(frame.id, frame.data);
      case "heartbeat": return this.#isAt(frame.data.head);
      case "caught_up": {
        const taken = this.#isAt(frame.data.head);
        if (taken !== "ok") return taken;
        // The server names every session and every job that is still going on right after this frame.
        for (const passing of [this.sessions, this.jobs, this.doing]) passing.clear();
        this.isLive = true;
        this.catchUps++;
        this.#listener.caughtUp();
        return "ok";
      }
      case "behind":
        this.isLive = false;
        break;
      case "bye":
        this.bye = frame.data.reason;
        break;
      case "status":
        this.status = frame.data;
        break;
      case "session":
        this.sessions.set(frame.data.session, frame.data);
        if (frame.data.state !== "running") this.doing.delete(frame.data.session);
        break;
      case "job": {
        const known = this.jobs.get(frame.data.job);
        if (!known || known.revision <= frame.data.revision) this.jobs.set(frame.data.job, frame.data);
        break;
      }
      case "progress":
        this.doing.set(frame.data.session, frame.data);
        break;
      case "delta":
        this.#delta(frame.data);
        break;
    }
    return "ok";
  }

  /** The connection is gone. What is there stays, as something that may have changed. */
  disconnected(): void {
    this.isLive = false;
    this.bye = undefined;
  }

  /** The ledger was replaced. Nothing that is known here belongs to the new one. */
  forget(): void {
    this.disconnected();
    this.cursor = this.server = undefined;
    this.#void();
  }

  #void(): void {
    this.status = undefined;
    for (const passing of [this.sessions, this.jobs, this.words, this.doing]) passing.clear();
  }

  #hello({ project, instance, projection, heartbeatMs }: HelloFrame["data"]): Taken {
    const known = this.server;
    if (known && known.project !== project) return "other_history";
    this.heartbeatMs = heartbeatMs;
    this.server = { project, instance, projection };
    if (known && known.instance !== instance) this.#void();
    if (known && known.projection !== projection) this.#listener.otherRules();
    return "ok";
  }

  #ledger(id: Cursor, event: LedgerEvent): Taken {
    const last = seqOf(this.cursor);
    if (event.seq <= last) return "ok";
    if (event.seq !== last + 1 || seqOf(id) !== event.seq) return "gap";
    this.#follow(event);
    this.#listener.event(event, this.isLive);
    this.cursor = id;
    return "ok";
  }

  /** `head` never runs ahead of what was sent on this connection (events.md 4). */
  #isAt(head: Cursor): Taken { return seqOf(head) > seqOf(this.cursor) ? "gap" : "ok"; }

  /** Which of the live texts end with this event. */
  #follow(event: LedgerEvent): void {
    const drop = (which: (words: LiveWords) => boolean) => { for (const words of this.words.values()) if (which(words)) this.words.delete(words.call); };
    const data = event.data as { readonly call?: Ulid; readonly outcome?: string };
    if (event.type === "assistant.visible" || (event.type === "model.responded" && data.outcome !== "ok")) drop(({ call }) => call === data.call);
    if (event.type === "model.requested") drop(({ session }) => session === event.session);
  }

  #delta({ session, call, attempt, offset, text }: { session: Ulid; call: Ulid; attempt: number; offset: number; text: string }): void {
    const known = this.words.get(call);
    const { whole, ...before } = offset === 0 ? { text: "", length: 0, whole: true } : known?.attempt === attempt ? known : { text: "", length: 0, whole: false };
    // Behind a hole nothing fits any more.
    const fits = whole && before.length === offset;
    this.words.set(call, { session, call, attempt, ...(fits ? { text: before.text + text, length: offset + [...text].length } : { text: before.text, length: before.length }), whole: fits });
  }
}
