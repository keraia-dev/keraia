<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/keraia-dark.svg">
    <img src="docs/brand/keraia-light.svg" alt="Keraia" width="640">
  </picture>
</h1>

**Keraia lets you draft a literature review with AI and check it sentence by sentence.** Select a claim to see the exact passage the agent read. If the claim fails review, Keraia also holds back the conclusions that depend on it.

Developer preview · [Try the terminal demo](docs/terminal-demo.md) · [Server API](docs/api/README.md) · [AGPL-3.0](LICENSE)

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

Run the [recorded review](docs/terminal-demo.md) from the project root with Bun 1.4 or later on macOS or Linux. The papers and decisions are [simulated](docs/api/examples/session.http.jsonl#L19-L26). No API key is needed.

```sh
bun install --frozen-lockfile --ignore-scripts
sh docs/terminal-demo.sh
```

The full writing workflow and offline verification are in development. The planned audit bundle will let a co-author rerun rule checks without access to your model. If a paper cannot be shared, the report will identify which checks need a separate copy.
