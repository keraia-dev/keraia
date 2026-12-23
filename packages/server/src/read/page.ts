// SPDX-License-Identifier: AGPL-3.0-only

// Lists in pages. A token names the place of the last item in the order of the list, never a count of items. So what
// appears or goes in the meantime neither repeats an item nor hides one, and a token never expires.

import type { PageToken } from "../contract/index.ts";
import { refuse } from "../codes.ts";

/** Place of an item in its list: compared part by part. No two items of a list have the same one. */
export type Place = readonly (number | string)[];

const compare = (a: Place, b: Place): number => {
  for (const [i, x] of a.entries()) {
    const y = b[i];
    if (y === undefined) return 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return a.length - b.length;
};

export const byPlace = <T>(placeOf: (item: T) => Place) => (a: T, b: T): number => compare(placeOf(a), placeOf(b));

const tokenOf = (place: Place): PageToken => Buffer.from(JSON.stringify(place)).toString("base64url");

/** `like` is any place of this list: a token of another list has other parts and is refused. */
function placeIn(token: PageToken, like: Place): Place {
  try {
    const place: unknown = JSON.parse(Buffer.from(token, "base64url").toString());
    if (Array.isArray(place) && place.length === like.length && place.every((part, i) => typeof part === typeof like[i])) return place as Place;
  } catch { /* Not one of ours. */ }
  throw refuse("invalid_request", { fields: [{ path: "page", problem: "is not a token of this list" }] });
}

/** `items` are in the order of `placeOf`. `like` has the shape of a place, for a list that is empty now. */
export function pageOf<T>(items: readonly T[], placeOf: (item: T) => Place, like: Place, { limit, page }: { readonly limit: number; readonly page?: PageToken }): { items: T[]; nextPage: PageToken | null } {
  let from = 0;
  if (page !== undefined) {
    const last = placeIn(page, like);
    let to = items.length;
    while (from < to) {
      const middle = (from + to) >> 1;
      if (compare(placeOf(items[middle]!), last) <= 0) from = middle + 1;
      else to = middle;
    }
  }
  const taken = items.slice(from, from + limit);
  return { items: taken, nextPage: from + limit < items.length ? tokenOf(placeOf(taken.at(-1)!)) : null };
}
