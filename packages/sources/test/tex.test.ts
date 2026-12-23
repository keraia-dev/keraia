// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseTex } from "../src/index.ts";
import { secondsOf } from "./support/time.ts";

describe("a .tex file", () => {
  test("gives the keys of every citation command, in order and with lines", () => {
    const { citations } = parseTex(`\\cite{a}, \\citep[see][p.~2]{b, c} \\Citet*{d}
\\parencite[12]{e} \\autocites{f}{g} \\textcite{h} \\nocite{i,*} \\cite{%
 j,% a comment
 k}
\\citestyle{plain} \\bibcite{no}{1} \\newcommand{\\mycite}[1]{\\cite{#1}}`);
    assert.deepEqual(citations.map(({ key }) => key), ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"]);
    assert.deepEqual(citations.filter(({ key }) => ["a", "e", "k"].includes(key)).map(({ line }) => line), [1, 2, 2]);
  });

  test("commands that only have to do with citations cite nothing", () => {
    const { citations } = parseTex(String.raw`\setcitestyle{numbers,square} \citestyle{plain} \bstctlcite{IEEEexample:BSTcontrol} \citetext{see text} \citenamefont {Doe} \citeauthoryear{Doe}{2001} \citenumfont{x} \DeclareCiteCommand{\mine}{a}{b} \onlinecite{a} \citeA{b} \mycite{c}
\begin{thebibliography}{1}\bibitem[\protect\citeauthoryear{Doe}{Doe}{2001}]{d} \citenamefont{Doe}, see also \cite{e}\end{thebibliography}\citep{f}`);
    assert.deepEqual(citations.map(({ key }) => key), ["a", "b", "c", "f"]);
  });

  test("comments and verbatim text cite nothing", () => {
    const { citations } = parseTex("\\cite{a} % \\cite{b}\n100\\% \\cite{c}\n\\begin{verbatim}\n\\cite{d}\n\\end{verbatim}\n\\verb|\\cite{e}| \\begin{lstlisting}[x]\\cite{f}\\end{lstlisting}\\begin{comment}\\cite{g}\\end{comment}\\cite{h}");
    assert.deepEqual(citations.map(({ key }) => key), ["a", "c", "h"]);
    assert.deepEqual(parseTex("\\begin{comment}\n\\begin{verbatim}\n\\cite{x}\n\\end{verbatim}\n\\cite{y}\n\\end{comment}\n\\cite{a}").citations, [{ key: "a", line: 7 }]);
  });

  test("what an author's own command cites or names is cited and named", () => {
    const { citations, bibliographies } = parseTex(String.raw`\newcommand{\bert}{BERT~\cite{devlin2019}}
\newcommand{\see}[2][]{(see \citep[#1]{#2})}\renewcommand\refs{\bibliography{refs}}
\bert\ is one, \see{a}. \refs`);
    assert.deepEqual([citations, bibliographies], [[{ key: "devlin2019", line: 1 }], ["refs.bib"]]);
  });

  test("names its bibliography files and its parts", () => {
    const { bibliographies, inputs } = parseTex("\\bibliography{refs, more.bib}\\addbibresource[x]{third.bib}\\input{sec/intro}\\include{sec/end}\\bibliography{\\jobname}");
    assert.deepEqual([bibliographies, inputs], [["refs.bib", "more.bib", "third.bib"], ["sec/intro.tex", "sec/end.tex"]]);
  });

  test("reads a reference list written by BibTeX", () => {
    const { entries } = parseTex(`\\begin{thebibliography}{10}
\\bibitem{he2016}
Kaiming He, Xiangyu Zhang, Shaoqing Ren, and Jian Sun.
\\newblock Deep residual learning for image recognition.
\\newblock In {\\em CVPR}, pages 770--778, 2016.

\\bibitem[Vaswani et~al.(2017)Vaswani, Shazeer]{vaswani}
A.~Vaswani, N.~Shazeer, et~al.
\\newblock Attention is all you need.
\\newblock {\\em arXiv preprint arXiv:1706.03762}, 2017.
\\newblock \\doi{10.48550/arXiv.1706.03762}.
\\end{thebibliography}`);
    assert.deepEqual(entries.map(({ key, csl }) => [key, csl.title, csl.author, csl.issued?.["date-parts"][0]?.[0]]), [
      ["he2016", "Deep residual learning for image recognition", [{ family: "He", given: "Kaiming" }, { family: "Zhang", given: "Xiangyu" }, { family: "Ren", given: "Shaoqing" }, { family: "Sun", given: "Jian" }], 2016],
      ["vaswani", "Attention is all you need", [{ family: "Vaswani", given: "A." }, { family: "Shazeer", given: "N." }, { literal: "others" }], 2017],
    ]);
    assert.equal(entries[0]!.csl["container-title"], "CVPR");
    assert.equal(entries[1]!.csl.DOI, "10.48550/arxiv.1706.03762");
  });

  test("reads the lists that RevTeX, INSPIRE, IEEE and Springer styles write", () => {
    const { entries } = parseTex(String.raw`\begin{thebibliography}{9}
\bibitem [{\citenamefont {Kalmeyer}\ and\ \citenamefont {Laughlin}(1987)}]{revtex}%
  \BibitemOpen
  \bibfield  {author} {\bibinfo {author} {\bibfnamefont {V.}~\bibnamefont {Kalmeyer}}\ and\ \bibinfo {author} {\bibfnamefont {R.~B.}\ \bibnamefont {Laughlin}},\ }\bibfield  {title} {\bibinfo {title} {{E}quivalence of the resonating-valence-bond and fractional quantum {H}all states},\ }\href {https://doi.org/10.1103/PhysRevLett.59.2095} {\bibfield  {journal} {\bibinfo  {journal} {Phys. Rev. Lett.}\ }\textbf {\bibinfo {volume} {59}},\ \bibinfo {pages} {2095} (\bibinfo {year} {1987})}\BibitemShut {NoStop}%
\bibitem{inspire}
L.~Verde, T.~Treu and A.~G.~Riess,
%${"``"}Tensions between the Early and the Late Universe,''
Nature Astron. \textbf{3} (2019), 891
doi:10.1038/s41550-019-0902-0
[arXiv:1907.10625 [astro-ph.CO]].
\bibitem{ieee} J.~N. Acosta, G.~J. Falcone, P.~Rajpurkar, and E.~J. Topol, ${"``"}Multimodal biomedical ai,'' \emph{Nature Medicine}, vol.~28, no.~9, pp. 1773--1784, Sep. 2022.
\bibitem{more} P.~Bull, Y.~Akrami \textit{et al.} [Planck], Phys. Dark Univ. \textbf{12} (2016), 56-99.
\bibitem{enquote} Klumpp, A.~R., \enquote{Apollo lunar descent guidance,} \emph{Automatica (Oxf.)}, Vol.~10, No.~2, 1974, pp. 133--146.
\bibitem{springer} He, K., Zhang, X., Ren, S., Sun, J.: Deep residual learning for image recognition. In: Proceedings of CVPR, pp. 770--778 (2016)
\end{thebibliography}`);
    const [revtex, inspire, ieee, more, enquote, springer] = entries.map(({ csl }) => csl);
    const people = (csl: (typeof entries)[number]["csl"] | undefined) => csl?.author?.map((name) => ("family" in name ? `${name.family}, ${name.given}` : name.literal));
    assert.deepEqual([revtex?.title, people(revtex), revtex?.DOI, revtex?.issued?.["date-parts"][0]?.[0]], ["Equivalence of the resonating-valence-bond and fractional quantum Hall states", ["Kalmeyer, V.", "Laughlin, R. B."], "10.1103/physrevlett.59.2095", 1987]);
    assert.deepEqual([inspire?.title, people(inspire), inspire?.DOI, inspire?.archive_location, inspire?.issued?.["date-parts"][0]?.[0]], [undefined, ["Verde, L.", "Treu, T.", "Riess, A. G."], "10.1038/s41550-019-0902-0", "1907.10625", 2019]);
    assert.deepEqual([ieee?.title, ieee?.["container-title"], people(ieee)], ["Multimodal biomedical ai", "Nature Medicine", ["Acosta, J. N.", "Falcone, G. J.", "Rajpurkar, P.", "Topol, E. J."]]);
    assert.deepEqual([more?.title, people(more)], [undefined, ["Bull, P.", "Akrami, Y.", "others"]]);
    assert.deepEqual([enquote?.title, enquote?.["container-title"], people(enquote)], ["Apollo lunar descent guidance", "Automatica (Oxf.)", ["Klumpp, A. R."]]);
    assert.deepEqual([springer?.title, people(springer)], ["Deep residual learning for image recognition", ["He, K.", "Zhang, X.", "Ren, S.", "Sun, J."]]);
  });

  test("every item is read, however deep its label nests braces and whatever package wrote the list", () => {
    const { entries } = parseTex(String.raw`\begin{mcitethebibliography}{9}
\providecommand \bibitemStop [0]{}%
\bibitem [{\citenamefont {Kuhn}\ \emph {et~al.}(2004{\natexlab{a}})\citenamefont {Kuhn}, \citenamefont {{M{\"u}ller}},\ and\ \citenamefont {Roe}}]{a}%
  \BibitemOpen A.~Kuhn, Phys. Rev. A \textbf{1}, 2 (2004)\BibitemShut {NoStop}%
\bibitem
[Roe(2005)]
{b} B.~Roe, Phys. Rev. B \textbf{3}, 4 (2005).
\mciteBstWouldAddEndPuncttrue
\harvarditem[Doe et~al.]{Doe, Poe, and Roe}{2006}{c} C.~Doe, Phys. Rev. C \textbf{5}, 6 (2006).
\bibitem{d}
\bibitem{e} {\em E.~Doe, A title [in Russian]}, 2007.
\end{mcitethebibliography}`);
    assert.deepEqual(entries.map(({ key, line, csl }) => [key, line, csl.author?.map((name) => "family" in name && name.family), csl.issued?.["date-parts"][0]?.[0]]), [["a", 3, ["Kuhn"], 2004], ["b", 5, ["Roe"], 2005], ["c", 9, ["Doe"], 2006], ["d", 10, undefined, undefined], ["e", 11, ["Doe"], 2007]]);
  });

  test("reads a book in IEEE style, a collaboration behind et al., mixed quotation marks and the accents of the American Physical Society", () => {
    const { entries } = parseTex(String.raw`\begin{thebibliography}{9}
\bibitem{book} T.~M. Doe and J.~A. Roe, \emph{Elements of {Something} New}.\hskip 1em plus 0.5em minus 0.4em\relax Wiley, Apr. 2005.
\bibitem{group} N.~Doe \textit{et al.} [Planck], ${"``"}Results of a Mission. VI. Parameters,'' Astron. Astrophys. \textbf{641} (2020).
\bibitem{mixed} T.~P. Doe and V.~Roe, ${"``"} Theories of nearly everything", Rev. Mod. Phys. 82, 451 (2010).
\bibitem{aps} \bibfield {author} {\bibinfo {author} {\bibfnamefont {L.}~\bibnamefont {\ifmmode \check{S}\else \v{S}\fi{}indler}},\ }\href@noop {} {\bibfield {title} {\bibinfo {title} {A Title of a Paper}}},\ (\bibinfo {year} {2022})\BibitemShut {NoStop}%
\end{thebibliography}`);
    const people = (csl: (typeof entries)[number]["csl"]) => csl.author?.map((name) => ("family" in name ? name.family : name.literal));
    assert.deepEqual(entries.map(({ csl }) => [csl.title, people(csl)]), [["Elements of Something New", ["Doe", "Roe"]], ["Results of a Mission. VI. Parameters", ["Doe", "others"]], ["Theories of nearly everything", ["Doe", "Roe"]], ["A Title of a Paper", ["Šindler"]]]);
    assert.ok(!entries.some(({ csl }) => /NoStop|@noop|1em/.test(csl.note!)));
  });

  test("reads the commands with which statisticians and Springer Nature mark every part", () => {
    const { entries } = parseTex(String.raw`\begin{thebibliography}{9}
\bibitem{ims}
\begin{barticle}[author]
\bauthor{\bsnm{Avella-Medina},~\bfnm{Marco}\binits{M.}} \AND
  \bauthor{\bsnm{H{\"o}rmann},~\bfnm{Siegfried}\binits{S.}}
(\byear{2018}).
\btitle{Robust estimation of high-dimensional covariance}.
\bjournal{Biometrika} \bvolume{105} \bpages{271--284}. \bdoi{10.1093/biomet/asy011}
\end{barticle}
\endbibitem
\bibitem{nature}
\begin{barticle}
\bauthor{\bsnm{Campbell}, \binits{S.L.}},
\bauthor{\bsnm{Gear}, \binits{C.W.}}:
\batitle{The index of general nonlinear {D}{A}{E}s}.
\bjtitle{Numer. {M}ath.} \bvolume{72}(\bissue{2}), \bfpage{173}--\blpage{196} (\byear{1995}) \doiurl{10.1007/s002110050165}
\end{barticle}
\endbibitem
\bibitem{chapter}
\begin{bchapter}
\bauthor{\bsnm{Broy}, \binits{M.}}: \bctitle{Software engineering: from auxiliary to key technology}.
In: \beditor{\bsnm{Denert}, \binits{E.}} (ed.) \bbtitle{Software Pioneers}, pp. \bfpage{10}--\blpage{13}. \bpublisher{Springer}, \blocation{Heidelberg} (\byear{2002})
\end{bchapter}
\endbibitem
\bibitem{book}
\begin{bbook} \bauthor{\bsnm{Strunk}, \binits{W.}}: \bbtitle{The Elements of Style}. \bpublisher{MacMillan}, \blocation{New York} (\byear{1979}) \end{bbook}
\endbibitem
\end{thebibliography}`);
    assert.deepEqual(entries.map(({ csl }) => [csl.title, csl["container-title"], csl.author?.map((name) => "family" in name && `${name.family}, ${name.given}`), csl.issued?.["date-parts"][0]?.[0], csl.DOI]), [
      ["Robust estimation of high-dimensional covariance", "Biometrika", ["Avella-Medina, Marco", "Hörmann, Siegfried"], 2018, "10.1093/biomet/asy011"],
      ["The index of general nonlinear DAEs", "Numer. Math.", ["Campbell, S.L.", "Gear, C.W."], 1995, "10.1007/s002110050165"],
      ["Software engineering: from auxiliary to key technology", "Software Pioneers", ["Broy, M."], 2002, undefined], ["The Elements of Style", undefined, ["Strunk, W."], 1979, undefined],
    ]);
  });

  test("reads the styles that mark nothing, where their punctuation shows the end of the title", () => {
    const doi = String.raw`\newblock \href {https://doi.org/10.1016/j.x.2001.01.001} {\path{doi:10.1016/j.x.2001.01.001}}.`;
    const title = "Growth of roses, tulips and others in sandy soil";
    const styles: Record<string, string> = {
      "elsarticle-num": String.raw`J.~Smith, A.~Doe, ${title}, Journal of Things 5~(2) (2001) 1--9.
${doi}`, "with a link": String.raw`J.~Smith, A.~Doe, \href{https://example.org/x}{${title}}, Journal of Things 5 (2001) 1--9.`, "of a preprint": String.raw`J.~Smith, A.~Doe, ${title}, arXiv preprint arXiv:2001.00001 (2001).`,
      "of proceedings": String.raw`J.~Smith, A.~Doe, ${title}, in: Proceedings of Things, ACM, 2001, pp. 1--9.`, "of a book": String.raw`J.~Smith, A.~Doe, ${title}, 3rd Edition, MacMillan, New York, 2001.`,
      "elsarticle-harv": String.raw`Smith, J., Doe, A., 2001. ${title}. Journal of Things 5~(2), 1--9.
${doi}`, APA: String.raw`Smith, J., \& Doe, A. (2001). ${title}. \emph{Journal of Things}, 5(2), 1--9.`, LNCS: String.raw`Smith, J., Doe, A.: ${title}. In: Proc. of Things. pp. 1--9 (2001). \doi{10.1007/s00000-001-0001-1}`,
      "Springer Basic": String.raw`Smith J, Doe A (2001) ${title}. Journal of Things 5(2):1--9, \doi{10.1007/s00000-001-0001-1}`, Vancouver: String.raw`Smith J, Doe A. ${title}. J Things. 2001;5(2):1-9.`, Chicago: String.raw`Smith, J., and A. Doe. 2001. ${"``"}${title}.'' \emph{Journal of Things} 5 (2): 1--9.`,
      "by hand, like IEEE": String.raw`J.~Smith, A.~Doe, ${title}, Journal of Things, vol. 5, no. 2, p. 1, 2001.`, "by hand, like Springer": String.raw`J.~Smith and A.~Doe, ${title}. J. Things 5, 1 (2001).`,
    };
    const read = (text: string) => { const { csl } = parseTex(`\\begin{thebibliography}{9}\\bibitem{k}\n${text}\n\\end{thebibliography}`).entries[0]!; return [csl.title, csl.author?.map((name) => ("family" in name ? `${name.family} ${name.given}` : name.literal).replace(/\.$/, "")), csl.issued?.["date-parts"][0]?.[0]]; };
    for (const [style, text] of Object.entries(styles)) assert.deepEqual(read(text), [title, ["Smith J", "Doe A"], 2001], style);
    // Without a title, or where a name might be a part of it, nothing is guessed.
    const [names, year] = [["Smith J", "Doe A"], 2001];
    for (const text of [String.raw`J.~Smith, A.~Doe, Nucl. Phys. B 5 (2001) 1.`, String.raw`J.~Smith and A.~Doe, Acta Mech. Solida Sin. 5, 1 (2001).`, String.raw`J.~Smith and A.~Doe, Extreme Mech. Lett. 5, 1 (2001).`, String.raw`J.~Smith, A.~Doe, Phys. Rev. D 5, Phys. Lett. B 6 (2001) 1.`, String.raw`J.~Smith, A.~Doe, J. Things \textbf{5}, 1 (2001).
\newblock \doi{10.1007/s00000-001-0001-1}.
\newblock \urlprefix\url{https://doi.org/10.1007/s00000-001-0001-1}`, String.raw`Smith, J., Doe, A. (2001). Phys. Rev. D 5, 1. Erratum.`, String.raw`Smith, J., Doe, A., 2001. Nature 5, 1--9. Erratum.`, String.raw`Smith J., Doe A., 2001, \mnras, 5, 1`]) assert.deepEqual(read(text), [undefined, names, year], text);
    assert.deepEqual(read(String.raw`J.~Smith, Ann Doe, Growth of roses, Journal of Things 5 (2001) 1--9.`), [undefined, ["Smith J"], 2001]);
    assert.deepEqual(read(String.raw`J.~Smith, A.~Doe (Roe), and B.~Poe, Growth of roses, arXiv:2001.00001, 2001.`)[0], undefined);
    assert.deepEqual(read(String.raw`J.~Smith et al. (Things Collaboration), ${title}, Journal of Things, vol. 5, p. 1, 2001.`), [title, ["Smith J", "others"], 2001]);
  });

  const readItem = (text: string) => { const { csl } = parseTex(`\\begin{thebibliography}{9}\\bibitem{k}\n${text}\n\\end{thebibliography}`).entries[0]!; return [csl.title, csl.author?.map((name) => ("family" in name ? `${name.family} ${name.given}` : name.literal)).join("; "), csl.issued?.["date-parts"][0]?.[0]]; };

  test("a comment on a work is another work, and what stands in quotation marks is not always the title", () => {
    const texts: [string, unknown[]][] = [
      ["S.~Haddadi, Comment on ``Controlling the evolution of coherence at BESIII''. Phys. Rev. D \\textbf{144}, 038901 (2026).", ["Comment on “Controlling the evolution of coherence at BESIII”", "Haddadi S.", 2026]],
      ["Haziza, D. (2025). Comments on ``Trends and directions in sample surveys''. \\emph{Survey Methodology}, 51(1), 115--123.", ["Comments on “Trends and directions in sample surveys”", "Haziza D.", 2025]],
      ["A.~Doe and B.~Roe, Reply to ``Growth of roses,'' J. Things 5, 1 (2001).", ["Reply to “Growth of roses”", "Doe A.; Roe B.", 2001]],
      ["Liao, W., Huang, Y., \\& Lu, X. (2022). Intelligent generative design method for walls based on ``fused-text-image-to-image'' generative adversarial networks. \\emph{Expert Systems with Applications}, 210, 118530.", ["Intelligent generative design method for walls based on “fused-text-image-to-image” generative adversarial networks", "Liao W.; Huang Y.; Lu X.", 2022]],
      ["A.~Fannjiang \"Compressive inverse scattering: I. High frequency measurements,\" \\emph{Inverse Problems} \\textbf{26} (2010) 035008", ["Compressive inverse scattering: I. High frequency measurements", "Fannjiang A.", 2010]],
    ];
    for (const [text, expected] of texts) assert.deepEqual(readItem(text), expected, text);
  });

  test("the year is the one of the publication, whatever other numbers look like one", () => {
    const texts: [string, number][] = [
      ["A.~J. Majda and B.~Gershgorin. \\newblock Elementary models for turbulent diffusion. \\newblock {\\em Philos. Trans. R. Soc. Lond. Ser. A}, 371(1982):20120184, 24, 2013.", 2013],
      ["A.~J. Majda and B.~Gershgorin. \\newblock Elementary models for turbulent diffusion. \\newblock {\\em Philos. Trans. R. Soc. Lond. Ser. A}, 371 (1982): 20120184, 24, 2013.", 2013],
      ["P.~Erd\\H{o}s and J.~Ne\\v{s}et\\v{r}il. \\newblock {\\em Irregularities of partitions}, volume~8 of {\\em Algorithms and Combinatorics}. \\newblock Springer-Verlag, Berlin, 1989. \\newblock Papers from the meeting held in Fert\\H{o}d, July 7--11, 1986.", 1989],
      ["C.~Pr\\'ev\\^ot and M.~R\\\"ockner. \\newblock {\\em A concise course}, volume 1905 of {\\em Lecture Notes in Mathematics}. \\newblock Springer, Berlin, 2007.", 2007],
      ["C.~Doe. \\newblock {\\em A concise course}, Lecture Notes in Math. 1905. \\newblock Springer, Berlin, 2007.", 2007],
      ["A.~Raue and J.~Timmer. \\newblock Structural and practical identifiability. \\newblock {\\em Bioinformatics}, 25(15):1923--1929, 2009.", 2009],
      ["A.~Raue and J.~Timmer. \\newblock Structural and practical identifiability. \\newblock {\\em Bioinformatics}, 2009, pp. 1923--1929.", 2009],
      ["J.~M. Ezquiaga and J.~Garc\\'ia-Bellido, \\emph{{Quantum diffusion beyond slow-roll}}, JCAP 08 (2018) 018 [1805.06731].", 2018],
      ["Jane Doe. 2001. \\newblock Growth of roses in the gardens of 1880. \\newblock Journal of Things 5, 1--9.", 2001],
      ["J.~Doe, Growth of roses, Comput. Math. Appl. 39 (2000) 19--28.", 2000],
    ];
    for (const [text, year] of texts) assert.equal(readItem(text)[2], year, text);
  });

  test("reads the style of the American Mathematical Society, where the title is in italics", () => {
    const { entries } = parseTex(String.raw`\begin{thebibliography}{9}
\bibitem{ams} M.~F. Doe and R.~Roe, \emph{The {Y}ang-{M}ills equations over {R}iemann surfaces}, Philos. Trans. Roy. Soc. London Ser. A \textbf{308} (1983), no.~1505, 523--615. \MR{702806}
\bibitem{same} \bysame, \textit{On free $k$-spaces}, Filomat \textbf{36:18} (2022), 6393--6401.
\bibitem{book} R.~Roe,
  \emph{Topological Vector Spaces and Their Applications}, Springer, Cham, 2017.
\bibitem{italic} R.~Roe, {\it Growth of roses}, Ann. Math. {\bf 5} (2001), 1--9.
\bibitem{journal} R.~Roe, \emph{J. Stat. Phys.} \textbf{5}, 1 (2001).
\bibitem{comma} R.~Roe, \textit{Nature Physics}, vol.~5, 2001.
\bibitem{year} R.~Roe, \textit{Nature Physics} (2001), 5.
\bibitem{roman} R.~Roe, Growth of roses, \emph{Annals of Roses} 5 (2001), 1.
\bibitem{full} Michael~F. Doe and Rin Roe, \emph{On free {$k$}-spaces}, Filomat \textbf{36} (2022), 1--9.
\bibitem{edition} R.~Roe, \emph{General Topology}, 2nd ed., Heldermann, Berlin, 1989.
\bibitem{others} M.~F. Doe {\it et~al.}, \emph{On free {$k$}-spaces}, Filomat \textbf{36} (2022), 1--9.
\bibitem{unclear} Rin Roe, Topological Groups, \emph{Cambridge University Press}, 2001.
\bibitem{siam} {\sc M.~F. Doe and R.~Roe}, {\em On free {$k$}-spaces}, SIAM J. Numer. Anal., 5 (2001), pp.~1--9.
\bibitem{plain} Rin Roe.
\newblock {\em Gibbs measures and phase transitions}, volume~9 of {\em Studies}.
\newblock Walter de Gruyter, 2011.
\bibitem{harvard} Roe, Ben~S. (2024), ${"``"}Growth of roses, a review,'' {\it Annals of Roses}, 62, 119--145.
\bibitem{natbib} Rin Roe.
\newblock Growth of roses.
\newblock \emph{Annals of Roses}, 26\penalty0 (7):\penalty0 1505--1518, 2002.
\end{thebibliography}`);
    const read = entries.map(({ csl }) => [csl.title, csl["container-title"], csl.author?.map((name) => "family" in name && name.family).join(" ")]);
    assert.deepEqual(read, [
      ["The Yang-Mills equations over Riemann surfaces", "Philos. Trans. Roy. Soc. London Ser. A", "Doe Roe"], ["On free k-spaces", "Filomat", "Doe Roe"], ["Topological Vector Spaces and Their Applications", undefined, "Roe"],
      ["Growth of roses", "Ann. Math.", "Roe"], [undefined, undefined, "Roe"], [undefined, undefined, "Roe"], [undefined, undefined, "Roe"], ["Growth of roses", undefined, "Roe"],
      ["On free k-spaces", "Filomat", "Doe Roe"], ["General Topology", undefined, "Roe"], ["On free k-spaces", "Filomat", "Doe false"], [undefined, undefined, undefined], ["On free k-spaces", "SIAM J. Numer. Anal.", "Doe Roe"],
      ["Gibbs measures and phase transitions", undefined, "Roe"], ["Growth of roses, a review", "Annals of Roses", "Roe"], ["Growth of roses", "Annals of Roses", "Roe"],
    ]);
    assert.equal(entries.at(-1)!.csl.note, "Rin Roe. Growth of roses. Annals of Roses, 26 (7): 1505–1518, 2002.");
  });

  test("the suffix of a name is no author, wherever a style puts it", () => {
    const items = ["H.~C.~D.~Lima, Junior, R.~B.~Doe and D.~Roe, [arXiv:2506.17918 [gr-qc]].", "H.~C.~D.~Lima~Jr., R.~B.~Doe, D.~Roe, J. Things 5 (2000) 1.", "Lima, H.C.D., Jr., Doe, R.B., Roe, D.: Deep things in nature. J. Things 5, 1 (2000)",
      "Lima, III, H.~C.~D., Doe, R.~B., and Roe, D.\n\\newblock Deep things in nature.\n\\newblock {\\em J. Things}, 2000.", "H.~C.~D. Lima, Jr., R.~B. Doe, and D.~Roe.\n\\newblock Deep things in nature.\n\\newblock {\\em J. Things}, 2000."];
    const { entries } = parseTex(`\\begin{thebibliography}{9}${items.map((item, i) => `\\bibitem{k${i}} ${item}`).join("\n")}\\end{thebibliography}`);
    for (const { csl } of entries) assert.deepEqual(csl.author?.map((name) => ("family" in name ? `${name.family}, ${name.given?.replace(/[. ]/g, "")}` : name.literal)), ["Lima, HCD", "Doe, RB", "Roe, D"], csl.note);
    const [turned] = parseTex("\\begin{thebibliography}{9}\\bibitem{a} Lima, A., Junior, E.~L.~B., Doe, R.: Deep things in nature. J. Things 5, 1 (2000)\\end{thebibliography}").entries;
    assert.deepEqual(turned!.csl.author?.map((name) => "family" in name && name.family), ["Lima", "Junior", "Doe"], "a surname like any other");
  });

  test("a journal whose name begins with an initial is no author", () => {
    const journals = ["J. Chem. Phys. \\textbf{98}, 5648 (1993)", "J. High Energy Phys. 05 (2020) 1", "J.\\ Phys.\\ A 5, 1 (1980)", "J. Phys.: Condens. Matter 5 1234", "Z. Phys. C 5, 1 (1980)", "Z. Naturforsch. 5a, 1 (1950)", "C. R. Acad. Sci. Paris 5, 1 (1980)", "{\\it J. Fluid Mech.} 5, 1 (1980)",
      "J. Am. Chem. Soc. 5, 1 (1980)", "\\emph{J. Stat. Mech.} (2010) P05001", "N. Engl. J. Med. 5, 1 (1980)", "J. Chem. Theory Comput. 5, 1 (2009)", "J. Algebra, 5 (1980), 1--9", "J. Cosmol. Astropart. Phys. 2020, 5"];
    const names = (...texts: string[]) => parseTex(`\\begin{thebibliography}{9}${texts.map((text, i) => `\\bibitem{k${i}} ${text}`).join("\n")}\\end{thebibliography}`).entries.map(({ csl }) => csl.author?.map((name) => ("family" in name ? name.family : name.literal)).join(" "));
    for (const journal of journals) assert.deepEqual(names(`A.~Doe, B.~Roe, ${journal}.`, `A.~Doe and B.~Roe. ${journal}.`, `A.~Doe, ${journal}.`, `${journal}.`), ["Doe Roe", "Doe Roe", "Doe", undefined], journal);
    assert.deepEqual(names("A.~Doe, L.~Li, Phys. Rev. D 5, 1 (1980).", "A.~Doe, B.~Roe (2001), Growth.", "B.~Roe, 100 years of growth, Wiley, 2001.", "A.~Doe, B.~Roe, 3D growth, Wiley, 2001.", "B.~Roe. Growth. Wiley, 2001.", "A.~Doe, B.~Roe"), ["Doe Li", "Doe Roe", "Roe", "Doe Roe", "Roe", "Doe Roe"]);
  });

  test("of a reference to several works only the first one is read", () => {
    const { entries } = parseTex("\\begin{thebibliography}{9}\\bibitem{two} A.~One, Phys. Rev. A \\textbf{1}, 2 (2001), doi:10.1000/one; B.~Two, Phys. Rev. B \\textbf{3}, 4 (2004), doi:10.1000/two, arXiv:2001.00002.\\end{thebibliography}");
    const [{ csl }] = entries as [(typeof entries)[number]];
    assert.deepEqual([csl.DOI, csl.archive_location, csl.issued?.["date-parts"][0]?.[0], csl.author], ["10.1000/one", undefined, 2001, [{ family: "One", given: "A." }]]);
  });

  test("hostile input ends in time that grows with its size", () => {
    const many = (text: string, count = 40_000) => text.repeat(count);
    const texts = {
      citations: many("\\cite{a}\n"), command: `\\${many("cite")}`, "open optional arguments": many("\\cite["), "open labels": `\\begin{thebibliography}{9}${many("\\bibitem[{")}`, "open environments": many("\\begin{verbatim}\n", 200_000), lists: many("\\begin{thebibliography}\\bibitem{a} x\n"),
      items: `\\begin{thebibliography}{9}${many("\\bibitem{a} A. B, \\emph{C}, 2001.\n")}`, quotes: `\\begin{thebibliography}{9}\\bibitem{a} ${many("``")}`, "names and initials": `\\begin{thebibliography}{9}\\bibitem{a} ${many("A.~")}`,
    };
    for (const [name, text] of Object.entries(texts)) {
      const seconds = secondsOf(() => parseTex(text));
      assert.ok(seconds < 5, `${name}: ${seconds} s`);
    }
  });

  test("a hand-written reference keeps what is certain and the whole text", () => {
    const { entries } = parseTex("\\begin{thebibliography}{9}\\bibitem{k} D. Knuth, ``Literate Programming,'' Comput. J. 27 (1984) 97. https://doi.org/10.1093/comjnl/27.2.97\n\\bibitem{x} J. Doe, Phys. Rev. D 12, 345 (1999).\\end{thebibliography}");
    assert.deepEqual([entries[0]!.csl.title, entries[0]!.csl.DOI, entries[0]!.csl.issued?.["date-parts"][0]?.[0]], ["Literate Programming", "10.1093/comjnl/27.2.97", 1984]);
    assert.deepEqual([entries[1]!.csl.title, entries[1]!.csl.note], [undefined, "J. Doe, Phys. Rev. D 12, 345 (1999)."]);
  });
});
