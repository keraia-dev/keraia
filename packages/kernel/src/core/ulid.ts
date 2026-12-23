// SPDX-License-Identifier: AGPL-3.0-only

import type { Ulid } from "@keraia/schema";
import type { Runtime } from "./runtime.ts";

export const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Fixed-width base 32. Every value passed is below 2^48, so plain numbers are exact. */
function base32(value: number, width: number): string {
  let out = "";
  for (let i = 0; i < width; i++) {
    out = CROCKFORD[value % 32]! + out;
    value = Math.floor(value / 32);
  }
  return out;
}

/** 48 bits of time, 80 bits of randomness. Order within a millisecond is random: the ledger orders by `seq`. */
export function newUlid(runtime: Pick<Runtime, "now" | "random">): Ulid {
  const time = runtime.now();
  if (!Number.isInteger(time) || time < 0 || time >= 2 ** 48) throw new RangeError(`clock out of range: ${time}`);
  const random = runtime.random(10);
  const five = (offset: number) => random.subarray(offset, offset + 5).reduce((sum, byte) => sum * 256 + byte, 0);
  return base32(time, 10) + base32(five(0), 8) + base32(five(5), 8);
}
