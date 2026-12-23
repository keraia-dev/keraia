// SPDX-License-Identifier: AGPL-3.0-only

import type { DisplayText } from "./contract/index.ts";

/** Code points no client should ever print (README 4.5), as `Capabilities.text` states them. */
export const REPLACED: readonly string[] = [
  "U+0000..U+0008", "U+000B..U+001F", "U+007F..U+009F", "U+034F", "U+061C", "U+115F..U+1160", "U+17B4..U+17B5", "U+180E", "U+200B", "U+200E..U+200F",
  "U+2028..U+202E", "U+2060", "U+2066..U+2069", "U+3164", "U+FEFF", "U+FFA0", "U+FFF9..U+FFFB", "U+E0000..U+E007F",
];
/** Glyphs, and words before `[D]`, `[M]` or `[H]`, that only marks of the kernel may show (`Capabilities.text`). */
export const STATUS_GLYPHS: readonly string[] = ["U+2611", "U+2612", "U+2705", "U+2713..U+2718", "U+274C", "U+274E", "U+1F5F8"];
export const STATUS_WORDS: readonly string[] = ["verified", "rejected", "unverified", "accepted unverified", "authorial", "pending"];

const classOf = (ranges: readonly string[]): string => ranges.map((range) => range.split("..").map((point) => `\\u{${point.slice(2)}}`).join("-")).join("");
const FORBIDDEN = new RegExp(`[${classOf([...REPLACED, ...STATUS_GLYPHS])}\\p{Surrogate}]`, "gu");
const LABEL = new RegExp(`(${STATUS_WORDS.join("|")})( *)\\[([DMH])\\]`, "giu");

/**
 * The only way from a foreign text to a `DisplayText`. One code point becomes one U+FFFD, so offsets stay valid. A text
 * cleaned in pieces equals the cleaned whole only if no piece ends inside a surrogate pair or between a status word
 * and its bracket.
 */
export const displayText = (text: string): DisplayText => text.replace(FORBIDDEN, "\ufffd").replace(LABEL, "$1$2\ufffd$3\ufffd") as DisplayText;

/** A model as clients see it. Its names come from settings and answers. */
export const namesShown = <T extends { readonly provider?: string; readonly model: string; readonly family?: string }>({ provider, model, family, ...rest }: T) => ({
  ...rest, ...(provider !== undefined && { provider: displayText(provider) }), model: displayText(model), ...(family !== undefined && { family: displayText(family) }),
});

const UNPRINTABLE = new RegExp(`[${classOf(REPLACED)}]`, "gu");
const escaped = (text: string): string => Array.from({ length: text.length }, (_, at) => `\\u${text.charCodeAt(at).toString(16).padStart(4, "0")}`).join("");

/** JSON for a program that parses it and for a person who reads it in a terminal, where a received text must hide or turn nothing. */
export const jsonLine = (value: unknown): string => `${JSON.stringify(value).replace(UNPRINTABLE, escaped)}\n`;

/** For segments of the styles `kernel_mark` and `status`, whose text the kernel wrote itself. */
export const kernelMark = (text: string): DisplayText => text as DisplayText;
