// SPDX-License-Identifier: AGPL-3.0-only

// What the author of a claim may not type: citations, quotations and marks, which only the kernel draws.
// The linters see the sentence as a reader will: with the inserted numbers, and U+FFFC for a citation or a quotation.

import type { CheckReason } from "@keraia/schema";
import { KEPT, flatten } from "./fold.ts";
import { isTypable } from "./latex.ts";
import { numberTokens } from "./numbers.ts";

/** Offsets are code points. */
export interface Finding { reason: CheckReason; start: number; end: number }

// ---- D-LINT-CITE ----

const YEAR = "(?:1[5-9]|20)\\d{2}[a-z]?(?![\\p{L}\\p{N}])";
/** With a longest length, because a match may begin at every capital: AAAA. */
const NAME = "\\p{Lu}[\\p{L}'\u2019-]{1,60}";
const MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December";
/** Words that begin a sentence and stand before a year. */
const BEFORE_YEARS = `${MONTHS}|Since|Until|Till|After|Before|During|From|Between|Around|Through|Throughout|Within|Over|For|The|This|That|And|But|Only|Circa|About|Nearly|Almost|Not|With|Spring|Summer|Autumn|Fall|Winter|Early|Late|Year|Version`
  + "|Our|Their|His|Her|Its|These|Those|Both|All|Most|Some|Many|Several|Any|While|When|Where|Whereas|Because|Although|Though|Unlike|Like|Despite|Besides|Beyond|Under|Into|Toward|Towards|Against|Across";
/** Without a year, more words are no names: subjects of a sentence, eponyms, parts of the text and columns of a table. */
const NO_NAMES = `${BEFORE_YEARS}|(?:No|Every|Some|Any)(?:body|one|thing)|W(?:hat|ho|hich)ever|She|Who|One|Another|Each|Neither|Research|Theory|Evidence|Literature|Experience|Intuition|Work|Tradition|Law|Today|Yesterday|Tomorrow|Children|Women|Men|People|Alzheimer|Parkinson|Crohn|Huntington`
  + "|Fig(?:ure)?s?|Tables?|Sect(?:ion)?s?|Appendi(?:x|ces)|Algorithms?|Equations?|Theorems?|Lemmas?|Definitions?|Examples?|Chapters?|Supplement(?:s|ary)?|Region|Country|Topic|Type|Domain|Language|Method|Group|Category|Task|Model";
/** A capital and small letters, so `WMT 2014` is no author. */
const surname = (but: string) => `(?<![\\p{L}\\p{N}-])(?!(?:${but})(?!\\p{L}))(?:\\p{Lu}['\u2019])?(?:Mc|Mac|Le|La|De|Van|Von)?\\p{Lu}\\p{Ll}{2,}(?:-\\p{Lu}\\p{Ll}+)*`;
const SURNAME = surname(BEFORE_YEARS);
const WORKS = "(?:[Pp]apers?|[Pp]reprints?|[Ss]tud(?:y|ies)|[Aa]rticles?|[Ww]orks?|[Ss]urveys?|[Rr]eports?|[Bb]ooks?|[Rr]eviews?|[Tt]hes[ie]s|[Rr]esearch)(?!\\p{L})";
const VOLUME = "\\d{1,4}\\s?(?:\\(\\d[^()]{0,20}\\)\\s?)?";
const INTEGERS = "\\s*\\d+[a-z]?(?:\\s*[-–,;]\\s*\\d+[a-z]?)*\\s*";
/** A whole word before its mark, and no part of a path. */
const COPIED = "(?<![\\p{L}\\p{N}._/-])[\\p{L}-]*\\p{Ll}{3}";
const COPIED_MARKS = "\\d+(?:[,–-]\\d+)*";
const LETTER_CASE_COUNTS = [
  // In square brackets only words in small letters, tokens like [CLS] and intervals with decimals.
  "\\[(?!\\p{Ll}[\\p{Ll}\\s,-]*\\]|\\p{Lu}{2,}\\]|-?\\d+\\.\\d+\\s?,\\s?-?\\d+(?:\\.\\d+)?\\])[^\\[\\]]+\\]",
  `\\(\\s*${YEAR}\\s*\\)`, `(?<![\\p{L}\\p{N}])\\(${INTEGERS}\\)`,
  `\\((?=[^()]*(?:\\p{Lu}|et\\s+al))[^()]*(?<![\\p{L}\\p{N}])${YEAR}[^()]*\\)`,
  "\\([^()]*\\p{Lu}\\p{Ll}[^()]*,\\s*(?:in\\s+press|in\\s+prep|forthcoming|to\\s+appear|n\\.\\s?d\\.|submitted|unpublished|personal\\s+communication|pp?\\.\\s*\\d)[^()]*\\)",
  `et\\.?\\s+al\\.?[\\s,(]*${YEAR}`,
  `(?!(?:${MONTHS}))${NAME}\\s+(?:and|&)\\s+${NAME},?\\s+${YEAR}`, `(?!(?:${MONTHS}))${NAME}[,;]\\s+${YEAR}`,
  `${SURNAME}\\s+${YEAR}`, `${SURNAME}['\u2019]s?\\s+${YEAR}\\s+${WORKS}`, `(?<![\\p{L}\\p{N}])${YEAR}\\s+${WORKS}\\s+(?:by|of|from)\\s+${SURNAME}`,
  `${SURNAME}\\s*[,(]\\s*(?:in\\s+press|in\\s+prep|forthcoming|to\\s+appear|unpublished|personal\\s+communication)`,
  // Volume, issue and pages: 2015;521(7553):436, 521(7553):436, 521:436-444, Phys. Rev. Lett. 116, 061102, Nature 521, 436.
  `${YEAR}(?:\\s+\\p{Lu}\\p{Ll}{2,}\\.?(?:\\s+\\d{1,2})?)?\\s?;\\s?${VOLUME}:`, "(?<![\\p{L}\\p{N}])\\d{1,4}\\s?\\(\\d[^()]{0,20}\\)\\s?:\\s?\\p{L}?\\d", "(?<![\\p{L}\\p{N}:.])\\d{1,4}:\\d{3,6}\\s?[-–]\\s?\\d{2,6}(?![\\p{N}:])",
  `(?<![\\p{L}.])(?=(?:\\p{Lu}\\p{Ll}*\\.\\s?){0,8}\\p{Lu}\\p{Ll}{2,}\\.)(?:\\p{Lu}\\p{Ll}*\\.\\s?){2,9}(?:\\p{Lu}\\s)?(?:${YEAR},\\s)?${VOLUME}[,:]\\s?\\p{L}?\\d`,
  `(?:${surname(NO_NAMES)}|(?<!\\p{L})(?:PNAS|JAMA|BMJ|NEJM))\\s(?!${YEAR})\\d{1,4},\\s(?!${YEAR})\\d{3,6}(?=\\s?(?:$|[-–;)\\]]|\\.(?!\\d)|\\())`,
  // A number above the line after a word or a full stop. After a letter or a digit it is a power.
  "(?<=\\p{L}{3}|[.,;:!?)\\]])(?<!log|sin|cos|tan|mol)(?:[⁰¹²³⁴-⁹]+|\\^\\s?[({]?\\d)",
  // Apart from the word it is a mark, too, unless it belongs to what follows: ¹⁴C.
  "(?:(?<=(?:\\p{L}{3}|[.,;:!?)\\]])\\s)|[(\\[]\\s*)[⁰¹²³⁴-⁹]+(?![\\p{L}⁰¹²³⁴-⁹])",
  // Copied text loses what is raised: "as shown.12 It", "unlike others,3,4 we". Not model.layers.12 or approx.12, and helps(12) looks like open(2).
  `${COPIED}\\.${COPIED_MARKS}(?=\\s+\\p{Lu}|\\s*$)`, `${COPIED},${COPIED_MARKS}(?=\\s)`,
  "(?<![\\p{L}\\p{N}])\\p{Ll}{3,}(?:1[5-9]|20)\\d{2}\\p{Ll}*(?![\\p{L}\\p{N}])", "(?<![\\p{L}\\p{N}])(?:W\\d{7,}|[A-Z]\\d{2}-\\d{4})(?!\\d)", "(?<![\\p{L}\\p{N}])[seqc]:[0-9a-hjkmnp-tv-z]{5}(?![\\p{L}\\p{N}])",
];
const ANY_CASE = [
  "(?<![\\d.])10\\s?\\.\\s?\\d{4,9}\\s?\\/", "(?<!\\p{L})doi(?!\\p{L})", "(?<!\\p{L})(?:https?|ftp)\\s?:", ":\\s?\\/\\/", "(?<!\\p{L})www\\s?\\.",
  "(?<![\\p{L}\\p{N}-])[\\p{L}\\p{N}-]+\\.(?:org|com|net|edu|gov|io|ai|co|info)(?![\\p{L}\\p{N}])", "(?<![\\p{L}\\p{N}-])[\\p{L}\\p{N}-]+\\.\\p{L}{2,}\\/[\\p{L}\\p{N}]",
  "(?<!\\p{L})arxiv\\s*:?\\s*(?:[a-z-]+\\/)?\\d", "(?<![\\p{N}.,])(?:0[7-9]|[12]\\d)(?:0[1-9]|1[0-2])\\.\\d{4,5}(?:v\\d+)?(?![\\p{N}.])",
  "(?<!\\p{L})(?:hep-(?:th|ph|ex|lat)|cond-mat|astro-ph|quant-ph|gr-qc|nucl-(?:th|ex)|math-ph|math|cs|stat|physics|q-bio|q-fin)(?:\\.[a-z]{2})?\\/\\d{7}",
  "(?<!\\p{L})(?:pmid|pmcid|pmc|isbn|issn|s2cid|corpusid|oclc)\\s*:?\\s*\\d", "(?<!\\d)(?:19|20)\\d{2}\\.[a-z][a-z0-9]*-[a-z0-9]+\\.\\d", "(?<!\\p{L})(?:conf|journals)\\/\\w+\\/\\w",
  "(?<!\\p{L})(?:ibid|op\\.?\\s?cit|loc\\.?\\s?cit)(?!\\p{L})", "(?<!\\p{L})(?:refs?|references?|citations?)\\.?\\s*(?:#|nos?\\.?|numbers?)?\\s*\\d",
  "(?<!\\p{L})vol(?:ume|s)?\\.?\\s?\\d+[a-z]?\\s?(?:\\(\\d|[,(;:]\\s?(?:nos?|issues?|iss|pp?|pages?)(?!\\p{L}))", "(?<![\\p{L}\\p{N}.]|\\d\\s)pp\\.\\s?\\d", "[,;(]\\s?pp?\\.\\s?\\d", "(?<!\\p{L})patents?\\s(?:(?:nos?|numbers?|applications?)\\.?\\s){0,2}(?:[a-z]{2}\\s?)?\\d[\\d,./]{4,}",
  "\\\\[a-z]*(?:cite|ref|bib)", "(?<!\\p{L})cite[a-z]*\\s?[{[]", "@\\p{L}[\\p{L}\\p{N}:_-]*\\d{2,4}",
];
/** Names a work, which is a citation in a statement that has none: "the BERT paper", "a 2019 Nature paper". */
const NAMED_WORKS = [
  "(?<!\\p{L})[Tt]he\\s+(?:\\p{Ll}+\\s+)?\\p{Lu}[\\p{L}\\p{N}-]*(?:\\s+(?:(?:and|&)\\s+)?\\p{Lu}[\\p{L}\\p{N}-]*){0,4}\\s+(?:paper|preprint|article)(?!\\p{L})",
  `(?<!\\p{L})(?:[Aa]n?|[Aa]nother|[Oo]ne|[Tt]he|[Oo]ur|[Tt]heir|[Hh]is|[Hh]er)\\s+${YEAR}\\s+(?:\\p{L}+\\s+)?(?:paper|preprint|article|study|review|survey|report)(?!\\p{L})`,
].map((shape) => new RegExp(shape, "gu"));
const CITATION_SHAPES = [...LETTER_CASE_COUNTS.map((shape) => new RegExp(shape, "gu")), ...ANY_CASE.map((shape) => new RegExp(shape, "giu"))];
const PEOPLE = "(?:co-?authors|colleagues|co-?workers|collaborators|associates)(?!\\p{L})";
const AUTHOR_GROUP = new RegExp(`(?<!\\p{L})(?:[Ee][Tt]\\.?\\s*[Aa][Ll](?:i[ai]|iae)?(?!\\p{L})\\.?|&\\s?al(?!\\p{L})\\.?|and\\s+(?:${PEOPLE}|co\\.|al\\.)|(?<=\\p{Lu}[\\p{L}'\u2019-]*\\s)and\\s+(?:his|her|their)\\s+(?:${PEOPLE}|(?:team|group|lab)(?!\\p{L})))`, "gu");

const PERSON = `(?:\\p{Lu}\\.\\s?){0,3}(?:(?:van|von|de|der|den|del|della|di|da|dos|du|la|le|el|al|bin|ibn|ter|ten)\\s+){0,3}(?:${surname(NO_NAMES)}|(?<![\\p{L}\\p{N}-])(?!He|It|We|My|If|In|On|At|As|So|To|No|An|Or|By|Is|Do|Be|Up|Of)\\p{Lu}\\p{Ll}(?!\\p{L}))`;
const WHO = `(?<who>${PERSON}(?:\\s+(?:and|&)\\s+${PERSON})?)(?!\\p{L})`;
/** Not "Stage II". */
const INITIALS = "(?![IVX]+(?!\\p{L}))\\p{Lu}{1,3}(?!\\p{L})";
/** Whoever is named in one of these ways has to be an author of a work that the claim cites. */
const ATTRIBUTIONS = [
  // Words that only people say. The first word of a sentence may be no name: "Participants claimed", "Hidden states are".
  `(?<=[\\p{Ll},]\\s)${WHO}\\s+(?:argue[ds]?|claim(?:s|ed)?|writes?|wrote|state[ds]?|conclude[ds]?|says?|said)(?!\\p{L})`,
  `${WHO}\\s+(?:argues|concludes|says|(?:claims|writes|states)\\s+(?:that|it|they|this|there|the|to))(?!\\p{L})`,
  // After "as" everything that a work does: "As Smith shows", but not "while Llama shows".
  `(?<=\\b[Aa]s\\s)${WHO}\\s+(?:shows?|showed|reports?|reported|finds?|found|proves?|proved|proposes?|proposed|demonstrates?|demonstrated|observes?|observed|suggests?|suggested|notes?|noted|describes?|described)(?!\\p{L})`,
  `(?<!\\p{L})(?:[Aa]ccording\\s+to|[Ii]n\\s+the\\s+words\\s+of|[Qq]uot(?:e[sd]?|ing)|[Cc][fp]\\.|(?:Dr|Prof|Professor)\\.?|[Ww]orks?\\s+of)\\s+${WHO}`, `(?:^|[.(;,]\\s*)[Ss]ee\\s+(?:also\\s+)?${WHO}`,
  `(?<!\\p{L})${WORKS}\\s+(?:\\p{Ll}+\\s+)?by\\s+${WHO}`, `${WHO}['\u2019]s?\\s+(?:\\p{Ll}+\\s+){0,2}(?:${WORKS}|(?:team|lab)(?!\\p{L}))`,
  // Lists of authors: "J. Smith and K. Jones", "Smith J, Jones K."
  `(?<![\\p{L}\\p{N}.])(?<who>(?=\\p{Lu}\\.)${PERSON}\\s+(?:and|&)\\s+(?=\\p{Lu}\\.)${PERSON})`, `(?<![\\p{L}\\p{N}.])(?<who>(?=\\p{Lu}\\.)${PERSON})(?=,\\s+(?:(?:and|&)\\s+)?\\p{Lu}\\.\\s?\\p{Lu})`,
  `(?<who>${surname(NO_NAMES)})\\s${INITIALS},\\s(?!\\k<who>)${surname(NO_NAMES)}\\s${INITIALS}(?=[.,;:]|$|\\s+(?:and|&|et)\\s)`,
  // What a name begins that is no person goes on after it: "confirmed by Wilcoxon tests".
  `(?:shown|demonstrated|reported|found|observed|noted|argued|suggested|discussed|confirmed|claimed|prove[dn]|as\\s+(?:\\p{Ll}+\\s+)?described)\\s+by\\s+${WHO}(?=\\s*(?:$|[.,;:)\\ufffc]|(?:and|in|for|on|who|that|with|at|to)\\s))`,
].map((shape) => new RegExp(shape, "gu"));

const LONGEST_NAME = 200;

/** `authors`: family names of the works this claim cites. "Smith et al." is allowed only for them. `bare`: a statement that has nothing to cite. */
export function lintCitations(chars: readonly string[], authors: readonly string[], bare = false): Finding[] {
  const text = flatten(chars);
  const found: Finding[] = [];
  for (const shape of bare ? [...CITATION_SHAPES, ...NAMED_WORKS] : CITATION_SHAPES) for (const match of text.matchAll(shape)) found.push({ reason: "citation_like", start: match.index, end: match.index + match[0].length });
  const names = authors.map(nameKey);
  for (const match of text.matchAll(AUTHOR_GROUP)) {
    const before = nameKey(text.slice(Math.max(0, match.index - LONGEST_NAME), match.index));
    const named = names.some((name) => name !== "" && (before === name || before.endsWith(` ${name}`)));
    if (!named) found.push({ reason: "foreign_author", start: match.index, end: match.index + match[0].length });
  }
  for (const shape of ATTRIBUTIONS) for (const match of text.matchAll(shape)) {
    const people = match.groups!["who"]!.split(/\s+(?:and|&)\s+/).map((person) => nameKey(person.replace(/^(?:\p{Lu}\.\s?)+/u, "")));
    if (!people.every((person) => names.some((name) => name === person || name.endsWith(` ${person}`)))) found.push({ reason: "foreign_author", start: match.index, end: match.index + match[0].length });
  }
  return sorted([...found, ...unbalanced(text)]);
}

const nameKey = (name: string) => flatten([...name.normalize("NFC")]).toLowerCase().replaceAll(/['\u2019.]/g, "").replaceAll(/[^\p{L}\p{N}-]+/gu, " ").trim();

/** A bracket that closes in another sentence would let two harmless lines form one citation. */
function unbalanced(text: string): Finding[] {
  const found: Finding[] = [];
  const open: [closing: string, at: number][] = [];
  for (let at = 0; at < text.length; at++) {
    const pair = "([{".indexOf(text[at]!);
    if (pair >= 0) open.push([")]}"[pair]!, at]);
    else if (")]}".includes(text[at]!) && open.pop()?.[0] !== text[at]) found.push({ reason: "unbalanced_bracket", start: at, end: at + 1 });
  }
  return [...found, ...open.map(([, at]): Finding => ({ reason: "unbalanced_bracket", start: at, end: at + 1 }))];
}

// ---- D-LINT-QUOTE ----

const QUOTES = new Set("\"\u201c\u201d\u201e\u201f\u2018\u201a\u201b«»‹›「」『』｢｣《》〈〉⟪⟫﹁﹂﹃﹄〝〞〟＂`´\u02ca\u02cb\u02bb\u02bd❛❜❝❞❮❯⹂\u2035\u2036\u2037\u{1f676}\u{1f677}\u{1f678}");
const APOSTROPHES = new Set("'\u2019\u02bc＇\u02b9\u02c8");
const PRIMES = new Set("\u2032\u2033\u2034");
const isLetter = (c: string | undefined) => c !== undefined && /^\p{L}$/u.test(c);
const isWord = (c: string | undefined) => c !== undefined && /^[\p{L}\p{N}]$/u.test(c);

/** What follows an apostrophe in English is no word of its own, or a name begins before it: `don't`, `O'Brien`. So `say'dense` opens a quotation. */
const CONTRACTED = /^(?:s|t|re|ve|ll|d|m)$/i;
const PREFIX = /^(?:[dloy]|[B-HJ-Z])$/;
/** Without a mark of its own, words can still be set off as somebody's own. */
const SET_OFF = [
  // Signs around two or more words: *it always wins*, ⟨it always wins⟩, but not ⟨x, y⟩ or either/or.
  /[<⟨≺](?=\p{L})[^<>⟨⟩≺≻]*\p{L}\s+\p{L}[^<>⟨⟩≺≻]*(?<=[\p{L}.,!?])[>⟩≻]/gu,
  /(?<![\p{L}\p{N}])([*_/|~=^°:!·#+$%&@¦†‡])\1{0,2}(?=\p{L})(?=(?:(?!\1)[^])*?\p{L}\s+\p{L})(?:(?!\1)[^])*(?<=[\p{L}\p{N}.,!?])\1{1,3}(?![\p{L}\p{N}])/gu,
  // The marks by name, in HTML, in TeX and in words.
  /&(?:quot|apos|[lrb][sd]quo|sbquo|[lr]s?aquo|#\d+|#x[\da-f]+);/gi, /\\(?:[a-z]*quot[a-z]*|say|og|fg|[gf][lr]qq?|[lr]d?q|guil[a-z]+|begin\s?\{[a-z]*quot[a-z]*)(?!\p{L})/giu,
  /(?<!\p{L})(?:unquote|(?:begin|end|open|close)\s+(?:of\s+)?quot(?:es?|ations?))(?!\p{L})/giu, /[([]\s?(?:sic|(?:our|my|original)\s+emphasis|emphasis\s+(?:added|ours|mine|in\s+(?:the\s+)?original))(?!\p{L})/giu,
  // A block of quoted mail, and the dash that begins direct speech.
  /^\s*>+\s*(?=\p{L})|(?:^|[.!?:]\s)\s*–\s?(?=\p{L})/gu,
];

export function lintQuotes(chars: readonly string[], language = "en"): Finding[] {
  const found: Finding[] = [];
  let open = false;
  // Backwards they come in reverse, and only a single one matters there.
  const lettersFrom = (i: number, step: 1 | -1) => { let word = ""; for (; isLetter(chars[i]); i += step) word += chars[i]; return word; };
  chars.forEach((c, i) => {
    const [before, after] = [chars[i - 1], chars[i + 1]];
    const add = (reason: CheckReason, length = 1) => found.push({ reason, start: i, end: i + length });
    if (QUOTES.has(c)) add("quotation_mark");
    else if (APOSTROPHES.has(c)) {
      const inside = isLetter(before) && isLetter(after) && (!isEnglish(language) || CONTRACTED.test(lettersFrom(i + 1, 1)) || PREFIX.test(lettersFrom(i - 1, -1)));
      const possessive = isWord(before) && after === "s" && !isWord(chars[i + 2]);
      // One apostrophe after a final s has no partner. Two could be the ends of a quotation.
      const plural = /^[sS]$/.test(before ?? "") && !isWord(after);
      if (!inside && !possessive && (!plural || open)) add("stray_apostrophe");
      open ||= plural;
    } else if (PRIMES.has(c) && (isLetter(after) || !(/^[\p{N})\u2032-\u2034]$/u.test(before ?? "") || lettersFrom(i - 1, -1).length === 1))) add("quotation_mark");
    else if ((c === "<" || c === ">" || c === ",") && after === c) add("quotation_mark", 2);
    else if ((c === "≪" && isLetter(after)) || (c === "≫" && isLetter(before))) add("quotation_mark");
  });
  const text = flatten(chars);
  for (const shape of SET_OFF) for (const match of text.matchAll(shape)) found.push({ reason: "quotation_mark", start: match.index, end: match.index + match[0].length });
  return sorted(found);
}

// ---- D-GLYPH ----

const STATUS = new Set("✓✔☑✅✗✘✕✖❌❎☒☓⍻⮽⮾⮿🗸🗹🗴🗵🗶🗷🗙⚠🚫⛔🔴🟠🟡🟢🔵⚪⚫●○◉◎◯⬤");
/** Any of these words, in any case, as `flatten` leaves them. With a gap also letter by letter: "v e r i f i e d", "veri-fied". */
const anyOf = (words: string, gap = ""): string =>
  `(?:${words.split(" ").map((word) => [...word].map((c) => `[${flatten([c])}${flatten([...c.toUpperCase()])}]`).join(gap)).join("|")})(?!\\p{Ll})`;
const SET_APART = "[\\s.*_·\\u0300-\\u036f-]{0,2}";
const LABELS = anyOf("verified unverified authorial pending rejected acceptedunverified", SET_APART);
const VERIFIED = `(?:${anyOf("verified", SET_APART)}|${anyOf("verifiziert geprüft überprüft bestätigt vérifié vérifiée verificado verificada verificato verificata zweryfikowano geverifieerd verifierad doğrulandı проверено проверен проверена подтверждено подтвержден подтверждена верифицировано перевірено підтверджено 已验证 已核实 已驗證 已核實 検証済み 確認済み 검증됨 확인됨")})`;
const KERNEL = anyOf("kernel keraia auditor");
/** The letter of a class, and not of a word like "D-optimal". */
const CLASS = "(?:class\\s+)?[DMHdmhДд](?![\\p{L}\\p{N}]|-\\p{L})";
/** What looks like a mark of the review, `[verified (D), c:abcde]`: nobody can tell from the paper who has written it. */
const MARKS = [
  `[([{<]\\s*${LABELS}(?:\\s*[),(:;\\]}>]|[^\\p{L}\\p{N}]{0,3}${CLASS}|\\s+by\\s+(?:the\\s+)?(?:${KERNEL}|${CLASS}))`,
  `[([{<](?:[^()[\\]{}<>]*(?:[:=–]|\\s-)|(?:${KERNEL}|[DMHdmhДд])[\\s-])?\\s*${VERIFIED}(?:\\s*[)\\]}>]|[^\\p{L}\\p{N}]{0,3}${CLASS})`,
  `(?<![\\p{L}\\p{N}])${VERIFIED}[\\s.([{:/*_|–-]{0,4}(?:class\\s+)?[DMHД](?=\\s*(?:$|[.,;:!?)\\]}|/*_>]|[–-](?![\\p{L}\\p{N}])))`,
  // A box that is ticked, and the sign of a root over nothing.
  "\\[\\s?[xv]\\s?\\]", "√(?![\\p{L}\\p{N}({])",
].map((shape) => new RegExp(shape, "gu"));
/** They have a width, but between two letters nobody sees it. */
const NARROW = /^[\u2005\u2006\u2008-\u200a\u202f\u205f]$/;
/** Letters and digits as signs: ⑩, Ⅸ, ⓓ, ﬁ. No pattern can read them. */
const LETTER_SIGN = /^[\p{No}\p{Nl}\u249c-\u24e9\ufb00-\ufb06\u{1f110}-\u{1f1ff}]$/u;
/** Not in the category C, and still invisible. */
const INVISIBLE = /^[\p{C}\p{Zl}\p{Zp}\u034f\u115f\u1160\u17b4\u17b5\u2800\u3164\uffa0\ufffc\ufffd\ufe00-\ufe0f\u{e0100}-\u{e01ef}]$/u;
const OTHER_SCRIPT = /^[\p{L}--[\p{Script=Latin}\p{Script=Greek}\p{Script=Common}\p{Script=Inherited}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]]$/v;

export const isEnglish = (language: string): boolean => /^en(?:-|$)/.test(language);

/** Checks what was typed, without inserted numbers and quotations. In English a closed list of characters is allowed. */
export function lintGlyphs(chars: readonly string[], language: string): Finding[] {
  const english = isEnglish(language);
  const text = flatten(chars);
  const found = MARKS.flatMap((shape) => [...text.matchAll(shape)]).map(({ index, 0: mark }): Finding => ({ reason: "status_glyph", start: index, end: index + mark.length }));
  chars.forEach((c, i) => {
    const known = english ? isTypable(c) : !LETTER_SIGN.test(c) || KEPT.test(c);
    const unseen = INVISIBLE.test(c) || (NARROW.test(c) && isLetter(chars[i - 1]) && isLetter(chars[i + 1]));
    const reason = STATUS.has(c) || (!english && /^\p{Emoji_Presentation}$/u.test(c)) ? "status_glyph" : unseen ? "control_character" : known ? null : "unsupported_character";
    if (reason) found.push({ reason, start: i, end: i + 1 });
  });
  if (english) return sorted(found);
  for (let start = 0; start < chars.length; start++) {
    let end = start;
    while (end < chars.length && /^[\p{L}\p{M}]$/u.test(chars[end]!)) end++;
    const word = chars.slice(start, end);
    if (word.some((c) => /^\p{Script=Latin}$/u.test(c)) && word.some((c) => OTHER_SCRIPT.test(c))) found.push({ reason: "mixed_scripts", start, end });
    start = end;
  }
  return sorted(found);
}

const sorted = (findings: Finding[]): Finding[] => findings.sort((a, b) => a.start - b.start || b.end - a.end);

// ---- the work channel ----

export interface Mark { start: number; end: number; kind: "number" | "citation" | "quote" }

/** Places in free text that look like a fact, a reference or a quotation. Nothing there is bound, so interfaces mark it. */
export function unboundMarks(text: string): Mark[] {
  const chars = [...text];
  const marks: Mark[] = [];
  const marked = new Uint8Array(chars.length);
  const add = (kind: Mark["kind"], start: number, end: number) => {
    if (marked.subarray(start, end).includes(1)) return;
    marked.fill(1, start, end);
    marks.push({ kind, start, end });
  };
  for (const { reason, start, end } of lintCitations(chars, [], true)) if (reason !== "unbalanced_bracket") add("citation", start, end);
  for (const match of chars.map((c) => (c.length === 1 ? c : "\ufffc")).join("").matchAll(/["“”„«‘「『][^"“”»’」』\n]+["“”»’」』]/g)) add("quote", match.index, match.index + match[0].length);
  for (const token of numberTokens(chars)) add("number", token.from, token.to);
  return marks.sort((a, b) => a.start - b.start);
}
