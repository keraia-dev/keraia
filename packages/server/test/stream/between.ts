// SPDX-License-Identifier: AGPL-3.0-only

// The feed of STREAM over a document of the kernel, and what READ says after every single command. The test decides how
// many commands the feed finds at once, so a client may have read between any two of them.

import type { BlobRef, Ulid } from "@keraia/schema";
import { Desk, type DeskOptions } from "../../../kernel/test/document/support/desk.ts";
import type { ClaimState, LedgerEvent } from "../../src/contract/index.ts";
import type { Limits } from "../../src/limits.ts";
import { claimState } from "../../src/read/claims.ts";
import { Look } from "../../src/read/look.ts";
import { type Bench, ScriptedLedger, bench } from "./bench.ts";

/** Tells of every command as soon as it is recorded. */
class WatchedDesk extends Desk {
  declare onCommand: (() => void) | undefined;

  override get ledger(): Desk["ledger"] {
    return new Proxy(super.ledger, {
      get: (target, key) => {
        const found: unknown = Reflect.get(target, key, target);
        if (typeof found !== "function") return found;
        if (key !== "append") return found.bind(target);
        return (...given: Parameters<typeof target.append>) => {
          const events = target.append(...given);
          if (events.length > 0) this.onCommand?.();
          return events;
        };
      },
    });
  }
}

export type Shown = ReadonlyMap<Ulid, ClaimState>;
export interface Round {
  /** What a reader saw before the first of the new commands, after it, after the second and so on. */
  readonly seen: readonly { readonly at: number; readonly shown: Shown }[];
  readonly frames: readonly LedgerEvent[];
}

export class Between {
  readonly desk: WatchedDesk;
  readonly ledger: ScriptedLedger;
  readonly made: Bench;
  #seen: { at: number; shown: Shown }[] = [];
  #reader: ReturnType<Bench["open"]> | undefined;

  constructor(options: DeskOptions = {}, limits: Partial<Limits> = {}) {
    this.desk = new WatchedDesk(options);
    this.ledger = new ScriptedLedger([...this.desk.ledger.events]);
    this.made = bench({ ledger: this.ledger, limits, blobs: { read: async (blob: BlobRef) => this.desk.blobs.get(blob) } as never });
    this.desk.onCommand = () => {
      this.ledger.events.push(...this.desk.ledger.events.slice(this.ledger.events.length));
      this.#look();
    };
  }

  /** What an answer of READ says about every claim of every document at the present position. */
  now(): Shown {
    return this.ledger.read((state) => {
      const look = new Look(state, "label@1+render@1", Infinity);
      return new Map([...look.documents()].flatMap((doc) => [...doc.statuses.values()].map((status) => [status.claim.id, claimState(doc, status)] as const)));
    });
  }
  #look(): void { this.#seen.push({ at: this.ledger.head.seq, shown: this.now() }); }

  /** A client becomes live and knows everything up to now. */
  async live(): Promise<void> {
    this.#reader = this.made.open();
    await this.#reader.until("status");
    this.#seen = [];
    this.#look();
  }

  /** The feed looks, and finds everything that was recorded since it last did. */
  async look(): Promise<Round> {
    const [reader, seen] = [this.#reader!, this.#seen];
    const from = reader.frames.length;
    if (seen.length > 1) {
      this.ledger.announce([]);
      await reader.until("ledger", ({ data }) => data.seq === this.ledger.head.seq).catch((error: unknown) => { throw new Error(`${String(error)}; log: ${JSON.stringify(this.made.seams.log.entries)}`); });
    }
    this.#seen = [];
    this.#look();
    return { seen, frames: reader.frames.slice(from).flatMap((frame) => (frame.event === "ledger" ? [frame.data] : [])) };
  }
}

export interface Fault { readonly kind: "label" | "not named" | "named for nothing"; readonly claim: Ulid; readonly at: number; readonly mine: string; readonly now: string }
type Told = Pick<ClaimState, "version" | "label" | "by">;
const say = (state: Told | undefined): string => (state ? `${state.version} ${state.label} ${state.by ?? ""}`.trim() : "nothing");
/** All of an answer that a list or a document shows beside the text. */
const all = (state: ClaimState | undefined): string => JSON.stringify(state ?? null);

/** Whoever has read after any of the commands and applies the frames behind that knows what READ says at the end, or was told to read again. */
export function faults({ seen, frames }: Round): Fault[] {
  const now = seen.at(-1)!.shown;
  return seen.flatMap(({ at, shown }): Fault[] => {
    const later = frames.flatMap(({ seq, affected }) => (seq > at && affected ? [affected] : []));
    if (later.some(({ more }) => more)) return [];
    const named = new Map(later.flatMap(({ claims }) => claims.map((state): [Ulid, Told] => [state.claim, state])));
    return [...new Set([...now.keys(), ...shown.keys()])].flatMap((claim): Fault[] => {
      const fault = (kind: Fault["kind"], mine: string, present: string): Fault[] => [{ kind, claim, at, mine, now: present }];
      const [mine, present] = [named.get(claim) ?? shown.get(claim), now.get(claim)];
      if (say(mine) !== say(present)) return fault("label", say(mine), say(present));
      if (!named.has(claim) && all(shown.get(claim)) !== all(present)) return fault("not named", all(shown.get(claim)), all(present));
      return named.has(claim) && seen.length === 2 && all(shown.get(claim)) === all(present) ? fault("named for nothing", say(mine), say(present)) : [];
    });
  });
}
