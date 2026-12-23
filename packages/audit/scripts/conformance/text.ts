// SPDX-License-Identifier: AGPL-3.0-only

// Vectors for everything that reads text: canonical JSON, whitespace, places, numbers, the line grammar, linters, segments, whole sentences.

import type { AccessLevel, Anchor, TextStructure } from "@keraia/schema";
import { jcs, sha256 } from "../../../kernel/src/core/index.ts";
import { compareNumbers, extractionProblem, locate, numberTokens, parseBody, parseLine, segment, tidy, valueOf } from "../../../kernel/src/document/index.ts";
import { flatten } from "../../../kernel/src/document/fold.ts";
import { lintCitations, lintGlyphs, lintQuotes } from "../../../kernel/src/document/lint.ts";
import { recordedNumbers, unitDiffers } from "../../../kernel/src/document/numbers.ts";
import { maskTerms } from "../../../kernel/src/document/sentence.ts";
import { insideWord, isSpace } from "../../../kernel/src/document/text.ts";
import { locateValue } from "../../../kernel/src/document/value.ts";
import { isWhole, pointsBack, sentencesIn } from "../../../kernel/src/document/whole.ts";
import { type Files, pretty } from "./files.ts";

const attempt = <T>(compute: () => T): T | null => { try { return compute(); } catch { return null; } };

// ---- canonical JSON ----

/** JSON texts, written so that a reader of another language sees what this one would hide. */
const JSON_TEXTS = [
  "null", "true", "0", "-0", "1", "-1", "1.0", "1e3", "1E3", "10E-1", "0.1", "9007199254740991", "-9007199254740991", "9007199254740992", "9007199254740993", "1e400", "01", "+1",
  '""', '"a"', '"\\u0061"', '"/"', '"\\/"', '"\\u0000"', '"\\u0008\\t\\n\\u000b\\f\\r\\u001f"', '"\\u0009"', '"\u007f"', '"\\u007f"', '"\u0080"', '"\u2028\u2029"', '"\\u2028"', '"é"', '"e\\u0301"', '"\u{1d11e}"', '"\\ud834\\udd1e"', '"\\ud834"', '"\\udd1e\\ud834"', '"\\"\\\\"', '"\ufeff"', '"\ufffd"',
  "[]", "{}", "[ ]", "[1, 2]", "[1,2]", "[1,2,]", '{"b":1,"a":2}', '{"a":2,"b":1}', '{"a":1,"a":2}', '{"a":1,"a":1}', '{"":1," ":2}', '{"10":1,"2":2,"1":3}', '{"\\u0061":1}', '{"A":1,"_":2,"a":3}',
  '{"\u20ac":1,"\\r":2,"\ufb33":3,"1":4,"\u{1f600}":5,"\u0080":6,"\u00f6":7}', '{"\u{1f600}":1,"\ufb33":2}', '{"__proto__":1}', '{"a":{"d":1,"c":[{"z":null,"y":false}]}}', "NaN", "Infinity", "'a'", "", "1 2", " 1", "1\n",
  `${"[".repeat(100)}${"]".repeat(100)}`, `${"[".repeat(101)}${"]".repeat(101)}`,
];

const canonicalJson = () => ({
  about: "`json` is a text; `jcs` its canonical form, or null if the format has none for it. A line of a ledger is accepted only if it equals its own canonical form, byte for byte.",
  cases: JSON_TEXTS.map((json) => {
    const form = attempt(() => jcs(JSON.parse(json)));
    return { json, jcs: form, isCanonical: form === json, ...(form !== null && { sha256: sha256(form) }) };
  }),
});

// ---- whitespace and places ----

const TIDY = ["a  b", " a\tb\n", "a\u00a0\u2009b", "a\u200bb", "a\ufeffb", "\ufeffa", "a\u0085b", "a\u001cb", "a\u180eb", "a\u2028\u2029b", "\u3000a\u3000", "e\u0301a", "\u212b", "\ufb01", "", "\n\n", "x\u{1d11e} y"];

/** One text, many anchors. It has characters outside of the BMP, combining marks, a run of whitespace and no-break spaces in front of the interesting places. */
const PASSAGE = "\u{1d49c}n e\u0302tre: dense  retrieval\nimproves top-20 accuracy by 9%-19% over BM25, i.e. 2/3 of 10\u202f000 questions. Non-significant differences (p = 0.7) were not \u201cwell\u2010known\u201d; \ufb01ne-tuning helped in 7 of 8 settings and in 7 of 9 others. \u6211\u4eec\u8868\u660e\u68c0\u7d22\u6709\u7528\u3002 dense retrieval improves recall.";

const ANCHORS: Anchor[] = [
  { exact: "dense retrieval improves top-20" }, { exact: "dense retrieval improves" }, { exact: "  dense retrieval\nimproves top-20 " }, { exact: "Dense retrieval improves top-20" }, { exact: "accuracy by 9%-19%" }, { exact: "accuracy by 9%-19% over" }, { exact: "%-19% over BM25, i.e." },
  { exact: "top-20 accuracy" }, { exact: "accuracy" }, { exact: "significant differences (p = 0.7)" }, { exact: "Non-significant differences (p" }, { exact: "20 accuracy by 9%-19% over" }, { exact: "of 10 000 questions." }, { exact: "of 10 000" }, { exact: "2/3 of 10" }, { exact: "3 of 10\u202f000 questions" },
  { exact: "well-known \ufb01ne tuning" }, { exact: "\u201cwell\u2010known\u201d; \ufb01ne-tuning" }, { exact: "\u201cwell-known\u201d; \ufb01ne-tuning" }, { exact: "\u6211\u4eec\u8868\u660e\u68c0\u7d22\u6709\u7528\u3002" }, { exact: "\u8868\u660e\u68c0\u7d22\u6709\u7528\u3002 dense retrieval improves" }, { exact: "\u{1d49c}n \u00eatre: dense retrieval" }, { exact: "\u{1d49c}n e\u0302tre: dense retrieval" }, { exact: "n \u00eatre: dense retrieval" },
  { exact: "in 7 of 8 settings" }, { exact: "in 7 of" }, { exact: "retrieval improves" }, { exact: "" }, { exact: "a b c" }, { exact: "improves recall." }, { exact: "retrieval improves recall" },
  { start: "dense retrieval improves top", end: "7 of 8 settings" }, { start: "accuracy by 9%-19%", end: "questions. Non-significant" }, { start: "Non-significant differences", end: "accuracy by 9%-19%" }, { start: "fine-tuning helped in", end: "in 7 of" }, { start: "fine-tuning helped in", end: "9 others. \u6211" }, { start: "retrieval improves recall", end: "dense retrieval improves" }, { start: "Non-signif", end: "were not" }, { start: "over BM25, i.e.", end: "significant differences (p" },
];

const VALUES: [value: string, within?: Anchor][] = [
  ["9%-19%"], ["9%"], ["19%"], ["-19%"], ["9% - 19%"], ["2/3"], ["3"], ["10\u202f000"], ["10 000"], ["10000"], ["0.7"], ["= 0.7"], ["7"], ["8"], ["9"], ["7", { exact: "in 7 of 8 settings" }], ["7 of 8"], ["7", { exact: "in 7 of" }], ["BM25"], ["25"], ["dense"], [""], ["top-20"], ["20"], ["7", { start: "helped in 7", end: "of 9 others." }], ["7", { start: "settings and in", end: "of 9 others." }],
];

function places() {
  const text = PASSAGE.normalize("NFC");
  const chars = [...text];
  const tokens = numberTokens(chars);
  return {
    about: "Offsets count code points of `text`, from 0, the end excluded. `inside` lists every offset at which a cut would divide a word or a number.",
    whitespaceAndForm: TIDY.map((input) => ({ input, tidy: tidy(input) })),
    text, codePoints: chars.length, utf16Units: text.length, utf8Bytes: new TextEncoder().encode(text).length,
    inside: chars.flatMap((_, i) => (insideWord(chars, i) ? [i] : [])).join(" "),
    insideWithoutCompounds: chars.flatMap((_, i) => (insideWord(chars, i, false) ? [i] : [])).join(" "),
    anchors: ANCHORS.map((anchor) => { const found = locate(chars, anchor); return { anchor, ...(found.ok ? { span: found.span, words: chars.slice(found.span.start, found.span.end).join("") } : { reason: found.reason }) }; }),
    values: VALUES.map(([value, within]) => { const found = locateValue(chars, tokens, value, within); return { value, ...(within && { within }), ...(found.ok ? { span: found.span } : { reason: found.reason }) }; }),
  };
}

// ---- numbers ----

const WITH_NUMBERS = [
  "It gains 9%-19% in accuracy.", "between 9 - 19% and -3", "a drop of \u22123 points", "x <- 4 and x = -4", "the 2020-2021 season", "1,000 and 1000 and 1.000", "1, 900 documents", "5, 10, 900", "10 000 people", "10 050 people", "100 200 300", "10\u00a0000 people, 10\u202f000 people", "3.2 x 10^-5", "3.2 \u00d7 10\u207b\u2075", "3.2e-5", "3.2 \u00b7 10 -5", "10^6", "10\u2076 tokens", "2^10",
  ".5 and 0.5 and 5.", "v1.2.3", "1.5B parameters", "1.5 billion parameters", "175B", "5m", "Figure 2b", "5 M", "3 million euros", "$5", "US$ 5", "5 USD", "\u20ac 3.50", "USD 4 million", "5 ms", "5ms", "5 ms/token", "5 tokens/s", "12 kWh", "3 m^2", "3 m\u00b2", "3 s\u207b\u00b9", "3\u00d7", "3x faster", "3 \u00d7 3 kernel", "3-fold", "threefold", "twofold", "20 percent", "20 per cent", "20 percentage points", "20 pp", "many percent", "x% of them", "a percentage point", "two orders of magnitude",
  "\u22645 ms", "\u2264 5 ms", "< 0.001", "\u2248 7", "\u00b1 0.02", "0.85 \u00b1 0.02", "2/3 of them", "1/2/2020", "2 / 3", "\u00bd of it", "2\u00bd", "2 \u00bd hours", "9 tenths", "a third of them", "a third system", "one third", "two thirds", "the third of three", "third", "half", "half of them", "a half", "a quarter of", "three quarters",
  "twenty-one", "twenty one", "one hundred and five", "two hundred thousand", "five twenty", "two million", "a dozen", "dozens", "hundreds of", "three point five", "three point five million", "no one", "one another", "one of them", "one", "first", "fourth", "twenty-fifth", "fourty", "twentyfive", "minus five", "negative 5", "doubled", "tripling", "twice", "non-zero", "zero",
  "XIX", "World War II", "ML and CI", "CV", "IV", "X%", "Ch. IX and v", "iii", "xii of them", "xi patients", "xi is", "XLII", "MCMXC", "LXX", "Figure 8 and Eq. (6)", "10-6 m", "0. 95", "5 × 106 cells", "10, 000 and 16, 384 tokens", "1990s", "1990", "the '90s", "21st", "3D", "2nd", "CO2", "BM25", "GPT-4", "GPT-4o", "H\u2082O", "l9", "5O%", "O.5", "1O", "x\u00b2", "5\u00b2", "[12] shows", "a1b2", "\u0663\u0664 percent", "\u096b", "\u2466", "\u2168%", "1 900", "seven 5", "3 hundred", "10-year", "3-year-olds", "24/7", "50:50", "+5", "+/-5", "~5", "~ 5 km", "5 % of", "5\u2009%", "\u2030 5", "5\u2030", "10 \u00b0C", "10\u00b0", "3'", "0", "-0", "007", "1e5", "1E5", "1e+5", "1 e5", "nought", "sixty-four-thousand", "one half", "one-half", "7 of 8", "7 out of 8",
  "a couple of corpora", "the trio of them, one quartet", "a couple of hundred papers", "a couple was asked", "a score of corpora", "a score of large language models", "a score of 63.2%", "a score of the two models", "the score of models", "scores of all systems",
];

const RECORDED: [string, string | null][] = [["9", "%"], ["19", "%"], ["1,000", null], ["1000", null], ["0.5", "ms"], ["3.2e-5", null], ["twenty five", null], ["2/3", null], ["XIX", null], ["1.5B", null], ["5", "s"], ["5", "ms"], ["8", null]];
const COMPARED = ["9%", "9", "9 ms", "19 percent", "1000", "1,000", "1.000", "0.5", ".5", "0.50", "0.5 ms", "0.5 s", "3.2 \u00d7 10^-5", "0.000032", "25", "twenty-five", "two thirds", "0.67", "nineteen", "XIX", "1.5 billion", "1500000000", "5 ms", "5 h", "5", "eight", "8 %", "-9%", "+9%"];
const TOKENS = ["9", "1,000", "1000", "1.50", ".5", "3.2e-5", "175B", "2H", "3e400", "3e1000", "2/3", "4/6", "1 1/2", "2/0", "-9", "minus five", "twenty five", "one hundred five", "half", "a third", "twice", "threefold", "XIX", "IIX", "v", "iv", "BM25", "1990s", "^2", "_2", "1.2.3", "many", "dozen", "7 of 8"];
const TERMS = ["GPT-4", "top-5", "BM25", "C4"];
const MASKED = ["GPT-4 wins", "GPT-4-based", "GPT-4's", "GPT-4o", "GPT-4.5", "GPT-4%", "XGPT-4", "a GPT-4 points out", "top-5 accuracy of 5", "top-50", "the C4 corpus, C4!", "gpt-4"];

const numbers = () => ({
  about: "`tokens`: canonical text, unit, start and end of the numeral, start and end with everything that belongs to it. `recorded`: what `fragments.segmented` would hold for this text alone, rows of numbers included. `compared`: the problems of D-NUM with the numbers of `evidence`, and whether it has the flag `unit_differs`.",
  tokens: WITH_NUMBERS.map((text) => { const chars = [...text]; const tokens = numberTokens(chars); return { text, tokens: tokens.map(({ text, unit, start, end, from, to }) => [text, unit, start, end, from, to]), recorded: recordedNumbers(chars, tokens) }; }),
  values: Object.fromEntries(TOKENS.map((token) => [token, valueOf(token)?.map(String) ?? null])),
  evidence: RECORDED,
  compared: COMPARED.map((text) => ({ text, problems: compareNumbers(numberTokens([...text]), RECORDED).map(({ token, reason }) => [token.text, reason]), differs: unitDiffers(numberTokens([...text]), RECORDED) })),
  glossary: TERMS,
  masked: MASKED.map((text) => ({ text, masked: maskTerms([...text], TERMS).join("") })),
});

// ---- lines ----

const LINES = [
  "Dense retrieval helps.", "{a} Dense retrieval helps.", "{p} It helps [[e:k3f9m]].", "It helps [[e:k3f9m]].", "It helps [[e:k3f9m \"dense retrieval improves\"]] and [[e:m4d8t]].", "{q} [[e:k3f9m \"Dense retrieval improves accuracy.\"]]", "{q} They report that [[e:k3f9m]].", "{q} [[e:k3f9m \"a b c\"]] [[e:k3f9m \"a b c\"]]", "{q} It [[e:k3f9m = \"5\"]].",
  "It gains [[e:k3f9m = \"9%-19%\"]] here.", "It gains [[e:k3f9m = \"7\" in \"in 7 of 8 settings\"]] here.", "It gains [[e:k3f9m = \"7\" in \"in 7 of\" \u2026 \"8 settings\"]] here.", "It [[e:k3f9m \"first words of it\" ... \"last words of it\"]].", "It [[e:k3f9m \"first words of it\"\u2026\"last words of it\"]].", "It [[e:k3f9m \"say \\\"yes\\\" to it\"]].", "It [[e:k3f9m \"a \\n b c d\"]].",
  "{n q:7xk2p,q:m4d8t} retrieval for chemistry exams", "{n q:7xk2p,q:7xk2p} a topic.", "{n} a topic", "{n c:7xk2p} a topic", "{n q:7xk2p, q:m4d8t} a topic", "{n q:7xk2p} one. two", "{i c:p2v8n,c:t5r1x} The gain should carry over.", "{i c:p2v8n} It [[e:k3f9m]].", "{i} It.", "{q x} It", "{x} It.", "{q}It", "{ q} It", "{}", "It says {q} here.", "{p} No marker.",
  "It helps [[e:k3f9l]].", "It helps [[q:k3f9m]].", "It helps [[e:K3F9M]].", "It helps [[e:k3f9m ]].", "It helps [[ e:k3f9m]].", "It helps [[e:k3f9m \u201ca b c\u201d]].", "It helps [[e:k3f9m \"\"]].", "It helps [[e:k3f9m = \"5\" \u2026 \"6\"]].", "It helps [[e:k3f9m \"a b c\" in \"d e f\"]].", "It helps ]] here.", "It helps [[ here.", "[[e:k3f9m]]", "...", "", " \u00a0 ", "A  double\u00a0 space\t.", "e\u0301te\u0301.", "a\nb", "\ud800", "x".repeat(5000), "x".repeat(5001),
];

const BODIES = ["a.\nb.\n\nc.", "\n\na.\r\nb.\r\n \t\r\nc.", "a.\rb.", "", "a.\n\u00a0\nb."];

const lines = () => ({
  about: "The grammar of `cm@1` alone. A line that it accepts can still be refused, because of its handles or because it is no whole sentence.",
  lines: LINES.map((line) => { const parsed = parseLine(line); return { line: line.length > 200 ? { repeat: "x", times: line.length } : line, ...(parsed.ok ? { parsed: line.length > 200 ? { ...parsed.line, content: "one text" } : parsed.line } : { reason: parsed.reason }) }; }),
  bodies: BODIES.map((body) => ({ body, lines: parseBody(body) })),
});

// ---- linters ----

const CITING = [
  "As shown in [12].", "in [Kar20]", "the interval [0.5, 0.9]", "the token [CLS]", "[sic]", "(2020)", "(Smith, 2020)", "(see Smith et al., 2020)", "(n = 2020)", "Smith and Jones, 2020", "Smith 2020", "In March 2020", "WMT 2014", "Since 2020", "Smith's 2020 paper", "a 2020 paper by Smith", "Smith (in press)", "word\u00b9\u00b2", "10\u00b2", "log\u00b2", "smith2020dense", "W2741809807", "P18-1001", "e:k3f9m", "10.1234/abc", "10 . 1234 / abc", "doi", "https://example.org", "www.example.org", "example.org", "arXiv:2004.04906", "2004.04906", "2004.04906v2", "1234.5678", "hep-th/9901001", "PMID 123", "ISBN 3", "ibid.", "ref. 3", "references 3 and 4", "\\cite{x}", "cite{x}", "@smith2020", "2020.emnlp-main.550", "conf/emnlp/Kar20",
  "Smith et al. found", "Karpukhin et al. found", "Karpukhin and colleagues", "and colleagues", "Karpukhin argues that", "Smith argues that", "Hidden states are", "As Smith shows, it", "while Llama shows it", "according to Smith", "According to Karpukhin", "the study by Smith", "the work of J. Karpukhin", "Smith's paper", "Smith's team", "confirmed by Wilcoxon tests", "confirmed by Smith.", "cf. Smith", "see Smith", "See also Karpukhin.", "Dr. Smith", "O'Brien claims that", "van der Berg claims that", "Karpukhin and Smith argue that",
  "(open", "close)", "[a (b] c)", "{a}", "Smi\u0442h 2020", "\uff08Smith, 2020\uff09", "Alzheimer's disease", "We argue that", "This shows that",
];
const AUTHORS = ["Karpukhin", "O'Brien", "van der Berg"];
/** An authorial statement has nothing to cite, so it may not name a work either. */
const NAMING = ["the BERT paper", "The original Transformer paper shows it.", "a 2019 Nature paper", "one 2020 study", "the paper of this group", "the BERT model", "Smith 2020"];
const QUOTING = ["say \"dense\"", "\u201cdense\u201d", "\u00abdense\u00bb", "don't", "models' outputs", "models' and users' outputs", "'dense'", "O'Brien", "say'dense", "rock 'n' roll", "5'", "5\u2032", "x\u2032", "word\u2032", "\u2032word", "<<a>>", ",,a", "<dense retrieval wins>", "\u27e8x, y\u27e9", "\u226aword\u226b", "a \u226a b", "`code`", "its' ", "1990's", "l'homme", "\u02bcword"];
const MARKING = ["\u2713", "\u2717 no", "\u26a0", "\u{1f7e2}", "[verified (D)]", "(verified by the kernel)", "(unverified)", "verified", "(verified results)", "[accepted unverified]", "a\u200bb", "a\u202eb", "a\u00adb", "\ufeffa", "\u0007", "\ufffd", "a\ufe0f", "na\u00efve", "\u0436", "\u03b1", "m\u043edel", "\u2464", "\u2168", "\u00bd", "\u{1d49c}", "\u{1f600}", "\u2603", "\u0153uvre", "\u6211", "\u3164", "5\u00b0", "\u2212"];

const linters = () => ({
  about: "Findings as [reason, start, end] in code points. `authors` are the family names of the works that the claim cites, for `citations`. `authorial`: D-LINT-CITE of an authorial claim, which cites nothing.",
  authors: AUTHORS,
  citations: CITING.map((text) => ({ text, found: lintCitations([...text], AUTHORS).map(({ reason, start, end }) => [reason, start, end]) })),
  authorial: NAMING.map((text) => ({ text, found: lintCitations([...text], [], true).map(({ reason, start, end }) => [reason, start, end]) })),
  quotations: QUOTING.map((text) => ({ text, en: lintQuotes([...text], "en").map(({ reason, start, end }) => [reason, start, end]), fr: lintQuotes([...text], "fr").map(({ reason, start, end }) => [reason, start, end]) })),
  marks: MARKING.map((text) => ({ text, en: lintGlyphs([...text], "en").map(({ reason, start, end }) => [reason, start, end]), de: lintGlyphs([...text], "de").map(({ reason, start, end }) => [reason, start, end]) })),
  folded: [...CITING, ...QUOTING, ...MARKING].filter((text) => flatten([...text]) !== text).map((text) => ({ text, folded: flatten([...text]) })),
});

// ---- segments ----

const word = (count: number, one = "retrieval ") => one.repeat(count).trim();
function segments() {
  const parts = ["Abstract", `Short one. ${word(12)}.`, `${word(30)}. ${word(30)}. ${word(70)}. Fig. 3 shows ${word(30)}.`, `A long word: ${"x".repeat(1300)} end.`, `Numbers up to 10 000 ${word(118)} 10\u202f000 ${word(20)}.`, "Tail.", "References", "[1] A. Author. A title. 2020.", "\u{1d49c} last line."];
  const text = parts.join("\n\n");
  const at = (part: string) => [...text.slice(0, text.indexOf(part))].length;
  const end = [...text].length;
  const structure: TextStructure = {
    pages: [[0, at(parts[3]!)], [at(parts[3]!), end]],
    sections: [{ start: 0, end: at(parts[2]!), label: "Abstract", kind: "abstract" }, { start: at(parts[2]!), end: at(parts[5]!), label: "1 Introduction", kind: "introduction" }],
    references: [at("References"), at(parts[8]!)], citations: [[at("Fig. 3"), at("Fig. 3") + 6]],
  };
  const same = { pages: [], sections: [], references: null, citations: [] } satisfies TextStructure;
  const headed = "1.2 Results of 10 runs\n\nThe 1.2 in the text counts. XIV of them, too.\n\nIV. Limits of 3 kinds\n\nNone.";
  const limits = [...headed.slice(0, headed.indexOf("IV. "))].length;
  const heads: TextStructure = { ...same, sections: [{ start: 0, end: limits, label: `Results ${"\u{1d49c}".repeat(93)}`, kind: "results" }, { start: limits, end: [...headed].length, label: "\u{1d49c}".repeat(100), kind: "discussion" }] };
  const cases: { access: AccessLevel; text: string; structure: TextStructure }[] = [
    { access: "full_text", text, structure }, { access: "abstract", text, structure: same }, { access: "metadata", text: ` ${text}\n`, structure: same }, { access: "full_text", text: headed, structure: heads }, { access: "full_text", text: " \n", structure: same },
  ];
  const labelled = (label: string) => ({ text: "ab", ...same, sections: [{ start: 0, end: 2, label, kind: "other" as const }] });
  return {
    about: "`segment@1`. Every fragment is as in `fragments.segmented`, without its ID. `problems`: which results of an extraction may be used at all.",
    cases: cases.map((one) => ({ ...one, fragments: segment(one.text, one.structure, one.access) })),
    problems: [
      { text: "a", ...same }, { text: "a\tb", ...same }, { text: "a\u0301", ...same }, { text: "a", ...same, pages: [[0, 2]] }, { text: "ab", ...same, pages: [[0, 2], [1, 2]] }, { text: "ab", ...same, references: [1, 0] }, { text: "ab", ...same, citations: [[1, 2], [0, 1]] },
      labelled("A"), labelled("A\nB"), labelled("a\u0301"),
    ].map((input) => ({ input, usable: extractionProblem(input as { text: string } & TextStructure) === null })),
  };
}

// ---- whole sentences ----

function sentences() {
  const texts: { text: string; structure?: Partial<TextStructure> }[] = [
    { text: "It wins. Does it? We say so!\nIt is new." }, { text: "We tried it. it wins. 5 of them. Yes." }, { text: "We tried it.³ It wins.[1, 2] We like it.* So be it.†" },
    { text: "Smith et al. tried it in the U.S. It wins, cf. Fig. 2. J. Doe did it on Yahoo! Answers. It took 5 ms. We like it." }, { text: "It is new... It wins. It is […] It wins. It is (?) It wins." },
    { text: "It wins (Ji et al., 2023). It is so in Fig. 5. See Eqs. (5) and (6). We follow Ji et al. [12]. It is new. It took 5 sec. 2. It is old.³,⁴ Myth. It loses. “Why?”, They ask." }, { text: "ჩვენ ვცადეთ. ის იმარჯვებს. ჩვენ ვიცით, რომ ის ახალია." },
    { text: "Hypothesis 1. It wins. Myth. It loses.³ Why? It is new.\n\n2. It is old." }, { text: "They wrote: “It is new. It wins.” We doubt it (they do not. They like it.) \"It is so.\" We go on." }, { text: "a) It is new. b) It wins [3]. It holds for [0, 1). It ends." },
    { text: "我们试过了。它赢了。「它是新的。」我们喜欢它。" }, { text: "हमने कोशिश की। यह जीतता है।" }, { text: "  It wins.\u00a0 It is new. \n" },
    { text: "It is new. We found no evidence that\n\n¹ The code is free.\n\nBERT wins. It is old." }, { text: "It is new. We know that\n\nit wins in small letters.\n\nBERT wins. It is old." },
    { text: "We found no evidence that\n\nIt has numbers.\n\nIt is long.\n\nBERT wins.", structure: { pages: [[0, 27], [27, 44], [44, 67]] } },
    { text: "We doubt that\n\n4 Results\n\nIt wins. We say\n\nBERT wins.\n\nLimits: It is slow.", structure: { sections: [{ start: 0, end: 15, label: "A", kind: "other" }, { start: 15, end: 54, label: "4 Results", kind: "results" }, { start: 54, end: 73, label: "Limits", kind: "discussion" }] } },
  ];
  return {
    about: "A.5: `whole` has all ranges [start, end) that begin and end with something else than space and consist of whole sentences. `count`: `sentences` of the text. `back`: whether D-ANCHOR has the flag `points_back` for a quotation with this text.",
    count: [
      "", "It wins", "It wins. We like it.\nDo we?! We do (often.) Yes, we do\u2026", "It wins \ufffc. We like it. \ufffc", "It gains 3.5 points. It is new: we like it; it is ours.", "E. T. A. Hoffmann and J. Smith wrote it, cf. Fig. 2 vs. Fig. 3, e.g. in the U.S. Army.",
      "It wins in part A. It loses in group B. We saw it with J. Smith.", "\u5b83\u8d62\u4e86\u3002\uff08\u5b83\u662f\u65b0\u7684\u3002\uff09\u6211\u4eec\u559c\u6b22\u5b83\u3002", "It wins. it loses. 5 of them. We go.",
    ].map((text) => ({ text, sentences: sentencesIn([...text]) })),
    back: [
      "It wins.", "it\u2019s new.", "However, it wins.", "However it wins.", "We do not know why it helps.", "In all of them it wins.", "Both win.", "Both A and B win.", "It is known that both win.", "It is the best that we have.", "This is new.", "This paper is new.",
      "In this work both win.", "Those win.", "Those who win are new.", "Instead of BM25 we use it.", "Instead we use it.", "So far it wins.", "So it wins.", "That is new.", "We know that it wins.", "\u00a0 These\nwin.", "A system wins, but it is slow.", "Itself wins.",
    ].map((quote) => ({ quote, back: pointsBack(quote) })),
    cases: texts.map(({ text, structure }) => {
      const [chars, full]: [string[], TextStructure] = [[...text], { pages: [], sections: [], references: null, citations: [], ...structure }];
      const edges = chars.flatMap((c, i) => (isSpace(c) ? [] : [i]));
      return { text, structure: full, whole: edges.flatMap((start) => edges.filter((last) => last >= start && isWhole(chars, full, start, last + 1)).map((last) => [start, last + 1])) };
    }),
  };
}

export const textVectors = (): Files => new Map([
  ["vectors/jcs.json", pretty(canonicalJson())], ["vectors/places.json", pretty(places())], ["vectors/numbers.json", pretty(numbers())], ["vectors/lines.json", pretty(lines())],
  ["vectors/linters.json", pretty(linters())], ["vectors/segments.json", pretty(segments())], ["vectors/sentences.json", pretty(sentences())],
]);
