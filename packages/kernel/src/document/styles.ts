// SPDX-License-Identifier: AGPL-3.0-only

import { ENCODING_BOUND } from "./latex.ts";

const HEAD = (name: string, what: string) => `% ${name}.sty: ${what}
% Written by Keraia. SPDX-License-Identifier: Apache-2.0
\\NeedsTeXFormat{LaTeX2e}
\\ProvidesPackage{${name}}
\\RequirePackage{iftex}
`;

/**
 * Characters without a command that all engines know. XeTeX and LuaTeX print the character if the font has it. pdfTeX
 * prints the letters of the encoding T1. Everything else becomes a visible [U+....], never a gap.
 */
export const unicodeStyle = (): string => `${HEAD("keraia-unicode", "characters outside the common LaTeX commands")}\\newcommand*\\keraia@code[1]{\\texttt{[U+#1]}}
\\ifPDFTeX
  \\input{t1enc.def}
${[...ENCODING_BOUND].map(([c, command]) => `  \\@namedef{keraia@${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}}{{\\fontencoding{T1}\\selectfont${command}}}\n`).join("")}  \\DeclareRobustCommand*\\keraiaU[1]{\\@ifundefined{keraia@#1}{\\keraia@code{#1}}{\\@nameuse{keraia@#1}}}
\\else
  \\DeclareRobustCommand*\\keraiaU[1]{\\iffontchar\\font"#1 \\char"#1\\relax\\else\\keraia@code{#1}\\fi}
\\fi
\\AtBeginDocument{\\@ifpackageloaded{hyperref}{\\pdfstringdefDisableCommands{\\def\\keraiaU#1{[U+#1]}}}{}}
\\endinput
`;

/** The marks of the review. Status is always a word; colour only repeats it. */
export const reviewStyle = (): string => `${HEAD("keraia-review", "marks of a Keraia review document")}\\RequirePackage{amsmath,amssymb}
\\RequirePackage{xcolor}
\\RequirePackage[colorlinks=true,allcolors=keraia@link]{hyperref}
\\definecolor{keraia@link}{HTML}{1F4E9E}
\\definecolor{keraia@verified}{HTML}{1B6E3C}
\\definecolor{keraia@authorial}{HTML}{5B3A8C}
\\definecolor{keraia@unverified}{HTML}{A33B00}
\\definecolor{keraia@accepted}{HTML}{7A5200}
\\definecolor{keraia@pending}{HTML}{5A5A5A}
\\newcommand*\\keraia@small[1]{{\\normalfont\\sffamily\\scriptsize #1}}
\\newcommand\\keraiaauthorial[1]{{\\color{keraia@authorial}#1}}
\\newcommand\\keraiaunverified[1]{{\\color{keraia@unverified}#1}}
\\newcommand\\keraiaaccepted[1]{{\\color{keraia@accepted}#1}}
\\newcommand\\keraiapending[1]{{\\color{keraia@pending}#1}}
% \\keraiamark[<class>]{<label>}{<handle>}
\\newcommand*\\keraiamark[3][]{\\raisebox{1em}[0pt][0pt]{\\hypertarget{#3}{}}\\ \\keraia@small{[#2\\ifx\\relax#1\\relax\\else\\ (#1)\\fi, #3]}}
\\newcommand*\\keraiaflags[1]{\\ \\keraia@small{(#1)}}
\\newcommand*\\keraiaclaim[1]{\\hyperlink{#1}{\\keraia@small{#1}}}
\\newcommand*\\keraiaref[1]{\\,\\hyperlink{evidence.#1}{\\keraia@small{E#1}}}
\\newcommand*\\keraiaevidence[1]{\\par\\medskip\\noindent\\raisebox{1em}[0pt][0pt]{\\hypertarget{evidence.#1}{}}\\textbf{E#1}\\quad}
\\newenvironment{keraiafragment}{\\begin{quote}\\small}{\\end{quote}}
\\newenvironment{keraiasummary}{\\begin{quote}\\small}{\\end{quote}}
\\endinput
`;
