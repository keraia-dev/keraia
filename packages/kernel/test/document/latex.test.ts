// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sha256 } from "../../src/core/index.ts";
import { ENCODING_BOUND, UNICODE_LATEX, escapeLatex, isTypable } from "../../src/document/latex.ts";
import { unicodeStyle } from "../../src/document/styles.ts";
import { forAll } from "../support/random.ts";

const tex = (text: string) => escapeLatex(text).tex;
/** Characters the table shows alike on purpose; the ledger keeps the original. */
const ALIKE = new Map([["\u2010", "-"], ["\u2011", "-"], ["\u00b5", "μ"], ["\u2206", "Δ"], ["\u202f", "\u2009"], ["\u200a", "\u2009"], ["\u2006", "\u2009"], ["⋅", "·"], ["∙", "·"], ["◦", "∘"], ...[..."αβγδεζηθικλμνξ πρςστυφχψω∂ϵϑ ϕϱϖ"].map((letter, i): [string, string] => [String.fromCodePoint(0x1d6fc + i), letter])]);
const canonical = (text: string) => [...text.normalize("NFC")].map((c) => ALIKE.get(c) ?? c).join("").replaceAll(/[ \n]+/g, " ");

/** Reads escaped text back. It knows nothing but the table, so it fails on any command from elsewhere. */
function read(source: string): string {
  const table = [...UNICODE_LATEX].filter(([c]) => !ALIKE.has(c)).map(([c, command]): [string, string] => [command, c]).sort((a, b) => b[0].length - a[0].length);
  let text = "";
  for (let at = 0; at < source.length;) {
    if (source.startsWith("{\\kern0pt}", at)) { at += 10; continue; }
    const unmapped = /^\\keraiaU\{([0-9A-F]{4,6})\}/.exec(source.slice(at, at + 20));
    if (unmapped) { text += String.fromCodePoint(Number.parseInt(unmapped[1]!, 16)); at += unmapped[0].length; continue; }
    const accent = /^\\([`'^"~=.]|[uvHcdbr]|textcommabelow)\{([A-Za-z])\}/.exec(source.slice(at));
    const row = table.find(([command]) => source.startsWith(command, at));
    if (row) { text += row[1]; at += row[0].length; } else if (accent) { text += accent[2]! + MARKS[accent[1]!]!; at += accent[0].length; } else {
      assert.match(source[at]!, /[A-Za-z0-9 !()*+,\-./:;=?@[\]']/, `${JSON.stringify(source[at])} at ${at} of ${source}`);
      text += source[at++];
    }
  }
  return text;
}
const MARKS: Record<string, string> = { "`": "\u0300", "'": "\u0301", "^": "\u0302", "~": "\u0303", "=": "\u0304", u: "\u0306", ".": "\u0307", '"': "\u0308", r: "\u030a", H: "\u030b", v: "\u030c", d: "\u0323", c: "\u0327", b: "\u0331", textcommabelow: "\u0326" };

describe("escaping", () => {
  const cases: [text: string, expected: string][] = [
    ["50% of $x_1 & y# ~ {a}^2 \\", "50\\% of \\$x\\_1 \\& y\\# \\textasciitilde{} \\{a\\}\\textasciicircum{}2 \\textbackslash{}"],
    ["naïve Gödel façade Šimon Nguyễn Øre Łódź straße", "na\\\"{\\i}ve G\\\"{o}del fa\\c{c}ade \\v{S}imon Nguy\\~{\\^{e}}n \\O{}re \\L{}\\'{o}d\\'{z} stra\\ss{}e"],
    ["α ≤ 0.5 ± ∞ → Δ", "\\ensuremath{\\alpha} \\ensuremath{\\leq} 0.5 \\ensuremath{\\pm} \\ensuremath{\\infty} \\ensuremath{\\rightarrow} \\ensuremath{\\Delta}"],
    ["CO₂ and 10⁻³", "CO\\textsubscript{2} and 10\\textsuperscript{\\ensuremath{-}}\\textsuperscript{3}"],
    ["a\u00a0b\u2009c – d — e", "a~b\\,c \\textendash{} d \\textemdash{} e"],
    ["x\u0302 and 𝑥 and 𝐱", "\\^{x} and \\ensuremath{x} and \\ensuremath{\\mathbf{x}}"],
    ["a--b ''c'' ?`", "a-{\\kern0pt}-b '{\\kern0pt}'c'{\\kern0pt}' ?{\\kern0pt}\\symbol{96}"],
    ["\\input{/etc/passwd} ^^5cinput %", "\\textbackslash{}input\\{/etc/passwd\\} \\textasciicircum{}\\textasciicircum{}5cinput \\%"],
    ["line\nbreak", "line break"],
  ];
  for (const [text, expected] of cases) test(JSON.stringify(text), () => assert.equal(tex(text), expected));

  test("a character outside the table is shown by its code, never dropped", () => {
    assert.deepEqual(escapeLatex("汉 ✓ \u202e ę"), { tex: "\\keraiaU{6C49} \\keraiaU{2713} \\keraiaU{202E} \\keraiaU{0119}", missing: ["6C49", "2713", "202E", "0119"] });
  });

  test("raised and lowered signs, as the extractor writes them", () => assert.equal(tex("66.8 ₍₂.₀₎ ⁽ᵃ⁾ ₌⁼"), "66.8 \\textsubscript{(}\\textsubscript{2}.\\textsubscript{0}\\textsubscript{)} \\textsuperscript{(}\\keraiaU{1D43}\\textsuperscript{)} \\textsubscript{=}\\textsuperscript{=}"));

  test("Greek letters of formulas are the letters that LaTeX sets in italics", () => {
    assert.equal(tex("𝛼 = 0.05, 𝜙, 𝜒², 𝜔"), "\\ensuremath{\\alpha} = 0.05, \\ensuremath{\\phi}, \\ensuremath{\\chi}\\textsuperscript{2}, \\ensuremath{\\omega}");
    assert.deepEqual(escapeLatex("𝜶𝛢").missing, ["1D736", "1D6E2"], "a bold or a capital one may be another variable");
    assert.equal(isTypable("𝛼"), false);
  });

  test("a letter of a formula keeps its alphabet, and what follows an alphabet is no letter of it", () => {
    assert.deepEqual(["𝐀", "𝐳", "𝑍", "𝟎", "𝟗", "𝒵"].map((c) => escapeLatex(c).tex), ["A", "z", "Z", "0", "9", "Z"].map((c, i) => `\\ensuremath{${["\\mathbf{", "\\mathbf{", "", "\\mathbf{", "\\mathbf{", "\\mathcal{"][i]}${c}${i === 2 ? "" : "}"}}`));
    for (const point of [0x1d4b6, 0x1d552, 0x1d5d4, 0x1d6a4, 0x1d7d8]) assert.deepEqual(escapeLatex(String.fromCodePoint(point)).missing, [point.toString(16).toUpperCase()]);
  });

  test("no two characters become a third one, and no brace the other one", () => {
    for (const pair of ["--", "''", "``", ",,", "<<", ">>", "?`", "!`"]) assert.equal(escapeLatex(pair).tex.replaceAll("{\\kern0pt}", "|").split("|").length, 2, pair);
    assert.equal(escapeLatex("---").tex, "-{\\kern0pt}-{\\kern0pt}-");
    assert.deepEqual([escapeLatex("{x}").tex, escapeLatex("{x}", true).tex], ["\\{x\\}", "{\\textbraceleft{}}x{\\textbraceright{}}"]);
  });

  test("property: output is ASCII, holds no command from outside the table, and reads back as the same text", { timeout: 60_000 }, () => {
    const pieces = [..."\\{}$&#^_%~\"'`-<>|[](),.?!@*=+/:; aZ09\n", "\\cite{x}", "\\keraiamark{verified}{c:ab12c}", "^^5c", "é", "ệ", "ş", "ș", "ñ", "ß", "α", "−", "½", "²", "𝒳", "汉", "\u202e", "x\u0301", "“", "€", "ą", "--", "''", "\u00a0", ...UNICODE_LATEX.keys()];
    forAll(3000, (random) => {
      const text = Array.from({ length: random.int(0, 14) }, () => random.pick(pieces)).join("");
      const { tex: escaped, missing } = escapeLatex(text);
      assert.match(escaped, /^[ -~]*$/);
      assert.equal(canonical(read(escaped)), canonical(text), escaped);
      assert.equal(missing.length, (escaped.match(/\\keraiaU\{/g) ?? []).length);
    });
  });

  test("a letter that only one encoding has is defined in the style under the name that the text uses", () => {
    const style = unicodeStyle();
    for (const [c, command] of ENCODING_BOUND) {
      const name = /^\\keraiaU\{(\w+)\}$/.exec(escapeLatex(c).tex)?.[1];
      assert.ok(style.includes(`\\@namedef{keraia@${name}}{{\\fontencoding{T1}\\selectfont${command}}}\n`), `${c}: ${name}`);
    }
  });

  test("the table is data: changing it changes the version of the format", () => {
    assert.equal(sha256([...UNICODE_LATEX, ...ENCODING_BOUND].map((row) => row.join(" ")).sort().join("\n")), "sha256:fa6d61091fa6489f57534b132300f661d85dff5a66dc4f6435b398b61d7b08ab");
  });

  test("what a model may type: the table without quotation-like tricks, other alphabets and disguised letters", () => {
    for (const c of "aZ9 -é α≤→ą½²–\u00a0") assert.ok(isTypable(c), c);
    for (const c of ["а", "✓", "𝐧", "٣", "Ⅳ", "①", "\u200b", "\u202e", "\u00ad", "\ufeff", "\u2028", "\t", "\u0301", "汉", "😀", "\ue000", "\u{e0041}", "ﬁ", "９"]) assert.ok(!isTypable(c), JSON.stringify(c));
  });
});
