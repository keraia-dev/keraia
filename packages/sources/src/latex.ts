// SPDX-License-Identifier: AGPL-3.0-only

import { lookUp } from "@keraia/kernel/registry";

const ACCENTS: Readonly<Record<string, string>> = {
  "`": "\u0300", "'": "\u0301", "^": "\u0302", "~": "\u0303", "=": "\u0304", u: "\u0306", ".": "\u0307", '"': "\u0308", r: "\u030a", H: "\u030b", v: "\u030c", d: "\u0323", c: "\u0327", k: "\u0328", b: "\u0331", t: "\u0361",
};
const LETTERS: Readonly<Record<string, string>> = {
  ss: "ß", o: "ø", O: "Ø", l: "ł", L: "Ł", ae: "æ", AE: "Æ", oe: "œ", OE: "Œ", aa: "å", AA: "Å", dh: "ð", DH: "Ð", th: "þ", TH: "Þ", dj: "đ", DJ: "Đ", i: "ı", j: "ȷ",
  LaTeX: "LaTeX", LaTeXe: "LaTeX2e", TeX: "TeX", BibTeX: "BibTeX", ldots: "…", dots: "…", textendash: "–", textemdash: "—", textquoteright: "’", textquoteleft: "‘", textasciitilde: "~", textunderscore: "_", textregistered: "®", copyright: "©", textdegree: "°",
  ell: "ℓ", infty: "∞", times: "×", pm: "±", cdot: "·", leq: "≤", le: "≤", geq: "≥", ge: "≥", neq: "≠", equiv: "≡", approx: "≈", sim: "∼", rightarrow: "→", to: "→", leftarrow: "←", in: "∈", odot: "⊙", circ: "°", prime: "′", bmod: "mod", pmod: "mod",
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", zeta: "ζ", eta: "η", theta: "θ", iota: "ι", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ", tau: "τ", upsilon: "υ", phi: "φ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π", Sigma: "Σ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
};
const OPERATORS = new Set(["log", "exp", "max", "min", "sin", "cos", "lim", "sup", "inf", "det", "arg", "mod"]);

/** One TeX argument: a group, a command or a character. */
const ARGUMENT = String.raw`\s*(?:\{\s*(\\[A-Za-z]+|[^{}\\]?)\s*\}|(\\[A-Za-z]+)\s?|([^{}\\\s]))`;
const SYMBOL_ACCENT = new RegExp(String.raw`\\([\`'^~=."])${ARGUMENT}`, "g");
const LETTER_ACCENT = new RegExp(String.raw`\\([uvHcdbkrt])(?![A-Za-z])${ARGUMENT}`, "g");

/** What a reader of the typeset field sees, in Unicode (NFC). Commands without a known meaning lose their name and keep their text. */
export function latexToText(tex: string): string {
  const accent = (_: string, mark: string, group?: string, command?: string, letter?: string) => {
    const name = (group?.startsWith("\\") ? group : command)?.slice(1);
    const base = name === undefined ? group ?? letter ?? "" : name === "i" || name === "j" ? name : lookUp(LETTERS, name) ?? "";
    return `${base}${ACCENTS[mark]}`;
  };
  return tex
    // The American Physical Society exports `\ifmmode \check{S}\else \v{S}\fi{}`.
    .replace(/\\ifmmode(?![A-Za-z])[^]{0,200}?\\else\s*([^]{0,200}?)\\fi(?![A-Za-z])(?:\{\})?/g, "$1")
    .replace(/\\href\s*\{[^{}]*\}/g, "")
    .replace(SYMBOL_ACCENT, accent)
    .replace(LETTER_ACCENT, accent)
    // The blank after a command only ends its name; `{}` keeps the one behind it.
    .replace(/\\([A-Za-z]+)\*?(?:\s*\{\}|\s*)/g, (_, name: string) => lookUp(LETTERS, name) ?? (OPERATORS.has(name) ? name : ""))
    .replace(/\\[-,;:!/ ]|\\\\/g, (command) => (command === "\\ " || command === "\\\\" ? " " : ""))
    .replace(/(?<!\\)~/g, " ")
    .replace(/(?<=[\p{L}\p{N}}])[_^](?=[\p{L}\p{N}{])/gu, "")
    .replace(/\\([&%$#_{}])/g, "\u0000$1")
    .replace(/(?<!\u0000)[{}$]/g, "").replaceAll("\u0000", "")
    .replace(/---/g, "—").replace(/--/g, "–").replace(/``/g, "“").replace(/''/g, "”")
    .replace(/\s+/g, " ").trim().normalize("NFC");
}

/** Cuts off the argument that a text begins with, in `[]` or `{}`, with everything nested in it. */
export function cutArgument(tex: string, open: "[" | "{"): [argument: string | undefined, rest: string] {
  const start = tex.search(/\S/);
  if (tex[start] !== open) return [undefined, tex];
  for (let at = start + 1, depth = 0; at < tex.length; at++) {
    const char = tex[at];
    if (char === "\\") at++;
    else if (depth === 0 && char === (open === "[" ? "]" : "}")) return [tex.slice(start + 1, at), tex.slice(at + 1)];
    else if (char === "{") depth++;
    else if (char === "}") depth--;
  }
  return [undefined, tex];
}
