// SPDX-License-Identifier: AGPL-3.0-only

// MODEL. Every request to a provider goes through here: it waits for its turn, is recorded before it is sent, and its end
// is recorded before anybody acts on it. What an answer means is for RUN, SRC and AUDIT to say.

import { KERNEL_ACTOR, newUlid } from "@keraia/kernel/core";
import { Collector, type Provider, type ProviderFailure, type ResponseEvent, respond } from "@keraia/providers";
import type { BlobLabel, BlobRef, NewEvent, Ulid } from "@keraia/schema";
import type { HostPorts, Leaving, ModelCall, ModelCallEnd, ModelCalls, Recovery, Transaction, Waiting } from "../ports.ts";
import { Account, type Stop, wallTime } from "./account.ts";
import type { Entry, Obstacle } from "./gate.ts";
import { closeOpenCalls } from "./open.ts";

export { type AskedRole, type RoleRequest, askRole } from "./role.ts";
export { type RoleUsage, type UsedBy, roleUsage } from "./usage.ts";

export type CallPorts = Pick<HostPorts, "clock" | "random" | "steps" | "log" | "journal" | "blobs" | "live" | "life" | "models">;
export interface CallLimits {
  /** The longest pause that a provider may ask for. A call that would have to wait longer ends at once. */
  readonly providerWaitMs: number;
}

export function createModelCalls(ports: CallPorts, limits: CallLimits): ModelCalls & { readonly recovery: readonly Recovery[] } {
  const accounts = new Map<string, Account>();
  const leaving = new AbortController();
  /** Calls, and connections that are being closed. */
  const open = new Set<Promise<unknown>>();
  const random = () => new DataView(ports.random(4).buffer).getUint32(0) / 2 ** 32;

  const end = async () => {
    leaving.abort();
    for (const { gate } of accounts.values()) gate.dispose();
    while (open.size > 0) await Promise.allSettled(open);
  };
  // When nothing can be recorded any more, every token is paid for nothing, so that does not wait for the turn of the sessions.
  ports.life.onLeaving("jobs", (why) => (canRecord(why) ? undefined : end()));
  ports.life.onLeaving("sessions", end);

  const follow = (work: Promise<unknown>) => {
    open.add(work);
    const over = () => { open.delete(work); };
    work.then(over, over);
  };
  const accountOf = (model: string): Account => {
    const name = ports.models.account?.(model) ?? model;
    let account = accounts.get(name);
    if (!account) accounts.set(name, account = new Account(name, ports, { random, longestPauseMs: limits.providerWaitMs }));
    return account;
  };

  return {
    recovery: [closeOpenCalls],
    call(call) {
      const work = (async () => {
        const provider = ports.models.open(call.model);
        const run = new Run(ports, call, provider, accountOf(call.model), AbortSignal.any([call.signal, leaving.signal]));
        const events = respond(provider, call.request, { signal: run.signal, time: ports.clock, random, retry: { maxRetryAfterMs: limits.providerWaitMs } });
        try {
          return await run.through(events);
        } finally {
          // The end is recorded. Closing a connection or a client may take seconds, and only a stop of the server waits for it.
          follow(events.return());
        }
      })();
      follow(work);
      return work;
    },
  };
}

const canRecord = (why: Leaving): boolean => why === "stopping" || why === "restarting";

const CANCELLED: ProviderFailure = { kind: "aborted", detail: "cancelled", retryable: false };
/** Thrown inside of `decide`, so that nothing is written. */
class Cancelled extends Error {}

/** One call: its attempts one after the other, each with its two events. */
class Run {
  readonly signal: AbortSignal;
  readonly #ports: CallPorts;
  readonly #call: ModelCall;
  readonly #provider: Provider;
  readonly #account: Account;
  readonly #id: Ulid;
  readonly #label: BlobLabel;
  readonly #collector = new Collector();
  /** The attempt that was recorded last, and whether its end is not recorded yet. */
  #attempt = 0;
  #isOpen = false;
  #isWaiting = false;

  constructor(ports: CallPorts, call: ModelCall, provider: Provider, account: Account, signal: AbortSignal) {
    this.#ports = ports;
    this.#call = call;
    this.#provider = provider;
    this.#account = account;
    this.signal = signal;
    this.#id = newUlid({ now: () => ports.clock.now(), random: ports.random });
    this.#label = { class: "model_traffic", sources: [...new Set(call.sources)] };
  }

  async through(events: AsyncIterator<ResponseEvent>): Promise<ModelCallEnd> {
    if (this.signal.aborted) return this.#giveUp(CANCELLED);
    const { blobs, live } = this.#ports;
    const { session } = this.#call;
    const params = await blobs.store(JSON.stringify(this.#call.request), this.#label);
    let entry: Entry | undefined;
    try {
      for (;;) {
        const { done, value: event } = await events.next();
        if (done) throw new Error("the provider ended without a stop");
        const outcome = this.#collector.add(event);
        if (event.type === "attempt") {
          entry = await this.#account.gate.enter(this.#call.role, this.signal, (on) => this.#wait(this.#obstacle(on, event.attempt)));
          if (entry === "cancelled") return await this.#giveUp(CANCELLED);
          if ("closed" in entry) return await this.#giveUp(tooLong(entry.closed));
          this.#wait(null);
          try {
            await this.#begin(event.attempt, params);
          } catch (error) {
            if (error instanceof Cancelled) return await this.#giveUp(CANCELLED);
            throw error;
          }
          if (session !== undefined) live.progress({ session, call: this.#id, phase: "thinking" });
        } else if (event.type === "text_delta") {
          if (session !== undefined) live.text({ session, call: this.#id, attempt: this.#attempt, text: event.text });
        } else if (event.type === "stop") {
          if (typeof entry === "object" && "slot" in entry) this.#account.over(entry.slot, event);
          if (event.retryInMs !== undefined) this.#wait(this.#obstacle({ until: this.#ports.clock.monotonic() + event.retryInMs }, this.#attempt + 1));
          const end = this.#endOf(event, event.raw === undefined ? undefined : await blobs.store(event.raw, this.#label));
          if (outcome) return await this.#finish({ call: this.#id, outcome }, end);
          await this.#record(end);
        }
      }
    } catch (error) {
      // A fault of our own, or nothing can be written any more. What was sent is closed, if that is possible.
      if (this.#isOpen) await this.#record(this.#brokenOff()).catch(() => {});
      throw error;
    } finally {
      if (typeof entry === "object" && "slot" in entry) entry.slot.leave("failed");
      this.#wait(null);
    }
  }

  async #begin(attempt: number, params: BlobRef): Promise<void> {
    const { journal, steps } = this.#ports;
    const { role, session, doc, epoch, inputs, begin } = this.#call;
    const { id, model, family } = this.#provider;
    await steps.reach("request.append");
    await journal.record((tx) => {
      // Whoever cancels a call may have recorded why, and after that no request begins.
      if (this.signal.aborted) throw new Cancelled();
      begin?.call(this.#call, tx);
      tx.append({
        type: "model.requested", actor: KERNEL_ACTOR, ...this.#place(session, doc),
        data: { call: this.#id, attempt, role, provider: id, model, family, params, ...(epoch !== undefined && { epoch }), ...(inputs && inputs.length > 0 && { inputs: [...inputs] }) },
      });
    });
    this.#attempt = attempt;
    this.#isOpen = true;
    await steps.reach("request.sent");
  }

  /** An event has the document of its session, or says itself whose it is. */
  #place(session: ModelCall["session"], doc: ModelCall["doc"]) { return session === undefined ? { doc: doc ?? null } : { session }; }

  #event(data: Extract<NewEvent, { type: "model.responded" }>["data"]): NewEvent {
    return { type: "model.responded", actor: KERNEL_ACTOR, ...this.#place(this.#call.session, this.#call.doc), data };
  }

  #endOf(stop: Stop, raw: BlobRef | undefined): NewEvent {
    const { usage } = this.#collector;
    const attempt = { call: this.#id, attempt: this.#attempt, ...(usage && { usage }) };
    if (stop.reason === "error") {
      const { kind, status = -1 } = stop.error;
      return this.#event({ ...attempt, outcome: "error", error: kind, ...(Number.isSafeInteger(status) && status >= 0 && { status }), ...(raw && { raw }) });
    }
    if (!raw) throw new Error("an answer without its record");
    const { model, family, familyDeclared, responseId } = this.#collector.meta;
    return this.#event({ ...attempt, outcome: "ok", stop: stop.reason, model: named(model), family, ...(familyDeclared && { familyDeclared }), ...(responseId && { responseId: named(responseId) }), raw });
  }

  #brokenOff(): NewEvent {
    const { usage } = this.#collector;
    return this.#event({ call: this.#id, attempt: this.#attempt, outcome: "error", error: "aborted", ...(usage && { usage }) });
  }

  async #record(end: NewEvent, follow?: (tx: Transaction) => void): Promise<void> {
    await this.#ports.journal.record((tx) => {
      tx.append(end);
      follow?.(tx);
    });
    this.#isOpen = false;
  }

  /** The end of the last attempt, with what follows from it. That must never cost us the end: if it fails, the end is recorded alone. */
  async #finish(ended: ModelCallEnd, end: NewEvent): Promise<ModelCallEnd> {
    this.#wait(null);
    try {
      const follow = await this.#call.settle?.(ended);
      await this.#ports.steps.reach("response.append");
      await this.#record(end, follow);
    } catch (error) {
      // An end that the ledger does not take is one that nobody has seen. Without any, the session would wait for it for ever (MODEL-09).
      await this.#record(end).catch(() => this.#record(this.#brokenOff())).catch(() => {});
      this.#isOpen = false;
      throw error;
    }
    return ended;
  }

  /** The call ends while no request is open. */
  async #giveUp(error: ProviderFailure): Promise<ModelCallEnd> {
    this.#wait(null);
    const { usage, spent } = this.#collector;
    const ended: ModelCallEnd = { call: this.#id, outcome: { ok: false, error, attempt: this.#attempt, usage, spent } };
    const follow = await this.#call.settle?.(ended);
    if (follow) await this.#ports.journal.record(follow);
    return ended;
  }

  #obstacle(on: Obstacle, attempt: number): Waiting {
    return on === "slot" ? { on } : { on: "provider", name: this.#account.name, until: wallTime(this.#ports.clock, on.until), attempt };
  }

  #wait(on: Waiting | null): void {
    if (on === null && !this.#isWaiting) return;
    this.#isWaiting = on !== null;
    this.#call.waiting?.(on);
  }
}

const tooLong = (retryAfterMs: number): ProviderFailure => ({ kind: "rate_limited", detail: "the provider has asked for a longer pause than anybody waits for", retryAfterMs, retryable: false });

/** A name that a server made up. The ledger takes any that is not empty, as long as it is text and fits into a line. */
const named = (text: string): string => text.slice(0, 1_000).toWellFormed();
