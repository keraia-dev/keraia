// SPDX-License-Identifier: AGPL-3.0-only

import type { Handle, HandlePrefix, HandleTarget, Slug, Ulid } from "@keraia/schema";
import { jcs } from "./jcs.ts";
import type { Projection } from "./projection.ts";
import type { Runtime } from "./runtime.ts";
import { CROCKFORD } from "./ulid.ts";

const LENGTH = 5;
/** With 33.5 million values a healthy source never needs this many draws; a broken one must not hang the kernel. */
const MAX_DRAWS = 100;

export class HandleError extends Error {
  override readonly name = "HandleError";
}

export interface HandleEntry {
  readonly target: HandleTarget;
  /** Every issue in ledger order. The same handle may be issued again on another branch, always for the same target. */
  readonly issued: { seq: number; session?: Ulid; document?: Slug }[];
}
export type HandleIndex = ReadonlyMap<Handle, HandleEntry>;

export const handleIndex: Projection<Map<Handle, HandleEntry>> = {
  init: () => new Map(),
  on: {
    "handle.issued": (index, { seq, session, data }) => {
      const issue = { seq, ...(session && { session }), ...(data.document && { document: data.document }) };
      const known = index.get(data.handle);
      if (!known) index.set(data.handle, { target: data.target, issued: [issue] });
      else if (jcs(known.target) === jcs(data.target)) known.issued.push(issue);
      else throw new HandleError(`${data.handle} was issued for two different things (event ${seq})`);
    },
  },
};

/**
 * Draws handles that are unique in the project. A drawn handle means nothing until the caller
 * records it with `handle.issued`; drawing reserves it for the lifetime of the issuer.
 */
export class HandleIssuer {
  readonly #index: HandleIndex;
  readonly #random: Runtime["random"];
  readonly #reserved = new Set<Handle>();

  constructor(index: HandleIndex, random: Runtime["random"]) {
    this.#index = index;
    this.#random = random;
  }

  next(prefix: HandlePrefix): Handle {
    for (let draw = 0; draw < MAX_DRAWS; draw++) {
      // 256 is a multiple of 32, so taking five bits of each byte is unbiased.
      const handle: Handle = `${prefix}:${Array.from(this.#random(LENGTH), (byte) => CROCKFORD[byte & 31]!).join("").toLowerCase()}`;
      if (this.#index.has(handle) || this.#reserved.has(handle)) continue;
      this.#reserved.add(handle);
      return handle;
    }
    throw new HandleError(`no free ${prefix}: handle after ${MAX_DRAWS} draws; the random source is broken`);
  }
}
