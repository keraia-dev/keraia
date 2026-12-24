# Laws of the workers, the sandbox and the shell

Each law names the test that proves it. A test in `tools/architecture.test.ts` checks that every test named here exists. The tests start real processes in the real sandbox: `sandbox-exec` on macOS, `bwrap` on Linux. Without one they fail; they are never skipped.

## The sandbox

The list of attacks runs outside the sandbox first and has to succeed there. Only an error that means "refused" or "does not exist" counts as a refusal inside.

| Law | Test |
|---|---|
| S1. A shell command reaches no ledger, blob, index, built text (`out/`, `bundles/`), project setting, `~/.ssh`, other file of the home folder, Unix socket, loopback, internet, shared memory, other process or its environment, and writes nowhere but in `work/`, through links neither. | `test/sandbox.test.ts`: "reaches nothing that is not its own" |
| S2. The same list holds for the extraction worker and the support worker, under the rules they really run with. | `test/extractor.test.ts`: "runs under exactly the rules that the sandbox tests attack" |
| S3. The extraction worker can write no file. On macOS it can start no other program; on Linux it could start one of the system, with no more rights than its own. | `test/sandbox.test.ts`: "the extraction worker reads the copies of documents, writes nothing and starts no other program" |
| S4. What a command is meant to do works: it reads `library/` and the folders the user has configured, and writes in `work/`. It can change, replace or add no source. | `test/sandbox.test.ts`: "the shell reads library/ and what the user has configured, and writes in work/ only" |
| S5. A folder of the project that is a link is refused before anything runs. | `test/sandbox.test.ts`: "a folder of the project that is a link is refused before anything runs" |
| S6. A setting cannot open the project, anything in `.keraia/`, `out/` or `bundles/`, or the home folder as a whole. | `test/sandbox.test.ts`: "a configured library that opens the project, the ledger, built text or the home folder is refused" |
| S7. `work/` itself cannot be moved or replaced by something else. | `test/sandbox.test.ts`: "a command cannot replace work/ itself" |
| S8. No path can write a rule, and the profile recorded in the ledger depends on the rules only. | `test/sandbox.test.ts`: "the name of a project folder cannot write rules, and the profile is the same for every project" |
| S9. macOS: protected paths are closed before the explicit exceptions, and nothing is allowed by default. | `test/sandbox.test.ts`: "what is protected stays closed under a folder that is open" |
| S10. A sandbox counts as active only after it has refused real attacks. A program that only calls itself `bwrap` does not pass. | `test/sandbox.test.ts`: "a stub in the place of bwrap, or none, is no sandbox" |
| S11. The probe reports a way as open unless it was refused: a broken connection or a silent one is no proof of isolation. | `../../py/tests/test_probe.py`: "test_only_a_refusal_counts_as_one" |
| S12. The agent cannot read the labels of claims, because they follow from verdicts of the auditor: `out/` is closed under its own name and through links. | `test/sandbox.test.ts`: "reaches nothing that is not its own" |
| S13. Several searches for the sandbox at once do not end each other's test. | `test/sandbox.test.ts`: "two searches for the sandbox at once do not end each other's test" |
| S14. Without a Python that has the workers there is a refusal that says why. | `test/python.test.ts`: "without a Python that has the workers there is a clear refusal" |
| S15. If that Python is gone later, there is no sandbox and no text, and nothing runs unprotected instead. | `test/python.test.ts`: "a Python that is gone later means no sandbox and no text, and never an unprotected run" |
| S16. A Python that is reached through links works in the sandbox. The links may be followed, and what lies beside them stays closed. | `test/python.test.ts`: "a Python of uv is reached through a link beside its folder, and the sandbox starts with it" |

## Shell commands

| Law | Test |
|---|---|
| X1. A run says how it ended, what it wrote and which files it changed. | `test/exec.test.ts`: "runs in work/ and reports how it ended, what it wrote and which files it changed" |
| X2. Nothing of the server's environment is passed on, and there is no input to wait for. | `test/exec.test.ts`: "has a clean environment, no input and no more than the tools of the system" |
| X3. The recorded environment does not disclose where the project is. | `test/exec.test.ts`: "the recorded environment does not depend on where the project is" |
| X25. A command reaches the shell exactly as it was written. | `test/exec.test.ts`: "reaches the shell exactly as it was written" |
| X26. Linux: `systemd-run`, which limits the memory, is only used in a way that alters nothing. If there is none, there is no limit, and `exec.started.memoryLimited` is false. | `test/linux.test.ts`: "is only used in a way that leaves the command as it is" |
| X4. A command cannot start outside `work/`. | `test/exec.test.ts`: "stays inside work/, whatever `dir` says" |
| X5. One command at a time, or the manifests would mix their changes. | `test/exec.test.ts`: "runs alone: a second one is refused until the first has ended" |
| X25. A command that was prepared and will not run makes room for the next one. | `test/exec.test.ts`: "that will not run after all makes room for the next" |
| X6. A timeout is SIGTERM, then SIGKILL, for every process. | `test/exec.test.ts`: "a timeout is announced with SIGTERM and enforced with SIGKILL" |
| X17. A stopped command does not go on with its next line because the program before it was killed first. | `../../py/tests/test_guard.py`: "test_parents_get_a_signal_before_their_children" |
| X30. macOS: a program that was seen before it was in its sandbox is still found by the same search, or a stopped command goes on without the ones it started. | `../../py/tests/test_guard.py`: "test_a_program_that_was_seen_before_it_was_in_its_sandbox_is_found_later_in_the_same_search" |
| X24. A command that ended in time is not recorded as a timeout, however long its leftovers take to go. | `test/exec.test.ts`: "that came in time is not recorded as a timeout, however long the rest takes to go" |
| X7. The user can end a command at any moment, also before it has started. | `test/exec.test.ts`: "an abort ends it, also before it has started" |
| X8. No process outlives its command, whatever it does with sessions, groups, signals and its environment, and even if every process forks and is gone at once. | `test/exec.test.ts`: "nothing it started survives" |
| X18. macOS: a search that finds no process counts only if none vanished during it, because that one may have started another. | `../../py/tests/test_guard.py`: "test_finding_nobody_is_certain_only_if_nobody_vanished_meanwhile" |
| X27. A run is over only when its processes are gone, also if it is aborted while it starts. | `test/exec.test.ts`: "one that is aborted while it starts is gone when the run is over" |
| X28. Linux: the first process of a namespace is ended even if it has left the group and does not yet die with its parent. | `test/linux.test.ts`: "has ended when `end` returns, although its first process has left the group and does not die with its parent" |
| X9. No command outlives the server, even one that was killed. | `test/exec.test.ts`: "a command dies with the server, even with one that was killed" |
| X29. A command begins only when its server is there and its end is bound to the server's. | `test/exec.test.ts`: "WORK-03 a server that is killed in the moment in which a command starts leaves no command behind" |
| X10. What an earlier server left running is found by the ID of the run, and nothing else is touched. | `test/exec.test.ts`: "a run of an earlier server is found by its ID, and nothing else is touched" |
| X11. Output is read to the end and kept in part; the number of dropped bytes is reported. | `test/exec.test.ts`: "a flood of output is read to the end and kept in part" |
| X12. Memory is limited. | `test/exec.test.ts`: "memory" |
| X13. Processes, the size of files and the free space on the disk are limited. | `test/exec.test.ts`: "processes, files and free space" |
| X14. A manifest compares content, not times, and lists regular files only. | `test/exec.test.ts`: "lists regular files only, by content, and never follows or waits for what a command has left" |
| X15. A second name of a protected file in `work/` stops the command before it starts. | `test/exec.test.ts`: "a second name of a protected file stops the command before it starts" |
| X16. A manifest is complete or an error. | `test/exec.test.ts`: "is complete or an error" |
| X21. A command cannot hide a file from the manifest by taking away the right to read it. | `test/exec.test.ts`: "has a file that a command has made unreadable" |
| X22. The files of `work/` can be listed without a command, as after a crash. While a command runs, listing them changes nothing. | `test/exec.test.ts`: "can be taken without a command, and changes no rights while one runs" |
| X23. A command that was prepared and will not run makes room for the next. | `test/exec.test.ts`: "that will not run after all makes room for the next" |
| X19. A command that cannot start is an error with a code, and the next one runs. | `test/exec.test.ts`: "that cannot start says so, and the next one runs" |
| X20. macOS: the limits hold on when the process that watches them is lost. | `test/exec.test.ts`: "hold on when the process that watches them is lost" |

## Workers

| Law | Test |
|---|---|
| W1. A message ends at LF and nowhere else, and has a largest size. | `test/rpc.test.ts`: "end at LF and nowhere else, wherever the chunks are cut" |
| W2. A worker that answers with garbage, another ID, too much, too late or not at all is killed and replaced, and the reason is reported. | `test/rpc.test.ts`: "is replaced, and the reason is" |
| W3. A message nobody asked for is never taken as the answer to the next request. | `test/rpc.test.ts`: "that says something nobody asked for is not trusted with the next request" |
| W4. A worker of another protocol or version is not used. | `test/rpc.test.ts`: "does not use a worker of another protocol or version, or without the method" |
| W5. A worker that does not start is tried again with growing pauses, then left alone for a while. | `test/rpc.test.ts`: "tries again when a worker does not start, then rests before it tries once more" |
| W6. Every request is answered: by a result, a reason, or a refusal to queue it. | `test/rpc.test.ts`: "refuses what it cannot queue, and closing it answers those who wait" |
| W7. The deadline of a request starts when a worker takes it. | `test/rpc.test.ts`: "starts the clock of a request when a worker takes it, and answers each one" |
| W8. A worker that uses too much memory is stopped. On macOS the reason is `out_of_memory`; on Linux the kernel may end it without one, and then it is `crashed`. | `test/extractor.test.ts`: "a document that eats memory is stopped" |
| W9. No number in a message is a float. | `../../py/tests/test_worker.py`: "test_numbers_are_integers" |
| W10. A closed pool has no process left, not even one that was just starting, and starts none later. | `test/rpc.test.ts`: "that is closed while a worker starts leaves no process behind" |
| W11. There are never more workers than configured, also when the pool is asked what they are. | `test/rpc.test.ts`: "never has more workers than it may, also when it is asked what they are" |
| W12. To end a process that has just ended by itself is no error. | `test/rpc.test.ts`: "that has just ended by itself can still be ended" |

## Extraction

| Law | Test |
|---|---|
| E1. Each document is read in a process of its own, so it can spoil only its own result. | `../../py/tests/test_worker.py`: "test_nothing_but_the_answer_comes_back" |
| E2. That process cannot speak to the supervisor, or answer for another document. | `../../py/tests/test_worker.py`: "test_an_answer_cannot_smuggle_in_a_second_message" |
| E3. The memory of that process does not go to a crash reporter. | `../../py/tests/test_worker.py`: "test_a_crash_leaves_no_dump" |
| E4. The supervisor checks every result with the function of the kernel: NFC, no control characters, also not in a heading, ranges in order and inside the text. | `test/extractor.test.ts`: "whatever it is, the extractor passes on nothing that fails the checks" |
| E18. Nothing that fails this check leaves the extractor. | `test/extractor.test.ts`: "whatever it is, the extractor passes on nothing that fails the checks" |
| E5. A failure has a reason, and the next document is not affected. | `test/extractor.test.ts`: "says why there is no text, and one bad document does not harm the next" |
| E6. PDF text that leaves no mark on the page is left out and counted: white, tiny, covered, off the page, invisible mode. | `../../py/tests/test_pdf.py`: "test_text_that_leaves_no_mark_on_the_page_is_left_out_and_counted" |
| E7. HTML that the page itself hides is left out and counted. | `../../py/tests/test_markup.py`: "test_what_the_page_hides_is_left_out_and_counted" |
| E8. Nothing is reported as hidden in four honest papers. | `../../py/tests/test_papers.py`: "test_nothing_is_hidden_in_an_honest_paper" |
| E9. A raised or lowered digit never joins the number beside it: 10⁻³ is not 10-3, and "94¹²" is not 9412. | `../../py/tests/test_pdf.py`: "test_raised_and_lowered_digits_do_not_join_the_line" |
| E10. A word that is divided at the end of a line is joined only if the document has it undivided. | `../../py/tests/test_pdf.py`: "test_a_word_is_joined_only_if_the_document_has_it" |
| E11. Sentences, sections, pages, citations and the reference list of real papers come out as printed. | `../../py/tests/test_papers.py`: "test_the_reference_list_is_exactly_the_reference_list" |
| E12. The same bytes give the same result, in every worker and with two at work at once. | `test/extractor.test.ts`: "gives the same bytes the same text, in every worker and with two at work at once" |
| E13. Hostile markup ends in bounded time. | `../../py/tests/test_markup.py`: "test_broken_and_deep_pages_end" |
| E14. No sign of a formula is lost. Letters and digits outside the first plane (𝑝, 𝟏) are kept; a sign whose meaning the file does not say is U+FFFD and not nothing: "p ≤ 0.05" may lose its sign but not become "p 0.05". | `../../py/tests/test_pdf.py`: "test_no_sign_of_a_formula_is_lost" |
| E15. A PDF that is broken, empty, locked or has a page that cannot be read is `unsupported`. It never gives a text with a gap. | `../../py/tests/test_pdf.py`: "test_what_is_no_pdf_is_an_answer_and_not_a_crash" |
| E16. A PDF that is encrypted and opens without a password is read. | `../../py/tests/test_pdf.py`: "test_a_file_that_opens_without_a_password_is_read" |
| E17. A page with an unknown or a wrong label of its encoding is read. | `../../py/tests/test_markup.py`: "test_encodings" |

## The local checker

| Law | Test |
|---|---|
| C1. Weights are loaded only if every file has its pinned hash. | `test/checker.test.ts`: "a model that is not the pinned one is not loaded" |
| C2. Scores that do not fit the question one by one are refused. | `test/checker.test.ts`: "scores that do not fit the question are refused" |
| C3. A long document is cut without losing a word. | `../../py/tests/test_support.py`: "test_no_word_is_lost_and_sentences_stay_whole" |
| C4. A score depends on the pair and the weights only, and equals what the authors publish. **Runs only where the 1.7 GB model is installed; otherwise it is reported as skipped.** | `test/checker.test.ts`: "tells supported from unsupported, repeats itself, and gives the numbers its authors publish" |

## What is not guaranteed

- **macOS has no hard memory limit.** The helper samples the sum twice a second, so a command can pass the limit for a moment. `exec.started.memoryLimited` is false there, and also on Linux without a systemd user session.
- **Free space is sampled five times a second.** A fast writer can also pass the 2 GiB of the manifest. The run then ends without a list of its files: its output and its end are recorded, no other command starts, and D-ORIGIN lets no file from that time pass until there is a complete list again.
- **Linux: a server that is killed in the few milliseconds in which `bwrap` starts** can leave its empty processes, until the next start ends them by the ID of the run. The command itself waits for a word of the server and does not run.
- **`sandbox-exec` is deprecated by Apple.** The self-test at the start notices when it stops working.
- **A flaw in the kernel of the operating system** opens the sandbox. There is no virtual machine around it.
- **Linux: names of folders on the way to a granted path are visible**, for example that of the user. Their content is not.
- **Linux: a crashed shell command** can leave a core dump with the crash reporter of the system. Processes that read documents cannot.
- **Workers without a sandbox** are possible for drafts, when none is available. Shell commands never run without one.
- **Hidden text** is found by looking at the page and by simple style rules. Text over a busy picture, or hidden by a style sheet in another file or by a script, is not found.
- **The checker is a model.** Its score is evidence of the lowest kind and never a proof; it is wrong in both directions.
