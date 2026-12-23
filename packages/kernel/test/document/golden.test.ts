// SPDX-License-Identifier: AGPL-3.0-only

// The complete text of two builds, to be read by people: `example` has a claim of every kind and label, `corners` what it
// lacks. Whoever changes a byte here changes `BUILDER_VERSION` as well, once a release has written files with the old one.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { Handle, Ulid } from "@keraia/schema";
import { buildDocument } from "../../src/document/index.ts";
import { corners } from "./support/corners.ts";
import type { Desk } from "./support/desk.ts";
import { example } from "./support/example.ts";

/** The built files with a name in place of every handle and claim, and without the hashes of the blocks. */
function filesOf({ desk, claims }: { desk: Desk; claims: Record<string, Handle> }) {
  const { files } = buildDocument(desk, { session: desk.session, out: desk.project.paths.out });
  const names = new Map(Object.entries(claims).map(([name, handle]) => [handle, name]));
  for (const { handle, slot, section } of desk.view.claims.values()) if (handle && slot === "heading") names.set(handle, section);
  const nameOf = (claim: Ulid) => names.get(desk.view.claims.get(claim)!.handle!);
  const read = (path: string) => readFileSync(join(desk.project.paths.out, "review", path), "utf8")
    .replaceAll(/c:[0-9a-z]{5}/g, (handle) => `c:${names.get(handle as Handle)}`).replaceAll(/ c=(\w{26}) /g, (_, claim: Ulid) => ` c=${nameOf(claim)} `).replaceAll(/ h=sha256:[0-9a-f]{64}$/gm, " h=...");
  return { read, files };
}

describe("the complete text of a build", () => {
  test("with a claim of every kind and label, for the review, the redacted review and the manuscript", () => {
    const { read, files } = filesOf(example());
    assert.equal(read("review.tex"), EXAMPLE);
    assert.equal(read("sections/results.tex"), EXAMPLE_RESULTS);
    const secret = EXAMPLE.slice(EXAMPLE.indexOf("This closed article"), EXAMPLE.lastIndexOf("\n\\end{keraiafragment}"));
    assert.equal(read("review-redacted.tex"), EXAMPLE.replace(secret, "This text may not be passed on. Characters 0 to 231 of the extracted text, SHA-256 \\texttt{1bbe56a013df99ba36a25da27333c7669dd3c7e3e7079cd284a37a4e9c503adf}."));
    assert.deepEqual(files.map(({ path, content }) => [path, content.class, "sources" in content ? content.sources : []]), [
      ["keraia-review.sty", "public", []], ["keraia-unicode.sty", "public", []], ["refs.bib", "public", []], ["review-redacted.tex", "public", []], ["review.bib", "public", []],
      ["review.tex", "source_text", ["doi:10.1000/closed", "doi:10.1000/dense"]], ["sections/limits.tex", "public", []], ["sections/results.tex", "public", []],
    ], "in the order of their names, and only the full review holds text of the sources");
  });

  test("with pages, sections, web pages, a rejected title and characters that have no command, and without an auditor", () => {
    const { read } = filesOf(corners());
    assert.equal(read("review.tex"), CORNERS);
    assert.equal(read("review-redacted.tex"), CORNERS, "nothing in it is closed");
    assert.equal(read("sections/results.tex"), CORNERS_RESULTS);
    assert.equal(read("sections/limits.tex"), CORNERS_LIMITS);
    assert.equal(read("review.bib"), CORNERS_BIB);
    assert.equal(read("refs.bib"), CORNERS_BIB.slice(0, CORNERS_BIB.indexOf("\n@misc")), "no statement about the page of the web is in the manuscript");
  });
});

const EXAMPLE = String.raw`% Written by Keraia (builder@1). Every citation, quotation and mark comes from recorded data.
\documentclass{article}
\usepackage{keraia-review}
\usepackage{keraia-unicode}
\title{Retrieval and factuality}
\author{}
\date{}
\begin{document}
\maketitle
\begin{keraiasummary}
Statements in this document: 3 verified, 3 authorial, 1 accepted-unverified, 1 unverified. 2 statements were removed after a failed check or by a person; the build report lists them with the reasons. Quotations whose context nobody has judged: 1.

A verified statement has a class. D: the kernel compared a quotation with the stored text, or the statement describes a recorded search. M: the auditing model of this session judged that the evidence supports it. H: a person signed it. Authorial statements make no claim about a source. Everything else is not verified. The numbers E1, E2 lead to the evidence at the end.
\end{keraiasummary}

\section{Results}
\noindent\keraiamark{authorial}{c:results}

\textquotedblleft{}The dense retriever outperforms a strong Lucene-BM25 system largely by 9\%-19\% absolute in terms of top-20 passage retrieval accuracy, and \ensuremath{\alpha} \ensuremath{\leq} 0.05 holds for it in every one of the settings that we tried, whatever the length of the passages is.\textquotedblright{}~\cite{karpukhin2020dense}\keraiaref{1}\keraiamark[D]{verified}{c:quote}
Dense retrieval gains 9\%-19\% on open data~\cite{karpukhin2020dense,oster2021closed}\keraiaref{1}\keraiaref{2}.\keraiamark[M]{verified}{c:value}

\keraiaauthorial{We think that this matters, 100\% \& more: \$x\_1\$ \{a\} \textbackslash{}input\{x\} \textasciitilde{} \#1 \textasciicircum{}.}\keraiamark{authorial}{c:authorial}\keraiaflags{digits}
A search of OpenAlex on 2026-12-03 with the query \textquotedblleft{}\keraiaauthorial{retrieval for chemistry}\textquotedblright{} reported 12 records and returned 2 of them; DBLP did not answer. None of the returned records was judged by the agent to match: \keraiaauthorial{retrieval for chemistry exams}.\keraiamark[D]{verified}{c:absence}
\keraiaunverified{It vanishes at scale~\cite{oster2021closed}\keraiaref{2}.}\keraiamark{unverified}{c:waiting}

\section{Limits}
\noindent\keraiamark{authorial}{c:limits}

\keraiaaccepted{So it is worth a try.}\ from \keraiaclaim{c:quote}\keraiamark{accepted-unverified}{c:inference}

\bibliographystyle{plain}
\bibliography{review}

\section*{Evidence}
\keraiaevidence{1}\cite{karpukhin2020dense}, section \textquotedblleft{}Section\textquotedblright{}. Read: the published version (full text), doi:10.1000/dense, from oa:acl on 2026-12-03.
\begin{keraiafragment}
The dense retriever outperforms a strong Lucene-BM25 system largely by 9\%-19\% absolute in terms of top-20 passage retrieval accuracy, and \ensuremath{\alpha} \ensuremath{\leq} 0.05 holds for it in every one of the settings that we tried, whatever the length of the passages is.
\end{keraiafragment}
\noindent Used by \keraiaclaim{c:quote} (quotation \textquotedblleft{}The dense retriever outperforms a strong Lucene-BM25 system largely by 9\%-19\% absolute in terms of top-20 passage retrieval accuracy, and \ensuremath{\alpha} \ensuremath{\leq} 0.05 holds for it in every one of the settings that we tried, whatever the length of the passages is.\textquotedblright{}), \keraiaclaim{c:value} (number \textquotedblleft{}9\%-19\%\textquotedblright{}), \keraiaclaim{c:value} (support).

\keraiaevidence{2}\cite{oster2021closed}. Read: the published version (full text), doi:10.1000/closed, from oa:acl on 2026-12-03.
\begin{keraiafragment}
This closed article says that nothing of its text may be passed on to other people. It also reports that the effect vanishes at ten thousand pairs, which is a detail that only its readers know about and that must not leak anywhere.
\end{keraiafragment}
\noindent Used by \keraiaclaim{c:value} (support \textquotedblleft{}nothing of its text may be passed on\textquotedblright{}), \keraiaclaim{c:waiting} (support).
\end{document}
`;

const EXAMPLE_RESULTS = String.raw`% Section results, written by Keraia (builder@1). Edits here are not checked.
% keraia c=results v=1 label=authorial h=...
\section{Results}

% keraia c=quote v=1 label=verified h=...
\textquotedblleft{}The dense retriever outperforms a strong Lucene-BM25 system largely by 9\%-19\% absolute in terms of top-20 passage retrieval accuracy, and \ensuremath{\alpha} \ensuremath{\leq} 0.05 holds for it in every one of the settings that we tried, whatever the length of the passages is.\textquotedblright{}~\cite{karpukhin2020dense}
% keraia c=value v=1 label=verified h=...
Dense retrieval gains 9\%-19\% on open data~\cite{karpukhin2020dense,oster2021closed}.
% keraia omitted c=refuted label=rejected
% keraia omitted c=typed label=rejected

% keraia c=authorial v=1 label=authorial h=...
We think that this matters, 100\% \& more: \$x\_1\$ \{a\} \textbackslash{}input\{x\} \textasciitilde{} \#1 \textasciicircum{}.
% keraia c=absence v=1 label=verified h=...
A search of OpenAlex on 2026-12-03 with the query \textquotedblleft{}retrieval for chemistry\textquotedblright{} reported 12 records and returned 2 of them; DBLP did not answer. None of the returned records was judged by the agent to match: retrieval for chemistry exams.
% keraia omitted c=waiting label=unverified
`;

const CORNERS = String.raw`% Written by Keraia (builder@1). Every citation, quotation and mark comes from recorded data.
\documentclass{article}
\usepackage{keraia-review}
\usepackage{keraia-unicode}
\title{Corners \& edges}
\author{}
\date{}
\begin{document}
\maketitle
\begin{keraiasummary}
Statements in this document: 2 verified, 2 authorial, 2 unverified. One statement was removed after a failed check or by a person; the build report lists them with the reasons. Quotations whose context nobody has judged: 2.

A verified statement has a class. D: the kernel compared a quotation with the stored text, or the statement describes a recorded search. M: a model audited it; this session has no auditing model, so no statement is of this class. H: a person signed it. Authorial statements make no claim about a source. Everything else is not verified. The numbers E1, E2 lead to the evidence at the end.
\end{keraiasummary}

\section{Results}
\noindent\keraiamark{authorial}{c:results}

\textquotedblleft{}The first part says that the method works well for short inputs, and it needs 5 ms for each of them when the cache is warm.\textquotedblright{}~\cite{speed}\keraiaref{1}\keraiamark[D]{verified}{c:range}
\keraiaunverified{It takes 5 ms~\cite{speed}\keraiaref{2} here.}\keraiamark{unverified}{c:value}
\keraiaunverified{The page says so~\cite{page}\keraiaref{3} and so~\cite{page}\keraiaref{4}.}\keraiamark{unverified}{c:page}\keraiaflags{web-source}

\keraiaauthorial{We think so.}\keraiamark{authorial}{c:authorial}

\section{Section 2}

\textquotedblleft{}The second part adds that it takes 5 ms again for long inputs, so that the length of the inputs does not matter \keraiaU{6C49} at all here.\textquotedblright{}~\cite{speed}\keraiaref{2}\keraiamark[D]{verified}{c:glyph}\keraiaflags{glyph-fallback}

\bibliographystyle{plain}
\bibliography{review}

\section*{Evidence}
\keraiaevidence{1}\cite{speed}, page 1. Read: the published version (full text), doi:10.1000/pages, from oa:acl on 2026-12-03.
\begin{keraiafragment}
The first part says that the method works well for short inputs, and it needs 5 ms for each of them when the cache is warm.
\end{keraiafragment}
\noindent Used by \keraiaclaim{c:range} (quotation \textquotedblleft{}The first part says that the method works well for short inputs, and it needs 5 ms for each of them when the cache is warm.\textquotedblright{}).

\keraiaevidence{2}\cite{speed}, section \textquotedblleft{}3.1 Speed \& size\textquotedblright{}, page 2. Read: the published version (full text), doi:10.1000/pages, from oa:acl on 2026-12-03.
\begin{keraiafragment}
The second part adds that it takes 5 ms again for long inputs, so that the length of the inputs does not matter \keraiaU{6C49} at all here.
\end{keraiafragment}
\noindent Used by \keraiaclaim{c:value} (number \textquotedblleft{}takes 5 ms again\textquotedblright{}), \keraiaclaim{c:glyph} (quotation \textquotedblleft{}The second part adds that it takes 5 ms again for long inputs, so that the length of the inputs does not matter \keraiaU{6C49} at all here.\textquotedblright{}).

\keraiaevidence{3}\cite{page}. Read: the published version (full text), url:https://example.org/start@2026-12-03T10:00:00.000Z, https://example.org/end\_1, from web on 2026-12-05 at 11:30:15.
\begin{keraiafragment}
This page was read for the first time, and it says again and again that everything is fine with the method that is described here.
\end{keraiafragment}
\noindent Used by \keraiaclaim{c:page} (support).

\keraiaevidence{4}\cite{page}. Read: the published version (full text), url:https://example.org/start@2026-12-03T10:00:00.000Z, https://example.org/start, from web on 2026-12-03 at 10:00:00.
\begin{keraiafragment}
This page was read for the second time, and it says again and again that everything is fine with the method that is described here.
\end{keraiafragment}
\noindent Used by \keraiaclaim{c:page} (support).
\end{document}
`;

const CORNERS_RESULTS = String.raw`% Section results, written by Keraia (builder@1). Edits here are not checked.
% keraia c=results v=1 label=authorial h=...
\section{Results}

% keraia c=range v=1 label=verified h=...
\textquotedblleft{}The first part says that the method works well for short inputs, and it needs 5 ms for each of them when the cache is warm.\textquotedblright{}~\cite{speed}
% keraia omitted c=value label=unverified
% keraia omitted c=page label=unverified

% keraia c=authorial v=1 label=authorial h=...
We think so.
`;

const CORNERS_LIMITS = String.raw`% Section limits, written by Keraia (builder@1). Edits here are not checked.
% Needs \usepackage{keraia-unicode} in the preamble.
% keraia omitted c=limits label=rejected
\section{Section 2}

% keraia c=glyph v=1 label=verified h=...
\textquotedblleft{}The second part adds that it takes 5 ms again for long inputs, so that the length of the inputs does not matter \keraiaU{6C49} at all here.\textquotedblright{}~\cite{speed}
`;

const CORNERS_BIB = String.raw`@article{speed,
  title = {Speed {{\keraiaU{6C49}}} \& {{\keraiaU{5B57}}} size},
  doi = {10.1000/pages},
  url = {https://doi.org/10.1000/pages},
}

@misc{page,
  title = {{A} page},
  howpublished = {\url{https://example.org/start}},
  note = {Accessed 2026-12-05},
}
`;
