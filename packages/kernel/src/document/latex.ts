// SPDX-License-Identifier: AGPL-3.0-only

// Unicode to LaTeX, table `unicode-latex@1` (spec 6.7). The output is ASCII and uses only commands that mean the same
// in pdfLaTeX, XeLaTeX and LuaLaTeX with amsmath and amssymb. Text can never become a command: every special
// character is replaced on its own, and there is no way around the table.

export const UNICODE_LATEX_VERSION = "unicode-latex@1";

const ASCII = `\\ \\textbackslash{}
{ \\{
} \\}
$ \\$
& \\&
# \\#
^ \\textasciicircum{}
_ \\_
% \\%
~ \\textasciitilde{}
" \\symbol{34}
\` \\symbol{96}
< \\textless{}
> \\textgreater{}
| \\textbar{}`;

const TEXT = `ß \\ss æ \\ae Æ \\AE œ \\oe Œ \\OE ø \\o Ø \\O ł \\l Ł \\L ı \\i ȷ \\j ¡ \\textexclamdown ¿ \\textquestiondown § \\S ¶ \\P © \\textcopyright ® \\textregistered ™ \\texttrademark
† \\dag ‡ \\ddag • \\textbullet … \\textellipsis – \\textendash — \\textemdash ‘ \\textquoteleft ’ \\textquoteright “ \\textquotedblleft ” \\textquotedblright
£ \\textsterling € \\texteuro ¥ \\textyen ¢ \\textcent ° \\textdegree ª \\textordfeminine º \\textordmasculine ‰ \\textperthousand`;

const MATH = `α \\alpha β \\beta γ \\gamma δ \\delta ε \\varepsilon ϵ \\epsilon ζ \\zeta η \\eta θ \\theta ϑ \\vartheta ι \\iota κ \\kappa λ \\lambda μ \\mu ν \\nu ξ \\xi ο \\mathrm{o} π \\pi ϖ \\varpi ρ \\rho ϱ \\varrho
σ \\sigma ς \\varsigma τ \\tau υ \\upsilon φ \\varphi ϕ \\phi χ \\chi ψ \\psi ω \\omega Γ \\Gamma Δ \\Delta Θ \\Theta Λ \\Lambda Ξ \\Xi Π \\Pi Σ \\Sigma Υ \\Upsilon Φ \\Phi Ψ \\Psi Ω \\Omega
Α \\mathrm{A} Β \\mathrm{B} Ε \\mathrm{E} Ζ \\mathrm{Z} Η \\mathrm{H} Ι \\mathrm{I} Κ \\mathrm{K} Μ \\mathrm{M} Ν \\mathrm{N} Ο \\mathrm{O} Ρ \\mathrm{P} Τ \\mathrm{T} Χ \\mathrm{X} \u00b5 \\mu \u2206 \\Delta
± \\pm ∓ \\mp × \\times ÷ \\div · \\cdot ⋅ \\cdot ∙ \\cdot ∗ \\ast ∘ \\circ ◦ \\circ − - ∖ \\setminus ⊕ \\oplus ⊗ \\otimes ⊙ \\odot √ \\surd
≤ \\leq ≥ \\geq ≠ \\neq ≈ \\approx ≡ \\equiv ∼ \\sim ≃ \\simeq ≅ \\cong ∝ \\propto ≪ \\ll ≫ \\gg ≲ \\lesssim ≳ \\gtrsim ⩽ \\leqslant ⩾ \\geqslant ≜ \\triangleq ≺ \\prec ≻ \\succ
∞ \\infty ∂ \\partial ∇ \\nabla ∑ \\sum ∏ \\prod ∫ \\int ∈ \\in ∉ \\notin ∋ \\ni ⊂ \\subset ⊃ \\supset ⊆ \\subseteq ⊇ \\supseteq ∪ \\cup ∩ \\cap ∅ \\varnothing ∀ \\forall ∃ \\exists ¬ \\neg ∧ \\wedge ∨ \\vee
⊥ \\perp ∥ \\parallel ∣ \\mid ∠ \\angle ∴ \\therefore → \\rightarrow ← \\leftarrow ↑ \\uparrow ↓ \\downarrow ↔ \\leftrightarrow ⇒ \\Rightarrow ⇐ \\Leftarrow ⇔ \\Leftrightarrow ↦ \\mapsto ⟶ \\longrightarrow
⟨ \\langle ⟩ \\rangle ⌈ \\lceil ⌉ \\rceil ⌊ \\lfloor ⌋ \\rfloor ⋯ \\cdots ⋮ \\vdots ℎ h ⋆ \\star △ \\triangle □ \\square ℓ \\ell ℏ \\hbar ℜ \\Re ℑ \\Im ′ {}^{\\prime} ″ {}^{\\prime\\prime}
ℝ \\mathbb{R} ℕ \\mathbb{N} ℤ \\mathbb{Z} ℚ \\mathbb{Q} ℂ \\mathbb{C} ℙ \\mathbb{P} ℋ \\mathcal{H} ℒ \\mathcal{L} ℛ \\mathcal{R} ℬ \\mathcal{B} ℰ \\mathcal{E} ℱ \\mathcal{F} ℐ \\mathcal{I} ℳ \\mathcal{M}`;

/** Letters of formulas in PDFs: first code point, how many, command, first letter. */
const FORMULA_LETTERS: [first: number, count: number, command: string, letters: string][] = [
  [0x1d400, 52, "\\mathbf", "Aa"], [0x1d434, 52, "", "Aa"], [0x1d468, 52, "\\boldsymbol", "Aa"], [0x1d49c, 26, "\\mathcal", "A"], [0x1d504, 52, "\\mathfrak", "Aa"],
  [0x1d538, 26, "\\mathbb", "A"], [0x1d5a0, 52, "\\mathsf", "Aa"], [0x1d670, 52, "\\mathtt", "Aa"], [0x1d7ce, 10, "\\mathbf", "0"],
];
/** The italic ones of the Greek alphabet, from U+1D6FC, as Word writes them. Omicron and ϰ have no command. */
const FORMULA_GREEK = "αβγδεζηθικλμνξ πρςστυφχψω∂ϵϑ ϕϱϖ";
/** How the extractor writes raised and lowered signs of formulas. */
const RAISED = "⁼⁽⁾₌₍₎";
/** In sources only. */
const READ_ONLY = new RegExp(`^[\\u{1d400}-\\u{1d7ff}${RAISED}]$`, "u");

/** Combining marks and the accent commands that every encoding has. */
const ACCENTS = new Map(Object.entries({ "\u0300": "`", "\u0301": "'", "\u0302": "^", "\u0303": "~", "\u0304": "=", "\u0306": "u", "\u0307": ".", "\u0308": '"', "\u030a": "r", "\u030b": "H", "\u030c": "v", "\u0323": "d", "\u0326": "textcommabelow", "\u0327": "c", "\u0331": "b" }));

/** Exist only in the encoding T1. `keraia-unicode.sty` draws them where it can, so in the text they are `\keraiaU`. */
export const ENCODING_BOUND: ReadonlyMap<string, string> = new Map(pairs(`ą \\k{a} Ą \\k{A} ę \\k{e} Ę \\k{E} į \\k{i} Į \\k{I} ų \\k{u} Ų \\k{U} đ \\dj Đ \\DJ ð \\dh Ð \\DH þ \\th Þ \\TH ŋ \\ng Ŋ \\NG
« \\guillemotleft » \\guillemotright ‹ \\guilsinglleft › \\guilsinglright „ \\quotedblbase ‚ \\quotesinglbase`));

/** The whole table: character to LaTeX. */
export const UNICODE_LATEX: ReadonlyMap<string, string> = buildTable();

function pairs(rows: string): [string, string][] {
  const parts = rows.split(/\s+/);
  return parts.flatMap((part, i): [string, string][] => (i % 2 === 0 ? [[part, parts[i + 1]!]] : []));
}

function buildTable(): Map<string, string> {
  const table = new Map<string, string>();
  for (const line of ASCII.split("\n")) table.set(line[0]!, line.slice(2));
  for (const [c, command] of pairs(TEXT)) table.set(c, `${command}{}`);
  for (const [c, command] of pairs(MATH)) table.set(c, `\\ensuremath{${command}}`);
  for (const [first, count, command, letters] of FORMULA_LETTERS) {
    for (let i = 0; i < count; i++) {
      const letter = String.fromCharCode((i < 26 ? letters : letters[1]!).charCodeAt(0) + (i % 26));
      const c = String.fromCodePoint(first + i);
      // Some places of the block are unassigned: their letters were encoded earlier, among the letterlike symbols.
      if (c.normalize("NFKC") === letter) table.set(c, `\\ensuremath{${command ? `${command}{${letter}}` : letter}}`);
    }
  }
  "⁰¹²³⁴⁵⁶⁷⁸⁹".split("").forEach((c, i) => table.set(c, `\\textsuperscript{${i}}`));
  "₀₁₂₃₄₅₆₇₈₉".split("").forEach((c, i) => table.set(c, `\\textsubscript{${i}}`));
  for (const [c, command] of [["⁺", "\\textsuperscript{+}"], ["⁻", "\\textsuperscript{\\ensuremath{-}}"], ["₊", "\\textsubscript{+}"], ["₋", "\\textsubscript{\\ensuremath{-}}"], ["ⁿ", "\\textsuperscript{n}"]] as const) table.set(c, command);
  [...FORMULA_GREEK].forEach((letter, i) => { if (letter !== " ") table.set(String.fromCodePoint(0x1d6fc + i), table.get(letter)!); });
  [...RAISED].forEach((c, i) => table.set(c, `\\text${i < 3 ? "super" : "sub"}script{${"=()"[i % 3]}}`));
  for (const c of "½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞") table.set(c, `\\ensuremath{\\frac{${c.normalize("NFKD").replace("\u2044", "}{")}}}`);
  table.set("\u2010", "-").set("\u2011", "-").set("\u00a0", "~");
  for (const c of "\u2006\u2009\u200a\u202f") table.set(c, "\\,");
  for (const [from, to] of [[0xc0, 0x24f], [0x1e00, 0x1eff]] as const) {
    for (let point = from; point <= to; point++) {
      const c = String.fromCodePoint(point);
      const [base, ...marks] = c.normalize("NFD");
      const command = /^[A-Za-z]$/.test(base!) ? accented(base!, marks) : null;
      if (command) table.set(c, command);
    }
  }
  return table;
}

function accented(base: string, marks: readonly string[]): string | null {
  let tex = base === "i" || base === "j" ? `\\${base}` : base;
  for (const mark of marks) {
    const command = ACCENTS.get(mark);
    if (!command) return null;
    tex = `\\${command}{${tex}}`;
  }
  return tex;
}

/** Pairs that TeX fonts would turn into another character. A kern keeps them apart in LuaTeX too, where `{}` does not. */
const LIGATURES = new Set(["--", "''", "``", ",,", "<<", ">>", "?`", "!`"]);

export interface Escaped {
  tex: string;
  /** Code points without a row in the table, as hexadecimal numbers. */
  missing: string[];
}

/** `wrap` puts every command into braces, as BibTeX wants it, and writes braces by name, because BibTeX counts them even after a backslash. */
export function escapeLatex(text: string, wrap = false): Escaped {
  const chars = [...text.normalize("NFC").replaceAll(/[ \t\n\r\v\f\u0085\u2028\u2029]+/g, " ")];
  const missing: string[] = [];
  let tex = "";
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    if (LIGATURES.has(`${chars[i - 1]}${c}`)) tex += "{\\kern0pt}";
    let piece: string | undefined;
    if (/^[A-Za-z]$/.test(c)) {
      const marks: string[] = [];
      while (ACCENTS.has(chars[i + 1]!)) marks.push(chars[++i]!);
      if (marks.length > 0) piece = accented(c, marks)!;
    }
    piece ??= UNICODE_LATEX.get(c);
    if (piece === undefined && !(c >= " " && c <= "~")) {
      const code = c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
      missing.push(code);
      piece = `\\keraiaU{${code}}`;
    }
    piece = wrap && /^[{}]$/.test(c) ? `\\textbrace${c === "{" ? "left" : "right"}{}` : (piece ?? c);
    tex += wrap && /^\\(?:[a-zA-Z]|[`'^"~=.]\{)/.test(piece) ? `{${piece}}` : piece;
  }
  return { tex, missing };
}

/** Whether an English sentence of the claim channel may contain the character. Everything else is refused, not looked through. */
export function isTypable(c: string): boolean {
  return (c >= " " && c <= "~") || ((UNICODE_LATEX.has(c) || ENCODING_BOUND.has(c)) && !READ_ONLY.test(c));
}
