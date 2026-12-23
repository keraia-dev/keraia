// SPDX-License-Identifier: AGPL-3.0-only

import { type Item, sha256 } from "./data.ts";
import { type Signature, mentions, sameWork, signatureOf } from "./overlap.ts";

/** Changing any of these numbers or the seed draws another sample, which the protocol does not cover. */
export const SEED = "check-bib benchmark 1";
export const GENUINE_OF_HALLMARK = 60;
export const PER_KIND_OF_HALLMARK = 5;
export const CHUNKS = 8;

export interface Sampled extends Item { chunk: number; sha256: string }
export interface Left { id: string; set: string; because: string }

const rank = (purpose: string, id: string): string => sha256(`${SEED} ${purpose} ${id}`);
const byRank = (purpose: string) => (a: Item, b: Item): number => (rank(purpose, a.id) < rank(purpose, b.id) ? -1 : 1);

/**
 * All of Badalova and Mayr, and of HALLMARK the entries with the lowest hashes: so many genuine ones and
 * so many of every kind of error. Works of the development set, or known to the code or the tests of
 * check-bib, are out, and no work of HALLMARK occurs twice.
 */
export function drawSample(badalova: readonly Item[], hallmark: readonly Item[], development: readonly { id: string; signature: Signature }[], code = ""): { sample: Sampled[]; left: Left[] } {
  const left: Left[] = [];
  const taken: { item: Item; signature: Signature }[] = [];
  const take = (item: Item, isUnique: boolean): boolean => {
    if (!isBalanced(item.bib)) { left.push({ id: item.id, set: item.set, because: "braces do not balance" }); return false; }
    const signature = signatureOf(item.bib);
    for (const one of development) {
      const same = one.id === item.id ? "key" : sameWork(signature, one.signature);
      if (same) { left.push({ id: item.id, set: item.set, because: `development set: ${one.id} (${same})` }); return false; }
    }
    if (mentions(code, item.bib)) { left.push({ id: item.id, set: item.set, because: "in the code or the tests of check-bib" }); return false; }
    if (isUnique) for (const { item: other, signature: known } of taken) {
      const same = sameWork(signature, known);
      if (same) { left.push({ id: item.id, set: item.set, because: `already in the sample: ${other.id} (${same})` }); return false; }
    }
    taken.push({ item, signature });
    return true;
  };

  for (const item of badalova) take(item, false);
  const ranked = [...hallmark].sort(byRank("draw"));
  for (const kind of [...new Set(hallmark.map((item) => item.kind))].sort()) {
    let missing = kind === "genuine" ? GENUINE_OF_HALLMARK : PER_KIND_OF_HALLMARK;
    for (const item of ranked.filter((one) => one.kind === kind)) if (missing > 0 && take(item, true)) missing--;
    if (missing > 0) throw new Error(`${kind}: ${missing} entries are missing`);
  }
  const ordered = taken.map(({ item }) => item).sort(byRank("order"));
  return { sample: ordered.map((item, i) => ({ ...item, chunk: 1 + Math.floor((i * CHUNKS) / ordered.length), sha256: sha256(item.bib) })), left };
}

function isBalanced(bib: string): boolean {
  let depth = 0;
  for (const char of bib.replace(/\\[{}]/g, "")) {
    depth += char === "{" ? 1 : char === "}" ? -1 : 0;
    if (depth < 0) return false;
  }
  return depth === 0;
}

/** One line per reference, in the order in which the tools get them. */
export const toJsonl = (sample: readonly Sampled[]): string => sample.map((one) => `${JSON.stringify(one)}\n`).join("");
export const fromJsonl = (text: string): Sampled[] => text.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Sampled);
