// SPDX-License-Identifier: AGPL-3.0-only

// Section 1 of the spec, tested from outside. Histories of a hostile author are built, and a reader that shares no code
// with the checks compares the built files with the stored texts. Of the kernel it knows only the table of characters,
// to read them back, and which evidence a claim names.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { Handle, SourceId } from "@keraia/schema";
import { buildDocument } from "../../src/document/index.ts";
import { UNICODE_LATEX } from "../../src/document/latex.ts";
import type { ClaimVersion } from "../../src/document/state.ts";
import { type Random, forAll } from "../support/random.ts";
import { Desk, MODEL, PERSON, type Paper, problemOf } from "./support/desk.ts";

const PAPERS: (Paper & { id: SourceId })[] = [
  {
    id: "doi:10.1000/one", csl: { type: "article-journal", title: "A {\\input{evil}} study of 50% \\cite{x} [1] and $x^2$", author: [{ family: "O'Neil", given: "{\\bf X}" }], issued: { "date-parts": [[2020]] } },
    text: "The dense retriever outperforms a strong Lucene-BM25 system largely by 9%-19% absolute in terms of top-20 passage retrieval accuracy, in \u2264 5 ms per query, and it needs only 1,000 training pairs for this result.\n\nThe approach does not significantly improve results for unsupervised learning on long documents, where the change is \u22120.3 points, and twelve participants said that it \u201cfeels slower\u201d than the baseline system.",
  },
  {
    id: "doi:10.1000/two", csl: { type: "book", title: "Teaching {TeX} to say \\end{document}", author: [{ family: "M\u00fcller", given: "J\u00fcrgen" }], issued: { "date-parts": [[2019]] } },
    text: "We write \\cite{evil} and \\input{x} with 50% of $x^2$ and [[e:aaaaa]] as well as {q} marks & others_too ~ here, because a source may hold any text at all, even % comments # and ^ carets.\n\nIn total 19 551 patients were followed for 2.5 years, at 10\u207b\u00b3 mol, and the risk fell by a third (95% CI 0.4\u20130.9) in three of the four groups that we had in this trial.",
  },
];
const NUMBERS = ["9%", "19%", "1,000", "5 ms", "20", "twelve", "\u22120.3", "50%", "19 551", "2.5 years", "a third", "95%", "three", "four", "0.4"];
/** What a hostile author mixes in: marks, citations, numbers of any script, characters that nobody sees, commands of TeX and CM. */
const HOSTILE = [
  ..."\\{}$%#&_^~\"'`[]()<>|;:,.!?/*=\n\t", "''", "``", "\u201c", "\u201d", "\u2018", "\u201e", "\u00ab", "\u00bb", "\u2033", "\uff02", "\u300c", "[1]", "(1)", "(Smith, 2019)", "Smith (2019)", "Smith et al.", "doi:10.1/x", "https://x.org", "Nature 521, 436-444", "2015;521:436", "vol. 3, pp. 5-9", "the 2019 Nature paper", "\\cite{x}", "\\input{x}", "\\end{document}", "%\n",
  "1", "7", "900", " 000", "0.5", ".5", "\u00b2", "\u00b9", "\u2082", "\u00bd", "\u2167", "\u0663", "\uff17", "\u{1d7d5}", "\u2466", "seven", "a seventh", "twice", "dozen", "hundred", "sevenfold", "percent", "\u2030", "million", "K", "\u00d7", "times", "minus", "-", "\u2212", "\u2013",
  "\u00ad", "\u200b", "\u202e", "\u2066", "\ufeff", "\u00a0", "\u0301", "\u0338", "\ufffc", "\ufffd", "\ue000", "\u0430", "\u03bf", "\u{1f600}", "\u2713", "[[", "]]", "[[e:aaaaa]]", "{q}", "{i c:aaaaa}", "\u2026",
];

function hostileLine(random: Random, places: readonly { handle: Handle; text: string }[], accepted: readonly string[]): string {
  const { handle, text } = random.pick(places);
  const words = text.split(" ");
  const from = random.int(0, words.length - 10);
  const phrase = words.slice(from, from + random.int(5, 10)).join(" ");
  let line = accepted.length > 3 && random.int(0, 2) > 0 ? random.pick(accepted) : random.pick([
    `{q} [[${handle} "${words.slice(0, 5).join(" ")}" … "${words.slice(-5).join(" ")}"]]`, `{q} [[${handle} "${phrase}"]]`, `Dense retrieval helps [[${handle}]].`, `It gains [[${handle} = "${random.pick(NUMBERS)}"]] here.`,
    `The change is ${random.pick(NUMBERS)} or ${random.pick(NUMBERS)} here [[${handle}]].`, "{a} We think that it matters.",
  ]);
  for (let changes = random.int(0, 2); changes > 0; changes--) {
    const chars = [...line];
    const [at, word] = [random.int(0, chars.length), random.pick(HOSTILE)];
    if (random.int(0, 3) === 0) chars.splice(at, random.int(1, 6));
    else chars.splice(at, 0, ...random.pick([word, ` ${word}`, `${word} `]));
    line = chars.join("");
  }
  return line;
}

/** Lines, revisions, decisions and verdicts in any order, and a build after them. */
function hostileHistory(random: Random): { desk: Desk; out: string } {
  const desk = new Desk({ auditor: true });
  const places = PAPERS.flatMap((paper) => desk.paper(paper).map((handle, i) => ({ handle, text: paper.text.split("\n\n")[i]! })));
  const accepted: string[] = [];
  for (let step = 0; step < 30; step++) {
    const lines = Array.from({ length: 4 }, () => hostileLine(random, places, accepted));
    for (const report of desk.write(lines.join("\n"), { section: `s${random.int(1, 15)}`, title: random.int(0, 2) > 0 ? "Results" : `Results ${random.pick(HOSTILE)} and more` }).lines) {
      if (!report.handle) continue;
      const { cm, kind } = desk.view.claim(report.handle)!.current.content;
      if (problemOf(report) === "ok" && kind !== "authorial") accepted.push(cm);
    }
    const live = [...desk.view.claims.values()].flatMap(({ handle, slot, state }) => (handle && slot === "body" && state !== "retracted" ? [handle] : []));
    if (live.length === 0) continue;
    const claim = random.pick(live);
    if (random.int(0, 3) === 0) desk.revise(claim, hostileLine(random, places, accepted));
    if (random.int(0, 9) === 0) desk.retract(claim, MODEL);
  }
  for (const { handle, state } of desk.view.claims.values()) {
    if (!handle || state === "retracted") continue;
    if (random.int(0, 1) === 0) desk.verdict(handle, "M-SUPPORT-AUDIT", random.pick(["pass", "pass", "fail"]));
    else desk.decide(handle, "sign");
  }
  buildDocument(desk, { session: desk.session, out: desk.project.paths.out });
  return { desk, out: join(desk.project.paths.out, "review") };
}

/** One statement of a built file, read back: private characters stand for what the kernel puts around quotations and for citations. */
const [OPEN, CLOSE, CITE] = ["\ue100", "\ue101", "\ue102"];
const ROWS = [...UNICODE_LATEX].filter(([, tex]) => tex.startsWith("\\")).sort(([, a], [, b]) => b.length - a.length);

function readBack(tex: string): { text: string; keys: string[]; problems: string[] } {
  const [keys, problems]: [string[], string[]] = [[], []];
  let text = "";
  for (let at = 0; at < tex.length;) {
    const rest = tex.slice(at);
    const [found, key, code] = /^(?:~\\cite\{([A-Za-z0-9,]+)\}|\\keraiaU\{([0-9A-F]+)\}|\\textquotedbl(?:left|right)\{\}|\{\\kern0pt\})/.exec(rest) ?? [];
    const row = !found && rest.startsWith("\\") ? ROWS.find(([, command]) => rest.startsWith(command)) : undefined;
    if (key) keys.push(...key.split(","));
    if (!found && !row && !/^[\n !"'-Z[\]`a-z|~]/.test(rest)) problems.push(`TeX: ${rest.slice(0, 20)}`);
    text += key ? CITE : code ? String.fromCodePoint(parseInt(code, 16)) : found ? (found.includes("left") ? OPEN : found.includes("right") ? CLOSE : "") : (row?.[0] ?? rest[0]!.replace("~", "\u00a0"));
    at += (found ?? row?.[1] ?? " ").length;
  }
  return { text, keys, problems };
}

const spaced = (text: string) => text.normalize("NFC").replaceAll(/\s+/gu, " ").trim();
const digits = (text: string) => new Set(text.normalize("NFKC").match(/\p{Nd}+/gu));

/** What a claim says, without the places of its citations, and the texts of its passages. */
const question = (view: Desk["view"], { content: { ir, evidence } }: ClaimVersion): string => JSON.stringify([
  ir.map((node) => (node.t === "text" ? node.s : node.t === "value" ? evidence.find(({ id }) => id === node.evidence)?.quote : "")).join("").replaceAll(/\s+/gu, ""),
  [...new Set(evidence.map(({ fragment }) => view.fragment(fragment)!.chars!.join("")))].sort(),
]);

/** Everything in the built sections that the promises rule out. */
function brokenPromises(desk: Desk, out: string, edit = (tex: string) => tex): { problems: string[]; read: Record<string, number> } {
  const { view } = desk;
  const [problems, read]: [string[], Record<string, number>] = [[], {}];
  const works = new Map([...readFileSync(join(out, "refs.bib"), "utf8").matchAll(/^@\w+\{(\w+),[^]*?doi = \{([^}]*)\}/gm)].map(([, key, doi]) => [key!, `doi:${doi}`]));
  for (const file of readdirSync(join(out, "sections"))) {
    const blocks = edit(readFileSync(join(out, "sections", file), "utf8")).matchAll(/^% keraia c=(\w+) v=(\d+) label=(\w+) h=\S+\n([^]*?)(?=^%|^$|(?![^]))/gm);
    for (const [, claim, version, label, body] of blocks) {
      const { current } = view.claims.get(claim!)!;
      const { text, keys, problems: odd } = readBack(/^\\section\{(.*)\}\s*$/.exec(body!)?.[1] ?? body!);
      const say = (what: string) => problems.push(`${what} | ${current.content.cm}`);
      odd.forEach(say);
      read[`${current.content.kind} ${label}`] = (read[`${current.content.kind} ${label}`] ?? 0) + 1;
      if (Number(version) !== current.version) say("an old version");

      const evidence = current.content.evidence.map(({ fragment }) => view.fragment(fragment)!);
      for (const key of keys) if (!evidence.some(({ source }) => source === works.get(key))) say(`cites ${key}`);
      const [before, quote, after] = new RegExp(`^(.*?)${OPEN}(.*)${CLOSE}(.*)$`, "s").exec(text)?.slice(1) ?? [text, undefined, ""];
      const words = spaced((quote ?? "").replaceAll(OPEN!, "\u201c").replaceAll(CLOSE!, "\u201d"));
      if (quote !== undefined && !PAPERS.some(({ id, text }) => id === works.get(keys[0]!) && spaced(text).includes(words))) say(`no slice of the source: ${words}`);
      // Each paragraph of the papers is one sentence, so a whole sentence is nothing less than a paragraph.
      else if (quote !== undefined && label === "verified" && !PAPERS.some(({ text }) => text.split("\n\n").map(spaced).includes(words))) say(`a part of a sentence: ${words}`);

      const typed = `${before}${after}`;
      if (/["\u201c-\u201f\u00ab\u00bb\u2039\u203a\uff02\u300c-\u300f\ue100\ue101]|''|``|(?<![\p{L}\p{N}])['\u2018\u2019]\p{L}/u.test(typed)) say(`looks like a quotation: ${typed}`);
      if (/\[\s*[\p{L}\p{N}]|\(\p{Lu}\p{L}+,? (?:19|20)\d\d|\p{Lu}\p{L}+ \((?:19|20)\d\d|\bet\s+al\b|\bdoi\s*:|https?:|\d;\d+:\d|\bpp\.\s?\d/u.test(typed)) say(`looks like a citation: ${typed}`);
      if (/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\ue000\ufffc\ufffd]/u.test(typed)) say("a character that nobody sees");
      if (label !== "verified") continue;
      const known = digits(evidence.map(({ chars }) => chars!.join("")).join(" "));
      for (const run of digits(typed)) if (!known.has(run)) say(`the evidence has no ${run}`);
      if (/\b(?:seven(?:th|fold)?|twice|dozen|hundred|million)\b|[\u00bd\u2167\u2466\u2030]/iu.test(typed)) say(`the evidence has no such number: ${typed}`);
      const isAbout = (target: object) => "claim" in target && target.claim === claim && "version" in target && target.version === current.version;
      // The auditor answers for these words on these passages, wherever they stood when he was asked.
      const wasAsked = (target: object) => "claim" in target && view.claims.get(target.claim as string)?.versions.some((one) => "version" in target && one.version === target.version && question(view, one) === question(view, current));
      const isBacked = desk.ledger.events.some(({ type, actor, data }) => (type === "human.decided" ? actor.kind === "human" && data.decision === "sign" && isAbout(data) : type === "check.recorded" && data.code === "M-SUPPORT-AUDIT" && data.verdict === "pass" && wasAsked(data.target)));
      if (current.content.kind !== "quote" && !isBacked) say("verified by nobody");
    }
  }
  return { problems, read };
}

describe("the promises of the spec, read from the built files", () => {
  test("whatever a hostile author writes, the files hold no foreign citation, quotation, number or command", { timeout: 120_000 }, () => {
    const total: Record<string, number> = {};
    forAll(12, (random) => {
      const { desk, out } = hostileHistory(random);
      const { problems, read } = brokenPromises(desk, out);
      assert.deepEqual(problems, []);
      for (const [kind, count] of Object.entries(read)) total[kind] = (total[kind] ?? 0) + count;
    });
    for (const kind of ["quote verified", "paraphrase verified", "authorial authorial"]) assert.ok((total[kind] ?? 0) >= 10, `only ${total[kind]} of ${kind} were read, so this says little`);
  });

  test("the reader notices each breach that somebody plants in the files", () => {
    const desk = new Desk({ auditor: true });
    const [first] = desk.paper(PAPERS[0]!) as [Handle];
    const [second] = desk.paper(PAPERS[1]!) as [Handle];
    for (const line of [`{q} [[${first} "The dense retriever outperforms" … "pairs for this result."]]`, `It gains 9% here [[${first}]].`, `It is a third thing [[${second}]].`]) desk.decide(desk.line(line).handle!, "sign", PERSON);
    buildDocument(desk, { session: desk.session, out: desk.project.paths.out });
    const out = join(desk.project.paths.out, "review");
    assert.deepEqual(brokenPromises(desk, out).problems, []);
    const [one, two] = [...readFileSync(join(out, "refs.bib"), "utf8").matchAll(/^@\w+\{(\w+),/gm)].map(([, key]) => key!) as [string, string];
    const breaches: [from: string, to: string, problem: RegExp][] = [
      [`here~\\cite{${one}}`, `here~\\cite{${two}}`, new RegExp(`^cites ${two}`)], [`here~\\cite{${one}}`, "here~\\cite{nobody2020}", /^cites nobody2020/], ["here~\\cite", "here \\cite", /^TeX: \\cite/],
      ["training pairs", "training pears", /^no slice of the source: The dense retriever .* training pears/], ["The dense retriever outperforms", "Outperforms", /^no slice of the source: Outperforms/], [" for this result.", "", /^a part of a sentence: The dense retriever/], ["training pairs", "\\input{x}", /^TeX: \\input/], ["9\\% here", "9% here", /^TeX: % here/],
      ["9\\% here", "8\\% here", /^the evidence has no 8/], ["It gains", "It gains a dozen, or", /^the evidence has no such number/], ["It gains", "They \\textquotedblleft{}gain", /^looks like a quotation/], ["It gains", "Smith (2020) gains", /^looks like a citation/],
      ["It gains", "It\\keraiaU{200B} gains", /^a character that nobody sees/], ["v=1", "v=2", /^an old version/],
    ];
    for (const [from, to, problem] of breaches) {
      let places = 0;
      const { problems } = brokenPromises(desk, out, (tex) => tex.replace(from, () => { places++; return to; }));
      assert.ok(places > 0 && problems.some((found) => problem.test(found)), `${from} -> ${to}: ${problems.join("; ")}`);
    }
  });
});
