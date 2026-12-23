# A model of the kernel, with proofs

Keraia's kernel is TypeScript. This directory holds a small model of its central rules in Lean 4, theorems about that model, and a program that asks the kernel and the model the same questions and compares the answers. It is for development only: nothing here is shipped, and the kernel does not use it.

**The theorems are about the model, not about the program.** That the kernel behaves like the model is tested on random cases, and a test can miss a difference. So these proofs do not make Keraia a verified program. What they give is a precise statement of each rule, the certainty that the rules have the consequences we claim, and a second implementation that finds mistakes in the first.

## What is proved

`LAWS.md` lists every law with its theorem. In short:

- **T1.** If somebody changes a ledger and keeps its head, the change is noticed, or two different strings from these two ledgers have the same SHA-256. This holds for ledgers with redacted lines, too.
- **T2.** A reference passes only if a registry returned a record that agrees with it, and every identifier of it belongs to the work or to the volume that holds it. An outage is inconclusive. That there is no such work is said only after every registry that would know it has answered in full, and only of journals that the registries have. A retraction that the agency of the DOI knows fails the work.
- **T3.** A quotation is a slice of a stored text that was taken from the stored bytes of its source, and its anchor fits nowhere else in the fragment.
- **T4.** Every citation has a handle that was issued earlier in the same history of the document. Whoever says that nothing was found names searches that registries answered.
- **T5.** No claim is labelled verified without its required checks. An inference needs verified premises and a signature. A retraction stays in force, and an auditor cannot be asked until the answer pleases.
- **T6.** Escaped text contains no LaTeX command outside a list, and cannot end the group or the BibTeX field it stands in.

T3 and T4 speak of ledgers that pass a check: every claim follows again from its line and from what stood before it. This is what `verify` repeats, reduced to handles, places, words and searches.

Every group has theorems about good input that is accepted. A checker that refuses everything would satisfy all the others.

No theorem assumes that SHA-256 has no collisions: the hash function is a parameter, and T1 names the two colliding strings. That different values have different canonical texts is proved. There is no `sorry`, no axiom beyond the three of Lean's own library (`propext`, `Quot.sound`, `Classical.choice`) and no `native_decide`.

## Which model

| Model | Kernel | What the model takes as given |
|---|---|---|
| `Model/Json.lean` | `core/jcs.ts` | The limit of 100 nested levels is left out, and so are values that only JavaScript has. Fractions are refused in both. |
| `Model/Ledger.lean` | `core/chain.ts` | SHA-256 and the schema are parameters. Theorems hold for all of them. |
| `Model/Registry.lean` | `registry/{identity,status}.ts` | How well a record fits the entry (`compareWork`), whether two titles, venues or journals are alike, whether two records are forms of one work (`isForm`), whether the registries index such works (`isIndexed`), of which venues DBLP has all papers, what a short DOI stands for, which title a printed reference has (`withTitle`), and what an answer of a registry means are inputs. Flags are left out, and whether the best record has any is an input. |
| `Model/Anchor.lean` | `document/anchor.ts` | Text is NFC already. The rule against cutting a word in two needs tables of Unicode and is a parameter; it can only refuse. |
| `Model/History.lean` | `has` in `document/view.ts` | Nothing. |
| `Model/Claim.lean` | `document/derive.ts`, and what `checks.ts` and `replay.ts` say about handles, places, words and searches | The line is parsed already, and which places are whole sentences (`whole.ts`) is an input. Left out are markers that insert a number, premises, headings, and the rule for the words around a quotation. |
| `Model/Label.lean` | `document/{label,status}.ts`, `firstVerdicts` in `verdicts.ts`, `checksOf` and `sourceCheck` in `view.ts` | Results of checks, decisions and verdicts, in the order of the ledger. Whose they are is an input, too (see below). Flags and headings are left out. |
| `Model/Latex.lean` | `document/latex.ts` | Text is NFC already. The table of characters is a parameter; `latex.table` checks that the shipped one satisfies the hypotheses. |

## What is not covered

- Whether a source supports a claim. A verdict of a model or a person is an input here, and it can be wrong.
- Everything that happens before a rule applies: the network, the parsers of registry answers and of the claim channel, the extraction of text from PDF and HTML, the segmentation, the sandbox. The kernel computes a table of fragments again and finds a forged one; the model takes the table as it is.
- What makes a sentence whole. The model refuses a quotation of a place that the kernel does not call whole; whether the kernel is right about that is not compared. That nothing is quoted from the record of a registry is not modelled either.
- Who has to sign a title, an authorial sentence or a statement of absence before a release. This does not change a label, and the release is not modelled.
- The comparison of titles, names, years and venues, the checks of numbers, the linters, the audit and the release.
- The remark that a preprint has been published or has a newer version (D-VERSION). It never fails a reference.
- Conversations with other models that a session asks for (`covers` and `colleagues` in `document/view.ts`). What a claim may rest on is decided without them.
- Which of several recorded answers to one question counts. The model gets one answer to each.
- Who had a right to say something. For T5 the model gets the results that the kernel, the auditor in office or a person recorded for this version in this history. `diff/labels.ts` decides which these are, and puts others next to them to see that the kernel ignores them.
- Rules of `core/ledger.ts` that concern several events: one document for a session, a command key used once, the counts in `session.ended`.
- What stands behind a redacted line. T1 allows such lines; T3 and T4 speak of ledgers in which all events can be read.
- Fields for BibTeX that hold a URL or a DOI. They are not escaped by `latex.ts`, but in a way of their own in `bibtex.ts`.
- SHA-256 itself. If collisions become easy to find, T1 still holds and says nothing useful.
- Whether the head of a ledger is the right one. T1 compares two ledgers with the same head; that head has to come from a place the forger does not control.
- Loss of data, locks and recovery after a crash.
- What the ledger does not say. T4 speaks about handles that were issued, not about whether a model paid attention to what it was shown.
- TeX as a whole. The model reads commands, groups and `^^`, and assumes the usual category codes. Macros of the template and fonts are not modelled.
- Lean's compiler, for the program that runs the model. The theorems do not depend on it, the comparison does.

## What a sceptic has to read

1. `Keraia/Theorems.lean`: the statements, one after another. The proofs are elsewhere and need not be read: `Check.lean` refuses a statement that rests on a definition from there.
2. `Keraia/Model/*.lean`: about 2000 lines. A theorem is worth as much as the definitions in it. Look for a model that is weaker than it seems, for example a `Collision` that is always true.
3. `Check.lean`: about 110 lines. It walks through every declaration, the program that is compared included, prints the axioms behind each theorem and refuses everything that could hide a gap. `test/bad` has a file for every trick it has to notice.
4. `diff/*.ts`, if the question is what the comparison compares. `withKernel` marks the operations whose input is a reduced picture of what the kernel gets. There the reduction is part of what you trust.

You do not have to trust Lean's kernel alone. The tests have the theorems checked a second time by con-leche, another implementation that comes with the toolchain.

## Setup

Lean lives in a directory of its own. Nothing is added to a shell profile, and no other installation is touched.

```sh
export ELAN_HOME="$HOME/.cache/keraia-dev/elan"
# download elan-init for your system from https://github.com/leanprover/elan/releases and check its SHA-256, then:
./elan-init -y --no-modify-path --default-toolchain none
cd formal
"$ELAN_HOME/bin/lake" build Keraia keraia-model   # downloads the toolchain named in lean-toolchain (about 3 GB)
```

Set `ELAN_HOME` in every shell in which you call `lake` or `lean`. Without it even `lake --version` downloads the toolchain once more, to `~/.elan`. The scripts and tests here use `ELAN_HOME` if it is set, and otherwise the directory above.

There are no dependencies, in particular no Mathlib.

```sh
"$ELAN_HOME/bin/lake" build Keraia keraia-model      # checks all proofs and compiles the model
node --test "formal/test/*.test.ts"                  # from the root: axioms, second kernel, comparison, mistakes, laws
node formal/diff/run.ts --cases 20000 --seed 7       # other cases, and more of them
node formal/diff/run.ts --op ledger.read --save mismatches.jsonl
node formal/diff/run.ts --search --cases 200000      # until something differs
```

Build before you run the tests: they use the compiled model and do not build it.

## The comparison

`keraia-model` reads cases from standard input, one JSON object in a line, and writes one answer for each. `diff/` makes the cases from a seed, asks the kernel itself (not a copy of its rules), and compares. A run also fails if the kernel breaks down, or if a kind of outcome that should occur never did. The number in the name of a case makes this case alone: `--op ledger.read --cases 1 --seed 2654435770`.

Does the comparison notice a broken kernel? `test/diff.test.ts` makes one mistake after another in the source of the kernel, in memory only (`test/support/mistake.ts`), and a search of up to 20000 cases has to find a mismatch each time. When that source changes, a mistake may no longer fit; the test says so, and the mistake has to be made anew.

```json
{"id":"1","op":"anchor.locate","in":{"text":"We find that recall improves.","anchor":{"exact":"recall improves."},"inside":[]}}
{"id":"1","out":{"ok":true,"span":{"start":13,"end":29}}}
```

A case is compact JSON without fractions. If it cannot be read, the answer has `error` instead of `out`, and the run stops. Bytes are hexadecimal, texts are strings, and positions in a text count code points.

| Operation | Input | Answer |
|---|---|---|
| `sha256` | `bytes` | the digest as in the ledger |
| `jcs` | `value` | the canonical text, or `null` if there is none |
| `ledger.read` | `file` (bytes), `stubs` (whether redacted lines are allowed) | `{ok: false}` or `{ok: true, count, head}` |
| `ledger.seal` | `events`: `{type, doc, actor, command?, data, id, session?, ts}` | the file (bytes) |
| `ledger.redact` | `file` (bytes), `hidden` (positions) | the file (bytes) |
| `anchor.locate` | `text`, `anchor` (`{exact}` or `{start, end}`), `inside` (offsets where a cut splits a word) | `{ok: true, span}` or `{ok: false, reason}` |
| `latex.table` | `table`: `[character, piece]` | `{ok, bad}`: whether the hypotheses of T6 hold, and for which rows not |
| `latex.escape` | `table`, `wrap` (for BibTeX), `text` | the escaped text |
| `history.has` | `ledger`, `viewer` (a session), `places`: `{seq, session?}` | for each place whether it belongs to the history |
| `claim.derive` | `ledger`, `seq`, `viewer`, `markers`: `{handle, anchor?, quotes}`, `traces`, `texts`: `{text, is}`, `inside`: `{fragment, at}`, `whole`: `{fragment, start, end}` | `{refused: [[check, reason]]}` or `{evidence: [{fragment, anchor?, quotes, span?, quote?, problem?}], sources, traces}`; `sources` are the works that the fragments belong to |
| `ledger.check` | `ledger`, `texts`, `inside`, `whole` | `{wrong, open}`: the positions of claims and tables that do not hold, and of those that hold as far as this can be said without a text |
| `claim.label` | the fields of `LabelInput` in `label.ts` | `{label, by?, reason?, missing?}` |
| `document.labels` | `claims`: `{id, seq, premises, kind, retracted, results, sources, decision?, against?, audited, answers, allowAbstract}` | the labels in the same order |
| `registry.identity` | `dois`, `links`, `mentions`, `hasTitle`, `hasAuthors`, `indexed`, `inDblp`, `journal`, `dblp`, `openalex`, `arxiv`, `isPreprint`, `crossref`: what every registry says about the identifiers, the journal and the title | `{verdict, reason?}` |
| `registry.retraction` | `named`, `inJournal`, `venue`, `others`, `further`, `byKey`, `title`: what every registry says about the forms of the work | `{verdict, reason?, reinstated?}` |

`claim.label` gets the results that count. In `document.labels` the model gets everything that was recorded, in the order of the ledger, and finds out what counts: `results` holds `{code, verdict, reason?, reinstated, oldGlossary, otherPolicy}`, `sources` holds `{access, web, registry, results, overrides}` with `overrides` as `{code, verdict, reason?}`, and `answers` of the auditor are `{check, verdict, reason?, settled}`.

An entry of a `ledger` is `{session?, type, …}`, and its index is its `seq`. The types are `branched` (`parent`), `started` (`continues?`), `stored` (`snapshot`, `source`), `extracted` (`snapshot`, `text`), `segmented` (`snapshot`, `text`, `table`: `{id, start, end}`), `search` (`id`, `registries`, `answered`), `issued` (`handle`, `target`), `claim` (a line with its `evidence` and `searches`) and `other`. `Runner/*.lean` is the exact definition of every field.

## Known differences

None at the moment: the list in `diff/known.ts` is empty, and every difference is a mismatch that ends `run.ts` with an error. Should the kernel break a rule that cannot be mended at once, an entry there says how it misreads a case. The difference counts as known only if the model, given the misread case, answers exactly as the kernel did. Describe a flaw as narrowly as you can: an entry that explains too much hides other mistakes. Give it a test in `test/diff.test.ts` that is marked `todo`, fails and is as strict as the others. When the comparison says that the difference did not occur, remove the entry.

Up to 23 December 2026 `follow` in `core/chain.ts` accepted an event whose `command.index` is not below `command.count`, if it continued its own command. It refuses such a ledger now, as the model does. The random search does not find this case, so `test/diff.test.ts` has a test for it alone.

When a rule of the kernel changes, change the model with it, and let the proofs say what the change means. If a theorem no longer holds, that is a finding, not an obstacle.
