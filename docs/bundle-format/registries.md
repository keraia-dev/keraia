<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# Annex B. Checks from the answers of registries

Normative annex to [the bundle format](../bundle-format.md). It states how `D-ID@1`, `D-RETRACT@1`, `D-VERSION@1` and `D-SNAPSHOT-ID@1` follow from recorded answers. A verifier asks no registry. It reads the answers that stand in the bundle and has to reach the recorded result.

The rules are long because registries are inconsistent. A verifier that does not implement one of these algorithms treats it like an unknown one: the check becomes `consistency_only` (section 9), never `passed`.

**Conventions.** Those of [Annex A](claims.md): patterns are regular expressions of ECMAScript 2024 and stand between slashes with their flags; `title.EDITION` is the constant `EDITION` in the group `registry.title` of `conformance/tables/constants.json`. `\s`, `\p{…}`, NFKD and lower case follow Unicode 17.0. "A pattern without the flag `g` is removed or replaced once, at its first match; with `g` everywhere. "The first" is the first in the order of the list. Sorting is stable. Test vectors: `conformance/vectors/registries.json`.

## B.1 Text

- **Entities**: `&#d;` with up to 7 decimal digits, `&#xh;` with up to 6 hexadecimal ones, and the names in `text.ENTITIES`, without regard to case. Unknown names, zero, surrogates and numbers above 10FFFF stay as they are.
- **plain(t)**: decode entities, twice. Replace every match of `/(<(?:mml:)?mmultiscripts\b[^<>]*>)((?:(?!<\/?(?:mml:)?mmultiscripts\b)[^])*?)<(?:mml:)?mprescripts\s*\/>((?:(?!<\/?(?:mml:)?mmultiscripts\b)[^])*)/g` by `$1$3$2` (`[^]` is any character): the prescripts come first. Remove `/<\/?[A-Za-z][\w:.-]*(?:\s[^<>]*)?\/?>/g`. Replace `/\\(?:var)?([A-Za-z]+)\s*/g` by `text.TEX_LETTERS[name]`, else by the name itself if its lower case is in `text.TEX_WORDS`, else by nothing. Remove `/\\[^A-Za-z\s]|[{}$]|(?<=\w)[_^](?=\w)/g`. Every run of `\s` becomes one space; trim.
- **foldr(t)**: NFKD, remove `\p{M}`, lower case, then replace every key of `text.LETTERS` by its value.
- **words(t)**: `foldr(plain(t))`, remove `/['’‘ʼ`´]/gu`, then all matches of `/[\p{L}\p{N}]+/gu`. **joined(w)** is a list of words written without anything between them.
- **distance(a, b)**: Levenshtein distance over code points.
- **forms(t)** of a registered title: some publishers file every formula twice, as text and in TeX (`the mod k $k$ index`). In `t` replace every `$` by U+0000 and take s = `plain` of it. W are the matches of `/[\p{L}\p{N}]+/gu` in s, numbered from 0, with their places. A word of W is a *symbol* if `foldr` of it has one character or is in `text.GREEK_NAMES`, or if it matches `/\d|\p{Script=Greek}/u`. J(i, k) are the words i to k − 1, each as `foldr`, joined. Go through i = 1, 2, …:
  1. The *gap* between the words i − 1 and i has to match `/^[\s\0()[\]{}\p{Sk}]*$/u`; if not, go on with i + 1.
  2. For k from the smaller of i + 12 and the number of words down to i + 1: h is the largest number below i for which J(h, i) is at least as long as J(i, k), or 0 if there is none. The words i to k − 1 are a copy if J(h, i) = J(i, k), and the gap contains U+0000 or one of these words is a symbol. The first k with a copy counts: what stands in s from the end of the word i − 1 to the end of the word k − 1 is dropped, and i goes on with k.

  Nothing dropped: `forms(t)` is `t` alone. Else c is the rest of s without U+0000, and the result is c, `t` if the gap of every copy contained U+0000, and `t`, c if not.

## B.2 Identifiers

**doi(t)**, the first DOI in a text:

1. Decode entities once. If `/%[0-9a-f]{2}/i` matches, decode percent-encoding; if that is not valid UTF-8, leave it. `\_` becomes `_`.
2. Take the first match of `/10\.\d{4,9}(?:\.\d+)*\/\S{1,400}/`. None: no DOI.
3. If `t` begins like `/^\s*https?:/i`, remove `/[?#].*$|\/(?:full|pdf|abstract|epdf|html)\/?$/`.
4. Until nothing changes: remove `/[.,;:'"”*]+$/`; then for `()`, `[]`, `{}`, `<>` in this order remove the last character if it is the closing one and there are more closing than opening ones.
5. A–Z become small letters. A DOI that begins with `10.5555/` is none. One that begins with `10.48550/arxiv.` loses `/v\d+$/`. Any other that ends in `/` is none.

**short(t)**, a DOI as shortdoi.org abbreviates it: the first group of `/^(?:https?:\/\/(?:dx\.|www\.)?doi\.org\/|doi:\s*)?(10\/[a-z0-9]+)$/i` in `t` after trimming, in small letters. A DOI that begins with `10/` is a short one.

**arxiv(t)**: the first match of `/(?:\barxiv\b[\s:./]*(?:org\/)?(?:(?:abs|pdf|html)\/)?|\b(?:abs|pdf|html)\/)(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v(\d{1,3}))?(?!\d)/i`. The ID is the first group with small letters A–Z and with `/\.[a-z]{2}\//` replaced by `/`; the version is the second group.

**Source ID of a DOI**: `10.48550/arxiv.X` is `arxiv:X`, any other DOI `d` is `doi:d`. In the other direction `arxiv:X` has the DOI `10.48550/arxiv.X`; source IDs with other prefixes have none.

## B.3 What an entry says: the claim

The input is a CSL-JSON item. For a bibliography it is `entries[].csl` of `bibliography.recorded`, for a source the blob `csl` of the last `source.registered`.

**Statements** are, in this order and if present: `DOI`, `URL`, `archive_location`, `number`, `container-title`, the *bare* lines of `note` (divided at `/[\n;]/`), `publisher`. Every rule on lines of `note` divides it in this way. A line is bare if nothing matches `\p{L}` after this is removed: `/\[[^\]]*\]|https?:\S+|10\.\d{4,9}\/\S+|\b[a-z-]+(?:\.[a-z]{2})?\/\d{7}|(?<=\d)v\d+\b|\b(?:arxiv|e?-?prints?|preprint|doi|available|at)\b/gi`. A statement is an **address** if it matches `/https?:/i` and not `/https?:\/\/[^/]*\b(?:doi|arxiv)\b/i`.

| Field | Rule |
|---|---|
| arXiv IDs | `arxiv(s)` of every statement; before them that of `arXiv:` + `archive_location` if `archive` is `arxiv` in any case |
| `dois` | `short(DOI)`, `short(URL)`, `doi(s)` of the statements that are no addresses, the DOIs of the arXiv IDs; each once |
| `links` | for every address without an arXiv ID its *readings*, unless there are none or one of them is in `dois` |
| `mentions` | for every line of `note` that is not bare: `doi`, then the DOI of `arxiv` |
| `arxivVersion` | the first version among the arXiv IDs |
| `title` | `plain(title)` |
| `authors`, `truncated` | `author` without those that match `/^(?:others\|et\.? al\.?)$/i` (the literal name, or a family name without a given one); `truncated` if there was one |
| `editors` | `editor` |
| `year` | the first number of the first of `issued.date-parts` |
| `venue` | `container-title`, else `event-title` |
| `kind` | `preprint`, or `work.CSL_KINDS[type]`, else `other` |
| `forthcoming` | whether the venue or a line of `note` matches `/\b(?:to appear\|in press\|forthcoming\|accepted\|submitted\|under review\|in preparation)\b/i` |
| `translated` | whether `title` (as it stands) or a line of `note` matches `title.TRANSLATED` |
| `text` | `note`, if there is no title |

It is a preprint: without a venue, if the type is `article`, or if there is an arXiv ID and the kind of the type (unknown types count as `article`) is `article`; with a venue, if the series of the venue is `arxiv` (B.6) or it matches `/\bpreprint\b|\bbiorxiv\b|\bmedrxiv\b/i`.

**Readings** of an address `u`: begin with `doi(u without /&(?!lt;|gt;|amp;).*$/)`. Note it, remove `/(?:(?<=\d)v\d+|[/.][^/.]*)$/`, apply `doi` again. Stop when there is no DOI, when it is the same as the last one, or after six.

**Names in CSL**: a name with `family` is a person; a `non-dropping-particle`, else `dropping-particle`, stands before the family name with a space. Without `family` the `literal`, else `name`, else `given` is a literal name.

## B.4 Titles

**Notices in titles.** `bare(t)` is `plain` of `t` with `/<br\s*\/?>/gi` replaced by `: `. A title has a notice if a pattern of `title.NOTICES` matches it; the first pair that does gives the effect. `title(t)` is `bare(t)` with those patterns removed one after the other; if something was removed, the rule is applied to the rest again. **core(t)** is `title(t)` without the first match of `title.TRANSLATED`, then without the first match of `title.EDITION`.

**compare(claimed, registered)** gives `same`, `variant`, `close`, `different` or `unknown` for two titles:

1. In the registered title, as it was sent, replace every match of `title.HOLE` by ` … `: blank lines stand where a formula was. Then take c = `title()` of the claimed one and g = `title()` of the registered one. Of each take `core()`, remove every match of `title.PART`, take the words and write them with one space between; replace every match of `title.DAY_FIRST` by `$2 $1`, then every match of `title.MONTH_FIRST` by `$1 $2`; divide at the spaces: `a` for the claimed title, `b` for the registered one. If one list is empty: `unknown`.
2. `same` if `joined(a) = joined(b)`. Also `same` if g contains between one and eight runs of U+FFFD and `joined(a)` consists of the joined words of the parts between them, with one or two arbitrary characters for each run.
   Else `variant` if `b` is telling (see 3), g contains between one and three characters `…`, and `joined(a)` consists of the joined words of the parts between them, with one to 40 arbitrary characters for each `…`.
3. `variant` if `a` is a *part* of the registered title or `b` one of the claimed title (g and c). A list of words is **telling** if it has at least 4 words or at least 20 letters; only such a list can be a part. Divide the title at the matches of `/(?<=[:?!.])\s+|(?<=[:：])(?=\p{L})|\s+[-–—]+\s+|—|\s+(?=[(\[])/u`. For some cut between two of the pieces, with a space between the pieces of a side, the list equals, joined, the joined words of one side, and the words of the other side, with a space between, do not match `title.REPLY` if the list is the front, and not `title.ABOUT` if it is the back.
4. Otherwise take the differences: with the lengths of the longest common subsequence L(i, j) of the rest of `a` from i and of `b` from j, go from (0, 0); equal words are kept; else take the next word of `a` if `b` is at its end, or if `a` is not and L(i+1, j) ≥ L(i, j+1); else the next word of `b`. Words taken between two kept ones are one difference, with a side in `a` and a side in `b`. A difference does not count if its sides, joined, are equal, or are equal after `/^(\d{1,3})([a-z]{1,2})$/` was replaced by `$2$1` in both (`235U`, `U-235`). If no difference is left: `same`.
5. Each difference is a *slip*, *unclear* or *another word*. Remove `title.ARTICLES` from both sides and join them to x and y. Equal: slip. y empty and x matches `/^(?:and|und|et)(?:[ivx]+|\d+)$/`: unclear. The shorter one has fewer than 5 letters, or the characters of class N differ: another word. Bring both to one spelling: replace `/[ao]e/g` by `e`, `/ou(?=r)/g` by `o`, `/ph/g` by `f`, `/z/g` by `s`, `/re$/` by `er`, `/(.)\1/g` by `$1`. Equal: slip. A distance above 2 (above 1 if the shorter of x and y has fewer than 9 letters): another word. Else slip if the first five letters agree, unclear if not.
6. `variant` if there are at most 3 differences and all are slips.
7. `close` if the longer list has at least 4 words, the kept words are at least 6/10 of it, and the lists *share words*: of the sets of words with more than 3 letters at least two words are common, and at least half of the smaller set. It is *close and unclear* if no difference is another word.
8. `different`.

Against several registered titles the best result counts, in the order above; of two equal ones the one with fewer differences. Without registered titles: `unknown`.

**English.** Count the words that are in `title.ENGLISH` and those in `title.FOREIGN`. A title is English if the first number is larger, or if the second is 0, the title has only ASCII and a word ends like `/(?:tion|ment|ness|ity|ing|ed)$/`.

## B.5 Names

**person(t)**, for registries that send a name as one text: divide `plain(t)` at commas, trim the parts, remove `names.SUFFIX` from each, leave out empty ones. Two or more parts: the first is the family name, the others with spaces the given ones. One part that matches `names.INITIALS_LAST`: family name and initials. Else the family name is the last word, together with the words of `names.PARTICLES` directly before it (never the first word of the name), and the rest is given.

**Words of a name**: remove `/['’‘ʼ`´]/gu`, all matches of `/[\p{L}\p{N}\p{M}]+/gu`, `foldr` of each. In given names a run of two or three capitals without a letter at either side is divided into single letters first.

**transcribed(w)**: replace `/([aou])e|aa/g` by the vowel, or by `a` for `aa`. **sound(w)**: of `transcribed(w)` replace in this order `/c(?![eihkz])|ck|ch(?=[rl])/g` k, `/tsch|tch|cz|ch/g` c, `/shch|sch|sh|sz/g` s, `/zh/g` z, `/kh/g` h, `/th/g` t, `/ph/g` f, `/(?<=[eo])ff?$|w/g` v, `/x/g` ks, `/[ijy]+/g` i, `/^ie/` e, `/(.)\1/g` `$1`.

**Slip**(x, y): distance at most 1, or equal length and at the first place where they differ two letters changed places.

**Readings of a person** with family words F and given words G:

1. (F, G), as filed.
2. If G is not empty: (words of the given name, given words of the family name), and (last of G followed by F, G without its last).
3. If G has two or more: for every g of G with more than 2 letters that is no particle, (g; the words of the family name if g is the first, else the words of G before it). These readings are *parts*.

A reading has the surnames `joined(F)`, the same without particles, `transcribed` of both, and for the first reading, if F has more than one word, the first and the last word unless they are particles. Its sound is that of `joined(F)` without particles, or with them if nothing else is left.

**given(G, H)**: `same` if one is empty or both are equal when joined. Else compare the first of G with every name of H and every name of G with the first of H. Two names are the same if they are equal, equal when transcribed, or if the longer begins with the shorter and the shorter has not exactly two letters or matches `names.DIGRAPH`. They are variants if their sounds x (of the shorter) and y are equal; or x has at least 3 letters, both begin with the same letter and are a slip; or the shorter name has at most 2 letters and y begins with x; or the pair "shorter longer" is in `names.SHORT`. The result is `same` if some pair is the same, unless every name on both sides has more than one letter and matches `names.PINYIN`; else `variant` if some pair is the same or a variant; else `no`.

**person against person**:

1. If one is literal: `same` if both have the same *group name*, else `no`. The group name is the words of `given family` or of the literal name, joined, without `for`, `the`, `collaboration`, `team`, `group`, `consortium`.
2. If the first script of `names.SCRIPTS` that occurs in the family name differs (or occurs in only one): `unknown`.
3. If all words of both names, sorted, are equal: `same`.
4. If one has no given name and one of the ways to join the words (given first, family first) is common: `variant`.
5. Compare the readings in pairs, the first of one person with all of the other; pairs of two later readings are left out. The surnames agree if they have one in common. They are *near* if neither reading is a part, both sounds have at least 3 letters, their lengths differ by at most 1, and they are equal, or both have at least 5 letters, the first letters of the first given names agree (or both are missing) and they are a slip. If the surnames agree and `given` is `same` and neither reading is a part: `same`. If they agree or are near and `given` is not `no`: at least `variant`. If the first readings agree in the surname and `given` is `no`, and nothing better is found: `surname`.
6. Else `no`.

**Lists.** `authors(claimed, truncated, registered, complete)`; `complete` is `true`, `false` (the registry cut its list) or `undefined`.

1. One list empty: `unknown`.
2. A person is a *group* if the name is literal, the family name matches `names.COLLECTIVE`, or the group name is that of a literal name in either list. If all of one list are groups: is a group of the one also in the other, the result is `same` if all claimed are groups and `incomplete` if not; is none shared and all of both are groups, `different`.
3. Groups are left out. One list empty: `unknown`.
4. For every claimed person in order, find the best free registered one: `same` before `variant`, `surname`, `unknown`. The place behind the last one found is tried first, then all free ones in order; the first `same` ends the search, and of equal results the first counts. `unknown` counts only at the same position in both lists. Whoever is found is taken. Whoever is not found is *extra*, and *foreign* unless `complete` is `false` and the position is not below the number of registered persons. After more than 50 extra persons and none found the search ends.
5. Nobody found: `different`. All found are `unknown`: `unknown`.
6. `mismatch` if the order differs (*reordered*), if the first one found is not the first registered, or if there are no extra persons and more than half of the claimed ones are `surname`.
7. With extra persons: `incomplete` if none is foreign; `unconfirmed` if `complete` is `undefined`; else `mismatch`.
8. `same` if no registered person is left, or if `truncated` and those found are exactly the first ones of the list; else `incomplete`.

*Renamed* is every pair that was found as anything but `same`; *omitted* are the registered persons that are left.

## B.6 Venues

**Series**: the first of `venues.SERIES` whose pattern matches the words of the venue, written with one space between (`foldr(plain(t))`, then `/[\p{L}\p{N}]+/gu`; apostrophes divide words here).

**same venue(a, b)**: if both have a series, whether it is the same. Else take the words of both without `venues.FILLER` and without `/^\d+(?:st|nd|rd|th)?$/`. If one list is empty, they are the same. They are the same if a *name with an acronym* is on one side: a match of `/\b\p{Lu}[\p{L}&]*\p{Lu}\b/gu` in `plain` of one venue, folded, with at least 3 letters and not in `FILLER`, that is a word of the other, or occurs in the first letters of the other's words. They are the same if every word of the shorter list (the first one, if equal) stands in the longer one in this order, each found behind the one before, abbreviated in one of the two directions, and the shorter list has more than half as many words. An abbreviation begins with the same letter, and all its letters occur in the word in this order.

**journal(k, v)**, whether a journal with the name k is the one that v names. W(k) and W(v) are their words as for the series. Yes if they are equal; or if W(v) is a single word and equal to the first letters of W(k) without `of`, `the`, `and`, `for`, `in`, `on`. Else take both without `venues.FILLER` (numbers stay): yes if W(k) has at least two words and not more than W(v), and each stands in W(v) in this order, abbreviated in one of the two directions as above.

**Indexed by DBLP**: the venue has a series other than `arxiv` and `jmlr` and does not match `/workshop|\bw$|tutorial|demo|findings|under review|submi/i`.

## B.7 Questions and answers

A recorded answer is a `RegistryResponse`: the name of a registry and the record of one fetch. It answers a question only if its URL and its `accept` are exactly those in the table, with the values of the question. `enc` is percent-encoding of UTF-8 of everything but `A-Za-z0-9-_.!~*()`; in the parameters of a query the names stand as written here and the values are encoded, in the order given. The URL is compared after the parser of the WHATWG URL standard has written it.

| Question | Registry | URL |
|---|---|---|
| agency of DOIs | `doi.org` | `https://doi.org/doiRA/` + the DOIs, encoded, with `,` between |
| alias of a DOI | `doi.org` | `https://doi.org/api/handles/`enc(DOI)`?type=HS_ALIAS` |
| csl of a DOI | `doi.org` | `https://doi.org/` + enc(DOI) |
| DOIs | `crossref` | `https://api.crossref.org/works?filter=doi:…,doi:…&select=`FIELDS`&rows=`number of DOIs |
| | `datacite` | `https://api.datacite.org/dois?ids=…,…&page%5Bsize%5D=`number of DOIs |
| | `openalex` | `https://api.openalex.org/works/doi:`enc(DOI)`?select=`FIELDS`,locations`; always one DOI |
| one DOI with a comma | `crossref`, `datacite` | `https://api.crossref.org/works/`enc(DOI), `https://api.datacite.org/dois/`enc(DOI) |
| record of OpenAlex | `openalex` | `https://api.openalex.org/works/`enc(ID)`?select=`FIELDS`,authorships` |
| title, perhaps with a surname | `crossref` | `https://api.crossref.org/works?query.title=`words`[&query.author=`surname`]&select=`FIELDS`&rows=10` |
| | `arxiv` | `https://export.arxiv.org/api/query?search_query=ti:"`words`"&max_results=50` |
| | `openalex` | `https://api.openalex.org/autocomplete/works?q=`words`[&filter=raw_author_name.search:`surname`]&corpus=all&include_pulled=true` |
| | `dblp` | `https://api.dblp.org/v1/search/publ/api?q=`every word with `$` behind it, then the surname`&format=json&h=100&app=keraia_0.1` |
| journals with a name | `openalex` | `https://api.openalex.org/autocomplete/sources?q=`name |
| version of a preprint | `arxiv` | `https://export.arxiv.org/api/query?id_list=`ID`v`version`&max_results=1` |
| history of a preprint | `arxiv` | `https://oaipmh.arxiv.org/oai?verb=GetRecord&identifier=oai:arXiv.org:`ID`&metadataPrefix=arXivRaw` |

FIELDS are `questions.CROSSREF_FIELDS` and `questions.OPENALEX_FIELDS`. `accept` is `application/vnd.citationstyles.csl+json` for csl, `application/atom+xml` for a version and a title at arXiv, `text/xml` for a history, `application/json` for the others. Free searches have URLs of their own and never take part in a check.

**Reading an answer.** It is either *silent*, with a reason, or it says something:

1. `outcome: "undetermined"`: silent; `offline` stays, `timeout` and `aborted` are `timeout`, everything else `registry_unavailable`. For csl the reasons in `answers.HAS_NO_CSL` are `no_independent_record`.
2. No body in the bundle, or its hash is not `fetch.sha256`: silent, `text_unavailable`.
3. A redirect to another host than that of the URL: silent, `registry_unavailable`; only csl with the outcome `ok` may be redirected.
4. The body is not valid UTF-8, or not the JSON or XML described here: silent, `registry_unavailable`.
5. `outcome: "not_found"` is a "no" only in the words of the registry itself: for csl `/<html/i`; alias `responseCode` = 100; Crossref (single DOI) `Resource not found.` after trimming; DataCite `errors` with a `status` of 404; OpenAlex `error` = `Not Found`. The answer is then empty and complete. Otherwise silent, `registry_unavailable`.
6. Agency: for each DOI asked the member `RA`; `null` (the DOI does not exist) if there is none and `status` matches `/not exist|invalid/i`; else nothing. If nothing is said about any of them: silent.
7. csl: the item has to have a title and `DOI` has to be the DOI asked; else silent. It is read like a Crossref record without `relation` and `updated-by`, with the registry `doi.org` and the source ID of the DOI as its only ID.
   Alias: `handle` in small letters has to be the DOI asked and `values` a list, else silent; the *names* are `doi(data.value)` of the values with the `type` `HS_ALIAS`. Journals: the names are `results[].display_name`; no list: silent. Both are complete.
8. Lists: Crossref `status` = `ok`, `message` (a single record if `message-type` is `work`), else `message.items` and `message.total-results`; DataCite `data` (a single record if it is no list) and `meta.total`; OpenAlex a single record if there is an `id`, else `results` and `meta.count`; DBLP `result.hits.hit[]` and `result.hits.@total`. A missing list or number: silent. An answer is **complete** if the total is not above the number of records.
9. For DOIs, records that have none of the DOIs asked among their IDs or covered IDs are left out, and the answer is then not complete.
10. For a title, Crossref's answer is also complete if a record lacks a word of the question in all its titles.
11. arXiv: the root `feed` with `opensearch:totalResults` as the total, and the entries whose `id` has an arXiv ID; complete as in 8. OAI-PMH: an `error` with the code `idDoesNotExist` is a complete, empty answer; else `GetRecord/record/metadata/arXivRaw`, one record.

Of several answers to one question (for lists of DOIs: to the question about one DOI) an answer counts before a silence, a later `fetch.at` before an earlier one, then the larger text of URL and body hash.

**Lookup** of a DOI in an answer: silent; or the first record that has it among its IDs, else the first that covers it; else *absent* if the answer is complete, and silent (`registry_unavailable`) if not.

## B.8 Records

A record has: registry, `ids`, `kind`, `titles`, `authors`, `complete`, `editors`, `years`, `venues`, `notices`, `published`, `preprints`, `latest`, `covers`. Missing fields are left out and never guessed. Years are the first four characters of a date, if they are a whole number between 1001 and 2999; each once, ascending. The kinds are in `records.*_KINDS`, looked up in small letters; others are `other`. `complete` is `undefined` for a single author unless stated otherwise, else `true`. A date in the form of CSL is the first of `date-parts` that has only whole numbers above 0; without one, the first match of `/(?<!\d)(\d{4})(?!\d)/` in `raw`, or without `raw` in `literal`, is its year. A **title notice** is a notice whose effect is that of B.4 for the first title that has one.

| | Crossref, csl | DataCite (`attributes`) | OpenAlex |
|---|---|---|---|
| `ids` | `DOI` | `doi` | `doi` or `external_id`; `ids.arxiv`; `openalex:` + `W…` at the end of `id` |
| `titles` | `forms` (B.1) of each `title[]`; the first of these + `: ` + each `subtitle`; `original-title[]` | `titles[].title` | `forms(display_name)` |
| `authors` | `author` as CSL | `creators[]`: `familyName` with `givenName`; else `name`, literal if `nameType` is `Organizational`, else person(name) | person of `authorships[].author.display_name`, else `raw_author_name` |
| `complete` | | `true` for arXiv | |
| `editors` | `editor` | | |
| `years` | first year of `issued`, `published-print`, `published-online`, and every `/(?<!\d)(?:19\|20)\d\d(?!\d)/` in the venues | `publicationYear`; `dates[]` of the types Submitted, Issued, Available | `publication_year` |
| `venues` | `container-title[]`, `short-container-title[]`, `event.name` | `container.title`, `publisher` | `primary_location.source.display_name`, `primary_location.raw_source_name` |
| `notices` | `updated-by[]`; a title notice, unless the record is itself a notice (an `update-to` with another DOI) | a date of the type Withdrawn without a Submitted one after it: `withdrawn`; title notice | `is_retracted`: `retracted`; else `is_pulled`: `withdrawn`; title notice |
| `published` | DOIs in `relation.is-preprint-of` | arXiv only: `relatedIdentifiers` IsVersionOf of the type DOI | if it has an arXiv ID and `primary_location.version` is `publishedVersion`: its IDs with `doi:`, or without one its `openalex:` ID |
| `preprints` | DOIs in `relation.has-preprint` | | its arXiv ID |
| `latest` | | arXiv only: `version`, if it is a number above 0 | |
| `covers` | | | DOIs of `locations[].landing_page_url` that are not among its IDs |

The effect of an `updated-by` is `records.CROSSREF_NOTICES[type]` with the type in small letters and `_` for runs of whitespace and hyphens; others are `unknown`. Its date is the first ten characters of `updated.date-time`, its DOI that of `DOI`.

DBLP (`info`): IDs `arxiv:X` if `volume` is `abs/X`, else the DOI; then `dblp:` + `key`. Kind `thesis` for keys that begin with `phd/` or `ms/`. Titles as plain text without a final full stop. `authors.author[].text` without the entry `et al.`, which makes `complete` `false`; else it is `true`. `year`, `venue`.

arXiv, version: `id`, `title`, `author/name`, years of `published` and `updated`, venues `arXiv` and `arxiv:journal_ref`, `arxiv:doi` as published form, `latest` the version in the ID; kind `preprint`, complete. arXiv, history: `id`, `title`; `authors` without `/\([^()]*\)/g`, divided at `/,\s*and\s+|,|\s+and\s+/`; years of the dates of all `version`s; venues `arXiv` and `journal-ref`; `doi` as published form; `latest` the number of versions. It is `withdrawn`, with the date of the last version, if the last version has a `source_type` of `I` or a `size` of `/^0\s*kb$/i`. In both forms runs of whitespace are one space.

## B.9 Claim against record

1. **Title**: compare the claimed title with `titles`.
2. **Authors**: compare the claimed authors, or without them the claimed editors, with `authors` and, if there are any, with `editors`; the better result counts, in the order `same`, `incomplete`, `unconfirmed`, `mismatch`, `different`, `unknown`. They *agree* if they are `same` or `incomplete`.
3. **Year**: `unknown` without a year on one side. `same` if it is among the years of the record. `near` in each of these cases, else `far`:
   - it is one away from one of the years, or between the first and the last;
   - it is before the first year, but not before the year S in which the article came out online. S is 0 if the claim is `forthcoming`. Else it is the first group of `identity.ONLINE_SINCE` in the first of the record's `ids` that matches it: Elsevier, IEEE and AIMS write that year into the DOI, and the issue can be years later. Without such an ID nothing is near by this rule;
   - a book is claimed, or the record is one;
   - a preprint is claimed, the record is one, and the year is later than its first.
4. **Venue**: `unknown` without one on one side, else `same` or `different`.

*Nothing is claimed* if the claim has no title, no authors and no editors. A record is *emptied* if the title is unknown and one of its titles has a notice with the effect `retracted` or `withdrawn` (B.4): `ARTICLE WITHDRAWN` is all that is left of some works. The **fit** is the first line that applies:

| Condition | Fit |
|---|---|
| the titles are different; or a book is claimed and the record is an article or a conference paper; or there is a `text`, nothing is claimed, and the text *names* neither a title nor the first author of the record (family or literal name) | `other` |
| the titles are close | `other` if the authors do not agree, `unconfirmed` if the titles are unclear, else `title` |
| the title is unknown, the authors do not agree, something is claimed, and the record is not emptied | `other` |
| the authors are `mismatch` or `different` | `authors` |
| the year is `far` | `year` |
| | `match` if the authors agree, and the title is not unknown or none is claimed or the record is emptied; else `unconfirmed` |

A text **names** a title or a name x if the words of `title(x)` stand in the words of the text, one directly behind the other.

**Trusting**: where an identifier leads to the record, `unconfirmed` with unknown authors is a `match`.

**Best** of several records: compare, in this order of weight, venue `same`, year `same`, same kind, title `same`, authors `same`, first ID begins with `doi:`. The first of the best.

**Flags of a pass**, in this order, with the best record and all records R that are considered: `title_missing` without a claimed title; `title_variant` if there is one and the title is not `same`; `year_differs` if the year of the best is `near` and none in R is `same`, or one in R is `far`; `authors_incomplete` if the authors are `incomplete`, `unconfirmed` or `unknown` and none in R are `same`; `author_names_differ` if somebody is renamed in the best, or the authors of one in R are `mismatch` or `different`; `venue_differs` if the venue of the best is `different` and none in R is `same`.

**Linked** are two records that have an ID in common among `ids`, `published` and `preprints`.

**One title** have x and a record if x, compared with the titles of the record, is `same` or `variant`.

**A form** of a record P is a record Q if the first title of P is not `different` and not `unknown` against the titles of Q, or if the authors of P (as claimed ones, not truncated) are neither against those of Q: journals change titles, but the people stay.

**The version of a preprint.** It is asked for if a record has an arXiv ID, and its fit is `authors`, or it is `title` or `other` and the authors agree. The question is for the first arXiv ID and the claimed version, or version 1 if none is claimed. If the claim is a `match` with a record in the answer that is given the years of the first record, the first record counts as a `match`; if not, it stays as it is. Silence is silence.

## B.10 Searches and lookups

**The record of a DOI** `R(d)`:

1. A short DOI: the alias is asked for, and `R` of the first name counts. No name: absent. Silence: silent.
2. For an arXiv DOI: DataCite. If DataCite is silent or does not have it, the history at arXiv decides.
3. The agency. `null`: absent. Then the registry of the agency: `Crossref` or `DataCite`; both, in this order, if doi.org is silent; none for another agency. The first that is not absent counts.
4. The agency is Crossref or DataCite, and its registry does not have the DOI: the alias is asked for, because agencies list a work under its present DOI alone. If there is a name, `R` of the first one counts, in which this step is left out. No name, or silence: go on.
5. If the agency is known, csl decides: its record, else silent with its reason, or `no_independent_record` if it says that there is none. If the agency was silent: silent with that reason.

**The words of a title** for a registry, from `core(t)` of the claimed title (B.4): DBLP and Crossref get `words` of it; OpenAlex and arXiv the pieces between runs of `\s`, after `"` and `\` have become spaces, without pieces that have no words. With one space between they are the words of the question.

**Search by title** in one registry. Without words: silent with `no_identifier`. Records with a DOI that begins with `10.65215/` do not count: it copies the works of others. OpenAlex answers with names only: for every one whose title is not `different`, its own record is asked for by ID, and that counts. Compare each record with the claim. If the title has fewer than 3 words and the claimed kind is not book, thesis or report, a `match` whose venue is not `same` is only `unconfirmed`. Records with the fit `other`, and those with the fit `year` whose authors are unknown, are left out. Silence is that of the answer, else the first one among these records of OpenAlex. The answer is *cut* if it is not silent, not complete, and there is no `match`. If it is cut, the registry is asked once more with the **surname**, the last word of the first claimed author's family name; not if this author has a literal name or there is none, not arXiv, and OpenAlex and Crossref not if the family name contains one of the apostrophes that `words` removes (B.1). The records of both answers count, silence and *cut* are those of the second. A search that is cut in the end is silent with `ambiguous_match`. Records of one registry with the same IDs count once, everywhere.

**Halves** of a title in one registry: the first half of its words (rounded up) and the second are asked for, each like above but without the second question; DBLP with the surname, and not without one; Crossref not at all. The records of both halves count. A half whose answer is cut is silent with `ambiguous_match`, whatever else it is silent about; the silence of the halves is the first one.

What a rule asks for and the bundle does not contain is an **open question**. A recorded check has none, so one that a verifier finds makes the check `check_differs`; or `response_missing`, if the body of a recorded answer is not in the bundle.

## B.11 D-ID

**Which identifiers count.** For every address, the first reading whose agency is not `null` (a silent one counts); together with `dois`, which stand before them, a short DOI as the first name of its alias if there is one. Each counts once. If there are none: the `mentions` whose record is found and fits (trusting, `match`).

### With identifiers

Get `R(d)` for all. If no title is claimed and there is a `text`: the first title among the records found that has at least 3 words and that the text names (B.9) is the claimed title from here on. K is the comparison, trusting, for those found. The record of a volume or of a chapter is left out: its fit is `other`, and the claimed venue has one title with it, or a book is claimed and the claimed title is `same` or `variant` against its venues. C is the rest. An entry that passes here is *resolved* to the first identifier, or to the first ID of its record if that was found and does not have the identifier among its IDs.

1. All were found and C is empty: decide by title (below).
2. M are those of C that match. The others that are linked with a record of M do not count. For each of the rest the version of the preprint is asked for, if the condition for it holds (B.9). A is M, then what is left of the rest without those whose version is silent. The **doubt** is the first silence of an identifier, else the first silence about a version; else, if no title is claimed and a record of M is neither linked with the first one of M nor has its own first title as one title with it, `ambiguous_match`; else there is none.
3. **D** are all in A that do not match, without those that are *one work* with a match m: the first title of m is one title with the record, and the authors of m, as claimed ones, are `same` against it. No identifier is absent, and there is no D: `inconclusive` with the doubt, if there is one; else `pass` with the flags of the first of A over A.
4. Else search by title in DBLP, OpenAlex and Crossref, in all three. F are the matches found, and silence of the search is the first in this order.
5. An identifier is absent: `fail identifier_not_found`; but `inconclusive registries_disagree` if a record in A or of the search has an absent identifier among its IDs.
6. Every D is judged by itself, as below. The first `fail` counts, else the first `inconclusive`, else `inconclusive` with the doubt, else `pass` with the flags of all D, each once.

**Judging D:**

1. D is a **sibling** if F is not empty, every record of F stands *apart* from D, and D is a *namesake* (its fit is `authors` and its authors are `different`), or its fit is `title` and it is no preprint or *both are on arXiv*: D has an arXiv ID, and so has a record of F. Apart means: not linked with D, and it has an ID with `doi:`; or both are on arXiv and it has an arXiv ID; or D is a namesake and the two do not have both a year and a venue (B.6) in common.
2. The fit of D is not `other` and D is no sibling. The first that applies:
   - F has a record that is linked with D, or F is not empty and the title of D is not `close`: `pass` with the flags of the best of F, over F and D. So a deposit under another title counts for the work only if a registry links the two.
   - The fit is `title`, and the **first title** decides (below).
   - The search was silent: `inconclusive` with its reason.
   - F is not empty, or the fit is `unconfirmed`: `inconclusive ambiguous_match`.
   - Else **convict** D.
3. D is no sibling, its authors agree, its year is not `far`, authors are claimed, and there is no *separate* record: `inconclusive` with the silence of the search or `ambiguous_match`. Separate: a record of F is not linked with D, and D is not a preprint with a title that shares words with the claimed one.
4. Otherwise `fail identifier_conflict`.

**The first title.** People cite an article under the title that its preprint had. For a record N with the fit `title`, arXiv is searched by the claimed title, whatever the kind. P is the first record found with the fit `match` or `year`. P is linked with N: `pass` with the flags of N over N alone. Else, if there is P or arXiv was silent: `inconclusive` with the reason of the silence or `ambiguous_match`. Else this rule decides nothing.

**Convict**: `fail` with `author_mismatch`, `year_mismatch` or `title_mismatch` after the fit. But a record that is *merely reordered* (its fit is `authors`, the authors are reordered, nobody is extra or omitted) fails only if among all records of A and of the searches so far there are two that are merely reordered, one from DBLP and one from another registry without an arXiv ID, and the authors of the first, as claimed ones, are `same` against the second (taken as complete); else `inconclusive ambiguous_match`.

### By title

The registries are asked in this order: DBLP, OpenAlex, arXiv (only if the claimed kind is preprint and `/arxiv|corr/` matches `foldr` of the venue), Crossref. If there is not a single record after the last one, they are asked for the halves in the same order, until there is one. After each registry:

- `no_identifier`: the result is `inconclusive` with it.
- With a match, take the best one and its flags over all matches. The search ends here if there are no flags and the first ID of the best does not begin with `openalex:`, or if the last registry of the list has been asked, or the halves are: `pass`, resolved to this ID; but `inconclusive` with the reason of the silence so far (see below) if the ID begins with `openalex:` and there was silence.

Silence is the first one of the **judges**: DBLP and Crossref if the venue is indexed by DBLP, else all that were asked. Without a match at the end, N is the best of the records whose fit is `authors`, `year` or `title`, and the first rule that applies decides:

- The first of these records that has an arXiv ID: its version is asked for, if the condition for it holds (B.9). Silence: `inconclusive` with its reason. A match: `pass`, resolved to its first ID, with its flags over it alone.
- N has the fit `title`, and the first title decides (above); a `pass` is resolved to the first ID of N.
- N has the title `same` and the venue `same`, the claimed title has at least 3 words, and either the fit is `authors` and the year is `same`, or the fit is `year`, the authors are `same` and more than one is claimed: `inconclusive` if there was silence, else convict N.
- The work need not be *indexed*: `inconclusive`, `ambiguous_match` if there is N or a record with the fit `unconfirmed`, else `no_independent_record`.
- Silence, or a record with the fit `unconfirmed`: `inconclusive` with the reason of the silence, else `ambiguous_match`.
- A venue is claimed, it is not indexed by DBLP, and the entry is not a preprint in arXiv as above: OpenAlex is asked for the journals with this name, in which every `.` directly before a letter (`/\.(?=\p{L})/gu`) becomes `. `. Silence: `inconclusive` with its reason. No name in the answer is that of the journal (B.6): the result is that of a work that need not be indexed.
- N: convict. Else `fail not_found`.

**Indexed** means that the registries together would know the work. It is not indexed if the title has fewer than 4 words or is not English; if the claim is `translated` or `forthcoming`; if the year is missing, before 1995, or later than the last indexed year (the year of the newest answer used so far less 183 days, less one); if `foldr` of the venue matches the pattern below; or if the kind is neither article nor conference nor a preprint in arXiv as above.

`/workshop|technical report|thesis|\bblog|newsletter|website|online|documentation|manual|white ?paper|press release|github|medium\.com|substack/`

### For a source

The metadata of a source come from a registry, so agreement with that registry shows nothing. After a `pass` there have to be two **witnesses** among the matching records. `doi.org`, `crossref`, `datacite` and `arxiv` together are one witness, `openalex` and `dblp` one each. If there is only one, more are looked for, one after the other until there are two: OpenAlex by each DOI of the claim (trusting); DBLP by title; OpenAlex by title, if the claim has no DOI. If there is still only one: `inconclusive` with the first silence that is not `ambiguous_match`, else `no_independent_record`, without flags and without `resolved`.

## B.12 D-RETRACT

The input is the cited ID, the other IDs of the work, the claim and the answers. For a source these are `source`, `aliases` and the claim of its CSL-JSON. For an entry of a bibliography they come from D-ID: the resolved ID, then the IDs in `ids` and `published` of all matching records, or of the record that was probably meant if there are none; in the claim, the first title of the first matching record with the resolved ID takes the place of the claimed title. It is asked only if D-ID passed or its reason is `author_mismatch`, `year_mismatch` or `title_mismatch`; else the result is `inconclusive no_identifier`.

1. **The cited form.** It is the cited ID itself, unless this has a DOI, a venue is claimed, the claimed kind is not preprint, and its record P = `R` was found and has no venue that is the claimed one. Then an article is cited: the first ID with `doi:`, other than the cited one, whose record `R` was found, has the claimed venue and is a form of P (B.9). Looked at are, in this order, the other IDs of the work; `published` and `ids` of P; `published` and `ids` of OpenAlex's record for the cited DOI. If none is the article, the cited ID itself is the cited form, and the first silence among the records asked for here counts after every other silence of this check.
2. **Notices** of the cited form, if it has a DOI: those of `R`. If there is a reinstatement, retractions and withdrawals up to the date of the last one do not count (a missing date is the earliest). OpenAlex's record for the DOI is asked for too: if its first ID is the cited one, it is *doubted* if it is retracted or withdrawn there; if it is the record of another form, that gives the flag `other_version_retracted` and the cited form is not doubted.
3. **Other forms** with a DOI: `other_version_retracted` if standing notices in `R` retract or withdraw one. If the cited form has no DOI, OpenAlex is asked for each of them, and the work is doubted if one is retracted or withdrawn there.
4. If the cited form has no DOI and OpenAlex has said nothing so far: the first ID with `openalex:`, the cited one before the others, is asked for there; without one, OpenAlex is searched by title, and the records with the fit `match` count, and those with the fit `authors` whose authors are a `mismatch`. The work is doubted if one of these records is retracted or withdrawn; then silence of this step does not count. With records of which none is, silence counts, also `ambiguous_match`: a missing record may be the retracted one. Without a record it counts unless it is `ambiguous_match`.
5. For every DOI of a retraction notice other than the work's own, Crossref is asked for the notice: `replaced` if its first title matches `/replac|republi/i`.
6. Flags, in the order in which they arise: those of 2, 3 and 5; `concern` for a concern or a reinstatement; `correction`; `concern` also if the work is doubted, is not retracted, and there is no reinstatement.
7. Result: the first standing retraction or withdrawal: `fail` with `retracted` or `withdrawn`. Else `inconclusive` with the first that applies: the reason of the first silence; `registries_disagree` if doubted; `unrecognized_notice` for a notice of unknown effect; `no_identifier` if OpenAlex has said nothing. Else `pass`, with `reinstated: true` if there is a reinstatement.

## B.13 D-VERSION

`fail` here is advice: it adds a flag to a claim and never lowers its label. For an entry of a bibliography the condition of B.12 holds here too. A claim passes without an answer if its kind is not preprint, or if one of its `dois` is among the IDs of an article (see 2) that matched in D-ID.

1. Records: those that matched in D-ID; for every arXiv DOI among `dois` and the IDs of these records `R` and OpenAlex's record; of a search in DBLP the records with the title `same` that match, or whose fit is `year`, whose authors agree, and whose first year is later than the claimed one.
2. An *article* is a record of the kind article or conference without an arXiv ID. Published forms are, in this order: the articles among the records that are not from OpenAlex, with their first ID; then for every ID of an article (the first one) or in `published` of any other record, those not from OpenAlex first: `R` of its DOI, or without a DOI the records of OpenAlex that have the ID. These count only if they are a form (B.9) of a record that is no article and not from OpenAlex.
3. A published form: `fail published_version` with this flag, resolved to the first form with `doi:`, else the first.
4. The largest `latest` is above the claimed version: `fail newer_version` with this flag.
5. Silence in 1 or 2: `inconclusive` with its reason; `no_identifier` from the search does not count. Else `pass`.

## B.14 D-SNAPSHOT-ID

The input is the extracted text of a snapshot, its page structure, and the source: its IDs, the titles and authors of its CSL-JSON. A title that ends in `.pdf`, in any case, is the name of a file and counts as none.

1. The **beginning** is the text up to the end of the second page (of the last one, if there are fewer), counted in code points; without pages the whole text.
2. The first match of `/\barXiv:\s?(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})v\d+\s*\[/` in it decides alone if the source has an arXiv ID: `pass` if it is one of them, else `fail other_work`.
3. T is `joined(words(beginning))`. Of the titles take `words(title(t))`, without empty ones. If a telling title (B.4) stands in T: `pass` if for one of them the first place has not something before it that matches `snapshot.ABOUT` at its end; else `fail other_work`.
4. A title that is not telling passes if it is, joined, equal to a line (divided at U+000A, words joined) of the first 1,500 code points of the beginning, and the joined words of the first author's family or literal name stand in these lines, joined.
5. T has at least 500 letters, there is a title, and of no title half of the words are among those of the beginning: `fail other_work`. Else `inconclusive title_not_in_text`.

## B.15 How a verifier repeats a recorded check

For a check on an entry or a source with one of these algorithms: take the `RegistryResponse`s in `responses`, each with its body from the bundle, derive the check and compare `verdict`, `reason`, `flags` as a set, `resolved` and `reinstated`. Each response has to answer a question of B.7; one that does not makes the check `check_differs`. The responses may be more than are needed. `D-SNAPSHOT-ID` has no responses: its inputs are the text and the structure of the snapshot, which are of the class `source_text` and can be absent.

Nothing is derived for a source `file:`, a file of a person that nobody could identify as a work. Its D-ID, D-RETRACT and D-VERSION are `inconclusive` with any reason and any flags; another verdict is `check_differs`. `other_version_retracted` says there that the work which the entry names, or whose title was found in the file, was retracted. *Why:* the registries say something about the entry or the title that somebody gave the file, and not about what is in it. So no statement passes on their word and none is rejected.

Two checks cannot be derived. `D-WEB-ID@1` passes if the one response is the web fetch that brought the snapshot, with the outcome `ok`, the hash of the snapshot, and `https:` in its URL and in every redirect; with another scheme it is `inconclusive no_tls`. `D-ORIGIN@1` and `D-SANDBOX@1` record what the machine saw: a verifier can only compare them with the events around them (section 9).
