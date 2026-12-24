<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# Annex C. The files of a build: `builder@1`

Normative annex to [the bundle format](../bundle-format.md). A build turns the history of a session into files; the same history gives the same bytes. This annex is the complete statement of `builder@1`. A build whose `document.built.algorithms` differs in any entry from the one in the test vector is not computed again (`other_algorithm`, section 9); its labels are, as long as `label` is known.

Conventions and terms are those of [Annex A](claims.md); `plain`, `foldr` and the reading of CSL-JSON those of [Annex B](registries.md). In templates `‹…›` stands for a value, `⏎` for U+000A where it matters; other line breaks in code blocks are U+000A too. All files are UTF-8, in fact ASCII. Test vector: `conformance/vectors/document.json`, a whole history with the files of its build.

The history is that of the session `document.built.branch`, up to the event before `document.built`. Labels and flags are those of A.10.

## C.1 Which files

| Path | Target | Class of the blob |
|---|---|---|
| `review.tex` | review | `source_text` with the sources whose text it has, each by the ID under which its snapshot is stored, also after a merge, and in the order of code units; `public` if there are none |
| `review-redacted.tex` | review | `public` |
| `sections/‹slug›.tex`, one for each section of the IR | clean | `public` |
| `refs.bib` | clean | `public` |
| `review.bib` | review | `public` |
| `keraia-review.sty` | review | `public` |
| `keraia-unicode.sty` | both | `public` |

`document.built.files` lists them sorted by the code units of the path. `targets` says which there are. `review.tex` is missing if the text of a fragment in the evidence was not there when it was built, `review-redacted.tex` if one that may be passed on was not. The two `.sty` files are constant: `conformance/tables/keraia-review.sty` and `keraia-unicode.sty`.

## C.2 Characters

**tex(t)**, `unicode-latex@1`: bring `t` to NFC; every run of the ten code points U+0009 to U+000D, U+0020, U+0085, U+2028, U+2029 becomes one space. Then for every code point c:

1. If c and the one before it are one of the pairs `--`, `''`, ` `` `, `,,`, `<<`, `>>`, `` ?` ``, `` !` ``, write `{\kern0pt}` first. The one before is the code point directly before c in the text, also if it was a combining mark.
2. A letter A–Z or a–z followed by combining marks that are keys of `document.latex.ACCENTS`: begin with the letter, `\i` and `\j` for i and j, and for each mark in order put `\‹command›{` and `}` around it. All these marks are done.
3. Else the entry of `table` in `tables/latex.json`.
4. Else, if c is not between U+0020 and U+007E: `\keraiaU{‹hex›}`, with the code point in capitals and at least four digits. It is *missing*.
5. Else c itself.

**texb(t)**, for BibTeX: the same with two changes. `{` is `\textbraceleft{}` and `}` is `\textbraceright{}`. A piece from 2 to 4 that matches ``/^\\(?:[a-zA-Z]|[`'^"~=.]\{)/`` is put into braces; so are the two names for braces.

**quoted(t)** is `\textquotedblleft{}‹tex(t)›\textquotedblright{}`. **word(n)** is a label or a flag with `-` for every `_`.

## C.3 Runs

A claim is a list of runs, made from the `ir` of its version. Nodes in order:

- `text`: typed text.
- `cite`: a citation of the canonical source of the fragment. If the last run is a citation, or the last is typed text of whitespace only behind a citation, the node joins that citation (the whitespace goes); a source is named once.
- `quote`: the `quote` of the evidence between quotation marks; then a citation as for `cite`.
- `value`: the `quote` of the evidence; then a citation, unless a later node of the claim points at evidence of the same source.
- `absence`: the text of C.4.

**tex of runs**: from left to right. A citation first removes one space at the end of what there is so far, then adds `~\cite{‹keys, with commas›}`, and in a review its references. A quotation adds `quoted(t)`, other runs `tex(t)`. The whole is trimmed.

The key of a source is that of the last `bibkey.assigned` for it, whatever session it names. The **assignment** of keys is not computed again; every cited source has to have one, and no two the same.

## C.4 The sentence of an absence

The searches of its `traces`, in order, form groups: one for each pair of `tidy(query)` and `filters`. Every group gives a sentence, each with a space behind it, and one more follows:

```
A search of ‹registries› on ‹day› with the query “‹query›” reported ‹n› records and returned ‹m› of them.
None of the returned records was judged by the agent to match: ‹topic›.
```

*Why a sentence for each:* in one for all queries it would read as if every registry had been asked for everything.

- Of each registry one entry in the `results` of the group counts, the one with the most `ids`, and of several such the last: who is asked for the same twice has the same records.
- Registries are those with an entry, in the order of the first one, named as in `document.model.REGISTRY_NAMES`, else by their ID. A list is `A`, `A and B`, `A, B and C`.
- Days are the first ten characters of `ts` of the searches of the group. More than one: `between ‹first› and ‹last›` instead of `on ‹day›`.
- Query and filters are those of the first search of the group. Behind the closing mark of a query with filters: ` (limited to ‹name›: ‹value›, …)`, sorted by name.
- n is the sum of `count` of the entries that count; `1 record`. m is the number of different `ids` in them.
- A registry that is in `registries` of a search of the group and has no entry was silent. If there are any, behind `them`: `; ‹list› did not answer`.

The queries, the filters and the topic are typed by the agent; the rest are words of the kernel.

## C.5 The evidence

Claims with the label `rejected` are in no text but the build report; the others are *shown*. Of the shown claims, headings and body in document order, take the evidence in order. Every fragment gets a number, from 1, when it is used first. **Cited works** are the sources of these fragments, in this order, each once.

An entry is:

```
\keraiaevidence{‹n›}\cite{‹key›}‹place›. ‹read›
\begin{keraiafragment}
‹body›
\end{keraiafragment}
\noindent Used by ‹uses, with ", " between›.⏎
```

- **place**: `, section ‹quoted(section.label)›` and `, page ‹page›`, as far as the fragment has them.
- **read**: `Read: ‹version› (‹access›), ‹tex(readAs)›, from ‹tex(origin)› on ‹fetchedAt›.` with version `the published version`, `the accepted manuscript`, `a preprint` or `a version of unknown status` for `published`, `accepted`, `preprint`, `unknown`; access `full text`, `abstract only`, `registry record only`; the first ten characters of the time. For a web page the address (`finalUrl`, else `url`) stands before `from` as `‹tex(address)›, `, and the time is its first 19 characters with ` at ` for `T`.
- **body**: `tex` of the whole fragment. In `review-redacted.tex`, if the snapshot is not `redistributable`: `This text may not be passed on. Characters ‹start› to ‹end› of the extracted text, SHA-256 \texttt{‹exactHash without sha256:›}.`
- **use**: `\keraiaclaim{‹handle›} (‹relation›‹words›)`, relation `quotation`, `number` or `support` for `quotes`, `value`, `supportedBy`. Words are a space and `‹quoted(…)›` of `within.exact`, or else of `quote`, if there is one. *Why never two parts with dots:* a "not" may stand between them.

## C.6 The review

**mark** of a claim: for an inference `\ from ` and its premises as `\keraiaclaim{‹handle›}` with `, ` between; then `\keraiamark[‹by›]{‹word(label)›}{‹handle›}`, without the brackets if there is no class; with flags `\keraiaflags{‹words, with ", " between›}`. The handle of a claim is the one that `handle.issued` gave it, in whatever session; without one `c:00000`.

**statement**: the tex of the runs, where every citation is followed by `\keraiaref{‹n›}` for each number of its evidence, once each. In an absence the typed parts stand in `\keraiaauthorial{‹…›}`. The labels `authorial`, `unverified`, `accepted_unverified` and `pending` are put into `\keraiaauthorial{‹…›}`, `\keraiaunverified{‹…›}`, `\keraiaaccepted{‹…›}`, `\keraiapending{‹…›}`. Then the mark and U+000A.

The **title** is that of the IR; if one of the linters of A.6 (citations, quotation marks, characters, in this order, without names of authors) finds something in it, the slug.

```
% Written by Keraia (builder@1). Every citation, quotation and mark comes from recorded data.
\documentclass{article}
\usepackage{keraia-review}
\usepackage{keraia-unicode}
\title{‹tex(title)›}
\author{}
\date{}
\begin{document}
\maketitle
\begin{keraiasummary}
Statements in this document: ‹counts›. ‹removed› removed after a failed check or by a person‹withdrawn›; the build report lists them with the reasons.‹context›‹numbers›

A verified statement has a class. D: the kernel compared a quotation with the stored text, or the statement describes a recorded search. M: ‹auditor›. H: a person signed it. Authorial statements make no claim about a source. Everything else is not verified. The numbers E1, E2 lead to the evidence at the end.
\end{keraiasummary}
‹sections›
\bibliographystyle{plain}
\bibliography{review}

‹evidence›\end{document}⏎
```

- **counts**: `‹n› ‹word(label)›` with `, ` between for the labels `verified`, `authorial`, `accepted_unverified`, `unverified`, `pending` that occur, in this order; `none` if there are none. Headings count.
- **removed**: `One statement was`, or `‹n› statements were`, for the claims with the label `rejected`.
- **withdrawn**: `, and ‹n› more had failed a check before they were withdrawn or reworded` for the n entries of `withdrawn` in the build report; `it was` for one, and nothing for none.
- **context**: ` Quotations that the auditor sees taken out of their context: ‹n›.` and ` Quotations whose context nobody has judged: ‹n›.` for the entries of `context` in the build report, each only if there are any.
- **numbers**: ` Statements with numbers that the agent had typed, or computed from data of its own: ‹n›.` for the shown claims, headings included, with the flag `number_typed` or `own_data`, if there are any.
- **auditor**: `the auditing model of this session judged that the evidence supports it`; if the method of the auditor is `none`: `a model audited it; this session has no auditing model, so no statement is of this class`.
- **sections**, directly one after the other: U+000A, `\section{‹tex of the runs of the heading, without references›}`, U+000A, `\noindent‹mark›` with U+000A and another U+000A, then the paragraphs: the statements of the shown claims, U+000A between two paragraphs, empty ones left out. A heading that is not shown gives `Section ‹i›` with its number from 1, and nothing but the U+000A for the mark.
- **evidence**: `\section*{Evidence}⏎`, then the entries with U+000A between two, or `No statement of this document points at a source.⏎`.

## C.7 The manuscript

`sections/‹slug›.tex`:

```
% Section ‹slug›, written by Keraia (builder@1). Edits here are not checked.
```

then, if `\keraiaU{` occurs below, `% Needs \usepackage{keraia-unicode} in the preamble.⏎`, then the block of the heading and the paragraphs with U+000A between them; a paragraph is its blocks one after the other. A block is

```
% keraia c=‹claim› v=‹version› label=‹label› h=‹hash›
‹text›
```

for the labels `verified`, `authorial` and `accepted_unverified`, with the label as it is recorded, and `% keraia omitted c=‹claim› label=‹label›⏎` for all others. The text is the tex of the runs without references, for a heading in `\section{‹…›}`. Behind the comment for an omitted heading stands `\section{Section ‹i›}⏎` with its number from 1, or the text below would stand under the title of another section. The hash is that of the text with every run of `\s` as one space, trimmed.

## C.8 The bibliography

`review.bib` has an entry for every cited work, with U+000A between two; `refs.bib` has those of them, in the same order, that a citation in the manuscript names. From the CSL-JSON, read as in B.3 (`text(x)` is `tidy(plain(x))`, `literal(x)` is `tidy(x)`):

```
@‹type›{‹key›,
  ‹name› = {‹value›},
}
```

in this order, without empty values:

| Name | Value |
|---|---|
| `author` | the persons of `author` with ` and ` between |
| `title` | the words of `text(title)`, divided at spaces, each as `texb`; a word is put into braces if its texb has `\ensuremath{` or `\keraiaU{`, or if it has an upper-case letter (`Lu`) that is not its first character, or has upper-case letters and no lower-case ones |
| `editor` | the same for `editor`; only `book`, `incollection` |
| `journal`, `booktitle` | `container-title`; `journal` for `article`; `booktitle` for `inproceedings` and `incollection`, there without it `event-title` |
| `series`, `volume` | `collection-title`; `literal(volume)`; not for `misc` |
| `number` | `article`: `literal` of `issue`, else `number`; `techreport`: `number`, else `issue` |
| `pages` | `literal(page)`, divided at `/\s*[-\u2010-\u2015]+\s*/`, the parts with `--` between; not for `misc` |
| `edition` | `literal(edition)`; only `book` |
| `school`, `institution`, `publisher` | `publisher`; `school` for `phdthesis`, `institution` for `techreport`, `publisher` for all others; not for works on arXiv |
| `address` | `publisher-place`; not for `misc` |
| `year` | the year, if it is between 1000 and 2999 |
| `eprint`, `archivePrefix` | works on arXiv: the ID, and `arXiv` |
| `doi` | the DOI, if the source ID begins with `doi:` |
| `howpublished` | web pages: `\url{‹address›}` |
| `url` | all others: the address |
| `note` | `Accessed ‹day›`: web pages, the last day on which a fragment of the evidence was fetched |

Values are `texb`, except `eprint`, `doi` and the addresses, which are *verbatim*: every `%` that is not followed by two hexadecimal digits, and every character outside of ``!$%&'()*+,-./0-9:;<=>?@A-Z[]_a-z``, is percent-encoded as UTF-8. The **address** is `https://arxiv.org/abs/‹ID›`; `https://doi.org/‹DOI›`; for `url:` the rest of the source ID; else `URL`. It has to begin with `http://` or `https://`, and `#` and what follows is cut off. A work is on arXiv if its ID begins with `arxiv:`, or its DOI with `10.48550/arxiv.`. The **type** is `misc` for works on arXiv and web pages, else `document.bibtex.TYPES[type]`, else `misc`.

**Persons**: a literal name is `{‹texb(text)›}`, and so is a family name without a given one. Otherwise `‹family›, ‹given›`, each in braces if it matches `/,|\band\b/i`.

## C.9 The build report

`document.built.report` is a public blob with the JCS of an object:

| Key | Value |
|---|---|
| `format`, `builder` | `keraia/build-report@1`, `builder@1` |
| `algorithms`, `policy`, `branch`, `document` | as in `document.built` |
| `ir` | hash of the IR |
| `title` | `text`; with `reason` if a linter objected (C.6) |
| `claims` | one entry per claim in document order: `claim`, `version`, `handle`, `label`, `by`, `reason`, `section`, `kind`, `flags`, `review` and `clean` (whether it is there), `missing` (the list of A.10), `checks`: for every code that has a result for this version, in the order of its first result, the last one, both without the results that count as missing (A.9): `code`, `verdict`, `reason`, `algorithm`, `flags` if there are any |
| `removed` | the rejected claims: `claim`, `version`, `handle`, `label`, `by`, `reason`, and `text`, the line as it was typed |
| `withdrawn` | what had failed before it was withdrawn or reworded: all versions of retracted claims, and those of the others that have a later one, claims in the order in which they were first asserted; with a result that failed among the last ones of each binding check (A.10) and of the two support checks. `claim`, `version`, `handle` (`null` if none was issued), `text`, and `failed`: `code` and `reason` of each such result, in the order of the first result of the check, all without the results that count as missing (A.9) |
| `context` | the quotations that are in the review and whose context is in doubt, entries as in `omitted`: `disputed`, if the verdict of the auditor that counts (A.9) is `fail`; `unjudged`, if there is none or it is `inconclusive` |
| `omitted` | claims that are in the review and not in the manuscript, the same without `text` |
| `glyphs` | for every missing code point of C.2, sorted: `code`, with `handles` of the shown claims and `sources` of the entries in `review.bib` that need it |
| `obligations` | `unsigned_plan` with the `plan`, if no person has read the title of the document (8.3); then for each claim, headings included, in the order in which they were first asserted, except that the premises of an inference come before it, if they are neither `retracted` nor `revised` (A.10). A claim gives at most one, the first that applies: `pending_check`; `unsigned_inference` for an unverified inference without a signature; `unverified_claim`; for a claim without a signature in force (A.10): `disputed_quote` if it is a quotation with the label `verified` and the flag `out_of_context`; `unsigned_absence` if it is an absence with the label `verified`; if it is authorial, `unsigned_digits` with the flag `digits` and else `unsigned_authorial`. `origins` has those of the flags `number_typed`, `own_data` that the claim has, in this order, and is absent without one |
| `search` | see below |
| `files` | `path`, `sha256`, and `bytes`, the number of UTF-16 code units, of each file |

Other optional values are left out, never `null`. **search** counts what the history and the conversations it asked for have (6.1, rule 2), because a colleague searches as well: `registries`, sorted, with the number of `searches` that have a result from it, the sum `reported` of `count` and the number `returned` of different IDs; `unanswered`, the registries that a search asked without a result, sorted; `candidates`, the different canonical sources behind the handles issued for works; `read`, for every source with an issued fragment the best access, as `full_text`, `abstract`, `metadata`; `cited`, the number of cited works; `uncited`, the works with the access `full_text` in `read` that are not among them, as `source`, sorted. First in that list, with `opposes: true`, stand the works that are not cited and of which a verdict says that they show the opposite: a fragment of them is evidence of any version of a claim that has a `fail` of M-SUPPORT-CHECK or M-SUPPORT-AUDIT with the issue `direction`, whatever their access.
