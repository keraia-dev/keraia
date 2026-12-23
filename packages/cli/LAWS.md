# Laws of the command line

Each law names the test that proves it, and `tools/architecture.test.ts` checks that the test exists.

## `keraia-kernel check-bib`

The verdicts are derived in `packages/kernel/src/registry`, and the questions are asked by `packages/sources`. These laws are about what the command adds: what a person or a CI job is told, what is stored, and what is asked again.

| Law | Proof |
|---|---|
| CB1. Silence of registries, of whatever kind, fails no reference: not in the text, the annotations or the SARIF file. | `test/check-bib/outage.test.ts`: "a reference is never called wrong because a registry was silent" |
| CB2. A work is called missing only if nobody whom that depends on was silent. | `test/check-bib/outage.test.ts`: "and a work is called missing only if nobody whom that depends on was silent" |
| CB3. Nobody is accused on an earlier day's word. A failure that rests on answers older than a day is asked about again. | `test/check-bib/resume.test.ts`: "do not accuse anybody on an earlier day's word: a work may have been registered since" |
| CB4. What a registry has answered is not asked again after an interruption, wherever it came. | `test/check-bib/resume.test.ts`: "goes on where it was, whenever it was interrupted: nothing that was answered is asked again" |
| CB5. The same holds if the process was killed, and no half result is left. | `test/check-bib/resume.test.ts`: "also after SIGKILL, and no lock and no half result is left" |
| CB6. Two checks on one computer do not ask at the same time. | `test/check-bib/resume.test.ts`: "two checks at once take turns, and the second asks nothing that the first has asked" |
| CB7. The contact address and the API key are sent only to the registries they are for and stored nowhere. | `test/check-bib/resume.test.ts`: "the address and the key of the environment are sent and stored nowhere, and answers count all the same" |
| CB8. Exit codes 1, 2 and 3 are results of a check. Whatever kept it from taking place ends with 4. | `test/check-bib/program.test.ts`: "a failure of any kind ends with 4 and never with the code of a result" |
| CB9. What could not be read, a file or an entry, keeps the result from being a pass. | `test/check-bib/command.test.ts`: "an entry that is dropped keeps the file from passing" |
| CB10. A key is called undefined only if the whole bibliography could be read. | `test/check-bib/command.test.ts`: "a key is not called undefined as long as a part of the bibliography could not be read" |
| CB11. Of a paper only the entries that it prints are looked up, and all of them if nobody can tell which those are. The rest is named. | `test/check-bib/command.test.ts`: "only what the paper prints is looked up, and the rest is named" |
| CB12. The ledger is about the whole file: whoever has the file reads the same entries, and each has its three checks. | `test/check-bib/record.test.ts`: "is about the whole file, also where the paper cites only a part of it" |
| CB13. The ledger of a check alone repeats every result of the report. | `test/check-bib/record.test.ts`: "alone repeats every result of the report, without a network" |
| CB14. That ledger is there as a whole or not at all. | `test/check-bib/record.test.ts`: "is written once: a folder that has one is refused before anybody is asked, and an interrupted check writes none" |
| CB15. The JSON follows its published schema. | `test/check-bib/formats.test.ts`: "follows its published schema, and the summary agrees with the entries" |
| CB16. Text from a bibliography or a registry steers no terminal, gives GitHub Actions no command and is no markup in the summary. | `test/check-bib/formats.test.ts`: "steers no terminal, gives GitHub no command, and is no markup" |
| CB17. Nothing in the folder that the command is called from runs as code. | `test/check-bib/program.test.ts`: "runs nothing that lies in the folder: whoever opens a pull request can put a bunfig.toml there" |
| CB18. `keraia-kernel` has no code of the agent or of a model provider in it, and of the server only the files that know this machine (lock, record of the ledgers, sync) and the one that knows which events contradict each other. | `test/check-bib/program.test.ts`: "has no code of the agent or of a model provider in it, and of the server only what knows this machine" |
| CB19. No input of the GitHub Action becomes a part of a script or an option. | `test/check-bib/action.test.ts`: "no input becomes a part of a script or an option" |
| CB20. The Action stores the answers whatever the result was, so that the next run asks only for the rest. | `test/check-bib/action.test.ts`: "the answers are restored before the check and saved after it, whatever its result" |
| CB21. A bundle gets its name only after it has passed the verification that everybody else would run. | `test/check-bib/bundle.test.ts`: "a bundle that does not pass is not published, and the command says so instead of a result" |

## `keraia-kernel ledger recover` and `ledger check`

| Law | Proof |
|---|---|
| LR1. What the launcher offers exists, repairs what it is offered for, and can be repeated: nothing to recover is a success. | `test/ledger.test.ts`: "START-07 the offer for a torn end repairs it, a second call finds nothing to do, and the next start asks nothing" |
| LR2. A loss is accepted by a person who has seen it, and the ledger names that person. | `test/ledger.test.ts`: "START-09 a lost head: it shows the last event and asks, and the offer records who has accepted it" |
| LR3. A repair does not make the ledger of somebody else ours. | `test/ledger.test.ts`: "START-19 the repair of a ledger from elsewhere does not make it ours: the next start still asks" |
| LR4. A check changes nothing and takes no lock, and what it calls complete is what a server would open. | `test/ledger.test.ts`: "START-08 it says how far the ledger holds, where it breaks and which command helps" |

## `keraia-kernel verify`

What a bundle proves is a matter of `packages/audit/src/verify`. These laws are about the program around it.

| Law | Proof |
|---|---|
| CV1. It asks nobody and leaves no trace on the disk. | `test/verify/command.test.ts`: "passes the bundle that check-bib has made, without a network, and leaves the folder as it was" |
| CV2. The exit code is that of the answer, and a call that makes no sense has a code that is no answer. | `test/verify/program.test.ts`: "ends with the code of its answer: 0, 1, 3, and 4 for a call that makes no sense" |
| CV3. `--json` gives one object that follows its published schema, also without a verdict. | `test/verify/command.test.ts`: "gives the whole answer as one JSON object that follows its published schema, also without a verdict" |
| CV4. `--input` compares the entries with the file, and with every bibliography that a paper names. | `test/verify/command.test.ts`: "compares the entries with the file that was checked, also through a paper that names its bibliography" |
| CV5. Registries are asked only with `--online`, and one that is silent accuses nobody. | `test/verify/command.test.ts`: "asks the registries only with --online, and one that is silent accuses nobody" |
| CV6. The contact address goes to the registries and is printed nowhere. | `test/verify/command.test.ts`: "sends the contact address of the environment to the registries and to nobody else, and prints it nowhere" |
| CV7. Files that match nothing in the bundle are named. | `test/verify/command.test.ts`: "takes own copies from files and folders, names those that match nothing, and says when it cannot read their text" |
| CV8. An interrupted check gives no answer. | `test/verify/command.test.ts`: "gives no answer when it was interrupted" |
| CV9. The command has no code of the agent, of a model provider or of the server in it. | `test/verify/program.test.ts`: "has no code of the agent, of a model provider or of the server in it" |

## What these laws do not cover

- **Whether the verdicts are right.** That is measured in `packages/sources/test/corpus.test.ts`.
- **GitHub itself.** The scripts of the Action run in the tests as they are, with stored answers. The steps of other actions, the look of the annotations and the upload to code scanning have not been tried on GitHub.
- **Forged answers.** Whoever can write to the folder of stored answers decides the result. In CI that is the cache of GitHub, where a pull request writes only entries that its own later runs read.
- **Several computers.** Each of them keeps the pace of the registries for itself. A matrix of many jobs is not polite.
- **A power loss.** The command uses the plain `fsync` of the runtime (LAWS.md of the kernel, "Power loss on macOS under Bun"). At worst answers are asked for once more.
- **Bundles.** What may be in a bundle and what a verifier finds is tested in `packages/audit`. The test of CB21 puts a verifier in place that refuses.
