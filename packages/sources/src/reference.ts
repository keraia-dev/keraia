// SPDX-License-Identifier: AGPL-3.0-only

// A formatted reference, read back into fields. Every style writes them in another way, so only what
// is certain is taken: what the style marks with a command, a title in quotation marks, names with
// initials at the beginning, identifiers, a year. The whole text stays in `note`.

import { type CslItem, findArxivId, findDoi } from "@keraia/kernel/registry";
import { bibtexToCsl, parseNames } from "./bib-csl.ts";
import { cutArgument, latexToText } from "./latex.ts";

/** IEEE's style sets a wide space behind the title of a book or a volume. */
const IEEE_SPACE = "\\quad ";
/** A year, and no page, volume or number of a preprint: `1923–1929`, `volume 1905 of`, `1805.06731`. */
const YEAR = String.raw`(?<![\d.:/–—-])((?:1[89]|20)\d{2})[a-z]?(?![\d/]|\.\d|\s*[–—-]+\s*\d|\s+of\b)`;

function yearOf(plain: string): string | undefined {
  const text = plain.replace(/\[\s*erratum[^\]]*\]|https?:\S+|10\.\d{4,9}\/\S+|arxiv\S*/gi, " ")
    // A sentence behind the year is a note, or the title: `1989. Papers from the meeting held in 1986.`
    .replace(new RegExp(String.raw`(?<=${YEAR}\.)\s+\p{Lu}[^.]*\s\p{Ll}{3,}\s\p{Ll}[^]*$`, "u"), "");
  // `39 (2000) 19–28`, but `371(1982):24, 2013`.
  const inBrackets = new RegExp(String.raw`(?<!\d)\([^()]*?${YEAR}\)(?!\s*[:,][^(]*(?:1[89]|20)\d\d\W*$)`).exec(text);
  return inBrackets?.[1] ?? [...text.matchAll(new RegExp(YEAR, "g"))].at(-1)?.[1];
}

const ITALIC = /\\(?:emph|textit|textsl)\s*(?=\{)|(?=\{\\(?:it|em|sl)\b)/;
/** The first words in italics, and what stands before and behind them. */
function italicIn(tex: string): { before: string; text: string; after: string } | undefined {
  const found = ITALIC.exec(tex);
  const [text, after] = found ? cutArgument(tex.slice(found.index + found[0].length), "{") : [];
  return text === undefined ? undefined : { before: latexToText(tex.slice(0, found!.index)), text: text.replace(/^\\(?:it|em|sl)\b/, ""), after: after! };
}

/** What stands behind a title in quotation marks. */
function behindQuotes(tex: string): string | undefined {
  const command = /\\(?:showarticletitle|enquote)\s*(?=\{)/.exec(tex);
  return command ? cutArgument(tex.slice(command.index + command[0].length), "{")[1] : /(?:''|”)([^]*)$/.exec(tex)?.[1];
}

/** `previous` is the reference before this one: `\bysame` repeats its authors. */
export function readReference(source: string, previous?: CslItem): CslItem {
  const tex = firstWork(source.replace(/\\penalty\s*-?\d+/g, "").replace(/\\(?:emph|textit|textsl)\s*\{(\s*et[\s~]+al\.?\s*)\}|\{\\(?:it|em|sl)\b(\s*et[\s~]+al\.?\s*)\}/g, "$1$2").replace(/\{\\?_\}/g, "_").replace(/\\href@noop\s*\{\s*\}|\\Bibitem(?:Open|Shut\s*\{[^{}]*\})/g, " ").replace(/\\hskip\s*1em plus 0\.5em minus 0\.4em(?:\\relax)?/g, IEEE_SPACE));
  const info = (...names: string[]) => names.flatMap((name) => argumentsOf(tex, String.raw`\\bibinfo\s*\{${name}\}`));
  /** The commands of the Institute of Mathematical Statistics and of Springer Nature: `\bsnm{Doe}`, `\batitle{…}`. */
  const part = (...names: string[]) => names.flatMap((name) => argumentsOf(tex, String.raw`\\${name}(?![A-Za-z])\s*`));
  // Elsevier and Springer put the DOI into a block of its own.
  const blocks = tex.split(/\\newblock\b/).map((block) => block.replace(/\s+/g, " ").trim()).filter((block) => !latexToText(block).split(" ").every((word) => /^$|[/:]|^doi\W*$/i.test(word)));
  const plain = latexToText(tex.replace(/\\(?:bibfield|bibinfo)\s*\{[^{}]*\}/g, "").replace(/\\newblock\b/g, " "));
  const quotation = /[“"]\s*([^“”"]{8,400}?)[,.]?[”"]/.exec(plain);
  // `Doe J` could be anything, unless a year or the title of a paper in medicine follows.
  const compact = leadingNames(plain, COMPACT_NAME);
  const isCompact = compact.names.length > 0 && (titleIn(plain.slice(compact.end)) !== undefined || BEGINS_WITH_YEAR.test(plain.slice(compact.end)));
  const leading = isCompact ? { ...compact, names: compact.names.map((name) => name.replace(BEFORE_INITIALS, ", ")) } : leadingNames(plain, NAME);
  const isStructured = blocks.length > 1;
  // `Comment on “X”` is another work than X, and the title may only have something in quotation marks: `Methods based on “X”`.
  const remark = quotation && REMARK.exec(plain.slice(0, quotation.index))?.[1];
  const isTitleQuoted = remark !== undefined || (leading.names.length === 0 || !/\p{Ll}{4,}\s\p{Ll}{4,}/u.test(plain.slice(leading.end, quotation?.index)));
  const quoted = quotation && isTitleQuoted ? { title: `${remark ?? ""}${remark === undefined ? quotation[1]! : `“${quotation[1]!}”`}`, before: plain.slice(0, quotation.index - (remark?.length ?? 0)) } : undefined;

  // Mathematicians set the title in italics, right behind the names. A journal in this place goes on with a volume or a year.
  const isRepeated = /^\s*\\bysame\b/.test(tex);
  const inItalics = quoted || isStructured ? undefined : italicIn(tex);
  const isTitle = inItalics !== undefined && (isRepeated || isListOfNames(inItalics.before)) && !/^[\s,.]*(?:\(|\\textbf|\{\\bf|\d+\b|vol)/i.test(inItalics.after);
  // An italic title in double braces is JHEP's, and one before a wide space IEEE's; journals are italic too, but have neither.
  const [marked] = [...info("title"), ...part("batitle", "bctitle", "btitle", "bbtitle", "showarticletitle", "enquote")];
  const [italic] = [...argumentsOf(tex, String.raw`\\emph\s*\{(?=\s*\{)`), /\\emph\s*\{((?:[^{}]|\{[^{}]*\}){1,400})\}\.\s*\\quad /.exec(tex)?.[1]].filter((text) => text !== undefined);
  // Of a book only the title is in italics: `{\em Title}, volume 9`.
  const book = isStructured ? italicIn(blocks[1]!) : undefined;
  const title = marked ?? (isStructured ? (book?.before === "" ? book.text : latexToText(blocks[1]!).replace(/\s*\(?\b(?:19|20)\d\d[a-z]?\)?\.?$/, "")) : quoted?.title ?? (isTitle ? inItalics.text : italic) ?? (leading.names.length > 0 ? titleIn(plain.slice(leading.end)) : undefined));
  const [container] = [isStructured ? blocks[2] : behindQuotes(tex)].map((part) => italicIn(part ?? "")).filter((found) => found && /^[\s,.]*(?:in:?)?$/i.test(found.before));
  const venue = container?.text ?? [...info("journal", "booktitle"), ...part("bjtitle", "bjournal", "bbooktitle", ...(part("bctitle").length > 0 ? ["bbtitle"] : []))][0] ?? (isTitle ? /^[\s,.]*(\p{Lu}[^\\{},\d(]+?)[\s,]*(?:\\textbf|\{\\bf|\d{1,3}(?!\d))/u.exec(inItalics.after)?.[1] : undefined);

  const revtex = [...tex.matchAll(/\\bibfnamefont\s*\{((?:[^{}]|\{[^{}]*\})*)\}[\s~\\]*\\bibnamefont\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)].map(([, given, family]) => `${latexToText(family!)}, ${latexToText(given!)}`);
  const parts = part("bauthor").map((author) => [/\\bsnm\s*(\{[^]*)/, /\\bfnm\s*(\{[^]*)/, /\\binits\s*(\{[^]*)/].map((command) => latexToText(cutArgument(command.exec(author)?.[1] ?? "", "{")[0] ?? ""))).map(([family, given, initials]) => `${family}, ${given || initials}`);
  const marks = [revtex, parts, info("person").map(latexToText)].find((found) => found.length > 0) ?? [];
  const names = marks.length > 0 ? [...marks, ...(/\bet[\s~]+al\b/.test(tex) ? ["others"] : [])]
    : isStructured || quoted || isTitle ? [namesIn(isStructured ? latexToText(blocks[0]!) : isTitle ? inItalics.before : quoted!.before), leading.names].find((found) => found.length > 0) ?? [] : leading.names;

  const year = [...info("year"), ...part("byear")][0] ?? yearOf(plain);
  const [doi, arxiv] = [findDoi(tex.replace(/[{}]/g, " ")), findArxivId(plain) ?? findArxivId(tex)];
  const url = /https?:\/\/[^\s{}]+/.exec(tex)?.[0].replace(/[.,;]$/, "");
  const fields = new Map(Object.entries({ title, booktitle: venue, year, doi, url, ...(arxiv && { eprint: `${arxiv.id}${arxiv.version === undefined ? "" : `v${arxiv.version}`}`, archiveprefix: "arXiv" }) }).filter((field): field is [string, string] => field[1] !== undefined));
  const csl = bibtexToCsl({ type: "misc", key: "", fields, line: 0 });
  if (csl.title !== undefined) csl.title = csl.title.replace(/[.,]$/, "");
  const author = isRepeated ? previous?.author : names.length > 0 ? parseNames(names.join(" and ")) : undefined;
  return { ...csl, ...(author && { author }), note: plain };
}

const REMARK = /(?<=^|[\s.,:)])((?:Comments?|Commentary|Reply|Response|Rejoinder|Discussion|Review|Erratum|Corrigendum|Correction)(?:\s(?:on|to|of|for))?:?\s*)$/i;
const YEAR_IN_FRONT = String.raw`(?:1[89]|20)\d\d[a-z]?`;
const BEGINS_WITH_YEAR = new RegExp(String.raw`^[,.]?\s*\(?${YEAR_IN_FRONT}\b`);
const TITLE = String.raw`(\S.{7,300}?)`;
/** A title up to its full stop. `Acta Mech. Solida Sin.` has one as well, so a longer word in lower case has to come before it, or five words. */
const SENTENCE = String.raw`(?=[^.?!]*?(?<!\p{L})(?:\p{Ll}{5,}\s|\p{Ll}{8,}[.?!])|(?:[^\s.]+\s+){4})${TITLE}(?<=\p{L}{3}|[\d)”’"'])[.?!]\s+(?!(?:[IVX]+|Part|\d+)\b)`;
/** How the styles that mark nothing go on behind the names, up to a place where the title has ended for certain. */
const STYLES = [
  // `Doe, J.: Title. In: …` of Springer, `Doe, J., 2001. Title. Journal` of Elsevier, `Doe, J. (2001). Title. Journal` of psychologists.
  String.raw`(?::|[,.]?\s*\(?${YEAR_IN_FRONT}\)?\.|,?\s*\(${YEAR_IN_FRONT}\))\s+${SENTENCE}(?:arXiv|\p{Lu})`,
  // `Doe J. Title. Journal. 2001;5(2):1-9` of physicians.
  String.raw`\.\s+${SENTENCE}\p{Lu}[^.\d]{1,100}\.?\s+${YEAR_IN_FRONT}\s?[;:]`,
  // `J. Doe, Title, Journal 5 (2) (2001) 1–9` of Elsevier.
  String.raw`,\s+${TITLE},\s+(?:\p{Lu}[^,\d]{1,100}\s\d+\s*(?:\([^()]*\)\s*)?\(${YEAR_IN_FRONT}\)|arXiv\b|in:\s|\d+(?:st|nd|rd|th)\s[Ee]d|\p{Lu}[^,\d]{1,100},\s+[Vv]ol\.?\s*\d)`,
  // `J. Doe and A. Roe, Title. Journal 5, 1 (2001)`
  String.raw`,\s+${SENTENCE}\p{Lu}[^,\d]{1,100}\s\d+,\s+\w+\s+\(${YEAR_IN_FRONT}\)`,
].map((style) => new RegExp(String.raw`^(?:\s*\([^()\d]{3,80}\))?${style}`, "u"));
/** Begins with an abbreviation, like a journal or with what might be one more name, or has a volume and a page: this may be no title. */
const UNSURE = /^\p{L}+\.\s|^(?:and|&|Acta|Annal\p{L}+|Archiv\p{L}*|Bulletin|Journal|Proceedings|Transactions|Zeitschrift)\s|\s\d+\s*(?:\(\d+\)\s*)?[,:]\s*\w*\d|^(?:\p{Lu}[\p{L}.'’-]*\s+){1,3}\p{Lu}[\p{L}'’-]+,/u;

function titleIn(behindNames: string): string | undefined {
  const title = STYLES.map((style) => style.exec(behindNames)?.[1]).find((found) => found !== undefined);
  return title === undefined || UNSURE.test(title) ? undefined : title;
}

/** Physicists put several works into one reference. Only the first one is read. */
function firstWork(tex: string): string {
  const [first] = tex.split(/;\s/);
  return findDoi(first!) !== undefined || findArxivId(first!) !== undefined ? first! : tex;
}

/** The arguments of a command, with everything inside their braces. */
const argumentsOf = (tex: string, command: string): string[] => [...tex.matchAll(new RegExp(command, "g"))].flatMap((found) => cutArgument(tex.slice(found.index + found[0].length), "{")[0] ?? []);

const SUFFIX = String.raw`(?:Jr|Sr|II|III|IV)\b\.?`;
const INITIALS = String.raw`(?:(?!${SUFFIX})\p{Lu}\p{Ll}?\.[\s-]*){1,5}`;
const SURNAME = String.raw`(?:\p{Ll}[\p{L}’']{0,4}\s+){0,3}\p{Lu}[\p{L}\p{M}’'-]+(?:\s(?!${SUFFIX})\p{Lu}[\p{L}\p{M}’'-]+){0,2}`;
const NAME = new RegExp(String.raw`(?:${INITIALS}${SURNAME}|${SURNAME}(?:,?\s${SUFFIX})?,\s*${INITIALS}(?=[,;:&\s]|$))`, "uy");
/** `Doe J`, `Doe JA` and `Doe J.`, too. */
const COMPACT_NAME = new RegExp(String.raw`${SURNAME},?\s+(?:${INITIALS}|\p{Lu}{1,3})(?=\s*(?:[,;:.&(]|and\b|et\b|\d))`, "uy");
const BEFORE_INITIALS = new RegExp(String.raw`,?\s+(?=(?:${INITIALS}|\p{Lu}{1,3})$)`, "u");
/** `Junior` is a surname as well, so what follows has to begin with initials and go on with a surname. */
const AFTER_NAME = new RegExp(String.raw`,?\s+(?:${SUFFIX}|Junior(?=,\s+${INITIALS}\p{Lu}\p{Ll}))`, "uy");
const BETWEEN = /\s*(?:[,;]\s*(?:and\s+|&\s*)?|\s(?:and|&)\s)\s*/y;
const ET_AL = /\s*,?\s*(?:and\s+)?et\s+al\b\.?/y;

const VOLUME = /^(?:\.:?((?:\s+\p{L}+\.?:?){0,6}))?,?\s+(?:vol\.?\s*)?(?:(\d{1,3}[a-z]?)(?=\s*[,:;(]|\s+\d|\.?$)|[\d(])/u;
/** `J. Chem. Phys. 12, 345` begins like a name, but goes on with a volume, or with nothing but abbreviations before the year. */
function isJournal(rest: string): boolean {
  const [found, run, volume] = VOLUME.exec(rest) ?? [];
  const words = (run ?? "").split(/\s+/).filter((word) => word !== "");
  return found !== undefined && (volume !== undefined || (words.length > 0 && words.every((word) => /\.:?$/.test(word) || word.length === 1)));
}

/** The names with initials that a reference begins with, and where they end. */
function leadingNames(text: string, pattern = NAME): { names: string[]; end: number } {
  const names: string[] = [];
  const read = (pattern: RegExp, at: number): string | undefined => { pattern.lastIndex = at; return pattern.exec(text)?.[0]; };
  let end = 0;
  for (let at = 0; ;) {
    const name = read(pattern, at);
    const isName = name?.includes(",") || /(?:\band|&)\s*$/.test(text.slice(Math.max(0, at - 5), at));
    if (name === undefined || (!isName && isJournal(text.slice(at + name.trimEnd().length, at + name.length + 100)))) return { names, end };
    names.push(name.trim());
    end = at + name.trimEnd().length;
    at = end += read(AFTER_NAME, end)?.length ?? 0;
    const others = read(ET_AL, at);
    if (others !== undefined) return { names: [...names, "others"], end: at + others.length };
    at += read(BETWEEN, at)?.length ?? 0;
  }
}

/** Whether a text holds names and nothing else. Without initials two names could be a name and a title, unless there is an `and`. */
function isListOfNames(text: string): boolean {
  const { names, end } = leadingNames(text);
  return names.length > 0 && /^\W*$/.test(text.slice(end)) ? true : namesIn(text).length > 0 && (!/[,;]\s*\S/.test(text) || /,?\s(?:and|&)\s[^,;]+[,;:.\s]*$/.test(text));
}

const isInitials = (part: string): boolean => new RegExp(`^${INITIALS}$`, "u").test(part);
const PERSON = /^(?:[\p{Lu}\p{Ll}][\p{L}\p{M}.’'-]*\s*){1,6}$/u;

/** A list of names in any order of their parts. Empty if anything in it does not look like a name. */
function namesIn(text: string): string[] {
  const truncated = /[\s,]+(?:and\s+)?(?:et\s+al\b\.?|others)[\s.,:]*$/;
  const parts = text.replace(/\s*\(\d{4}[a-z]?\)|[\s.,]+(?:19|20)\d\d[a-z]?(?=[\s.,:]*$)/, "").replace(truncated, "").replace(/(?:(?<!\p{Lu})\.)?[\s,:]*$/u, "").split(/\s*[,;]\s*(?:(?:and|&)\s+)?|\s+(?:and|&)\s+/).filter((part) => part !== "" && !new RegExp(`^${SUFFIX}$`).test(part));
  const names: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const [part, next] = [parts[i]!, parts[i + 1]];
    if (!PERSON.test(part)) return [];
    // `Klumpp, A. R.` throughout, or `Adrian, Tobias, Nina Boyarchenko`, where only the first one is turned round.
    const isTurned = next !== undefined && !isInitials(part) && (isInitials(next) || (i === 0 && /^\p{Lu}[\p{Ll}\p{M}-]+(?:\s\p{Lu}\.)*$/u.test(next)));
    names.push(isTurned ? `${part}, ${next}` : part);
    if (isTurned) i++;
  }
  return truncated.test(text) ? [...names, "others"] : names;
}
