// SPDX-License-Identifier: AGPL-3.0-only

/** `to` is the first byte that is not sent. */
export interface Part { readonly from: number; readonly to: number }

/**
 * What a request asks for (RFC 9110, section 14): one part, `"outside"` if it begins behind the content, or `undefined`
 * for the whole. The whole is also the answer to several ranges, to a unit or form we do not know, and to an
 * `If-Range` that names other bytes than these.
 */
export function rangeOf(headers: Headers, size: number, etag: string): Part | "outside" | undefined {
  const [, first, last] = /^bytes=(\d*)-(\d*)$/i.exec((headers.get("range") ?? "").trim()) ?? [];
  if (first === undefined || last === undefined || (first === "" && last === "") || (headers.get("if-range") ?? etag) !== etag) return undefined;
  if (first === "") return Number(last) === 0 || size === 0 ? "outside" : { from: Math.max(0, size - Number(last)), to: size };
  if (last !== "" && Number(last) < Number(first)) return undefined;
  return Number(first) >= size ? "outside" : { from: Number(first), to: last === "" ? size : Math.min(Number(last) + 1, size) };
}
