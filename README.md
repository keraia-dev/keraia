<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/keraia-dark.svg">
    <img src="docs/brand/keraia-light.svg" alt="Keraia" width="640">
  </picture>
</h1>

**Keraia lets you draft a literature review with AI and check it sentence by sentence.** Select a claim to see the exact passage the agent read. If the claim fails review, Keraia also holds back the conclusions that depend on it.

Public beta 0.1.0-beta.1 · [Install](#install) · [Try the terminal demo](docs/terminal-demo.md) · [Server API](docs/api/README.md) · [AGPL-3.0](LICENSE)

## What a DOI check misses

In this [simulated review](docs/api/examples/README.md#the-story), the agent finds the right paper, cites the right page and still gets the result wrong.

| In the draft | In the paper · Discussion, p. 7 |
| --- | --- |
| Retrieval did not help with long **questions**. | “…it vanished for **answers above 400 words**. We did not test questions of different length.” |

The paraphrase passes the first model check. A second model flags it, and the reviewer asks for a revision. Two sentences come back for review.

> **Verified by model** · Retrieval no longer helped once answers exceeded 400 words.
>
> **Unverified** · Taken together, retrieval helps most when answers stay below 400 words.

The first sentence reports a result. The second draws a conclusion from two studies. Keraia puts both findings next to the conclusion so you can decide whether it follows.

## From a question to a LaTeX draft

You approve a search plan and choose which models will write and audit the draft. The writing agent proposes sentences and can cite only passages it has read. **It cannot mark its own work as verified.**

Keraia builds the LaTeX and BibTeX files. It copies quotations directly from saved source text and checks numbers and units against the cited passages. The auditor compares each paraphrase with its source for changes in meaning.

The [review queue](docs/api/tui-guide.md#53-queue) shows what a rule checked, what a model judged and what a person signed. You sign off on your own commentary. If you keep an unverified claim or overrule the auditor, the decision stays in the [release record](docs/api/README.md#67-signing-against-the-auditor).

## What you can try today

Once you approve the search plan, the agent finds and reads papers, then drafts your review. Work through the audit findings, sign the release and export the audit bundle.

A co-author can [verify the bundle offline](#checks-without-a-model) without your project or a model. If you cannot share a paper, the report shows which checks need a separate copy.

To try the [recorded review](docs/terminal-demo.md) without an API key, run these commands from the project root. The papers and decisions are [simulated](docs/api/examples/session.http.jsonl#L19-L26).

```sh
bun install --frozen-lockfile --ignore-scripts
sh docs/terminal-demo.sh
```

## Install

You need macOS or Linux, [Bun 1.4+](https://bun.sh/docs/installation) and [uv](https://docs.astral.sh/uv/getting-started/installation/).

```sh
curl -fLO https://github.com/keraia-dev/keraia/releases/download/v0.1.0-beta.1/keraia-0.1.0-beta.1.tar.gz
curl -fLO https://github.com/keraia-dev/keraia/releases/download/v0.1.0-beta.1/SHA256SUMS
shasum -a 256 -c SHA256SUMS
tar -xzf keraia-0.1.0-beta.1.tar.gz
./keraia-0.1.0-beta.1/install.sh
export PATH="$PWD/keraia-0.1.0-beta.1/packages/cli/bin:$PATH"
```

On Linux, the agent needs bubblewrap to run shell commands. `install.sh` shows how to install it.

Start your first review in a new directory.

```sh
keraia init
keraia
```

## Checks without a model

Run `keraia-kernel check-bib paper.tex` to [check the bibliography](docs/check-bib.md) against public registries for mismatched references and retractions.

The [independent verifier](py/verify/README.md) checks the audit bundle offline with Python 3.12+. Run it from the directory where you unpacked the archive.

```sh
python3 keraia-0.1.0-beta.1/py/verify bundle.zip
```

Exit code `2` means some checks were skipped and none failed.

## Beta limitations

We have not tested Intel Macs or Linux on ARM. We have not yet run the full workflow with a live model. File formats may change.

## License

Keraia is licensed under [AGPL-3.0](LICENSE). The verifier, LaTeX styles and schemas are licensed under Apache 2.0, the [bundle format specification](docs/bundle-format.md) is under [CC BY 4.0](LICENSES/CC-BY-4.0.txt), and none of these licenses grants rights to the [Keraia name or logo](TRADEMARK.md).
