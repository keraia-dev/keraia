// SPDX-License-Identifier: AGPL-3.0-only

// An answer that needs stored bytes. The state of the ledger is only there for one synchronous step, and bytes arrive
// later. So the whole answer is written in that step, with gaps where a stored text belongs, and only the gaps are
// filled afterwards. No code after an `await` can look at the ledger, which by then may be somewhere else (READ-01).

import { type BlobAddress, BlobError } from "@keraia/kernel/core";
import type { Sha256 } from "@keraia/schema";
import { type Blobs, Refusal } from "../ports/index.ts";
import { refuse } from "../codes.ts";

class Gap<T> {
  readonly blobs: readonly BlobAddress[];
  readonly fill: (...texts: string[]) => T;
  readonly lost: () => T;
  constructor(blobs: readonly BlobAddress[], fill: (...texts: string[]) => T, lost: () => T) { this.blobs = blobs; this.fill = fill; this.lost = lost; }
}

/** Stands where a text should be that cannot be read, so that nobody takes it for an empty one. */
export const UNREADABLE = "(the stored text is missing or damaged)";

/**
 * The answer has found that a passage behind a claim cannot be shown. That takes the claim down, by an event. After
 * `moved` the ledger is there, and whoever asked for the answer has to compute it again (READ-14).
 */
export class LedgerMoves extends Error {
  readonly moved: Promise<void>;
  constructor(moved: Promise<void>) { super("the evidence of a claim cannot be read"); this.name = "LedgerMoves"; this.moved = moved; }
}

/** Stored texts by hash. What a hash names never changes, so only their size limits how long they are kept. */
export class Texts {
  readonly #blobs: Pick<Blobs, "read">;
  readonly #most: number;
  readonly #told: (text: Sha256, readable: boolean) => void;
  /** In the order of their last use. */
  readonly #kept = new Map<Sha256, string>();
  readonly #coming = new Map<Sha256, Promise<string>>();
  #size = 0;

  /** `told` hears of every read from the disk whether the right bytes were there. */
  constructor(blobs: Pick<Blobs, "read">, most: number, told: (text: Sha256, readable: boolean) => void = () => {}) { this.#blobs = blobs; this.#most = most; this.#told = told; }

  /** Throws the refusals `blob_missing` and `blob_corrupt`. Neither is remembered: the right bytes may be put back. */
  read(blob: BlobAddress): Promise<string> {
    const kept = this.#kept.get(blob.sha256);
    if (kept !== undefined) {
      this.#kept.delete(blob.sha256);
      this.#kept.set(blob.sha256, kept);
      return Promise.resolve(kept);
    }
    let coming = this.#coming.get(blob.sha256);
    if (!coming) this.#coming.set(blob.sha256, coming = this.#load(blob).finally(() => this.#coming.delete(blob.sha256)));
    return coming;
  }

  async #load(blob: BlobAddress): Promise<string> {
    let bytes: Uint8Array;
    try {
      bytes = await this.#blobs.read(blob);
    } catch (error) {
      if (!(error instanceof BlobError) || error.code === "invalid") throw error;
      this.#told(blob.sha256, false);
      throw refuse(error.code === "missing" ? "blob_missing" : "blob_corrupt");
    }
    this.#told(blob.sha256, true);
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    if (bytes.length <= this.#most) {
      this.#kept.set(blob.sha256, text);
      this.#size += text.length;
      for (const [oldest, { length }] of this.#kept) {
        if (this.#size <= this.#most) break;
        this.#kept.delete(oldest);
        this.#size -= length;
      }
    }
    return text;
  }
}

export interface DraftRules {
  /** The contract lets this answer say `blob_missing` and `blob_corrupt`. Every other one says it in the place of the text. */
  readonly refuses: boolean;
  /** Resolves when the loss of a passage has been recorded. */
  readonly recorded: () => Promise<void>;
}

export class Draft {
  readonly #texts: Texts;
  readonly #rules: DraftRules;
  readonly #needed = new Map<Sha256, BlobAddress>();
  readonly #evidence = new Set<Sha256>();

  constructor(texts: Texts, rules: DraftRules) { this.#texts = texts; this.#rules = rules; }

  /**
   * Stands for what `make` will say when the texts are there, and for what `lost` says when one of them is not. Neither
   * may touch anything of the state.
   */
  fill<T>(blobs: readonly BlobAddress[], make: (...texts: string[]) => T, lost: () => T = () => make(...blobs.map(() => UNREADABLE))): T {
    for (const blob of blobs) this.#needed.set(blob.sha256, blob);
    return new Gap(blobs, make, lost) as T;
  }

  /** The answer shows a claim as resting on this text, so it is given only if the right bytes are there. */
  prove(text: BlobAddress): void {
    this.#needed.set(text.sha256, text);
    this.#evidence.add(text.sha256);
  }

  /** What a route returns from `read`. */
  answer<T extends object>(body: T): T | { later(): Promise<T> } {
    const needed = [...this.#needed.values()];
    if (needed.length === 0) return body;
    return {
      later: async () => {
        const texts = new Map<Sha256, string>();
        // Few at a time: a list of sources names hundreds of small files.
        const rest = needed.values();
        await Promise.all(Array.from({ length: 8 }, async () => {
          for (const blob of rest) {
            try {
              texts.set(blob.sha256, await this.#texts.read(blob));
            } catch (error) {
              if (this.#rules.refuses || !(error instanceof Refusal)) throw error;
            }
          }
        }));
        if ([...this.#evidence].some((text) => !texts.has(text))) throw new LedgerMoves(this.#rules.recorded());
        return filled(body, texts) as T;
      },
    };
  }
}

function filled(value: unknown, texts: ReadonlyMap<Sha256, string>): unknown {
  if (value instanceof Gap) return value.blobs.every(({ sha256 }) => texts.has(sha256)) ? value.fill(...value.blobs.map(({ sha256 }) => texts.get(sha256)!)) : value.lost();
  if (Array.isArray(value)) return value.map((item) => filled(item, texts));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, filled(inner, texts)]));
}
