// SPDX-License-Identifier: AGPL-3.0-only

import { WHITESPACE } from "../../../kernel/src/document/index.ts";

/** Path below `conformance/` → content. */
export type Files = Map<string, Uint8Array>;

export const text = (content: string): Uint8Array => new TextEncoder().encode(content);

/** Whatever a reader could not see, or an editor would change, is written as an escape. */
const escaped = (json: string): string => json.replaceAll(/[^\n -~]/gu, (c) => (HIDDEN.has(c) || /[\p{C}\p{M}\p{Z}]/u.test(c) ? [...Array(c.length).keys()].map((i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join("") : c));
const HIDDEN = new Set(WHITESPACE);

/** JSON with one entry of the outermost lists per line: short to read and quiet in a diff. */
export function pretty(value: Record<string, unknown>): Uint8Array {
  const row = (item: unknown) => escaped(JSON.stringify(item));
  const fields = Object.entries(value).map(([key, item]) => {
    const [open, close, rows] = Array.isArray(item) ? ["[", "]", item.map(row)] : typeof item === "object" && item !== null ? ["{", "}", Object.entries(item).map(([name, entry]) => `${row(name)}: ${row(entry)}`)] : ["", "", null];
    return `${row(key)}: ${rows === null ? row(item) : rows.length === 0 ? `${open}${close}` : `${open}\n    ${rows.join(",\n    ")}\n  ${close}`}`;
  });
  return text(`{\n  ${fields.join(",\n  ")}\n}\n`);
}
