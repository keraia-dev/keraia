// SPDX-License-Identifier: AGPL-3.0-only

import type { LedgerPosition } from "@keraia/schema";
import type { Cursor } from "../contract/index.ts";

const FORM = /^(0|[1-9][0-9]{0,15})\.([0-9a-f]{16})$/;
const HASH = "sha256:".length;

/** `<seq>.<first 16 hex digits of the hash>`: the only form in which a position leaves the server. */
export const cursorOf = ({ seq, hash }: LedgerPosition): Cursor => `${seq}.${hash.slice(HASH, HASH + 16)}`;

/** The two parts of a cursor, or `undefined` for anything else. Whether this ledger has the position is for `History.find`. */
export function parseCursor(text: string): { seq: number; prefix: string } | undefined {
  const [, seq, prefix] = FORM.exec(text) ?? [];
  return seq === undefined || prefix === undefined ? undefined : { seq: Number(seq), prefix };
}
