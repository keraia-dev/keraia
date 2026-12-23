// SPDX-License-Identifier: AGPL-3.0-only

import type { HandleTarget } from "@keraia/schema";
import { checkUrl, targetOf } from "../tools/sources/urls.ts";

const MOST = 50;

/** An apostrophe within a word belongs to the address, one behind it does not, and neither does the end of `example.org's`. */
const ADDRESS = /https?:\/\/(?:[^\s<>"'`{}|\\^]|'(?=\w)(?!s(?:\W|$)))+/gi;
const BRACKETS: readonly (readonly [string, string])[] = [["(", ")"], ["[", "]"]];

/** The address without what belongs to the sentence around it. A bracket is part of it if it was opened in it, as in the names of some pages (RUN-31). */
function trimmed(found: string): string {
  const surplus = new Map(BRACKETS.map(([opens, closes]) => [closes, found.split(closes).length - found.split(opens).length]));
  let end = found.length;
  for (; ; end -= 1) {
    const last = found[end - 1]!;
    const more = surplus.get(last);
    if (more === undefined ? !/[.,;:!?]/.test(last) : more <= 0) return found.slice(0, end);
    if (more !== undefined) surplus.set(last, more - 1);
  }
}

/** Addresses in a message of a person. Sending them was the consent to read them; one that may not be read is only text. */
export async function linksOf(text: string): Promise<Extract<HandleTarget, { kind: "web" | "work" }>[]> {
  const found = new Set((text.match(ADDRESS) ?? []).map(trimmed));
  const targets = [];
  for (const url of [...found].slice(0, MOST)) {
    const checked = await checkUrl(url);
    if ("url" in checked) targets.push(targetOf(checked.url, "user_message"));
  }
  return targets;
}
