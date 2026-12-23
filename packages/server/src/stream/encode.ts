// SPDX-License-Identifier: AGPL-3.0-only

// The only place where a frame becomes bytes, and what a text costs there.

import type { StreamFrame } from "../contract/index.ts";

const encoder = new TextEncoder();

/**
 * `JSON.stringify` leaves these raw. Python and others end a line at U+0085, U+2028 and U+2029, and a terminal obeys the
 * C1 controls. JSON has them only inside strings, where the escape means the same.
 */
const RAW = /[\u007f-\u009f\u2028\u2029]/g;
const escaped = (character: string): string => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;

/** `event` comes from the closed list of the contract, `id` from a cursor, and `data` is one line whatever is in it. */
export function encodeFrame(frame: StreamFrame): Uint8Array {
  const id = "id" in frame ? `id: ${frame.id}\n` : "";
  return encoder.encode(`event: ${frame.event}\n${id}data: ${JSON.stringify(frame.data).replace(RAW, escaped)}\n\n`);
}

/** Bytes of a code point inside a frame. */
export function bytesOf(point: number): number {
  if (point < 0x20) return point >= 0x08 && point <= 0x0d && point !== 0x0b ? 2 : 6;
  if (point < 0x7f) return point === 0x22 || point === 0x5c ? 2 : 1;
  if (point <= 0x9f || point === 0x2028 || point === 0x2029 || (point >= 0xd800 && point <= 0xdfff)) return 6;
  return point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
}
