# CM: the claim channel, `cm@1`

A model never writes a citation or a quotation. It writes lines that point at handles, and the kernel does the rest. This file is the reference for authors of prompts and for a second implementation; the tests in `test/document/` decide where it is unclear.

## Lines

A body is a list of lines. One line is one claim, a blank line begins a new paragraph. A line has at most 5,000 characters.

| Line | Kind |
|---|---|
| `{q} [[e:k3f9m "One or more whole sentences of the fragment."]]` | Quotation. Exactly one marker, with an anchor, and nothing around it but a full stop behind it. |
| `Dense retrieval gains 9 to 19 points [[e:k3f9m "largely by 9%-19%"]].` | Paraphrase. `{p}` in front is optional. At least one marker. |
| `It gains [[e:k3f9m = "9%-19%"]] in accuracy.` | Paraphrase with a value: the kernel puts the number in. |
| `{n q:7xk2p,q:m4d8t} retrieval-augmented generation for chemistry exams` | Absence. The text names the topic; the kernel writes the sentence about the searches. A web search and a search that no registry answered do not count. |
| `{i c:p2v8n,c:t5r1x} The gain should carry over.` | Inference from other claims. No markers. |
| `We compare only published systems.` | Authorial statement. `{a}` in front is optional. No markers. |

After a tag comes one space or the end of the line. Handles in a tag are separated by commas without spaces. A line that begins with `{` has to begin with one of these tags. A line that does not fit the grammar is refused with an explanation (D-KIND); nothing is repaired.

**A line is whole: one to three sentences.** Lines are checked one by one but read one after another, so no line may complete the one before it. The last text of a line, whether a marker follows it or not, ends with one of `. ! ? : ; …` or its counterpart in another script; closing brackets may follow. It does not end with an abbreviation that something has to follow (`et.`, `ref.`, `refs.`, `cf.`, `vs.`). The line does not begin with a number in digits, with `al` or with a word in small letters; names such as `mRNA`, `p-value` or `k` may stand there. The auditor is asked about a line once and the reader sees one mark, so it has at most three sentences. Stops behind abbreviations and initials are not counted. These rules do not concern the tag `{n}` and section titles.

**A quotation is made of whole sentences**, from the beginning of the first to the full stop of the last (`cut_sentence`). It is verified by its characters alone, and without its front, "We found no evidence that", a sentence says the opposite. So where the end or the beginning of a sentence is not certain, there is none: beside an abbreviation (`U.S.`, `et al.`, `No.`) or an ellipsis, before a small letter, behind a paragraph that a page or a column breaks off, inside a quotation or bracket of the source. A label (`Hypothesis 2.`, `Myth.`) belongs to the sentence behind it. Marks of notes behind the full stop may be left out. Nothing can be quoted from a source that is known only by its record in a registry. Whoever needs less, or something in between, writes a paraphrase.

**Nothing stands around a quotation**, because nobody checks it: "It is untrue that", the name of another author or a mere "not" would turn it round. The kernel names the source.


**A topic** is one phrase: none of the signs above stands inside it. The kernel writes the rest of the sentence, and the review marks the topic as text of the model. The queries of the searches are shown with it, so they have to pass the checks of typed text as well.

## Markers

```
marker  = "[[" handle [ " " anchor / " = " quoted [ " in " anchor ] ] "]]"
anchor  = quoted [ *space ( "…" / "..." ) *space quoted ]
quoted  = %x22 *( any character but %x22 / "\" %x22 ) %x22
handle  = "e:" 5( 0-9 a-z without i l o u )
```

**Anchor.** Words copied from the fragment. `"first words" … "last words"` stands for everything from the one to the other.

- Each part has at least 3 words or 15 characters, and the anchor and the passage it stands for have at most `release.max_quote_chars`.
- All passages of a work that may not be passed on have at most `release.max_quoted_chars_per_source` together. A passage used twice counts once, a retracted claim still counts, and so does an anchor that fits nowhere.
- The anchor has to be in the fragment literally, in NFC. Case, dashes, quotation marks and ligatures count. Only whitespace is free: any run of it equals one space, and an anchor is trimmed.
- It has to fit exactly once. Of `first … last`, `first` has to be unique, and `last` is the first occurrence after it.
- Neither the anchor nor its two parts may begin or end inside a word, a hyphenated word or a number. Otherwise `"significant"` could be cut out of `insignificant`, `9%` out of `-9%` or `10` out of `10 000`. Scripts without spaces between words are exempt.
- What the document shows is always the slice of the stored text at the place found, never the anchor.

**Value.** `[[e:k3f9m = "9%-19%"]]` inserts a number of the fragment. This is the safest way to write a number, because the characters come from the source and their place is recorded as evidence.

- The value has to be a whole number expression of the fragment: with its sign, magnitude, unit and a `<`, `≤`, `≈` or `±` before it. `"5"` is refused where the fragment says `≤ 5 ms`. Several numbers joined by a dash, `±`, `/`, `×`, `:`, `to` or `and` may be one value. Names such as `BM25` are no numbers; quote them.
- It has to occur once. If it does not, `in` names the words around it: `[[e:k3f9m = "7" in "in 7 of 8 settings"]]`. These words follow the rules for anchors, and the value has to be the only one inside them.
- A space or punctuation has to separate it from the rest of the sentence. A digit, sign, comparison, magnitude or unit typed next to it would change it and is refused (`joined_number`).
- The citation follows the value, unless a later marker of the line cites the same work.

## Numbers a model types: D-NUM

Every number in the text of a paraphrase, a quotation or an inference has to be in one of its fragments, for an inference in those of its premises. A topic of an absence claim has no fragment, so its numbers have to be in the queries. Numbers in authorial statements and titles raise the flag `digits`, and a person signs them.

The sentence and the fragment are read by the same function, with every run of whitespace as one space and with the inserted values in their places.

- **What is a number.** Digits of any script with their separators, sign and exponent (`3.2e-5`, `10^5`, `10**5`, `10 to the power of 5`); fractions (`2/3`, `½`, `9 tenths`, `a third`, `2 1/2`, `two and a half`); superscripts and subscripts; magnitudes that belong to the number (`175B`, `3 million`); decades and ages (`1990s`, `the '90s`, `in their 20s`); English number words (`twenty-one`, `half`, `twice`, `quintuples`, `a dozen`, `a couple of`, and `a score of papers`, but not `a score of 63%`), also misspelled ones (`fourty`, `twentyfive`); Roman numerals of two letters or more from I, V and X, longer ones, small ones before a word (`xii patients`, but not `(ii)`), and any Roman numeral before a unit; letters that stand in for digits (`5O%`).
- **Numbers that a reader takes for one.** Where nothing keeps two numbers apart (`1 900`, `1_900`, `1. 9%`, `9 point 5`, `1 million 900 thousand`, `1, 900 documents`), they are compared as a row, too, and the fragment has to have the same row. Put a word between them, or insert the value.
- **A part of a quantity is no number of the source.** A share takes in what it is a share of: `half a million` is 500,000 and holds no million, `a tenth of one percent` holds no percent, `an hour and a half` is 1.5 hours. An ordinal belongs to the number before it (`one hundred and fifth`), unless a hyphen joins it to the word after it (`two hundred first-year students`). Words without an exact value are compared as written: `a few hundred`, `tens of thousands`, `in their fifties`, and `thirty-second clips`, which could be the 32nd ones.
- **Ranges.** In `5-10 ms`, `5 to 10 ms`, `5- to 10-fold`, `5 or 10 ms`, `between 5 and 10 ms` and `5 ± 2 ms` the unit is that of both numbers. In `2-3 million` nobody can tell whether the 2 counts millions, so the fragment supports the same range, and neither "2" nor "2 million". The first number of a range cannot be inserted or quoted without the last. A number that belongs to a name begins no range: `GPT-4-32k`, `Llama 3-8B`.
- **Numbers that typesetting has torn apart.** A group with a leading zero shows that `10 000` and `10, 000` (LaTeX sets `$10,000$` like that) are one number, and so are `0. 05` and `10-6`, which was 10⁻⁶. Where nobody can tell, the text is kept as it stands, and its parts are no numbers of the source: `4 686 lines`, `16, 384 tokens`, `0. 95`, `5 × 106 cells`. In a longer row or list the numbers are plain.
- **A name with digits is one token** (`BM25`, `CO2`, `3D`, `21st`, `Figure 8`, `Eq. (6)`): it is compared as a whole, and nobody gets the number 25 from `BM25`. Citation marks and the numbers of headings are left out of the fragment altogether.
- **Whatever stands before a percent sign**, `percent`, `percentage points` or `orders of magnitude` is a token too, even if nothing reads it as a number (`many percent`, `x%`). Only evidence with the same words supports it.
- **What is not a number.** `no one`, `one another`, `one of`; `first`, `second` and `third` alone; the terms of the glossary. Only a person extends the glossary, and a term without a letter does not count. A term stands for itself and its compounds (`GPT-4-based`, `GPT-4's`), not for a longer word or number (`GPT-4o`, `GPT-4.5`, `GPT-4%`).
- **Comparison.** Digits are compared as written: `1,000` and `1000` are different, so copy the number. Number words are compared by value. A Roman numeral is compared as written, because it mostly names something: "phase III" counts no patients, so "type II" may not become "type 2". A minus sign counts, a plus sign makes no difference.
- **Units.** `units@1` in `units.ts` is a closed list. What follows a slash belongs to the unit, known or not (`ms/token`). A number with a unit fails (`unit_conflict`) if the fragments have it only with other units. Where the sentence or the source has no unit, the numbers alone are compared, and the statement has the flag `unit_differs`: "20%" out of "top-20".

Number words are read in English. Documents in other languages get the flag `numerals_unchecked`.

## What a model may not type

| Check | Refused |
|---|---|
| D-LINT-CITE | Everything that looks like a citation: `[12]`, `[Kar20]`, `(Smith, 2020)`, `Smith and Jones, 2020`, `Smith 2020`, DOI, arXiv, PMID and ISBN numbers, URLs, `\cite`, `@key`, handles, `ref. 3`, `ibid.`, a raised number after a word, also when it has slipped down (`as shown.12 It`, `Unlike others,3,4 it`), `vol. 12, pp. 3-9`, `2015;521:436`, `Phys. Rev. Lett. 116, 061102`, patents. `Smith (in press)` is one, too, and so is `the BERT paper` or `a 2019 study` in a line that cites nothing. Phrases that name a person or their work are allowed only next to a marker that cites a work of that person: `Smith et al.`, `Smith and colleagues`, `Smith argues`, `as Smith shows`, `according to Smith`, `the study by Smith`, `the work of Smith`, `Smith's paper`, `shown by Smith`, `cf. Smith`, `see Smith`, `Dr. Smith`, `in the words of Smith`. Brackets have to close in the same line, so that two lines cannot form a citation together. |
| D-LINT-QUOTE | Quotation marks of any kind, signs that stand in for them (`<<`, `` ` ``, primes after a word, several words between angle brackets, `*`, `_` or the like, `&quot;`, `\enquote`, `unquote`, `(sic)`, a `>` or a dash before a sentence), and apostrophes that are neither inside nor at the end of a word. |
| D-GLYPH | Marks such as ✓, ✗ and `[x]`, and whatever looks like a mark of the review: its labels in brackets (`(verified)`, `[pending]`), `verified` before the letter of a class (`verified D`), also with letters set apart or in another language. A sentence that says who verified what is no mark: `(verified in Coq)`. Control, invisible and bidirectional characters, and a narrow space between two letters. In English, everything that is not in ASCII or in the table `unicode-latex@1`, so that no letter can pose as another. In other languages, emoji, letters and digits as signs (`ⓓ`, `ﬁ`, `⑩`), and words that mix Latin with Cyrillic or Greek letters. |

The checks read the sentence as its reader will: with the inserted values, and with look-alike characters folded to the ones they imitate. They also read the title of the document, which a model proposes in its plan. A title that cites, quotes or bears a mark is not printed; the name of the document stands in its place, and the build report says why.

## What happens to a line

`write_section` and `revise` give every line back with what is wrong with it.

- **Refused**, and with it the whole command, so that nothing is recorded: D-KIND, D-HANDLE, D-READ-ORDER, D-MOVE, D-QUOTE-LEN, and an anchor in a text that is not at hand.
- **Recorded as `rejected`**, to be revised or retracted: every other failed check. Such a claim is in no text.

**D-MOVE.** If the checker has rejected a paraphrase that a model wrote, the model may not bind the same evidence to another paraphrase, by whatever command. It can quote, bind other evidence or retract. The same evidence means the same words, so a second reading of the text or a copy of it under another identifier changes nothing. A paraphrase with more fragments inherits the rejections of its parts, up to `support.max_attempts_per_line`. The same limit holds for one statement on whatever evidence: a line with the same words, apart from signs and capitals, is refused once the checker has rejected them so often. A person is not bound by this.

## Whitespace

These code points, and no others, are whitespace: U+0009 to U+000D, U+0020, U+0085, U+00A0, U+1680, U+2000 to U+200A, U+2028, U+2029, U+202F, U+205F, U+3000. The list is spelled out because languages disagree about it. Of a run of whitespace in typed text the first character is kept.

All offsets count Unicode code points of the extracted text, never UTF-16 units or bytes.
