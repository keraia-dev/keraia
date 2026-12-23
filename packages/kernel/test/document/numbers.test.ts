// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type NumberToken, compareNumbers, numberRows, numberTokens, recordedNumbers, valueOf } from "../../src/document/numbers.ts";
import { maskTerms } from "../../src/document/sentence.ts";
import { forAll } from "../support/random.ts";

const tokens = (text: string) => numberTokens([...text]).map(({ text, unit }) => (unit === null ? text : `${text} [${unit}]`));
/** What D-NUM says about a sentence, given the text of the evidence. */
const verdict = (claim: string, evidence: string) => {
  const chars = [...claim];
  const found = numberTokens(chars);
  return compareNumbers([...found, ...numberRows(chars, found)], recordedNumbers([...evidence]))[0]?.reason ?? "pass";
};

describe("number tokens", () => {
  const cases: [text: string, expected: string[]][] = [
    // spec 6.4
    ["by 9%-19% in top-20 accuracy", ["9 [%]", "19 [%]", "20"]],
    ["1,000 and 1000 differ", ["1,000", "1000"]],
    ["a change of -5%, (−0.3) and =-2", ["-5 [%]", "-0.3", "-2"]],
    ["a change of +5%, (+0.3), ≥-3, > −2 and <+$1; 2+3, x <- 4", ["5 [%]", "0.3", "-3", "-2", "1 [USD]", "2", "3", "4"]],
    ["10\u202f000 and 1\u00a0234 items", ["10000", "1234"]],
    ["GPT-4 with 7B and 175B parameters, 10K steps", ["4", "7B", "175B", "10K"]],
    // exponents: the power belongs to the number, however it is written
    ["1e-5, 3.2 × 10⁻⁵, 3.2x10^-5, 3.2·10^{-5} and 10^6", ["1e-5", "3.2e-5", "3.2e-5", "3.2e-5", "10^6"]],
    ["a loss of 3.2 × 10−5 after extraction from a PDF", ["3.2e-5"]],
    ["3 × 3 kernels, R² = 0.85, CO₂", ["3", "3", "^2", "0.85", "_2"]],
    ["p < .05 and v3.1.4", [".05", "v3.1.4"]],
    ["10 ^ 6 and 3.2 × 10 −5, 9·5 points", ["10^6", "3.2e-5", "9·5 [%]"]],
    // thousands with plain spaces: a group with a leading zero is no number of its own
    ["10 000 pairs, 21 015 324 passages; columns 100 200 300", ["10000", "21015324", "100", "200", "300"]],
    // one number or two columns of a table: nobody can tell, so it is kept as it stands
    ["4 686 lines, 7 471 104 states, $5 714; 123 456 patients", ["4 686", "7 471 104", "5 714 [USD]", "123 456"]],
    ["base 12 768 12 3072, 9% 5 128, 512 768\n1 024", ["12", "768", "12", "3072", "9 [%]", "5", "128", "512", "768", "1024"]],
    ["70 μM (3910, 19 551 and 39 102 ng/mL)", ["70 [uM]", "3910", "19 551", "39 102 [ng/mL]"]],
    ["0 100\n200\n300 Iterations, 50 100 150 200 250 m", ["0", "100", "200", "300", "50", "100", "150", "200", "250 [m]"]],
    ["Llama 3 405B, 1 234.5 kg, 2024 500 runs, 4 6860", ["3", "405B", "1", "234.5 [kg]", "2024", "500", "4", "6860"]],
    // a run of whitespace is one space, as in the document that is printed
    ["twenty  five, 10  000 pairs, 9 \n % of it, 5  \u00a0ms and two\n  thirds", ["twenty five", "10000", "9 [%]", "5 [ms]", "two thirds"]],
    // a dash is a sign, unless it joins two numbers
    ["–9%, negative 9 points, 9 - 19%, 5 ms - 10 ms, 0.5 -0.3, a gain – 19%", ["-9 [%]", "-9 [%]", "9 [%]", "19 [%]", "5 [ms]", "10 [ms]", "0.5", "-0.3", "19 [%]"]],
    ["- 5% at first", ["-5 [%]"]], ["9 - 19%", ["9 [%]", "19 [%]"]], ["9 points (- 3%), 5 ms, by - 4%", ["9 [%]", "-3 [%]", "5 [ms]", "-4 [%]"]], ["- $ 5, -$5", ["-5 [USD]", "-5 [USD]"]],
    // fractions
    ["2 ½ times; 2.5 thirds, 2.5/3; 1990sec, 1990sx", ["2 1/2 [x]", "2.5", "2.5", "3", "1990 [s]", "1990sx"]],
    ["10¹⁰, x₀ and x₉; 12³, 2019³ and 100²", ["10^10", "_0", "_9", "12^3", "2019", "^3", "100", "^2"]],
    ["2/3 million, 3.5a and 1.5b, 1995s, 2.5 1/2, 2,½", ["2/3 million", "3.5", "1.5", "1995 [s]", "2.5", "1/2", "2", "1/2"]],
    ["minus -5 points, fiveж, 5 half-hour sessions, an eighth of it, a mere quarter, a full third, a quarter mile, a half system", ["-5 [%]", "5", "half [h]", "a eighth", "a quarter", "a third", "a quarter", "a half"]],
    ["2/3 of it, ½ and 1½", ["2/3", "1/2", "1 1/2"]],
    ["5 / 9 of it, 9 tenths, 2 thirds, 1 half; 5 / 10 / 20 shots", ["5/9", "9/10", "2/3", "1/2", "5", "10", "20"]],
    ["2 1/2 times, 2-1/2, 2 and 1/2, 2 and a half, 1 and three quarters; 2 and 5/2, 9-1/2/3, no. 165-01/503", ["2 1/2 [x]", "2 1/2", "2 1/2", "2 1/2", "1 3/4", "2", "5/2", "9", "1", "2", "3", "165", "01/503"]],
    ["two and a third system, two and three halves, two and a and", ["two", "two", "three halves", "two"]],
    ["five,hundred or six/hundred", ["five", "hundred", "six", "hundred"]],
    ["two and a half times, one hundred and one half, five and two thirds, five and half", ["two and a half [x]", "one hundred and one half", "five and two thirds", "five", "half"]],
    ["10**5, 3 x 10 ** 5, 100^2, 10 to the power of 5, 2 raised to the power 9", ["10^5", "3e5", "100^2", "10^5", "2^9"]],
    // other digits are read by their value
    ["١٩٪ and １９% and 𝟏𝟗%", ["19 [%]", "19 [%]", "19 [%]"]],
    // words
    ["twenty-five percent of two hundred thousand", ["twenty five [%]", "two hundred thousand"]],
    ["Nineteen of one hundred and five", ["nineteen", "one hundred five"]],
    ["two thirds, a quarter, a fifth of, one-half", ["two thirds", "a quarter", "a fifth", "one half"]],
    ["twice as fast, threefold, tenfold, doubled, halved", ["twice [x]", "threefold [x]", "tenfold [x]", "doubled [x]", "halved"]],
    ["three point five million", ["three point five million"]],
    ["a dozen fifth graders", ["dozen", "fifth"]],
    ["minus five degrees", ["minus five [deg]"]],
    ["cut by a third, a fifth as large, a mere quarter of it, the top third of it", ["a third", "a fifth", "a quarter", "a third"]],
    ["a third system, the third of three, in a second", ["three"]],
    ["quintupled, trebling, octuples, fortyfold", ["quintupled [x]", "trebling [x]", "octuples [x]", "fortyfold [x]"]],
    ["nought point five, a billionth of it, twenty–five, twenty—five", ["nought point five", "a billionth", "twenty five", "twenty five"]],
    // written wrongly, but understood by every reader; kept as written, so only the same spelling matches
    ["twentyfive, fivehundred, twothirds and fourty", ["twentyfive", "fivehundred", "twothirds", "fourty"]],
    ["3.5 billion, 3 million, 12 thousand", ["3.5B", "3M", "12K"]],
    ["3 quadrillion, 5 lakh, 2 crore, 3 mn, 4 bn, 5 tn", ["3e15", "5e5", "2e7", "3M", "4B", "5T"]],
    // parts of a document are names, like BM25
    ["Figure 8 of 9, table 3, Figs. 2 and 5, Section 5.4, Eq. (6), Theorem 2.1, Appendix B.2, Algorithm 1b", ["Figure 8", "9", "table 3", "Figs. 2", "5", "Section 5.4", "Eq. (6)", "Theorem 2.1", "Appendix B.2", "Algorithm 1b"]],
    ["5 sec 10 frames, 3 tables 4x, 2 pages, a figure of 7, unstable 5", ["5 [s]", "10", "3", "4 [x]", "2", "7", "5"]],
    // a share takes in what it is a share of: "half a million" holds no million
    ["half a million, a quarter of a million, two-thirds of a billion, half-dozen, 1 1/2 million, ½ a million, 2/3 million, one and a half thousand, ten and a third million", ["half million", "a quarter million", "two thirds billion", "half dozen", "1 1/2 million", "1/2 million", "2/3 million", "one and a half thousand", "ten and a third million"]],
    ["half a percent, a tenth of one percent, a quarter of 1%, 9 tenths of a percent, half an hour, half of one group", ["half [%]", "a tenth [%]", "a quarter [%]", "9/10 [%]", "half [h]", "half", "one"]],
    ["an hour and a half, 2 days and a quarter, two hours and a half of them, 5 ms and a half million", ["one and a half [h]", "2 1/4 [day]", "two [h]", "a half", "5 [ms]", "a half million"]],
    ["three and three-quarter hours, two and three fifth graders", ["three and three quarter [h]", "two", "three", "fifth"]],
    // without an exact value: compared as it is written
    ["A few hundred, several  thousand, tens of thousands, hundreds, a multi-million grant, in their fifties", ["few hundred", "several thousand", "tens of thousands", "hundreds", "multi million", "fifties"]],
    ["two dozen, 5 dozen, a dozen five-minute talks", ["two dozen", "5 dozen", "dozen", "five [min]"]],
    ["in their 20s, the '90s and mid-30s; after 30s, with this 30s limit and their 45s limit", ["20s", "90s", "30s", "30 [s]", "30 [s]", "45 [s]"]], ["'90s", ["90s"]],
    // an ordinal belongs to the number before it, unless it belongs to the word after it
    ["twenty-fifth, one hundred and fifth, three hundred thirtieth, two-hundredth, hundred and first", ["twenty fifth", "one hundred fifth", "three hundred thirtieth", "two hundredth", "hundred first"]],
    ["one hundred first-year students, twenty fifth-graders, one third-party tool, a one-third-size model", ["one hundred", "twenty", "fifth", "one", "one third"]],
    // the first number of a range has the unit of the last; whether it has its magnitude nobody can tell
    ["a two-third majority, three-quarter million, thirty-second clips", ["two third", "three quarter million", "thirty second"]],
    ["5- to 10-fold, two- to threefold; between $2 and $3 million", ["5 [x]", "10 [x]", "two [x]", "threefold [x]", "2-3M [USD]", "3M [USD]"]],
    ["5 to 10 ms, 2 or 3 days, 12.5 ± 0.3 ms, 10 to 5 ms, $5-10", ["5 [ms]", "10 [ms]", "2 [day]", "3 [day]", "12.5 [ms]", "0.3 [ms]", "10", "5 [ms]", "5 [USD]", "10"]],
    ["2-3 million, between 2 and 3 × 10^5, two to three hundred thousand; 2 million to 3 million, in 2019 and 3 million, 0.1 to 1e-3", ["2-3M", "3M", "2-3e5", "3e5", "two-three hundred thousand", "three hundred thousand", "2M", "3M", "2019", "3M", "0.1", "1e-3"]],
    ["$2-3 million, 5 million ± 2 million, zero to hundred percent, half to two thirds of a million", ["2-3M [USD]", "3M", "5M", "2M", "zero [%]", "hundred [%]", "half-two thirds million", "two thirds million"]],
    ["0.85 ± 0.02 and twenty-five percent, 5 and 10 ms, GPT-4-32k, Llama 3-8B, about 3-8B parameters, About 2 to 3 million", ["0.85", "0.02", "twenty five [%]", "5", "10 [ms]", "4", "32K", "3", "8B", "3-8B", "8B", "2-3M", "3M"]],
    ["+2/3 and -2/3, 10⁰ and 5⁰⁷, a nine point font, in twenty and three cases, two thousand million", ["2/3", "-2/3", "10^0", "5^7", "nine [%]", "twenty", "three", "two thousand", "million"]],
    // where the next number has nothing to do with the one before
    ["two plus a half, two or three quarters, three point one ten", ["two", "a half", "two", "three quarters", "three point one", "ten"]],
    ["twenty ten-minute talks, a million thousand-word texts, two hundred hundred-page books, a thousand hundred-page ones, twenty zero-shot tasks", ["twenty", "ten [min]", "million", "thousand", "two hundred", "hundred", "thousand", "hundred", "twenty", "zero"]],
    ["two thousand five thousand-word texts, a hundred hundred-dollar bills", ["two thousand five", "thousand", "hundred", "hundred [USD]"]],
    ["two thousand five million-dollar grants, one third of them, one quarter-mile run, two and two halves, 10^3 million", ["two thousand five", "million [USD]", "one third", "one quarter", "two", "two halves", "10^3M"]],
    // words that only look like numbers
    ["no one, one another, one of them; first, second and third", []],
    ["someone alone, often, tenant, height, weighted, ones, oneself, non-zero", []],
    ["the 1990s", ["1990s"]],
    // Roman numerals
    ["Phase III of XIX trials", ["III", "XIX"]],
    ["ML, CI, MIX, CD, I, V and X are abbreviations", []],
    ["a gain of V percent, of mm %, of xix points and of XL%", ["V [%]", "mm [%]", "xix [%]", "XL [%]"]],
    ["xii participants, xi patients, MMXX, LXX and XLIV cases", ["xii", "xi", "MMXX", "LXX", "XLIV"]],
    ["(ii) train and (iii) test, iv infusion, xi is small, part iii.", []],
    // letters that stand in for digits
    ["5O% and l9% and O.5 and 1l", ["5O [%]", "l9 [%]", "O.5", "1l"]],
    ["1,,OOO people, 1..5O of them, 1,O5O,5OO and 2.,l", ["1,,OOO", "1", "5O", "1,O5O,5OO", "2.,l"]],
    // digits of a name are not a number that somebody measured: the name is compared as a whole
    ["BM25, CO2, o1, l2 and I3 are names, 3D and 21st too", ["BM25", "CO2", "o1", "l2", "I3", "3D", "21st"]],
    // whatever stands before a percent sign is meant as a number, even if nobody here can read it
    ["Ⅸ%, 9_%, 5∅%, 9\\%, many percent, a percentage point", ["Ⅸ [%]", "9", "_ [%]", "5O [%]", "9", "\\ [%]", "many [%]", "a [%]"]],
    // words for a group count before "of", and a score only as twenty of something
    ["a couple of corpora, the trio of them, one quartet of models and a couple of hundred papers", ["couple", "trio", "one", "quartet", "couple of hundred"]],
    ["a score of corpora, a score of large language models and a score of people", ["score", "score", "score"]],
    ["a score of 63.2%, of zero, a score of at least ninety points, a score of the two models, the score of models, a similarity score of sentences", ["63.2 [%]", "zero", "ninety [%]", "two"]],
    ["a score of accuracy, a score of success, a score of sentiment analysis, scores of all systems; a couple was asked, the trio won", []],
    ["accuracy (%), given in percent", []],
    ["an order of magnitude, two orders of magnitude", ["an [oom]", "two [oom]"]],
  ];
  for (const [text, expected] of cases) test(text, () => assert.deepEqual(tokens(text), expected));

  test("units: a closed dictionary, directly after the number", () => {
    const text = "3 ms, 3ms, 5 minutes, 2-day, 40 °C, 5 km/h, 3 GB, 10 kHz, 3x, 3×, 3-fold, 3 times, 5 percentage points, 5 pp, $5, 5 USD, €3 million, 12 µm, 12 μm, 5 m², 5 MiB";
    assert.deepEqual(tokens(text), [
      "3 [ms]", "3 [ms]", "5 [min]", "2 [day]", "40 [°C]", "5 [km/h]", "3 [GB]", "10 [kHz]", "3 [x]", "3 [x]", "3 [x]", "3 [x]", "5 [%]", "5 [%]", "5 [USD]", "5 [USD]", "3M [EUR]", "12 [um]", "12 [um]", "5 [m^2]", "5 [MiB]",
    ]);
    assert.deepEqual(tokens("5 ms/token, 3 days/week, 5‰, 5 basis points, 5 bps, 3 full months, 9%better"), ["5 [ms/token]", "3 [day/week]", "5 [permille]", "5 [bp]", "5 [bp]", "3 [month]", "9 [%]"]);
    // ambiguous symbols and counted nouns have no unit
    assert.deepEqual(tokens("5 K, 5 M, 12 participants, 5 A, 3 min-max, 7 monthly"), ["5", "5", "12", "5", "3 [min]", "7"]);
  });

  test("positions count code points and cover the numeral, and the whole expression", () => {
    const [token] = numberTokens([..."😀 costs ≈ $3 million now"]) as [NumberToken];
    assert.deepEqual([token.start, token.end, token.from, token.to], [11, 20, 8, 20]);
    const [percent] = numberTokens([..."up by 9 % here"]) as [NumberToken];
    assert.deepEqual([percent.start, percent.end, percent.from, percent.to], [6, 7, 6, 9]);
    for (const text of ["$5", "≥5 ms", "'90s", "5 to 10 ms"]) assert.deepEqual([numberTokens([...text])[0]!.from, numberTokens([...text])[0]!.to], [text === "'90s" ? 1 : 0, text.length], `${text}: from the first to the last character`);
  });
});

describe("comparing numbers", () => {
  const cases: [claim: string, evidence: string, expected: string][] = [
    ["by 9 to 19 points in top-20 accuracy", "largely by 9%-19% absolute in terms of top-20 passage retrieval accuracy", "pass"],
    ["by 9 to 18 points", "by 9%-19%", "number_missing"],
    ["3 months", "3 days", "unit_conflict"],
    ["3 months", "3 days; then 3 of them", "pass"],
    ["3 months", "3 days or 3 months", "pass"],
    ["3 of them", "3 days", "pass"],
    ["1000 items", "1,000 items", "number_missing"],
    ["a couple of corpora", "two corpora", "pass"],
    ["a couple of corpora", "three corpora", "number_missing"],
    ["20 corpora", "a score of corpora", "pass"],
    ["a score of corpora", "The F1 score of our corpora", "number_missing"],
    // words and digits meet in their value
    ["twelve participants", "12 participants", "pass"],
    ["12 participants", "Twelve participants", "pass"],
    ["twenty-five models", "20 models and 5 people", "number_missing"],
    ["two hundred thousand items", "200,000 items", "pass"],
    ["nineteen percent", "19%", "pass"],
    ["nineteen percent", "19 ms", "unit_conflict"],
    ["half of them", "0.5 of them", "pass"],
    ["half of them", "50% of them", "number_missing"],
    ["it doubled", "it grew by 2×", "pass"],
    ["it tripled", "it grew by 2×", "number_missing"],
    ["XIX points", "9 points", "number_missing"],
    // a magnitude or an exponent cannot be dropped, added or exchanged
    ["3 billion", "3 million", "number_missing"],
    ["3 million", "3 samples", "number_missing"],
    ["3 samples", "3 million", "number_missing"],
    ["3.2 seconds", "3.2 × 10^-5 seconds", "number_missing"],
    ["3.2e-5", "3.2 × 10⁻⁵", "pass"],
    ["-5%", "5%", "number_missing"], ["+5%", "5%", "pass"], ["5%", "+5%", "pass"], ["+5%", "-5%", "number_missing"], ["3", "≥-3", "number_missing"],
    ["5%", "a change of −5%", "number_missing"],
    ["half", "½", "pass"],
    ["2 of them", "2/3 of them", "number_missing"],
    ["5O%", "5%", "number_missing"],
    ["١٩", "19", "pass"],
    ["٢٠", "19", "number_missing"],
    // a part of a number, of a name or of a range is another number
    ["10 pairs", "10 000 pairs", "number_missing"],
    ["25 systems", "BM25 and others", "number_missing"],
    ["BM25", "BM25 and others", "pass"],
    ["-19%", "from 9 - 19%", "number_missing"],
    ["by a fifth", "5 systems", "number_missing"],
    ["by a third", "a third system", "number_missing"],
    ["by a third", "1/3 less", "pass"],
    ["2 thirds of them", "two-thirds of them", "pass"],
    ["10% of them", "x% of them", "number_missing"],
    ["l9 points", "9 points", "number_missing"],
    ["twentyfive percent", "25%", "number_missing"],
    ["3 full months", "3 days", "unit_conflict"],
    ["5 GB", "5 ms/token", "unit_conflict"],
    ["5 basis points", "5%", "unit_conflict"],
  ];
  for (const [claim, evidence, expected] of cases) test(`${claim} | ${evidence}: ${expected}`, () => assert.equal(verdict(claim, evidence), expected));

  test("numbers that a reader takes for one are compared as one", () => {
    const source = "In 1 of 5 cases there were 900 documents, 9% of 10 million, a dozen R² and 500 thousand.";
    const joined = [
      "1 900 documents", "10 900 documents", "1 9%", "1. 9%", "1 . 9%", "1 .9%", "1 , 900 documents", "1 ,900 documents", "1, 900 documents", "It has 1, 900.", "1_900 documents", "1  900", "$1 900",
      "10 million 500 thousand", "9 point 5 percent", "1 dot 5", "9 comma 5", "5 dozen", "1 5 9", "1 -5", "900²", "10 million dozen",
    ];
    for (const claim of joined) assert.equal(verdict(claim, source.replace("9%", "9%, .9, -5, 9")), "number_missing", claim);
    for (const row of ["1 900", "1_900", "1. 9%", "Llama 3 70B", "three dozen", "2 500 1", "900²", "1, 900 texts"]) assert.equal(verdict(`it is ${row.replace(" ", "  ")} there`, `with ${row} in it`), "pass", `${row}: as the source has it`);
    assert.equal(verdict("1 5 9 cases", "1 5 cases and 5 9 cases"), "number_missing", "three numbers are one row, and not two");
    const apart = ["1 of 900 documents", "5, 1, 900 documents", "for 1, 900 and 5 documents", "1, 900, 5", "(1, 900)", "1–900", "1:900", "In 1 case, 900 documents", "9% (5)", "five 9-point scales", "9% 5%", "BM25 5 times", "5 BM25 lists", "1 [\ufffc] 900"];
    for (const claim of apart) assert.equal(verdict(claim, `${source} 5% five BM25 9`), "pass", claim);
  });

  test("a number that typesetting has torn apart gives nobody its pieces", () => {
    const cases: [evidence: string, supported: string[], not: string[]][] = [
      // "$10,000$" in LaTeX: the extractor sees a gap after the comma
      ["We train for 10, 000 steps on 1, 234, 056 pairs.", ["10,000 steps", "10, 000 steps", "1,234,056 pairs"], ["10 steps", "000 steps", "1 step", "234 pairs"]],
      // without a leading zero it could be a list, so it is kept as it stands
      ["A batch of 16, 384 tokens, or 1, 234-token windows.", ["16, 384 tokens", "1, 234-token windows"], ["16 tokens", "384 tokens", "16,384 tokens", "234 windows"]],
      ["It is significant (P < 0. 05), with 0. 95 on average.", ["P < 0.05", "0. 95 on average"], ["0 patients", "05 patients", "95 patients"]],
      // raised digits that were lowered
      ["below 10-\u2076 mol, from 10\u22123 to 10-1 mol, with 5 × 106 cells or 1.5 x 1010", ["10^-6 mol", "10⁻³ mol", "10^-1", "5 × 106 cells"], ["6 mol", "3 mol", "1 mol", "106 cells", "5 cells", "1010 cells", "5 × 10^6 cells"]],
      // lists, ranges and products stay what they are
      ["for 10, 100 and 1000 shots, at 5, 20, 100 of 001, 002, ages 5-10, 512 × 1024 pixels, 4 × 100 m, 10-6-2020", ["10 shots", "100 shots", "20", "5 years", "10 years", "1024 pixels", "4 runs", "100 m", "6", "001", "002"], []],
    ];
    for (const [evidence, supported, not] of cases) {
      for (const claim of supported) assert.equal(verdict(claim, evidence), "pass", `${claim} | ${evidence}`);
      for (const claim of not) assert.equal(verdict(claim, evidence), "number_missing", `${claim} | ${evidence}`);
    }
  });

  test("of a number that is grouped by spaces nobody gets a part", () => {
    for (const [claim, expected] of [["4 686 lines", "pass"], ["686 lines", "number_missing"], ["4 lines", "number_missing"], ["4686 lines", "number_missing"], ["4,686 lines", "number_missing"]] as const) assert.equal(verdict(claim, "The proof takes 4 686 lines."), expected, claim);
  });

  test("nobody gets a part of a quantity: neither its magnitude, nor its unit, nor its whole number", () => {
    const cases: [evidence: string, supported: string[], not: string[]][] = [
      ["half a million people", ["half a million", "500,000 people", "0.5 million"], ["1 million people", "a million people", "half of them"]],
      ["three quarters of a million, one and a half thousand", ["750,000 people", "1500 people"], ["1 million people", "a thousand people", "1.5 people"]],
      ["a tenth of one percent of them", ["0.1%", "a tenth of a percent"], ["1% of them", "one percent"]], ["half of 1% of them", ["0.5%", "half a percent"], ["1% of them"]],
      ["It took an hour and a half.", ["1.5 hours", "one and a half hours"], ["half an hour", "1 hour"]], ["It took an hour and a quarter.", ["1.25 hours"], ["a quarter of an hour"]],
      ["a two-third majority", ["2/3 of them", "two thirds"], ["2 people"]], ["thirty-second clips", ["thirty-second clips"], ["32 people", "30 people"]], ["from $2 to $3 million", ["$2 to $3 million"], ["$2"]], ["It took two hours and a half.", ["2.5 hours"], ["2 hours", "two hours"]],
      ["a few hundred people", ["a few hundred"], ["100 people", "a hundred people", "hundreds of people"]], ["hundreds of thousands of people", ["hundreds of thousands"], ["100 people", "1000 people", "thousands of people", "100,000 people"]],
      ["several million dollars", ["several million"], ["1 million dollars"]], ["patients in their fifties", ["patients in their fifties"], ["50 patients", "patients in their twenties"]], ["patients in their 20s", ["in their 20s"], ["20 seconds", "20 patients"]],
      ["two dozen people, half a dozen dogs", ["24 people", "6 dogs"], ["12 people", "a dozen people", "2 people"]],
      ["the one hundred and fifth patient", ["the 105 patients"], ["100 patients", "5 patients"]], ["the three hundred thirtieth and the two-thousandth one", ["330 of them", "2000 of them"], ["300 of them", "30 of them", "2 of them", "1000 of them"]],
      ["three and three-quarter hours", ["3.75 hours"], ["3 hours"]], ["one third-party tool", ["one tool"], ["a third of them"]],
      ["2–3 million people", ["2 to 3 million", "between 2 and 3 million", "3 million"], ["2 people", "2 to 3 people", "2 million"]], ["5 ± 2 million people", ["5 ± 2 million"], ["5 people", "5 million"]],
      ["5 to 10 ms", ["5 ms", "5-10 ms"], []],
    ];
    for (const [evidence, supported, not] of cases) {
      for (const claim of supported) assert.equal(verdict(claim, evidence), "pass", `${claim} | ${evidence}`);
      for (const claim of not) assert.equal(verdict(claim, evidence), "number_missing", `${claim} | ${evidence}`);
    }
    assert.equal(verdict("5 days", "5 to 10 ms"), "unit_conflict");
  });

  test("a Roman numeral supports nothing but itself, because it mostly names something", () => {
    const source = "In a phase III trial of type IX collagen, as Table IV shows, 12 patients took part.";
    for (const claim of ["a phase III trial", "type IX collagen in 12 patients"]) assert.equal(verdict(claim, source), "pass", claim);
    for (const claim of ["it helped 3 patients", "it helped three patients", "nine patients", "4 patients", "a phase 3 trial", "a phase iii trial", "XII patients", "xii patients"]) assert.equal(verdict(claim, source), "number_missing", claim);
  });

  test("values are exact", () => {
    const values: [value: readonly [bigint, bigint] | null, tokens: string[]][] = [
      [[0n, 1n], ["0", "zero", "nil", "nought", "naught", "0/5"]], [[1n, 2n], ["0.50", ".5", "1/2", "2/4", "half", "one half", "halving"]], [[-1n, 2n], ["-0.5", "-2/4", "minus one half"]],
      [[1n, 100n], ["0.01", "1e-2", "1/100", "one hundredth", "a hundredth"]], [[1n, 10n ** 6n], ["1e-6", "a millionth"]], [[1n, 10n ** 12n], ["1e-12", "a trillionth"]],
      [[3n, 2n], ["1.5", "1 1/2", "one and a half"]], [[5n, 2n], ["2.5", "2 1/2", "two and a half"]], [[3n, 1n], ["3", "thrice", "trebled", "threefold"]], [[4n, 1n], ["4", "fourth"]], [[-5n, 1n], ["-5", "minus five"]],
      [[12n, 1n], ["12", "dozen", "one dozen", "twelve"]], [[40n, 1n], ["40", "forty", "fourty"]], [[90n, 1n], ["90", "ninety", "ninty"]], [[2n, 1n], ["couple", "duo"]], [[3n, 1n], ["trio"]], [[20n, 1n], ["score"]], [[105n, 1n], ["105", "one hundred five", "one hundred fifth"]], [[200n, 1n], ["2H", "two hundred", "two hundredth"]],
      [[1000n, 1n], ["1,000", "1K", "thousand", "thousandfold"]], [[200_000n, 1n], ["200,000", "200K", "2e5", "two hundred thousand"]], [[500_000n, 1n], ["0.5M", "1/2 million", "half million"]], [[1_500_000n, 1n], ["1.5M", "1 1/2 million", "one and a half million"]],
      [[3_500_000n, 1n], ["3.5M", "three point five million"]], [[3n * 10n ** 15n, 1n], ["3e15", "3000T", "three quadrillion"]],
      // compared only as they are written
      [null, ["III", "xii", "MCMXCIV", "M", "K", "3.1.4", "5/0", "^2", "few hundred", "hundreds", "tens of thousands", "fifties", "thirty second", "2-3M", "two-three million", "5 dozen", "BM25", "minus ".repeat(50_000)]],
    ];
    for (const [value, tokens] of values) for (const token of tokens) assert.deepEqual(valueOf(token), value, token.slice(0, 40));
  });

  test("property: number words up to a million mean what they say", () => {
    const ones = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
    const tens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
    const small = (n: number): string => (n < 20 ? ones[n]! : n < 100 ? [tens[Math.floor(n / 10)], ones[n % 10]].filter(Boolean).join("-") : `${ones[Math.floor(n / 100)]} hundred${n % 100 ? ` and ${small(n % 100)}` : ""}`);
    const spell = (n: number): string => (n < 1000 ? small(n) : `${small(Math.floor(n / 1000))} thousand${n % 1000 ? ` ${n % 1000 < 100 ? "and " : ""}${small(n % 1000)}` : ""}`);
    forAll(1500, (random) => {
      const n = random.int(1, random.pick([20, 100, 1000, 999_999]));
      const found = numberTokens([...`We saw ${spell(n)} cases`]);
      assert.equal(found.length, 1, `${spell(n)}: ${found.map((token) => token.text)}`);
      assert.deepEqual(valueOf(found[0]!.text), valueOf(String(n)), spell(n));
      assert.equal(verdict(`${spell(n)} cases`, `${n} cases`), "pass");
      assert.equal(verdict(`${spell(n)} cases`, `${n + 1} cases`), "number_missing");
    });
  });

  test("a share of a magnitude is one number and has the value of both", () => {
    const magnitudes = { dozen: 12n, hundred: 100n, thousand: 10n ** 3n, million: 10n ** 6n, billion: 10n ** 9n, trillion: 10n ** 12n, quadrillion: 10n ** 15n };
    const parts = { half: 2n, third: 3n, quarter: 4n, fifth: 5n, tenth: 10n, twentieth: 20n };
    for (const [magnitude, size] of Object.entries(magnitudes)) for (const [part, of] of Object.entries(parts)) {
      const shares = [`a ${part} of a ${magnitude}`, `one-${part} of one ${magnitude}`, `a ${part} ${magnitude}`].map((text) => [text, size] as const);
      for (const [text, value] of [...shares, [`seven and a ${part} ${magnitude}`, size * (7n * of + 1n)] as const]) {
        const found = numberTokens([...`We saw ${text} cases`]);
        assert.deepEqual(found.map((token) => [token.start, token.end, valueOf(token.text)]), [[7, 7 + text.length, valueOf(`${value}/${of}`)]], text);
      }
    }
  });

  test("property: no digit of a text escapes the tokens, and no percent sign", () => {
    const pieces = ["1", "9", "０", "٣", "²", "₃", "½", ".", ",", "-", "−", "–", "·", " ", " 000", "\u2009", "e", "x", "×", "10", "^", "%", "O", "l", "a", "K", "/", "M", "BM", "∅", "third", "million", "percent", "(", ")"];
    forAll(4000, (random) => {
      const text = [...Array.from({ length: random.int(1, 12) }, () => random.pick(pieces)).join("")];
      const found = numberTokens(text);
      const covered = (i: number) => found.some((token) => token.from <= i && i < token.to);
      text.forEach((c, i) => {
        if (/[\p{Nd}\p{No}]/u.test(c)) assert.ok(covered(i), `${c} at ${i} of ${text.join("")}`);
        const before = text.findLastIndex((other, k) => k < i && other.trim() !== "");
        // "9 ms%" has its unit already.
        if (c === "%" && before >= 0 && !"([{".includes(text[before]!)) assert.ok(covered(i) || covered(before), `% at ${i} of ${text.join("")}`);
      });
      found.forEach((token, i) => {
        assert.ok(token.from <= token.start && token.start < token.end && token.end <= token.to && token.to <= text.length);
        if (i > 0) assert.ok(found[i - 1]!.end <= token.start, text.join(""));
      });
    });
  });

  test("a long text is read in one pass, whatever is in it", { timeout: 60_000 }, () => {
    for (const [piece, count] of [["mean of the word 0.731 over five runs\n", 2], ["123 456 ", 2], ["two and ", 1], ["one hundred and ", 1], ["1, 900 ", 2], ["minus ", 0], ["10-6-", 2]] as const) {
      const chars = [...piece.repeat(20_000)];
      const start = performance.now();
      const found = numberTokens(chars);
      assert.ok(Math.abs(found.length - 20_000 * count) < 2, piece);
      numberRows(chars, found);
      assert.ok(performance.now() - start < 20_000, "the time must not grow with the square of the length");
    }
    for (const [text, count] of [[`5${" \n".repeat(75_000)}x 7`, 2], ["1..".repeat(100_000), 100_000], [",1.".repeat(100_000), 100_000]] as const) {
      const chars = [...text];
      const start = performance.now();
      const found = numberTokens(chars);
      assert.equal(found.length, count);
      numberRows(chars, found);
      assert.ok(performance.now() - start < 10_000, `${text.slice(0, 6)}: neither with the length of a gap or of a run of digits and points`);
    }
  });
});

test("a term of the glossary hides its own digits, and never a part of another word or number", () => {
  const cases: [term: string, text: string, left: string][] = [
    ["GPT-4", "GPT-4 beats (GPT-4), GPT-4's and GPT-4-based tools of the pre-GPT-4 era, says GPT-4", "_ beats (_), _'s and _-based tools of the pre-_ era, says _"],
    ["GPT-4", "GPT-4.5 GPT-4,5 GPT-40 GPT-4o XGPT-4 GPT-4% GPT-4\u0301 gpt-4", "GPT-4.5 GPT-4,5 GPT-40 GPT-4o XGPT-4 GPT-4% GPT-4\u0301 gpt-4"],
    ["GPT-4", "GPT-4-32k, and GPT-4 points out", "_-32k, and _ points out"],
    ["Llama 3", "Llama 3 and Llama\u00a03 and Llama \n 3, not Llama 3.1", "_ and _ and _, not Llama 3.1"],
    ["7B", "7B, the 7B model and Llama-7B", "_, the _ model and Llama-_"],
    ["7B", "1.7B 1,7B −7B +7B $7B 17B", "1.7B 1,7B −7B +7B $7B 17B"],
    ["cafe\u0301 9", "the caf\u00e9 9", "the _"],
  ];
  for (const [term, text, left] of cases) assert.equal(maskTerms([...text], ["another", term]).join("").replaceAll(/\ufffc+/g, "_"), left, `${term}: ${text}`);
});

test("a fraction with nothing below its line has no value, however the nothing is written", () => {
  for (const zero of ["1/0", "0/00", "3/000"]) {
    for (const token of numberTokens([...`${zero} of them`])) assert.doesNotThrow(() => valueOf(token.text), zero);
    assert.doesNotThrow(() => compareNumbers(numberTokens([..."half of them"]), recordedNumbers([...`${zero} of them`])), zero);
  }
});
