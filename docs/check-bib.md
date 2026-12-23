# Checking a bibliography

`keraia-kernel check-bib` looks up every reference of a paper in public registries. It finds works that do not exist, identifiers that belong to another work, wrong titles, authors and years, and works that were retracted. It uses no language model.

```
keraia-kernel check-bib paper.tex
```

It reads `.bib`, `.bbl` and CSL `.json` files, and `.tex` files with the parts and bibliographies they name. Of a `.tex` file it checks the entries that are cited, names the ones that are not, and reports cited keys without an entry. If it cannot tell what is cited, because of `\nocite{*}` or a part whose name is made by a macro, it checks all entries. To check a whole `.bib` file, name that file.

## Results

```
fail          karpukhin2020  paper.bib:5
  A work with this title is registered, but with other authors.
  authors: not registered: Luke Zettlemoyer; left out: Barlas Oguz, Sewon Min, Patrick Lewis, Ledell Wu, Sergey Edunov and 1 more (crossref)
  -> set author = {Karpukhin, Vladimir and Oguz, Barlas and Min, Sewon and ...}

FAIL  paper.bib: 1 wrong, 19 confirmed of 20 references
Answers of the registries from 2026-12-23.
```

| Result | Meaning |
|---|---|
| `pass` | Registries know the work as it is described, and none of them reports a retraction. |
| `fail` | A registry answered, and its answer contradicts the reference: no such work or identifier, another title, other authors, another year, a retraction. |
| `inconclusive` | Nobody can tell. Either registries did not answer, or too few of them know such a work, which is common for books, theses and reports. This is never a sign of an invented reference. |
| `note` | The reference passed, and something is worth a look: a preprint that has been published, a missing DOI, an expression of concern, a retraction of another version. |

`fail` is not a judgement about the author. Registries contain mistakes, too, so compare before you change something. The suggested corrections are never applied.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Every reference passed, or `--fail-on` tolerates the rest. |
| 1 | A reference is wrong or retracted, or a cited key has no entry. |
| 2 | Nothing is wrong, but something could not be decided, or a part of the file could not be read. |
| 3 | The same as 2, and registries did not answer. Running the command again may help. |
| 4 | The check did not take place: wrong arguments, an unreadable file, a full disk. |
| 129, 130, 143 | Interrupted by SIGHUP, SIGINT or SIGTERM. |

With `--fail-on fail`, codes 2 and 3 become 0. With `--fail-on never`, code 1 does, too. Code 4 stays in any case.

## What is sent, and to whom

The command sends the DOIs, arXiv IDs, titles and first surnames of the references to Crossref, DataCite, doi.org, arXiv, DBLP and OpenAlex. It sends nothing else of your files. Requests name the program (`keraia/<version>`) and not you.

- `KERAIA_CONTACT_EMAIL` in the environment is added to requests to Crossref and OpenAlex, which treat callers with an address better.
- `OPENALEX_API_KEY` raises the number of searches a day.
- Neither is stored or recorded.

Each registry gets one request at a time, at the pace it asks for. A reference without a DOI takes some seconds, because Crossref needs that long for a search.

## Stored answers

Answers are stored in `$XDG_CACHE_HOME/keraia/check-bib` (`~/.cache/keraia/check-bib` without that variable) as they arrive. The folder shows which works you looked up. You can delete it at any time.

- After an interruption, or if registries were silent, the same command asks only for the rest.
- Answers count for 7 days; `--max-age` changes that, and `--max-age 0` asks for everything again.
- A `fail` never rests on answers older than a day: a work may have been registered since. Those are asked for again.
- `--offline` asks nobody and uses whatever is stored, however old. The last lines say from which days the answers are.
- Two checks at the same time take turns.

## For programs

`--json` prints one object of the format `keraia/check-bib@1`, described in [CheckBibReport.json](../schema/entities/CheckBibReport.json). Later versions only add optional fields and new values of `reasons` and `flags`. The meaning of every reason is in [EVENTS.md](../packages/schema/EVENTS.md#checks). Strings from your files and from registries are as they were found; escape them before you print them.

`--sarif out.sarif` writes the findings as SARIF 2.1.0, for code scanning. Notes are included only if they are about a retraction, a correction or a concern.

`--ledger folder` keeps the ledger of the check: the entries as they were read, every check, and every answer of a registry behind it, in the format of [EVENTS.md](../packages/schema/EVENTS.md). The results follow from it without a network. Entries that a paper does not cite are in it as undecided, because nobody was asked about them. It names your file by its hash and its name without the folder.

`--bundle out.zip` puts that ledger into an audit bundle ([bundle-format.md](bundle-format.md)), which anybody can check with `keraia-kernel verify`. The bundle passes that check before the file gets its name, and it never replaces a file.

## GitHub

The repository is a GitHub Action. [examples/check-bib.yml](examples/check-bib.yml) is a workflow that checks pull requests which change the bibliography, and everything once a week, because a work can be retracted after you cited it.

- Findings are shown at their lines in the pull request, and as a table in the summary of the job. GitHub shows at most ten errors and ten warnings of a step this way; the log and the table have all of them.
- `sarif: true` also sends them to code scanning. That needs `security-events: write`, which pull requests from forks do not have.
- By default only wrong references fail the job (`fail-on: fail`). Undecided ones are warnings, because a registry that is down should not stop your work.
- The answers of the registries are kept in the cache of GitHub, also if the job failed.
- Check several papers with several steps, one after the other, and not with a matrix: parallel jobs would ask the registries at the same time.
- Do not use `pull_request_target`. It would run with the rights of your repository on the files of a stranger.
