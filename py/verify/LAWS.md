<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# Laws of the second verifier

Each law names the test in `tests/` that proves it.

| Law | Test |
|---|---|
| PY-01. It is made of the standard library, reaches no network, runs no text as a program, and opens files only for reading. | `test_program.py`: `test_what_it_is_made_of` |
| PY-02. Every published pattern matches what an ECMAScript engine matches, and a construct that it does not know is refused. | `test_pattern.py` |
| PY-03. Canonical JSON is that of the vectors; what is not canonical, not JSON or too deep is refused before anything is made of it. | `test_text.py`: `JcsTest` |
| PY-04. Every published schema is understood in full; an unknown keyword is an error and is not passed over. | `test_text.py`: `SchemaTest` |
| PY-05. Characters are those of Unicode 17, whatever version of Python runs. | `test_text.py`: `CharacterTest` |
| PY-06. Numbers of a text, their values and their comparison are those of the vectors. | `test_document.py`: `NumbersTest` |
| PY-07. Cuts, anchors and values are found where the vectors find them. | `test_document.py`: `PlacesTest` |
| PY-08. A line of the agent is read or refused as in the vectors. | `test_document.py`: `LineTest` |
| PY-09. Citations, quotations and glyphs in plain text are found as in the vectors. | `test_document.py`: `LintTest` |
| PY-10. Fragments and selectors are those of the vectors. | `test_document.py`: `SegmentsTest` |
| PY-11. Identifiers, titles, names and venues are read and compared as in the vectors. | `test_registries.py`: `TextTest` |
| PY-12. An answer counts only for the exact address of a question, and says what the vectors say. | `test_registries.py`: `AnswerTest` |
| PY-13. D-ID, D-RETRACT, D-VERSION and D-SNAPSHOT-ID follow from recorded answers as in the vectors. | `test_registries.py`: `CheckTest` |
| PY-14. No result rests on an answer that is not there. | `test_registries.py`: `test_a_question_without_an_answer` |
| PY-15. Archive and tag files of the vectors come out byte for byte. | `test_ledger.py`: `ContainerTest` |
| PY-16. Bodies, stubs and hashes of events are those of the vectors. | `test_ledger.py`: `test_hashes` |
| PY-17. A damaged ledger is refused at the line that the vectors name. | `test_ledger.py`: `test_the_first_line_that_is_refused` |
| PY-18. The name of a blob is the hash of its file, and the salt of a private one is no content. | `test_ledger.py`: `BlobTest` |
| PY-19. Every claim, check, label and built file of the published ledger is derived again, byte for byte. | `test_build.py`: `DocumentTest` |
| PY-20. A correct bundle of every profile breaks nothing. | `test_damage.py`: `test_correct_bundles` |
| PY-21. Every case of the damage corpus has its exit code and its finding, for every profile that it names. | `test_damage.py`: `test_every_case_is_done` |
| PY-22. Labels and premises are those of the vectors. | `test_build.py`: `LabelTest` |
| PY-23. Samples and bounds are those of the vectors. | `test_build.py`: `StatisticsTest` |
| PY-24. The answer fits `VerifyReport.json`, names all steps in their order, and its exit code is that of the program. | `test_program.py`: `test_the_answer_fits_its_schema` |
| PY-25. Without a verdict the exit code is 3, and the answer cannot be read as one with a verdict. | `test_program.py`: `test_no_verdict` |
| PY-26. A check that dies, hangs, runs out of memory or says nonsense gives no verdict, and so does a defect of the program. | `test_program.py`: `test_a_check_that_dies_or_hangs_gives_no_verdict`, `test_a_defect_is_no_verdict` |
| PY-27. No text of a bundle can steer the terminal. | `test_program.py`: `test_the_text_cannot_steer_a_terminal` |
| PY-28. Next to a success stand its limits, and next to a release the numbers of the auditor. | `test_program.py`: `test_what_it_says_next_to_a_success` |
| PY-29. With `--input`, another file breaks, and a missing parser is said. | `test_program.py`: `test_the_checked_file` |
| PY-30. An own copy counts by its hash alone; what matches nothing is named. | `test_program.py`: `test_own_copies` |
| PY-31. A folder gives the same answer as its archive, and is left as it was. | `test_program.py`: `test_a_folder_gives_the_same_answer` |
| PY-32. The single file is the same for the same sources, and gives the same answers. | `test_program.py`: `test_the_single_file` |
| PY-33. A report that could run or load something is noticed. | `test_report.py`: `test_what_a_report_may_not_have` |
| PY-34. A report that leaves out the hashes, the word "Draft", a promise or a limit is noticed. | `test_report.py`: `test_what_a_report_must_say` |
| PY-36. A quotation is whole exactly where the vectors say so. | `test_rules.py`: `test_whole_sentences` |
| PY-37. A number that an author states has the origin that the vectors give it. | `test_rules.py`: `test_where_a_number_comes_from` |
| PY-38. An archive with a local header that is none is `not_canonical`: its directory is whole. | `test_rules.py`: `test_a_local_header_that_is_none` |
| PY-39. A private blob without room for its 16 random bytes is a wrong one. | `test_rules.py`: `test_a_blob_shorter_than_its_salt` |
| PY-40. A question to a colleague that was answered in the history, and whose conversation is not there with an answer or a pause in it, is noticed. | `test_rules.py`: `test_a_question_to_a_colleague_names_its_conversation` |
| PY-41. The checks of an entry of a bibliography may stand in any order. | `test_rules.py`: `test_the_checks_of_an_entry_in_any_order` |
| PY-42. A formula that a registry files twice is counted once. | `test_registries.py`: `test_formulas_that_are_filed_twice` |
| PY-43. A match under one identifier does not hide what stands under another one. | `test_registries.py`: `test_every_identifier_is_judged` |
| PY-44. A work is not called invented if no registry has its journal. | `test_registries.py`: `test_a_journal_that_nobody_indexes` |
| PY-45. The notice of the article counts where the ID of its preprint is cited. | `test_registries.py`: `test_the_article_behind_a_preprint` |
| PY-46. A look at retractions counts only for the names the work had at that time. | `test_findings.py`: `test_a_look_at_retractions_counts_for_the_names_of_that_time` |
| PY-47. A file of a person that nobody could identify neither passes nor fails by the word of a registry. | `test_findings.py`: `test_a_file_that_nobody_could_identify` |
