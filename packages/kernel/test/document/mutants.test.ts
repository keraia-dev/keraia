// SPDX-License-Identifier: AGPL-3.0-only

// Mutation of inputs (spec 12.1): correct lines are damaged automatically in one place, and the check responsible
// has to fail. A mutant that gets through is an error, not a statistic.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Handle } from "@keraia/schema";
import { Random } from "../support/random.ts";
import { Desk, problemOf } from "./support/desk.ts";

const random = new Random(12);
const SYLLABLES = "ba ce di fo gu ha je ki lo mu na pe qui ro su ta ve wi xo zu".split(" ");
const word = () => Array.from({ length: random.int(2, 4) }, () => random.pick(SYLLABLES)).join("");
const UNITS = ["%", " ms", " kg", " GB", " days"];
/** A sentence with one number that occurs nowhere else. */
const numbers = new Set<number>();
const number = (): number => { const n = random.int(100, 999_999); return [n - 1, n, n + 1].some((near) => numbers.has(near)) ? number() : (numbers.add(n), n); };
const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);
const sentence = () => {
  const [before, after] = [0, 1].map(() => Array.from({ length: random.int(5, 9) }, word));
  const [n, unit] = [number(), random.pick(UNITS)];
  return { before: before!, after: after!, n, unit, text: capital(`${before!.join(" ")} ${n}${unit} ${after!.join(" ")}.`) };
};
const paragraph = () => { const sentences = Array.from({ length: 6 }, sentence); return { sentences, text: sentences.map(({ text }) => text).join(" ") }; };

const desk = new Desk();
const [first, second] = [paragraph(), paragraph()];
const [here, neighbour] = desk.paper({ text: `${first.text}\n\n${second.text}` }) as [Handle, Handle];
const trunk = desk.session;
desk.session = desk.branch();
const [elsewhere] = desk.paper({ id: "doi:10.1000/branch", text: first.text }) as [Handle];
desk.session = trunk;

type Case = (typeof first.sentences)[number];
const anchorOf = ({ before, after, n, unit }: Case) => `${before.slice(-3).join(" ")} ${n}${unit} ${after.slice(0, 3).join(" ")}`;
const quote = (handle: string, anchor: string) => `{q} [[${handle} "${anchor}"]]`;
const typed = (handle: string, text: string) => `It reached ${text} there [[${handle}]].`;
const value = (handle: string, text: string, anchor?: string) => `It reached [[${handle} = "${text}"${anchor === undefined ? "" : ` in "${anchor}"`}]] there.`;
const other = (unit: string) => random.pick(UNITS.filter((candidate) => candidate !== unit));
const replaceAt = (text: string, at: number, c: string) => text.slice(0, at) + c + text.slice(at + 1);
/** Another letter at a random place of the anchor. */
const damaged = (text: string) => { const at = random.pick([...text].flatMap((c, i) => (/[a-z]/.test(c) ? [i] : []))); return replaceAt(text, at, random.pick([..."abcdefghijklmnopqrstuvwxyz"].filter((c) => c !== text[at]))); };

describe("the lines are correct before the damage", () => {
  test("quotations, typed numbers and values of every sentence are accepted", () => {
    for (const item of first.sentences) for (const line of [quote(here, item.text), typed(here, `${item.n}${item.unit}`), value(here, `${item.n}${item.unit}`), value(here, `${item.n}${item.unit}`, anchorOf(item))]) assert.equal(problemOf(desk.line(line)), "ok", line);
  });
});

const mutations: [what: string, mutate: (item: Case) => string, expected: RegExp][] = [
  ["a letter of an anchor", (item) => quote(here, damaged(item.text)), /^D-ANCHOR anchor_not_found$/],
  ["a word less inside an anchor", (item) => quote(here, capital(`${item.before.join(" ")} ${item.after.join(" ")}.`)), /^D-ANCHOR anchor_not_found$/],
  ["an anchor that begins one letter later", (item) => quote(here, item.text.slice(1)), /^D-ANCHOR anchor_splits_word$/],
  ["the number of a quotation, by one", (item) => quote(here, item.text.replace(String(item.n), String(item.n + 1))), /^D-ANCHOR anchor_not_found$/],
  ["a typed number, one more", (item) => typed(here, `${item.n + 1}${item.unit}`), /^D-NUM number_missing$/],
  ["a typed number, one less", (item) => typed(here, `${item.n - 1}${item.unit}`), /^D-NUM number_missing$/],
  ["a typed number with a digit less", (item) => typed(here, `${Math.floor(item.n / 10)}${item.unit}`), /^D-NUM number_missing$/],
  ["a typed number with a sign", (item) => typed(here, `-${item.n}${item.unit}`), /^D-NUM number_missing$/],
  ["a typed number times a million", (item) => typed(here, `${item.n} million`), /^D-NUM number_missing$/],
  ["the unit of a typed number", (item) => typed(here, `${item.n}${other(item.unit)}`), /^D-NUM unit_conflict$/],
  ["a value, one more", (item) => value(here, `${item.n + 1}${item.unit}`), /^D-ANCHOR anchor_not_found$/],
  ["a value without its unit", (item) => value(here, String(item.n)), /^D-ANCHOR incomplete_number$/],
  ["a value with another unit", (item) => value(here, `${item.n}${other(item.unit)}`), /^D-ANCHOR anchor_not_found$/],
  ["a value in words of another sentence", (item) => value(here, `${item.n}${item.unit}`, anchorOf(first.sentences.find((candidate) => candidate !== item)!)), /^D-ANCHOR anchor_not_found$/],
  ["a digit in front of a value", (item) => value(here, `${item.n}${item.unit}`).replace("[[", "1[["), /^D-NUM joined_number$/],
  ["the handle of the neighbour of a quotation", (item) => quote(neighbour, item.text), /^D-ANCHOR anchor_not_found$/],
  ["the handle of the neighbour of a number", (item) => typed(neighbour, `${item.n}${item.unit}`), /^D-NUM number_missing$/],
  ["a handle of another branch", (item) => quote(elsewhere, item.text), /^D-READ-ORDER not_read_before$/],
  ["a letter of the handle", (item) => quote(`e:${here.slice(2, 6)}${here.at(-1) === "x" ? "y" : "x"}`, item.text), /^D-HANDLE unknown_handle$/],
  ["the first word of a quotation", (item) => quote(here, item.text.slice(item.text.indexOf(" ") + 1)), /^D-ANCHOR cut_sentence$/],
  ["the last word of a quotation", (item) => quote(here, item.text.slice(0, item.text.lastIndexOf(" "))), /^D-ANCHOR cut_sentence$/],
  ["the full stop of a quotation", (item) => quote(here, item.text.slice(0, -1)), /^D-ANCHOR cut_sentence$/],
  ["a word in front of a quotation", (item) => quote(here, item.text).replace("[[", "never [["), /^D-KIND malformed_line$/],
  ["a quotation mark in a paraphrase", (item) => typed(here, `"${item.n}${item.unit}"`), /^D-LINT-QUOTE quotation_mark$/],
];

describe("every damaged line is caught by the check responsible for it", () => {
  for (const [what, mutate, expected] of mutations) test(what, () => {
    for (const item of first.sentences) {
      const line = mutate(item);
      assert.match(problemOf(desk.line(line)), expected, line);
    }
  });
});
