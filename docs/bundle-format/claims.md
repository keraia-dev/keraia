<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# Annex A. Claims, their checks and their labels

Part of [the bundle format](../bundle-format.md), normative. It says how a verifier computes again what the ledger records about claims: algorithms `cm@1`, `segment@1`, `units@1`, `D-…@1`, `label@1`.

Test vectors: `conformance/vectors/{places,sentences,numbers,lines,linters,segments,labels,origins}.json`. Where this text and a vector disagree, the vector is right and the text has a defect.

## A.1 Conventions

**Text.** A text is a sequence of Unicode code points. Every offset, length and limit counts code points, from 0, the end excluded. NFC and NFKD are those of Unicode 17.0. A verifier whose Unicode data is older reports a text with a code point that it does not know (class `Cn` in its own data and not in ours) as `not_checked`; for known code points the forms are the same in all versions.

**Whitespace** is the list `whitespace` in `tables/unicode.json` and nothing else: U+0009–000D, 0020, 0085, 00A0, 1680, 2000–200A, 2028, 2029, 202F, 205F, 3000.

- `collapse(text)`: of every run of whitespace only the first code point stays, written as U+0020. Each remaining code point keeps its offset in the original.
- `tidy(text)`: NFC, then `collapse`, then without whitespace at both ends.

**Fold.** `fold(text)` replaces every code point by one UTF-16 unit, so an index into the result is a code point offset. The replacement is in `tables/fold.json`: digits of every script become ASCII digits, compatibility forms and letters with accents become the plain letter, look-alikes of other alphabets become the ASCII letter they imitate, whitespace becomes U+0020 except U+00A0, 2006, 2009, 200A and 202F, which stay. Control characters become U+FFFC. A code point above U+FFFF without a replacement becomes U+01BB if it is a letter, otherwise U+FFFC.

**Patterns.** Names such as `numbers.SIGN` are constants in `tables/constants.json`, under `document.numbers`. A pattern is a regular expression of ECMAScript 2024 with its flags:

- `u` and `v`: Unicode mode. `\p{L}` and the like are classes in `tables/unicode.json`. With `v`, `[A--B]` is a difference of sets.
- `y`: the match has to begin exactly at the given index. `g`: all matches from left to right, each search beginning behind the last match.
- `i`: simple case folding. Without `m`, `^` and `$` mean only the beginning and the end of the whole text.
- `\d` is `[0-9]`, `\w` is `[A-Za-z0-9_]`, `\b` is the border between `\w` and not `\w`. `\s` is the whitespace above without U+0085 and with U+FEFF.
- Lookbehind (`(?<=…)`, `(?<!…)`) may have any length. Quantifiers are greedy and alternatives are tried from left to right.

**A cut inside a word.** `inside(text, i)` says whether a cut before code point `i` would divide a word or a number. In this order:

1. No, if `i` is 0 or the length of the text.
2. Yes, if the code point at `i` is of class M.
3. Yes, if `i` lies strictly between `from` and `to` of a number token of the text (A.4) and is not itself the `from` of a token: the "10 ms" of "5 to 10 ms" stands on its own.
4. No, if the code point before or at `i` is of the scripts in `text.UNSPACED`.
5. Yes, if both are of class L, M or N.
6. Yes, if `i` is before or behind a joiner that stands between two code points of class L, M or N: `.` or `,` if both are of class Nd, otherwise `-`, U+2010, U+2011, `'` or U+2019. This rule is dropped where A.6 says "without compounds".

## A.2 The history of a session

A check is computed from the history of the session it was recorded in, as far as it precedes the event of the check. A build and its labels are computed from the history of its `branch`, up to the build.

- The **lineage** of a session S: S without a limit; then its parent with the limit that the link names, and so on. The link is `parent` and `from` of `session.branched`, or else `continues` of `session.started`. Limits never grow: a session further back has the least limit on the way.
- An event **belongs to the history** if it has no session, or if its session is in the lineage and its `seq` is not above the limit.
- The **document** is the one named by `session.started` or `session.branched`; its language and title are those of the last `document.created` for its slug, on any branch. Without one: `en`, and the slug.
- The **policy** is the one whose hash `session.started` of S names. The **auditor** and its prompt are `roles.auditor` and `prompts.auditor` there.
- The **glossary**: `policy.numbers.glossary`, plus `added` and minus `removed` of every `glossary.updated` with a human actor, in ledger order. Terms without a code point of class L do not count.
- The **plan** is the one named by the last `plan.confirmed` in the history whose actor is human, or kernel with `auto: true`, and whose plan, a `plan.recorded` of any branch, is of this document. It gives the order of the sections.
- **Handles**: the first `handle.issued` for a handle gives its target. A later one with another target is `content_differs`, and it issues nothing. A handle was *read before n* if one of its `handle.issued` in the history has a `seq` below n.
- **Searches**: those of every branch. Of several `search.performed` with the same trace the first counts.
- **Merges**: `canonical(source)` follows `source.merged` from `from` to `into` until there is no further step, or one that has been taken. Of several merges from one source the last counts.
- **Fragments**: the record in the last `fragments.segmented` with its ID, together with the facts of its snapshot as the last `snapshot.stored` before that event gave them (of a `snapshot.extracted` with the outcome `ok`, only `hidden.elements > 0` is added later, and it stays when the same bytes are stored again; other outcomes count for nothing). Its source is `canonical(facts.source)`; its text is the range `[start, end)` of the extracted text that `fragments.segmented.text` names.
- **Bibliographic record** of a source: the JSON of the blob `csl` in the last `source.registered` for it. The **names of its authors**: for every entry of `author`, in order, the trimmed strings `family`; the particle and `family` with a space between, if there is a particle (`non-dropping-particle`, else `dropping-particle`); `literal`. Empty ones are left out.

**Claims.** In ledger order: `claim.asserted` makes a claim with version 1 in the state `active`. `claim.revised` adds a version and makes it `active`. `claim.retracted`, `claim.parked` and `claim.escalated` set the state; a retracted claim takes no further event. `escalation.answered` makes the claims `active` whose last state is an escalation with this ID. `claim.asserted` and `claim.revised` without a session count for nobody. A `claim.asserted` for a claim that the history already has, and a `claim.revised` for a retracted claim or with a version that is not the next one, is `content_differs`. The **content** of a version is `kind`, `cm`, `ir`, `evidence`, `premises`, `traces` and `line`.

## A.3 From a line to the content of a claim

The content follows from `cm` alone, together with the handles and texts. A verifier derives it again and compares.

**Grammar** (`cm@1`), in this order; the first violation gives the reason of D-KIND, `wrong_handle_kind` that of D-HANDLE:

1. The line has no U+000A and no U+000D and at most 5,000 code points; otherwise `malformed_line`. Whitespace at both ends is dropped.
2. A tag: `cm.TAG` at the beginning. A line that begins with `{` and has no tag is `malformed_line`. The tag and the code point behind it are dropped. Kinds: `q` quote, `p` paraphrase, `a` authorial, `n` absence, `i` inference.
3. `n` needs a list of handles (`missing_trace`) that begin with `q:`, `i` one (`missing_premise`) that begin with `c:`. The list is divided at `,`; every part has the form `^[seqc]:` and five of `0-9a-hjkmnp-tv-z` (`malformed_line`), then the right prefix (`wrong_handle_kind`). Repeated handles count once. Another tag with a list is `malformed_line`.
4. Markers and text alternate. A marker begins at every `[[` and has to match `cm.MARKER` there; otherwise `malformed_line`. Its groups are the handle, `= `, the first and the second anchor text, and the two texts after `in`. The handle has the form above and the prefix `e:`. In the anchor texts `\"` stands for `"`, and nothing else is an escape; one of whitespace only is `malformed_line`. With `= ` it is a value and has no second text; without, it is a citation and has no `in`. A pair of texts is `{start, end}`, a single one `{exact}`.
5. Text between markers must not contain `]]`. It is brought to NFC, and of every run of whitespace the first code point stays as it is. Empty texts are left out.
6. Without a tag, a line with a marker is a paraphrase, one without is authorial.
7. In every kind but quote some text has a code point of class L or N; otherwise `malformed_line`.
8. A paraphrase has a marker; authorial statements, absences and inferences have none; a quotation has exactly one, which is no value (`wrong_markers`) and has an anchor (`missing_anchor`).

**Further conditions.** All that apply are found; for a check the first one gives the reason. The rows about handles are gone through together, handle by handle, and each handle gives only the first one that applies to it. Searches with a registry that begins with `web:` are left out of the row `missing_trace`.

| Check | Condition | Reason |
|---|---|---|
| D-KIND | A section title (`slot: "heading"`) is authorial. | `wrong_markers` |
| D-KIND | Not in titles and quotations: the last piece of a line that is text and not empty after `tidy`, if there is one, matches `derive.ENDS`, and does not match `/(?:^\|[^\p{L}])(?:et\|refs?\|cf\|vs)\.$/iu`. The first piece, if it is text, matches after `tidy` neither `/^(?:\p{N}\|al(?!\p{L}))/iu` nor `/^(?!\p{Script=Georgian})\p{Ll}{2,}(?![\p{L}\p{M}\p{N}\p{Pc}\p{Pd}'\u2019/])/u`. In all pieces, with a U+FFFC for each that is no text, at most `derive.MOST_SENTENCES` sentences end (`sentences`, A.5). For an absence instead: the topic has none of the signs `derive.STOPS` followed by a space, closing brackets `)` and `]` between them or not. | `malformed_line` |
| D-HANDLE | Every handle, in the order markers, traces, premises, was issued (`unknown_handle`) and stands for a fragment (`e:`), a search (`q:`) or a claim (`c:`) (`wrong_handle_kind`). | |
| D-READ-ORDER | Every handle was read before the event of the claim. | `not_read_before` |
| D-HANDLE | The fragment, the search or the first version of the claim behind it was recorded before the event of the claim. | `unknown_handle` |
| D-KIND | In a quotation, `tidy` of the text before the marker is empty, and that of the text behind it is empty or `.`. | `malformed_line` |
| D-KIND | No search of an absence has a registry that begins with `web:`. | `web_trace` |
| D-KIND | Every search of an absence has at least one entry in `results`. | `missing_trace` |
| D-KIND | Every premise is a claim of this history that is not a title and is `active` before the event of the claim. | `inactive_premise` |

The language is English if it matches `^en(-|$)`.

**The content.** `ir` has a node per piece: `{t: "text", s}`, `{t: "cite", evidence}`, `{t: "quote", evidence}` for the marker of a quotation, `{t: "value", evidence}`. An absence has the single node `{t: "absence", traces, topic}`; the topic is `tidy` of the text without one final full stop. For each marker, in order, `evidence` has `id` (taken over from the record), `fragment`, `anchor` and `within` as typed, `relation` (`quotes`, `value`, or `supportedBy` for a citation), and, if there is an anchor and D-ANCHOR has no reason of A.5, `cut_sentence` or `text_unavailable` for it (A.8), `span` and `quote`: the slice of the stored text at the span. So a cut quotation has neither. `span` counts from the beginning of the extracted text, so the start of the fragment is added. `premises` and `traces` are there only if they are not empty. `line` is `sha256(JCS([document slug, [fragment IDs, each once, sorted by code unit]]))`.

If a condition above is not met, a claim has no derived content.

D-KIND also fails with `malformed_line` if there is no derived content, whichever check the condition belongs to, or if it is not the recorded one. For this comparison `span` and `quote` of an evidence that has an anchor and gets no `span` are taken from the record; D-ANCHOR judges them.

The finding `content_differs` (9.3) is stricter: there they are taken from the record only if the reason is `text_unavailable` and record and place do not contradict each other (A.8).

## A.4 Numbers

`numbers(text)` returns tokens `{text, unit, start, end, from, to}`: the canonical form, the canonical unit or null, the range of the numeral, and the range that may stand alone, with comparison sign, currency and unit.

**Reading.** Let t be `fold` of the text with every run of whitespace reduced to its first code point; positions are mapped back at the end, an end as the position behind its last code point. All patterns look at t, and "as it is written" means the slice of t. Beginning at 0, find the next match of `numbers.POSSIBLE_START`. At this position s try, in this order, *numeral*, *name*, *number in words*, *Roman numeral*, *share*. The first that applies gives a token, and the search goes on at its `to`; otherwise at s + 1. `last` is the `to` of the last token, or 0.

**Ranges.** When a token B is found, the token A before it changes, unless its form matches `numbers.MAGNIFIED`. Let g be the text from `to` of A to `start` of B, and C the form of B without a match of `numbers.MAGNIFIED`. A changes if g matches `/^\s?±\s?$/`; or if `numbers.RANGE` matches the up to 20 code points before `from` of A, followed by `#` and g, and A has a smaller *value* than C (both have one). Then B is *unclear* if C is not its whole form, its numeral as it is written does not match `/\de/i`, and it is not the case that the numeral matches `/\d[kmbt]$/i` and those 20 code points `/\p{Lu}[\p{L}\p{N}]*\s$/u`. If B is unclear, the form of A is A + `-` + B: in "2-3 million" nobody can tell whether the 2 counts millions. If B is unclear, or if B has a unit and A has none, A gets the unit of B unless it has one, and the `to` of B: neither may stand alone.

**Finishing** a token with the canonical form c and the range [a, e), where the digits begin at d (behind a sign and a currency; otherwise d = a):

- If the last 4 code points before d match `units.CURRENCY_BEFORE`, the unit is that currency, and `from` = min(a, d − length of the match). Otherwise `from` = a.
- `from` moves before a comparison sign: a match of `numbers.COMPARATOR` in the two code points before it.
- The unit is the currency, else the one that the form implies, else the unit at e. `to` is the end of the unit at e, whichever of them counts, or e.
- If there is a unit at e and `numbers.AND_A_PART` matches behind it, `to` is the end of this match, and the form gets a part, by the word in its group: ` and a ` and the word in small letters if the form begins with an ASCII letter, otherwise ` 1/` and the value of the word in `numbers.PARTS` ("5 hours and a half": `5 1/2`).

**The whole of a share.** Behind a fraction that ends at e: if `numbers.WHOLE` matches at e, the word in its group, in small letters, belongs to the number, and e is the end of the match ("half a million", "2/3 of a million"). Otherwise, if `numbers.ONE` matches at e and there is a unit behind the match, e is the end of the match ("a tenth of one percent").

**The unit at** a position e (`units@1`):

1. `units.TIMES` at e: the unit `x`, end e + 1.
2. Let g be e behind the match of `units.LEAD`. A *single unit* at g; or, if there is none and `-` stands at e, at e + 1; or else behind a match of `units.ADJECTIVE` at g. If there is none, there is no unit.
3. While `/` follows: a single unit behind it, or a match of `units.DENOMINATOR` as it is written, is added as `/unit`.

A *single unit* is the longer match of `units.SYMBOL` (case counts) and `units.WORD` (case does not), at equal length the symbol. `units.DICTIONARY` gives the canonical unit: a line is `unit: symbols | words`. Whitespace and hyphens within a word are equal. Unless the unit is `%`, a match of `units.POWER` behind it adds `^` and the exponent as digits, with `-` if there is one.

**Numeral** at s:

1. `numbers.DISGUISED`: the token is the match as it is written.
2. `numbers.SCRIPT`: *script form* of the match. `numbers.VULGAR`: the same, and then the whole of the share, whose word is added after a space. For a fraction such as ½ that is `1/2` (NFKD, with `/` for U+2044); for raised digits `^` and the digits, for lowered ones `_` and the digits, with `-` in front of them for a minus and nothing for a plus.
3. A sign: `numbers.SIGN` at s, but not if a space follows at s + 1 and nothing but whitespace stands between `last` > 0 and s. Behind it a match of `numbers.CURRENCY` and one space may follow.
4. The digits: `numbers.UNCLEAR`, which is kept as it is written with its spaces, because it can be one number or two; else `numbers.CORE`, from which whitespace is removed. If neither matches, this is no numeral. Call the result n and its end e. n is *whole* if it has digits only.
5. If n matches `^\d{3}0$`, or if it matches `^\d0$` and `numbers.DECADE` the up to 7 code points before s, and `s` follows that no letter follows: the decade `n` + `s`, with the end behind the `s`. Finishing follows without steps 6 to 9; then the unit is null and `to` is this end.
6. At most one of these, the first that applies, each beginning at e:
   - n is whole, there is no `/` (with a space or without) directly before s, and `numbers.FRACTION` matches: `n/m`.
   - n is whole, and the next word (below) is in `numbers.PARTS` and ends in `s`, or n is `1`: `n/part`.
   - n is whole, and `numbers.VULGAR` matches at e: `n` + space + script form of its group.
   - n is whole, `numbers.MIXED` matches, and its first number is less than its second: `n a/b`.
   - n is whole, and the next word begins an *added part* (below): `n a/b`.

   After one of these five come the whole of the share, whose word is added after a space, and 9. Otherwise:
   - `numbers.TIMES_TEN`: `n` + `e` + exponent. `numbers.EXPONENT`: the same.
   - n is `10`, and `numbers.LOWERED` matches: `10^-` and its group.
   - `numbers.POWER`, if n has one or two digits and nothing else, or if neither `-` nor a raised sign or digit stands at e: `n` + `^` + exponent.
   An exponent has `-` for a minus, no plus, plain digits, and no leading zeros.
7. `numbers.SCALE`, unless its first group is one of `m`, `b`, `t` in small letters: the value in `numbers.SCALES` for it, in small letters, is added.
8. If the form is still whole and no unit follows at e: `numbers.SUFFIX` is added as it is written (`3D`, `21st`).
9. A sign other than `+` puts `-` in front.

**Name**: `numbers.PART` (`Figure 8`), else `numbers.NAME` (`BM25`), as it is written. Neither gives anybody the number in it. Else `numbers.VAGUE` in small letters, every space, `-` and `–` in it as a space (`few hundred`, `tens of thousands`): it has no value, so only the same words support it.

**Numbers in words.** A *word* at a position is a match of `numbers.WORDS` that no code point of class L or N follows, in small letters. The *next word* after an end e begins at e + 1, if `numbers.GAP` matches at e. With w the word at s, and no code point of class L or N before s:

1. `numbers.RUN_TOGETHER` matches w: the token is w.
2. w is `minus` or `negative`: a numeral or a number in words (but no second `minus`) at the position one behind the end of w, whatever stands between, and there `last` is 0. Its form must not begin with `-`. The form is `-` + form, or `minus ` + form if it begins with a small letter; `start` and `from` are s.
3. Let b be the up to 5 code points before w. `one` is no number if b matches `/\bno\s$/i` or the next word is `another` or `of`. Nothing is a number if b matches `/\bnon-$/i`.
4. w is `a` or `an`, there is a unit directly behind it, and `numbers.AND_A_PART` matches behind the unit: `one`, which ends with w, so finishing makes `one and a half` of "an hour and a half".
5. Otherwise a *phrase* at w. Its form is its words with single spaces.

A word *belongs to the next one* if it is in `numbers.ORDINALS`, and `-` or `–` stands directly behind it and not directly before it: the "third" of "one third-party tool".

A *phrase* at w, with the flag `whole` false in a text and true when the value of a token is computed; the first that applies. If the denominator of its value, before reducing, is above 1, the whole of the share follows: its word is added and multiplies the value.

- w is `a` or `an`: the next word, or the one behind it if the next is one of `mere full good whole further bare solid`. It has to be in `numbers.PARTS`. If it is in `numbers.ORDINALS`, the word behind it is in `numbers.AFTER_PART`, or there is none. Words: `a`, part. Value: 1/part.
- w is in `numbers.FACTORS`: this word, with the value and the implied unit there.
- w is in `numbers.GROUPS`: this word with its value, if `whole` is true; or if w is not `score` and the next word is `of`; or if w is `score`, `/(?<!\p{L})an?\s$/iu` matches the three code points before it, and `numbers.MANY` the 100 behind it. Otherwise there is no phrase at w.
- The next word is `of`, w is in `numbers.PARTS`, and the up to 5 code points before w do not match `/\bthe\s$/i`: words `a`, w; value 1/part.
- w is in `numbers.ORDINALS` with a value above 3: this word.
- An *integer* at w, with its words, value v and last word. Then with f, the next word:
  - f is `point` and words for 0 to 9 follow it: they are the decimals. The denominator is 10 to the power of their number.
  - f is in `numbers.PARTS` and does not belong to the next word, and v is 1, or f ends in `s`, or `whole` is true, or `-` stands directly behind the integer: v/part (`two thirds`).
  - f begins an added part: words `and` and those of the part, value v + part.
  - Otherwise v.

An *integer*: read words as long as they fit. At first `total` = 0, `group` = 0, `room` = 1000 and `big` = 10^18. With x the word at hand:

- x is `and`: it is passed over if the last word that was read is in `BIG` and no added part begins at `and`. Otherwise it does not fit.
- If x is not the first word, is not `second` and does not belong to the next word, let o be its value in `ORDINALS`, if it has one. If `group` > 1, let y be x without a final `th`, otherwise x.
- x is in `UNITS` or `TENS`, or o is less than 100: it fits if this value is less than `room` and is not 0 behind another word. It is added to `group`, and `room` becomes 10 if x is in `TENS`, otherwise 0.
- y is `hundred`: it fits if `group` < 100 and is not 0 behind another word. `group` = max(group, 1)·100, `room` = 100.
- y is another word in `BIG`: it fits if its value is less than `big` and `group` is not 0 behind another word. `total` += max(group, 1)·value, `group` = 0, `big` = value, and `room` = 1000, but 0 behind `dozen`.
- No other word fits. A word that has o and fits is the last one (`twenty fifth`, `one hundred fifth`, `two hundredth`).

The value is `total + group`. The words of the integer are those that were read, without `and`.

An *added part* at the word `and`: the next word is `a`, `an` (1) or in `UNITS` and not 0 (c); the word behind it is in `PARTS` (p); c < p; and if it is in `ORDINALS`, the word behind it is in `AFTER_PART` or there is none. Value c/p.

**Roman numeral**: a match m of `numbers.ROMAN` whose capitals match `numbers.ROMAN_VALUE`, as it is written, if m matches `/^(?:[IVX]{2,}|(?=.*X)[IVXLC]{3,}|[A-Z]{4,})$/`; or `numbers.ROMAN_CONTEXT` matches behind it; or m matches `/^[ivx]{2,}$/` and behind it matches `numbers.PLURAL` if m has two letters, `numbers.SMALL_WORD` if it has more.

**Share**: `numbers.SHARE` at s. The token is the match of `/[^\s([{]+(?=\s?$)/u` in the text from max(`last`, s − 40) to s, as it is written; none if there is no match or it is one of `in of as the per and or`, in any case.

**Rows.** Two neighbouring tokens A and B form a row if the text g between the `end` of A and the `start` of B, in `fold` of the whole text, matches `numbers.SPOKEN_JOINT`; or it matches `numbers.JOINT`, and either A begins with a digit, `-` or `.` and B with one of these, `^` or `_`, or B, without a final `s`, is in `BIG`; or `numbers.SPLIT_GROUP` matches at the start of A. A row has the form A + g + B, every run of whitespace in g as one space, no unit, and goes from A to B. If the last row has the same `to` as A, that row is extended instead of a new one.

**Recorded numbers** of a text: `[text, unit]` of its tokens, then of its rows.

**Value** of a form, a fraction or none:

- `-` or `minus ` in front negates.
- `/^(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d+))?([HKMBT])?(?:e(-?\d{1,3}))?$/` with digits before or behind the point: the decimal number, times 10^2, 10^3, 10^6, 10^9, 10^12 for `H K M B T`, times 10 to the exponent.
- `a/b` and `n a/b`, times the value of a word in `BIG` that may stand behind them after a space; none if b is 0.
- A phrase with `whole` true that covers the whole form.

**Comparing** a token with recorded numbers. Two forms are the same if they are equal, or if at least one of them begins with an ASCII letter and both have the same value. If no recorded number is the same: `number_missing`. If the token has a unit, and every recorded number that is the same has a unit, and none has this one: `unit_conflict`.

## A.5 Places

**`locate(text, anchor)`** gives a span or a reason. The parts are `tidy(exact)`, or `tidy(start)` and `tidy(end)`.

1. A part with fewer than 15 code points and fewer than two spaces: `anchor_too_short`.
2. In `collapse(text)`, the first part has to occur exactly once, occurrences may overlap: `anchor_not_found`, `anchor_ambiguous`.
3. The second part, if there is one: its first occurrence that begins at or behind the end of the first; none: `anchor_not_found`. A cut before it is inside a word: `anchor_splits_word`.
4. The span goes from the offset of the first code point to one behind the offset of the last one, in the original text. If a cut at its start or its end, or at the end of the first part, is inside a word: `anchor_splits_word`.

**`locateValue(text, tokens, value, within)`**, with the tokens of the fragment (A.7) and w = `tidy(value)`:

1. Tokens count if their form begins with one of `- 0-9 . ^ _` or has a value. If w has no code point of class N and no such token, taken from `from` to `to` and tidied, equals it: `not_a_number`.
2. `within` is located first; its reason is the result if that fails. The search then is limited to its span, otherwise to the whole text.
3. Every occurrence of w in the collapsed part is a candidate [a, b) in the original text. It is *whole* if the counted tokens that lie in it with `from` ≥ a and `to` ≤ b begin at a and end at b, neither cut is inside a word, and what stands between two of them matches `value.CONNECTOR` after `tidy`.
4. Exactly one whole candidate: its span. More: `anchor_ambiguous`. None, but candidates: `incomplete_number`. No candidate: `anchor_not_found`.

**`whole(text, structure, start, end)`** says whether a range of the whole text of a snapshot certainly consists of whole sentences. In doubt it does not. Only a fragment gives an anchor its place, but what stands before and behind the fragment decides here as well. Space is whitespace as in A.1. "Matches" means that a pattern finds a place in the string. A *small letter* is a code point of class Ll whose script is not Georgian: that language uses no others.

First move `start` forward and `end` back over space. Nothing left: no. Then all three have to hold:

1. *Balanced.* In the range R the number of the signs `" “ ” „ ‟ « »` is even, and there are as many of `( [ （ 「 『 【` as of `) ] ） 」 』 】`.
2. *It ends a sentence*: `ends(end + n)`, where n is the length of the match of `whole.NOTES_AFTER` in the `whole.REACH` code points from `end`, or 0.
3. *It begins a sentence.* The code point at `start` is no small letter. Let b be the position behind the last code point before `start` that is no space. One of these holds: b = 0; a section begins at `start`; `title(b)`; or `ends(b)`, and if there is an empty line between b and `start`, then `settled(b, start)`.

**`ends(at)`.** Let B be the up to `whole.REACH` code points before `at`, without a match of `whole.NOTES_BEFORE`, then without one of `whole.CLOSERS`. B matches `whole.STOP` and none of the patterns `whole.UNSURE`. At `at` stands a space or nothing, or B matches `whole.WIDE_STOP`. The next code point that is no space, if there is one, is no small letter, and of class Nd only if an empty line stands before it. *An empty line* between two places means at least two line feeds between them.

**`sentences(text)`** is the number of positions i for which the code point at i matches `whole.STOP` or `whole.CLOSERS`, that at i + 1, if there is one, does not match `whole.CLOSERS`, and one of these holds: `ends(i + 1)` in this text, or the code points from i − `whole.REACH`, at least 0, up to and including i match `whole.LABEL`.

**`title(at)`.** For a section with `section.start` < `at` ≤ `section.start` + 2 · length of its `label` (here in UTF-16 code units) + `whole.REACH`, the text from `section.start` to `at` and the label are equal, both after `tidy` and without a match of `/[\s.:\u2013\u2014-]+$/u`.

**`settled(at, start)`.** Let L be the start of the page before the one that `start` lies in, or 0, but at least `start` − `whole.FAR`. Go through the paragraphs that end at e, beginning with e = `at`, as long as e > L: if `title(e)`, yes; if not `ends(e)`, no; if the first code point of the paragraph is a small letter, yes; otherwise e is the position behind the last code point before the paragraph that is no space. If none is left: yes. Paragraphs are separated by empty lines.

**A quotation points back** if its `quote`, after `tidy`, matches `whole.POINTS_BACK`: it begins with a word such as "it", "both" or "however" that means something in a sentence before it. This refuses nothing. It is the flag `points_back` of D-ANCHOR.

## A.6 The sentence and its linters

**The sentence** of a claim: its pieces in order; text and topics as they are, for a value its `quote`, for a citation, a quotation and a value without `quote` one U+FFFC. The first two kinds are *typed*.

**The statement** of a claim is what a judge is asked about: its pieces in order; text and topics as they are, for a quotation or a value its `quote`, for a citation nothing; all of it `tidy`. Then every space before one of `.,;:` is dropped if a space or the end follows that sign, and a full stop at the end is dropped if one of `.!?` without a full stop before it precedes it. Its **bare words** are `fold` of the statement in small letters, with every run of `[^\p{L}\p{N}]` as one space, trimmed. The **passages** of a claim are the set of the `exactHash` of the fragments in its evidence.

**Glossary.** For every term, every occurrence of `tidy(term)` in the collapsed sentence is replaced by U+FFFC, code point for code point, if neither end is a cut inside a word (without compounds). An end at whitespace is always free. Occurrences are looked for in the original sentence, so terms do not hide each other.

**D-LINT-CITE.** Let t be `fold(sentence)`. Findings, as a range each:

- `citation_like`: every match of every pattern in `lint.CITATION_SHAPES`; for an authorial claim also of those in `lint.NAMED_WORKS`.
- `foreign_author`: every match of `lint.AUTHOR_GROUP`, unless `key` of the 200 code points before it equals the key of an author of a cited work or ends with a space and that key. And every match of a pattern in `lint.ATTRIBUTIONS`, unless each of the persons in its group `who` is an author: the group is divided at `/\s+(?:and|&)\s+/`, initials (`/^(?:\p{Lu}\.\s?)+/u`) are dropped, and the key of the person has to equal the key of an author or be the end of one, behind a space.
- `unbalanced_bracket`: with a stack over `([{` and `)]}`, every closing bracket that does not match the last open one (which is taken from the stack all the same), and every bracket left open.

`key(name)` is `fold` of the NFC in small letters, without `'`, U+2019 and `.`, every run of `[^\p{L}\p{N}-]` as one space, trimmed. The authors are those of the sources of all evidence of the claim (A.2).

**D-LINT-QUOTE**, on the sentence itself:

- `quotation_mark`: every code point in `lint.QUOTES`; one in `lint.PRIMES` if a letter follows it, or if neither a code point of class N, `)` or a prime nor a word of exactly one letter precedes it; two equal of `<`, `>`, `,` in a row; `≪` before and `≫` behind a letter; every match of every pattern in `lint.SET_OFF` in the folded text.
- `stray_apostrophe`: a code point in `lint.APOSTROPHES`, unless
  - letters stand on both sides and the language is not English, or the letters behind it match `lint.CONTRACTED`, or the letters before it match `lint.PREFIX`; or
  - a letter or number stands before it, `s` behind it, and no letter or number behind that; or
  - `s` or `S` stands before it, no letter or number behind it, and no such apostrophe came earlier in the sentence.

**D-GLYPH**, on each typed piece by itself:

- `status_glyph`: every match of every pattern in `lint.MARKS` in the folded piece; every code point in `lint.STATUS`; in other languages than English also every one of `Emoji_Presentation`.
- `control_character`: a code point that matches `lint.INVISIBLE`, or one that matches `lint.NARROW` with a letter on both sides.
- `unsupported_character`: in English a code point outside `typable` in `tables/unicode.json`; in other languages one that matches `lint.LETTER_SIGN` and is not in `kept` in `tables/fold.json`.
- `mixed_scripts`, not in English: a run of classes L and M with both a Latin letter and a match of `lint.OTHER_SCRIPT`.

Findings are ordered by start, then by the longer range first, then as they are listed above. The first one gives the reason. If the sentence of an absence has none, the queries of its searches follow, each trace in order: `query` with every match of `/(?<=^|[\s(+-])"([^"]+)"(?=$|[\s)])/gu` replaced by a space, its first group and a space, then `name: value` for every filter, in the order in which JCS has the names. They go through the same linter, without authors.

## A.7 Fragments: `segment@1`

`fragments.segmented` has to be what the text, the structure blob and the access level of the snapshot give. The `id` of a fragment is random and not compared.

1. **Regions.** For the access level `metadata` the whole text is one region. Otherwise the text is cut at 0, at its length, and at both ends of every section and of `references`. A region within `references` has the section `{label: "References", kind: "references"}`; another one that of the first section that contains it, or none. A label of more than 100 code points is cut to 100, and `…` is added.
2. **Paragraphs** of a region are divided by a U+000A, whitespace without U+000A, and a second U+000A. The second one begins the next paragraph, so three in a row divide twice. Whitespace at both ends is dropped, and so are empty paragraphs.
3. **Long ones.** While a paragraph has more than 1,200 code points: among the positions i from 1 to 1,200 with whitespace at i and none before it, take the last at which a sentence ends, else the last one, else 1,200. As long as the cut is inside a word, move it back by one; if it reaches the beginning, cut at 1,200. Both sides lose the whitespace at their ends.
   A sentence ends before i if, behind closing signs `)]"'”’»`, the last code point is one of `. ! ? … 。 ！ ？`; for a full stop, only if the 9 code points up to it do not match `segment.ABBREVIATION`; and if the next code point that is no whitespace is not of class Ll.
4. **Short ones.** In order, a piece is joined to the one before it if that one has fewer than 200 code points, or if the piece is the last of its region and has fewer than 200, and if both together have at most 1,200, counted from the start of the first to the end of the second.
5. For `metadata` there is one piece, the text without whitespace at its ends, or none.

A fragment has `start`, `end`, `exactHash` (SHA-256 of its UTF-8 bytes), `numbers` (recorded numbers of its text, in which every code point of a citation marker in `structure.citations` and of the number of a heading is replaced by U+FFFC first; the number of a heading is the match of `segment.HEADING_NUMBER` in the first 16 code points of a section), `page` (from 1, the first page range with `start` in it), `section`, and `flags` in this order: `secondary_citation` if a citation marker overlaps it, `intro_or_related` for the kinds introduction, related and background, `abstract_only` and `metadata_only` by the access level, `hidden_text` if its text matches `segment.HIDING`: characters that turn the order of others round, or cannot be seen.

The **selectors** blob is the JCS array of `{exact, prefix, suffix}` in the order of the fragments: the text of the fragment and up to 32 code points before and behind it.

An extracted text is usable only if it and every label of a section are in NFC and have no code point of class Cc but U+000A, and if all ranges of its structure are ordered, do not overlap and lie in the text.

## A.8 The checks of a claim

Each `check.recorded` with the actor `kernel`, a session, a claim as its target and a code of class D is computed from the events before it, for the version it names. Its `algorithm` has to be `code@1`. Compared are `verdict`, `reason`, `flags`, `runs` and `numbers`. Results that can be computed without the texts are compared also when the texts are missing.

| Check | Applies to | Result |
|---|---|---|
| D-KIND, D-HANDLE, D-READ-ORDER | D-KIND: all; the others: all but authorial | Fails as in A.3. |
| D-MOVE | quote, paraphrase | See below. |
| D-QUOTE-LEN | quote, paraphrase | For each piece of evidence, the longest of its span and of the `tidy` forms of all parts of `anchor` and `within` has at most `release.max_quote_chars` code points; otherwise `quote_too_long`. For each cited source whose snapshot is not `redistributable`: the *quoted amount* is at most `release.max_quoted_chars_per_source`; otherwise `source_quota_exceeded`. |
| D-ANCHOR | quote, paraphrase | For each piece of evidence in order: for the marker of a quotation `cut_sentence` if the access of the snapshot is `metadata`, whether its text is there or not; the reason that A.5 gives (neither is looked for if the claim has no derived content, A.3); or for the marker of a quotation `cut_sentence` if its span is not whole (A.5); or `quote_mismatch` if record and place contradict each other (below); if its text is missing, `inconclusive` with `text_unavailable`, unless a later one fails. Whatever the result is, a quotation that points back (A.5) has the flag `points_back`. |
| D-EVIDENCE-SECTION | quote, paraphrase | `reference_list` if a fragment has the section kind `references`. |
| D-NUM | all but authorial | `joined_number` if a cut at an end of an inserted value is inside a word of the sentence. Then the tokens of the masked sentence and the rows of the sentence made of them, without those that lie from `from` to `to` inside one inserted value, are compared with the *numbers of the evidence*; the first problem counts, tokens before rows. A row gives `joined_number`, a token `number_missing` or `unit_conflict`. The flag `unit_differs`, whatever the result is: for one of these tokens, rows left out, the numbers of the evidence have the same number (A.4), and never with its unit. No unit is a unit of its own here. |
| D-LINT-CITE, D-LINT-QUOTE, D-GLYPH | all | Fails as in A.6. |
| D-NUM-AUTHORIAL | authorial | `digits_present`, with the flag `digits`, if the masked sentence has a token. |
| D-NUM-RUN | authorial with such tokens | `fail` in any case. The reason is the first of `number_typed`, `own_data`, `number_not_in_run`, `number_in_run` that is the origin of one of the tokens (below). The first two are flags as well. `inconclusive` with `text_unavailable` if a stored text of `work/` that the rule looks at is not at hand. |
| D-ACCESS | quote, paraphrase | `inconclusive`: `metadata_only` if a fragment has the level `metadata`, else `abstract_only` if one has `abstract` and the policy does not allow it. |
| D-SECONDARY, D-SECTION | quote, paraphrase | `fail` with `secondary_citation`, `intro_or_related` if a fragment has this flag. |
| D-PREMISES | inference | A.10, from the labels of the premises at this point. |

In documents that are not in English, D-NUM and D-NUM-AUTHORIAL have the flag `numerals_unchecked`, behind `digits` and before `unit_differs`.

- **Record against place.** Contradictions are: evidence without `anchor` that has a `span` or a `quote`; no `span` or no `quote`, although there is an anchor; a span that is empty or not within the fragment; the relation `quotes` in a claim that is no quotation, or the other way round; a `quote` that is not in NFC, has another length than the span, or is not the slice at the span; a `quote` whose `tidy` form is not `tidy(exact)`, or does not begin with `tidy(start)` and end with `tidy(end)`.
- **Quoted amount** of a source S after a claim: over all versions of all claims of the history whose event stands before this one, and this version: the union of the spans in each extracted text of S, plus the lengths of the distinct `tidy` forms of all parts of `within`, and of `anchor` where there is no span.
- **Numbers of the evidence**: those recorded with the fragments of the claim; for an absence the recorded numbers of the `query` of each search; for an inference those of its premises, each in the version that was current before the inference, and so on through all layers.
- **D-NUM-RUN**: for every `exec.completed` of the history before the claim, for `stdout` and then each `after` of `changed`: the least position at which one of the tokens occurs with the same form among the tokens of the content, or among those of the content in which each comma of a match of `view.ROW` is a U+000A: the cells of a table. Files that are not UTF-8 or have more than 4,000,000 UTF-16 units have none. `runs` lists `{exec, blob, offset}`, and `numbers` each different token in the order of the sentence, as `{number, origin}`:
  - `number_not_in_run`, if none of these contents has it.
  - `number_typed`, if it had been typed before the first `exec.completed` of these whose contents have it: the `command` of an earlier `exec.started` has it, or a version of a file that `ws_write` or `ws_edit` made earlier has it and the version before that one does not.
  - `number_in_run`, if something from elsewhere was in `work/` before one of the `exec.completed` whose contents have it: a version of a file that neither a tool nor a command has made, or a `workspace.observed` without `run` and with `changesOmitted`.
  - `own_data` otherwise.

  Commands and files count whatever branch or document they belong to, because there is one `work/`. The *versions* of a file are, in the order of the events, the `after` of each change that `exec.completed`, `workspace.observed` and `workspace.written` name for its path. If the `before` of a change is there and is not the blob of the last version, it is a version, too, and neither a tool nor a command has made it. The same holds for the changes of a `workspace.observed` without `run`. A version that is `null` is no file.
- **D-MOVE** concerns only paraphrases that no person wrote. The *line* of a version are its passages (A.6). For every paraphrase version in the history that no person wrote, count the verdicts `fail` among the first verdicts (A.9) of M-SUPPORT-CHECK recorded before the claim, and add them up by line. The *total* of a line is its own count plus the largest total of a line that is a proper part of it. Let W be the line of the claim. If the largest total among the lines that are W or a part of it, or the sum of the counts of all versions with the bare words of the claim, on whatever passages, reaches `support.max_attempts_per_line`: `attempts_exhausted`. Otherwise, if W itself has a count: `move_not_allowed`.

**Checks of the snapshot and the workspace.**

- D-WEB-ID on a snapshot of a web page: `inconclusive` with `no_tls` if `url` or `finalUrl` or the target of a redirect in the last entry of `attempts` is not `https:`; with `redirects_missing` if `finalUrl` differs from `url` and that entry has no redirect. Otherwise it passes.
- D-ORIGIN on a file: `agent_file` if its hash stands in a manifest or a work blob of the project. Without blobs of the class `work` it cannot be computed again and rests on the record.
- D-SANDBOX: `sandbox_inactive` if a session of the document has `sandbox.active: false`.

## A.9 Which result counts

- **Class D about a claim**: results from the actor `kernel`, in the history, with a session, about this version. The last of each code counts, of those that do not count as missing. D-NUM, D-NUM-AUTHORIAL and D-NUM-RUN from before the last `glossary.updated` by a person count as missing. So do these three, D-QUOTE-LEN and D-ACCESS if the session they were recorded in has another policy.
- **Class D about a source**: results from the actor `kernel` about the source, on any branch; if a snapshot is asked for, those that name another one are left out. The last one counts, but a D-RETRACT with `retracted` or `withdrawn` stays in force until a later D-RETRACT has one of these reasons again or has `reinstated`.
- **First verdict.** The verifier behind a result of class M is JCS of `{actor, how}`, with `how` the `method` without `call`. For one version, the first result of a verifier counts; a later one replaces it only if the one that counts so far has a reason in `verdicts.TECHNICAL`.
- **Decisions of people** about a version: `human.decided` in the history with a human actor, this claim and version, and `on` equal to the hash of the event that recorded the version.

**The auditor.** Audits that count are `audit.started` in the history about this document that have only versions in `claims` which the history had before them, whose `auditor` (without `endpoint`) equals `roles.auditor` and whose `prompt` equals `prompts.auditor` of the session. An audit lasts until its `audit.completed`, if that is in the history. Results that count are M-SUPPORT-AUDIT of the actor `tool`, or `model` in the role `auditor`, recorded strictly within such an audit. Among those about any version of any claim, the last one without a technical reason, or else the last one, names the verifier in office. Versions of the same kind, with the same statement and the same passages (A.6), are one question, whichever claims of the history they belong to: the first verdict of the verifier in office among the results about all of them is *the verdict of the auditor* on each of them. A verdict `pass` counts only if one of these audits with the outcome `completed` ends behind it. With `roles.auditor.method: "none"` nothing counts.

## A.10 The label

The label of a claim is `label@1` of its current version, computed for all claims of the history. The input:

- `retracted`: the state is `retracted`, or the decision in force is `retract` and the claim is no title.
- `decision`: the last decision about the version that is no `override`. `sign`, `reject` and `accept_unverified` stand for themselves; `retract` on a title is a `reject`; anything else is none. A `sign` does not count if the verdict of the auditor that counts is `fail`, unless its `against` names the `check` of this verdict. When a claim is signed, `against` has to name the verdict of the auditor on it if that is a `fail`, and has to be absent otherwise; else `decision_not_valid`.
  Where a release asks for a signature (8.3), that on a claim with the flag `number_typed` or `own_data` is *in force* only if it names each of these flags in `origins`. That on a title is *in force* only as long as nobody but a person has changed what stands under it: no `claim.asserted`, `claim.revised` or `claim.retracted` of the history with another actor stands behind the last `sign` and is about a claim of the slot `body` in this section.
- `sources`, one per piece of evidence: `access`; `web` if the origin is `web`; `registry` if the origin begins with `registry:`; `checks`, in this order: the required ones (D-WEB-ID for a web page; D-ID and D-RETRACT for a record of a registry; D-ID, D-RETRACT, D-SNAPSHOT-ID otherwise), then D-SNAPSHOT-ID if it is not required but recorded and the source is no web page. D-WEB-ID and D-SNAPSHOT-ID are looked up for the snapshot, under the source of the snapshot and under its canonical one, the later result counts; the others under the canonical source. `overrides`: the checks for which an `override` of this version names the canonical source and an `observed` result equal to the one that counts.
- `premises`: for each premise `retracted` if it is missing or retracted, `revised` if its current version was recorded after the inference, else its label.
- `auditor`: `none` or `required`. `auditorVerdict`: the verdict that counts. `allowAbstract`: `support.allow_abstract_support`.

**D-PREMISES**, with the first that applies: `rejected` among the premises: `fail`, `premise_rejected`; `retracted`: `fail`, `inactive_premise`; `revised`: `fail`, `premise_revised`; all `verified`: `pass`; otherwise `inconclusive`, `premise_unverified`.

**The function.** The first step that gives a result ends it. *missing* and *open* are lists that grow on the way.

1. Retracted: `none`. The claim is no part of the document.
2. A binding check has failed, in the order D-HANDLE, D-READ-ORDER, D-ANCHOR, D-QUOTE-LEN, D-EVIDENCE-SECTION, D-NUM, D-LINT-CITE, D-LINT-QUOTE, D-GLYPH, D-KIND, D-MOVE: `rejected[D]` with its reason.
3. The decision is `reject`: `rejected[H]`.
4. Binding checks that are `inconclusive` go to *open*. Required checks of the kind without a result go to *missing* (`requiredChecks` in `vectors/labels.json`).
5. For every source, for each of its checks that has a result and is not overridden: `fail` gives `rejected[D]` with its reason; `inconclusive` goes to *open*. Its required checks without a result go to *missing*.
6. An inference: D-PREMISES that fails gives `rejected[D]` with its reason. No premise, or one that is `pending`, adds `premise` to *missing*.
7. A quotation or a paraphrase without a source adds `D-ID` to *missing*.
8. The base label:
   - authorial: `authorial`;
   - else, if *open* is not empty: `unverified` with the reason of its first entry;
   - inference: `unverified` with the reason of D-PREMISES if that did not pass; `verified[H]` if it is signed; else `unverified`;
   - quotation, absence: `verified[D]`;
   - paraphrase, the first that applies: a source with access `metadata`: `unverified`, `metadata_only`; one with `abstract` that is not allowed: `unverified`, `abstract_only`; signed: `verified[H]`; the verdict of the auditor is `fail`: `rejected[M]` with its reason, at once; `pass`: `verified[M]`; `inconclusive`: `unverified` with its reason; no verdict: `unverified`, and M-SUPPORT-AUDIT goes to *missing* if an auditor is required.
9. *missing* is not empty: `pending`.
10. The base label is `unverified` and the decision is `accept_unverified`: `accepted_unverified`. Otherwise the base label.

A label in the record has `by` (the letter in brackets) and `reason` only where they are given here.

**Flags** of a claim, sorted by code unit, each once: the flags of the last result of every check of class D about the version; `secondary_citation` and `intro_or_related` if D-SECONDARY or D-SECTION failed; for the source of each piece of evidence `abstract_only` or `metadata_only` by access, `web_source`, `hidden_text` if its page had hidden text or the fragment has this flag, the flags of the D-RETRACT and D-VERSION in force, and `newer_version` or `published_version` if D-VERSION failed with it; `post_audit_revision` if the version says so, or if the verdict of the auditor on it is a `pass` that counts and stands behind a rejection: his verdict on another question is `fail`, was recorded before the first version that asks this one, and that question has the same bare words or shares a passage; `out_of_context` if the claim is a quotation and the verdict of the auditor on it is `fail`; `glyph_fallback` if one of its typed texts, topics or quotes has, after NFC, a code point that is not in ASCII, not U+0085, 2028 or 2029, and not in `table` in `tables/latex.json`. A combining mark in the list `accents` there does not count if it follows an ASCII letter, or another such mark behind one.

## A.11 The document

**IR.** `{slug, title, language, branch, sections}`. Sections: first those of the plan in force, in its order, then others in the order of their first claim; without retracted claims, and without sections that have none. A section has `slug`, `title` (the text of its heading), `heading` and `paragraphs`: the body claims by `paragraph`, then `ord`. A claim is `{claim, version}` with its current version. The hash of the document is SHA-256 of the JCS of this object.

**`document.built.labels`** has the label of the heading and then of every body claim, section by section, as `{claim, version, label, by?, reason?, flags}`.
