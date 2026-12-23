# Laws of the model

Each law is a theorem about the model in `Keraia/Model`, stated in `Keraia/Theorems.lean` under the name given here. The last column names the operations by which the model is compared with the kernel; `README.md` describes them. `test/laws.test.ts` checks that every theorem and every operation is named here and exists, and `test/check.test.ts` that the theorems rest on nothing but the axioms of Lean.

Theorems with `good` in the name are about good input. Without them a checker that refuses everything would satisfy the rest. Theorems with `bad` in the name show that what the others forbid is really noticed.

## T1. The ledger

| Law | Theorem | Compared by |
|---|---|---|
| Different values have different canonical texts. This is proved, not assumed. | `T1_encoding_injective` | `jcs` |
| If two ledgers have the same head, they say the same at every position, or two different strings hashed while reading these two ledgers have the same hash. A redacted line counts as the event whose digest it holds. | `T1_tamper_evident` | `sha256`, `ledger.read` |
| If the same lines are redacted, the two files are equal byte by byte. | `T1_same_file` | `ledger.read` |
| A command is there as a whole: all its positions are in the ledger, and what stands there and is not redacted belongs to it. If its last event is missing, the ledger is refused. | `T1_commands_are_whole`, `T1_torn_command_refused` | `ledger.read` |
| What is written is read back. | `T1_good_ledger_accepted`, `T1_good_example` | `ledger.seal`, `ledger.read` |
| Any lines can be redacted, parts of a command included. The result is accepted and has the same head. | `T1_good_ledger_redacted` | `ledger.redact`, `ledger.read` |

## T2. References

| Law | Theorem | Compared by |
|---|---|---|
| A pass has a witness: a registry returned a record that agrees with the entry, or that of an article whose preprint does, but perhaps for the year. | `T2_pass_has_witness` | `registry.identity` |
| So has every single identifier of an entry that passes, or it is that of the volume in which the entry places the work. A DOI that a journal gave up when it moved stands for its new one. One that belongs to another work fails the entry, and one that nobody answers for leaves it open, wherever it stands. | `T2_pass_every_identifier`, `T2_bad_second_identifier` | `registry.identity` |
| Nearly the same title under the identifier and the title itself under another one are two works. | `T2_pass_every_identifier`, `T2_bad_sibling` | `registry.identity` |
| A title that is only similar passes only by a link to a record that fits, or to the preprint on arXiv that has the claimed title. | `T2_pass_every_identifier`, `T2_bad_sibling`, `T2_bad_first_title` | `registry.identity` |
| An entry without a title says too little to compare with. If it has several identifiers, a link or the title in their records has to show that they are those of one work. | `T2_untitled_is_one_work`, `T2_bad_untitled` | `registry.identity` |
| A preprint that got a new title before it was published is one work with the article: the two records have one title and the same authors. | `T2_pass_every_identifier`, `T2_bad_new_title` | `registry.identity` |
| A failure has a reason: an identifier that its authority denies and no registry knows, a record of it that is another work or that nobody confirms, or an answer without the work from every registry that would know it. | `T2_fail_has_evidence` | `registry.identity` |
| The right people in another order fail an entry only if DBLP and another registry have them in one and the same order, and the other one not from arXiv: publishers mix up lists, too, and DBLP copies arXiv. | `T2_order_takes_two`, `T2_bad_order` | `registry.identity` |
| If only the record of a preprint is found and it nearly fits, its first version decides: titles and authors change. Without an answer of arXiv the result is open. | `T2_pass_has_witness`, `T2_bad_first_version` | `registry.identity` |
| A copy that only OpenAlex has is enough only if nobody was silent who would know the article: he might know that it was retracted. | `T2_copy_needs_answers`, `T2_bad_copy` | `registry.identity` |
| "There is no such work" takes an answer in full from every registry that would know it, without anything like it, and the same for each half of the title. So a slip in the title does not make a work unknown. Nor is it said of a journal that the registries do not have. Where DBLP has all papers of a venue, nobody needs the word of OpenAlex. | `T2_not_found_was_looked_for`, `T2_bad_slip`, `T2_bad_journal`, `T2_bad_silence` | `registry.identity` |
| An outage is inconclusive. | `T2_outage_inconclusive`, `T2_retraction_outage_inconclusive` | `registry.identity`, `registry.retraction` |
| A retraction in force that the agency of the cited form knows fails the work, and nothing else does. | `T2_known_retraction_fails`, `T2_retraction_has_notice` | `registry.retraction` |
| A pass that ends an earlier retraction rests on a notice that says so. | `T2_reversal_has_notice` | `registry.retraction` |
| "Not retracted" takes answers, and none of them holds a retraction in force of the cited form. | `T2_clean_needs_answers` | `registry.retraction` |
| Where only the title leads to a record, one without a notice is not enough while another one could not be fetched or the list is cut off. A record with one author wrong counts, one by a namesake does not. | `T2_clean_needs_answers`, `T2_bad_gap` | `registry.retraction` |
| An entry that names a journal cites the article there, also if it has only the identifier of a preprint. A link to another work in that journal does not count. If a registry that may know the article is silent, the result is open. | `T2_clean_needs_answers`, `T2_bad_article` | `registry.retraction` |
| A confirmed reference passes, whether the identifier stands in a field, in the address of a page or in a note; a work without notices is clean; and the failures do occur. | `T2_good_reference`, `T2_good_work`, `T2_bad_references` | `registry.identity`, `registry.retraction` |

## T3. Quotations

| Law | Theorem | Compared by |
|---|---|---|
| The place of an anchor reads like the anchor up to whitespace, and no other place of the text does. | `T3_exact` | `anchor.locate` |
| With two parts, the first fits nowhere else, and the end is the first place after it where the second fits. | `T3_range` | `anchor.locate` |
| The words are a slice of the text. | `T3_slice_is_infix` | `anchor.locate` |
| In a checked ledger the words of a claim stand at the recorded place of a text that was taken from the stored bytes of a source, all of it recorded before the claim. If the text is not at hand, the check says so, and the words still have to agree with the anchor and the length of the place. What is quoted is whole sentences. | `T3_words_of_a_source`, `T4_bad_cut` | `claim.derive`, `ledger.check` |
| An anchor that is long enough and fits one place is found, unless a cut there splits a word. | `T3_found`, `T3_good_anchor` | `anchor.locate` |

## T4. Citations

A ledger is checked if every claim in it follows again from its line and from what stood before it.

| Law | Theorem | Compared by |
|---|---|---|
| The loop that decides which events a session sees follows the written rule for sessions and branches. | `T4_history` | `history.has` |
| In a checked ledger every claim has a session, and every marker has a handle that was issued for its fragment before the claim, in the history of that session. | `T4_no_citation_without_handle` | `claim.derive`, `ledger.check` |
| A claim that nothing was found names recorded searches whose handles were issued before it. They went to registries only, and one of these answered. | `T4_no_absence_without_search` | `claim.derive`, `ledger.check` |
| A source read in an earlier session can be quoted and cited, and a search can be named. Such a ledger still passes if texts are left out. | `T4_good_ledger`, `T4_good_without_texts` | `ledger.check` |
| Nothing passes that comes from another branch or from no session, with a changed word, a moved place, a text of other bytes, or a search that is missing, went to the web or got no answer. Without the text a moved place cannot be seen; the rest can. | `T4_bad_ledgers`, `T4_bad_ledgers_without_text` | `ledger.check` |

## T5. Labels

| Law | Theorem | Compared by |
|---|---|---|
| A verified claim has every required check, and of each one the result that counts is a pass. A person can lift a check of a source by naming this very result, but none of the claim itself. | `T5_verified_has_checks` | `claim.label`, `document.labels` |
| A verified paraphrase has a text that could support it, and the word of a person or of the auditor. The auditor's word is its first answer that is no technical failure, with a completed audit behind it. | `T5_verified_paraphrase` | `claim.label`, `document.labels` |
| A verified inference is signed, and every premise is verified, active and older. | `T5_verified_inference` | `document.labels` |
| The reasons of a verified claim end at sources or searches. | `T5_founded` | `document.labels` |
| A failed check of the claim rejects it whatever anybody decided; a failed check of a source does unless a person lifted this very result. | `T5_invariant_rejects`, `T5_source_rejects` | `claim.label`, `document.labels` |
| A recorded retraction rejects every claim that cites the work, whatever later checks say, until one says that it was reversed. | `T5_retraction_stays` | `document.labels` |
| Asking an auditor again changes nothing: the label is the one that its first answer gives alone. | `T5_first_verdict_counts` | `document.labels` |
| If the auditor said no, a paraphrase is verified only by a signature that names this verdict. | `T5_signature_names_the_verdict` | `document.labels` |
| A quotation, a confirmed paraphrase, a statement of absence and a signed inference from the three are verified. | `T5_good_argument` | `document.labels` |
| Outages, reversed retractions, a new glossary, repeated audits and signatures by name end well. What only looks like one of these does not. | `T5_good_repetitions`, `T5_bad_repetitions` | `document.labels` |

## T6. LaTeX

| Law | Theorem | Compared by |
|---|---|---|
| Escaped text changes nothing before or after it, and every token in it is harmless. | `T6_escaped_is_inert` | `latex.escape`, `latex.table` |
| Every command in it is on the list of allowed commands, and that list holds nothing that runs code, reads files or defines anything. | `T6_only_listed_commands`, `T6_list_is_harmless` | `latex.escape`, `latex.table` |
| In a file for BibTeX it cannot end the field it stands in. | `T6_field_stays_closed` | `latex.escape`, `latex.table` |
| Plain text stays as it is, and special characters stay readable. | `T6_good_text` | `latex.escape` |
