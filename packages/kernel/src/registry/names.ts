// SPDX-License-Identifier: AGPL-3.0-only

import { editDistance, fold, plainText } from "./text.ts";

/** `literal` is a name that is not a person's: a collaboration, a company. */
export type Person = { family: string; given?: string } | { literal: string };

const PARTICLES = new Set("van von de der den del della di da dos du la le el al bin ibn ter ten zu zum zur".split(" "));
const SUFFIX = /(?:^|\s)(?:[Jj]r|[Ss]r|II|III|IV|\d{4})\.?$/;
/** Medical journals write the initials behind the surname, without dots: `van Dijk AB`. */
const INITIALS_LAST = /^(.*\p{Ll}[\p{L}'’-]*)\s(\p{Lu}{1,3})$/u;

/** Reads `Family, Given`, `Family, Jr., Given`, `Family AB` and `Given Family`. DBLP numbers its namesakes (`Wei Li 0009`). */
export function personFromName(name: string): Person {
  const parts = plainText(name).split(",").map((part) => part.trim()).map((part) => part.replace(SUFFIX, "")).filter((part) => part !== "");
  if (parts.length > 1) return { family: parts[0]!, given: parts.slice(1).join(" ") };
  const [, surname, initials] = INITIALS_LAST.exec(parts[0] ?? "") ?? [];
  if (surname !== undefined) return { family: surname, given: initials! };
  const words = (parts[0] ?? "").split(" ");
  let start = words.length - 1;
  while (start > 1 && PARTICLES.has(words[start - 1]!.toLowerCase())) start--;
  return start < 1 ? { family: words.join(" ") } : { family: words.slice(start).join(" "), given: words.slice(0, start).join(" ") };
}

export const nameOf = (person: Person): string => ("literal" in person ? person.literal : [person.given, person.family].filter(Boolean).join(" "));

const nameWords = (text: string): string[] => (text.replace(/['’‘ʼ`´]/gu, "").match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).map(fold);
/** `AJ` and `A.J.` are two initials. */
const givenWords = (text: string): string[] => nameWords(text.replace(/(?<!\p{L})\p{Lu}{2,3}(?!\p{L})/gu, (initials) => [...initials].join(" ")));
const SCRIPTS = ["Latin", "Cyrillic", "Greek", "Han", "Hiragana", "Katakana", "Hangul", "Arabic", "Hebrew"].map((name) => new RegExp(`\\p{Script=${name}}`, "u"));
/** `Mueller` and `Müller`, `Aastroem` and `Åström`. */
const transcribed = (word: string): string => word.replace(/([aou])e|aa/g, (_, vowel?: string) => vowel ?? "a");
/** One key for the ways to write a name of another alphabet: `Yury`, `Juri`; `Tschebyscheff`, `Chebyshev`; and `Eric`, `Erik`. */
const soundOf = (word: string): string => [[/c(?![eihkz])|ck|ch(?=[rl])/g, "k"], [/tsch|tch|cz|ch/g, "c"], [/shch|sch|sh|sz/g, "s"], [/zh/g, "z"], [/kh/g, "h"], [/th/g, "t"], [/ph/g, "f"], [/(?<=[eo])ff?$|w/g, "v"], [/x/g, "ks"], [/[ijy]+/g, "i"], [/^ie/, "e"], [/(.)\1/g, "$1"]].reduce((key, [from, to]) => key.replace(from as RegExp, to as string), transcribed(word));
const SHORT = new Map("bill william,bob robert,dick richard,rick richard,jim james,jack john,ted edward,ted theodore,tony anthony,mike michael,steve stephen,chuck charles,hank henry,liz elizabeth,beth elizabeth,kate katherine,joe joseph,andy andrew,larry lawrence,harry harold,peggy margaret,sasha alexander,misha mikhail".split(",").map((pair) => [pair, pair]));
/** Letters that stand for one letter of another alphabet, so `Yu.` is an initial. */
const DIGRAPH = /^(?:y[aeou]|j[au]|[zksc]h|ts|th|ph|gy|cs)$/;
const PINYIN = /^(?:(?:[bpmfdtnlgkhjqxrzcsyw]|[zcs]h)?(?:[iu]?(?:ang|eng|ong|an|en|ai|ei|ao|ou|a|o|e)|i|u|ue|ui|iu|un|in|ing))+$/;

interface Reading { surnames: string[]; sound: string; given: string[]; isPart: boolean }
interface Key { isLiteral: boolean; hasGiven: boolean; group: string; script: number; words: string; whole: string[]; readings: Reading[] }
const keys = new WeakMap<Person, Key>();

/** What the comparison needs to know of a name, worked out once: lists can have thousands of them. */
function keyOf(person: Person): Key {
  const known = keys.get(person);
  if (known) return known;
  const [family, given] = "literal" in person ? [person.literal, ""] : [person.family, person.given ?? ""];
  const [own, first] = [nameWords(family), givenWords(given)];
  const reading = (surname: string[], rest: string[], isPart = false): Reading => {
    const spellings = [surname, surname.filter((word) => !PARTICLES.has(word))].map((words) => words.join("")).filter((word) => word !== "");
    return { surnames: [...new Set([...spellings, ...spellings.map(transcribed)])], sound: soundOf(spellings.at(-1) ?? ""), given: rest, isPart };
  };
  const key: Key = {
    isLiteral: "literal" in person, hasGiven: "given" in person && person.given !== undefined,
    group: nameWords(nameOf(person)).filter((word) => !["for", "the", "collaboration", "team", "group", "consortium"].includes(word)).join(""),
    script: SCRIPTS.findIndex((script) => script.test(own.join(""))), words: [...own, ...first].sort().join(" "), whole: [[...first, ...own].join(""), [...own, ...first].join("")],
    // As filed; the other way round (`Zhang Wei`, `Jansen P`); with the last given name as a part of the surname (`Jake Vander Plas`);
    // and with any of the given names as the surname, because people leave out a part of a long one (`Ana Gil Rueda`).
    readings: [reading(own, first), ...(first.length > 0 ? [reading(nameWords(given), givenWords(family)), reading([first.at(-1)!, ...own], first.slice(0, -1))] : []),
      ...(first.length > 1 ? first.map((name, i) => reading([name], i === 0 ? givenWords(family) : first.slice(0, i), true)).filter((_, i) => first[i]!.length > 2 && !PARTICLES.has(first[i]!)) : [])],
  };
  // A double surname is often shortened to one half.
  if (own.length > 1) for (const half of [own[0]!, own.at(-1)!]) if (!PARTICLES.has(half)) key.readings[0]!.surnames.push(half);
  keys.set(person, key);
  return key;
}

/**
 * - `variant`: probably one person, but written differently: a slip, a short form, another transcription;
 * - `surname`: the surname agrees, but the given names cannot be one person's;
 * - `unknown`: written in different scripts.
 */
export const samePerson = (a: Person, b: Person): Relation => sameKey(keyOf(a), keyOf(b));

type Relation = "same" | "variant" | "surname" | "unknown" | "no";

function sameKey(mine: Key, theirs: Key): Relation {
  if (mine.isLiteral || theirs.isLiteral) return mine.group === theirs.group ? "same" : "no";
  if (mine.script !== theirs.script) return "unknown";
  if (mine.words === theirs.words) return "same";
  // Forms of web sites turn `Xiaowan Lin` into `LinXiaowan`.
  if (!(mine.hasGiven && theirs.hasGiven) && mine.whole.some((name) => theirs.whole.includes(name))) return "variant";
  let best: Relation = "no";
  // One of the two is read as it was filed. No copies here: for two lists of thousands this runs millions of times.
  for (let i = 0; i < mine.readings.length; i++) for (let j = 0; j < (i > 0 ? 1 : theirs.readings.length); j++) {
    const one = mine.readings[i]!;
    const other = theirs.readings[j]!;
    const surname = shares(one.surnames, other.surnames) ? "same" : isNear(one, other) ? "variant" : "no";
    if (surname === "no") continue;
    const given = compareGiven(one.given, other.given);
    if (surname === "same" && given === "same" && !one.isPart && !other.isPart) return "same";
    if (given !== "no") best = "variant";
    else if (surname === "same" && best === "no" && i + j === 0) best = "surname";
  }
  return best;
}

function shares(a: string[], b: string[]): boolean {
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) if (a[i] === b[j]) return true;
  return false;
}

/** One wrong letter counts only in a long surname: short ones are other people's (`Li`, `Le`). */
function isNear(a: Reading, b: Reading): boolean {
  if (a.isPart || b.isPart || Math.min(a.sound.length, b.sound.length) < 3 || Math.abs(a.sound.length - b.sound.length) > 1) return false;
  return a.sound === b.sound || (Math.min(a.sound.length, b.sound.length) >= 5 && a.given[0]?.[0] === b.given[0]?.[0] && isSlip(a.sound, b.sound));
}

/** One letter wrong, missing or too many, or two that changed places. */
function isSlip(a: string, b: string): boolean {
  if (editDistance(a, b, 1) <= 1) return true;
  const at = [...a].findIndex((letter, i) => letter !== b[i]);
  return a.length === b.length && a[at] === b[at + 1] && a[at + 1] === b[at] && a.slice(at + 2) === b.slice(at + 2);
}

/** Whether two sets of given names can belong to one person: initials, short forms, a middle name used as the first. */
function compareGiven(a: string[], b: string[]): "same" | "variant" | "no" {
  if (a.length === 0 || b.length === 0 || a.join("") === b.join("")) return "same";
  const found = new Set([...b.map((name) => compareName(a[0]!, name)), ...a.map((name) => compareName(name, b[0]!))]);
  const isChinese = [a, b].every((names) => names.every((name) => name.length > 1 && PINYIN.test(name)));
  return found.has("same") && !isChinese ? "same" : found.has("same") || found.has("variant") ? "variant" : "no";
}

function compareName(a: string, b: string): "same" | "variant" | "no" {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (a === b || transcribed(a) === transcribed(b)) return "same";
  if (long.startsWith(short) && (short.length !== 2 || DIGRAPH.test(short))) return "same";
  const [x, y] = [soundOf(short), soundOf(long)];
  return x === y || (x.length >= 3 && x[0] === y[0] && isSlip(x, y)) || (short.length <= 2 && y.startsWith(x)) || SHORT.has(`${short} ${long}`) ? "variant" : "no";
}

/**
 * - `same`: everyone claimed is registered, in this order, and nobody is left out without `et al.`;
 * - `incomplete`: some registered authors are left out, or stand behind the place where the registry cut its list;
 * - `unconfirmed`: more authors are claimed than the one the registry has, and it often has only the first;
 * - `mismatch`: an author is not in the registered list, the order differs, or the first one is missing;
 * - `different`: nobody is in both lists. `unknown`: there is nothing to compare.
 */
export interface AuthorComparison {
  status: "same" | "incomplete" | "unconfirmed" | "mismatch" | "different" | "unknown";
  /** Claimed, but not registered. */
  extra: string[];
  /** Registered, but not claimed. */
  omitted: string[];
  /** Written differently, or with the same surname and given names that do not fit: claimed and registered. */
  renamed: [string, string][];
  reordered: boolean;
}

const CLOSENESS = ["same", "variant", "surname", "unknown"];
/** arXiv files `for the CDF Collaboration` as the surname `Collaboration`. */
const COLLECTIVE = /\b(?:collaboration|consortium)$/i;

/** `complete` as in `WorkRecord.authorsComplete`. */
export function compareAuthors(claimed: readonly Person[], truncated: boolean, registered: readonly Person[], complete: boolean | undefined): AuthorComparison {
  const none: AuthorComparison = { status: "unknown", extra: [], omitted: [], renamed: [], reordered: false };
  if (claimed.length === 0 || registered.length === 0) return none;
  // Registries file `OpenAI` as a surname, so a name counts as a group if either side says that it is one.
  const groups = new Set([...claimed, ...registered].filter((person) => "literal" in person).map((person) => keyOf(person).group));
  const isGroup = (person: Person) => "literal" in person || COLLECTIVE.test(person.family) || groups.has(keyOf(person).group);
  if (claimed.every(isGroup) || registered.every(isGroup)) {
    const isShared = claimed.some((a) => isGroup(a) && registered.some((b) => isGroup(b) && keyOf(a).group === keyOf(b).group));
    if (isShared) return { ...none, status: claimed.every(isGroup) ? "same" : "incomplete" };
    if (claimed.every(isGroup) && registered.every(isGroup)) return { ...none, status: "different", extra: claimed.map(nameOf), omitted: registered.map(nameOf) };
  }
  // A collaboration next to its members, or instead of them, says nothing about the members.
  const [mine, theirs] = [claimed.filter((person) => !isGroup(person)), registered.filter((person) => !isGroup(person))];
  if (mine.length === 0 || theirs.length === 0) return none;

  const [free, registeredKeys] = [new Set(theirs.keys()), theirs.map(keyOf)];
  const extra: string[] = [];
  const renamed: [string, string][] = [];
  const positions: number[] = [];
  let [incomparable, conflicting, foreign] = [0, 0, 0];
  for (const [i, person] of mine.entries()) {
    // Most lists agree, so the place behind the last one found is tried first.
    const next = (positions.at(-1) ?? -1) + 1;
    const key = keyOf(person);
    let found: { at: number; relation: Relation } | undefined;
    for (const at of [...(free.has(next) ? [next] : []), ...free]) {
      const relation = sameKey(key, registeredKeys[at]!);
      if (relation === "no" || (relation === "unknown" && at !== i)) continue;
      if (!found || CLOSENESS.indexOf(relation) < CLOSENESS.indexOf(found.relation)) found = { at, relation };
      if (relation === "same") break;
    }
    if (!found) {
      extra.push(nameOf(person));
      if (complete !== false || i < theirs.length) foreign++;
      if (extra.length > 50 && positions.length === 0) break;
      continue;
    }
    if (found.relation !== "same") renamed.push([nameOf(person), nameOf(theirs[found.at]!)]);
    if (found.relation === "surname") conflicting++;
    if (found.relation === "unknown") incomparable++;
    free.delete(found.at);
    positions.push(found.at);
  }
  const reordered = positions.some((at, i) => i > 0 && at < positions[i - 1]!);
  const result = { extra, omitted: [...free].map((at) => nameOf(theirs[at]!)), renamed, reordered };
  if (positions.length === 0) return { status: "different", ...result };
  if (incomparable === positions.length) return { ...none };
  if (reordered || positions[0] !== 0 || (extra.length === 0 && conflicting > mine.length / 2)) return { status: "mismatch", ...result };
  if (extra.length > 0) return { status: foreign === 0 ? "incomplete" : complete === undefined ? "unconfirmed" : "mismatch", ...result };
  // `et al.` stands for the end of the list, not for authors dropped from its middle.
  const cutAtEnd = positions.at(-1) === positions.length - 1;
  return { status: result.omitted.length === 0 || (truncated && cutAtEnd) ? "same" : "incomplete", ...result };
}
