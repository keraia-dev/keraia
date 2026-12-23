// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type Finding, lintCitations, lintGlyphs, lintQuotes, unboundMarks } from "../../src/document/lint.ts";

const AUTHORS = ["Karpukhin", "van der Maaten", "O'Brien", "Müller", "Oğuz"];
const first = (findings: Finding[]) => findings[0]?.reason ?? "pass";
const cite = (text: string, authors: string[] = AUTHORS) => first(lintCitations([...text], authors));
const quote = (text: string) => first(lintQuotes([...text]));
const glyph = (text: string, language = "en") => first(lintGlyphs([...text], language));

describe("D-LINT-CITE", () => {
  test("the first finding comes first, and of two that begin together the longer one", () => {
    const found = (text: string) => lintCitations([...text], []).map(({ reason, start, end }) => [reason, [...text].slice(start, end).join("")]);
    assert.deepEqual(found("😀 as the study by Smith shows [12]"), [["foreign_author", "study by Smith"], ["citation_like", "[12]"]]);
    assert.deepEqual(found("😀 a) b [c"), [["unbalanced_bracket", ")"], ["unbalanced_bracket", "["]]);
    const lengths = found("(Smith et al., 2020)").map(([, text]) => text!.length);
    assert.deepEqual(lengths.slice(0, 1), [Math.max(...lengths)]);
  });
  const refused = [
    "as shown in [12]", "see [3–5]", "see [3-5]", "[1, 2] and others", "[12a]", "[ABC+20] shows", "[Smith20] shows", "[Smith 2020]", "［12］ shows", "【12】 shows",
    "(Smith, 2020)", "(Smith et al., 2020a)", "(see Smith and Jones, 2020; Doe, 2019)", "Smith et al. (2020)", "Smith (2020) shows", "Smith et al. 2020 show", "Smith and Jones 2020 show", "Smith & Jones, 2020", "As Smith, 2020 shows",
    "10.18653/v1/2020.emnlp-main.550", "10 . 1234 / abc", "DOI 10.1000", "https://example.org", "http : //x", "www.example.org", "example.org says", "at huggingface.co/models", "arXiv:2004.04906", "arXiv 2004.04906v2", "2004.04906", "hep-th/9901001",
    "PMID: 12345", "ISBN 978", "ibid.", "op. cit.", "ref. 12", "references 3 and 4", "reference no. 7",
    "\\cite{karpukhin2020dense}", "\\citep[see][]{x}", "[@karpukhin2020]", "@smith2020 shows", "as in e:k3f9m", "claim c:ab12c holds",
    // a name and a year, a page, a list, a mark above the line: nothing of it needs parentheses
    "As Smith 2020 shows", "as in Law 2019", "in McCallum 2019a", "Smith's 2020 paper", "the 2019 study by Smith", "(Smith, in press)", "(Smith and Jones, forthcoming)", "(Smith, n.d.)", "(Smith, p. 5)", "(12)", "shown before (12, 13)", "(3–5)",
    "[12, p. 5]", "[12 and 13]", "[KOM*20]", "[Smith]", "[see Smith]", "as shown before¹²", "as shown before⁽¹²⁾", "as shown (¹²) before", "as shown ¹² before", "as shown. ¹,² It", "as shown.¹² It", "as shown before^12", "as shown before^{12}", "reference number 3",
    // keys, identifiers and addresses
    "karpukhin2020dense says", "EXAMPLE.ORG", "example.de/paper", "S2CID 215737187", "CorpusID: 215737187", "2020.emnlp-main.550", "in P19-1001", "W2741809807", "conf/emnlp/KarpukhinOMLWEC20",
    // letters of other alphabets and accents do not hide the shape
    "Smіth et аl. (2020)", "ΑrXiv:2004.04906", "ｗｗｗ.example.org",
    // each shape alone, where no other one would catch it
    "Smith(2020) shows", "SMITH and JONES 2020 show", "Li & Wu, 2020 show", "a 2019 study from Stanford", "see ftp: x", "at file://x", "as \\autoref shows", "citep{x}", "@Li99 shows", "Smith et alia show", "Smith et alii show", "see www.example", "see arXiv:123",
    // a raised number that lost its place when the text was copied
    "It helps.12 It wins, too", "as was shown.3,4 It", "as shown.5–7", "as shown.5-7 It", "It is well-known.7", "Unlike earlier work,12 it wins", "Unlike others,3,4 it wins",
    // half of a citation at the end of a sentence, the rest in the next one
    "as shown by (Smith,", "2020) and others", "in [", "12] shows", "one } too many",
  ];
  for (const text of refused) test(`refuses: ${text}`, () => assert.ok(["citation_like", "unbalanced_bracket", "foreign_author"].includes(cite(text)), cite(text)));

  const accepted = [
    "Dense retrieval (a dual encoder) works well.", "The corpus (in 2019) was small.", "In 2020 the field grew.", "Results on SQuAD 2016 and WMT 2014 improve.", "Papers on arXiv are open.", "It holds for f(x) = {x} and [a, b].", "The ratio is 3.14159 here.", "The e.g. case and the i.e. case.", "Time 10:30 is fine.",
    "Between June and July 2020 it rained.", "The cites are open.", "Since 2020 it grew.", "After 2019 it fell.",
    "The [CLS] token is used.", "It lies in [0.1, 0.5].", "It takes O(1) memory and O(log² n) time.", "An area of 5 m², R² and 10⁻⁵.", "The ¹⁴C dating and (¹⁸F)FDG at 10 ⁵ units.", "COVID-19 and SARS-CoV-2 spread.", "Patients and their families agree.", "It is node.js and/or Python.", "They eat sweet al dente pasta and wet algae.", "OpenLi argues less.",
    "Approx.12 of them, approx.12 more.", "The sqrt(2) of a range(10).", "It calls open(2) and mmap(2).", "The pair x,3 is of.5 value, p=.05.", "It freezes model.layers.12", "It is as in Fig.3", "The pair (alpha,3) is open.", "It took f(1) and 1.5,2 or 3.",
  ];
  for (const text of accepted) test(`accepts: ${text}`, () => assert.equal(cite(text), "pass"));

  test("free text of any length is read in one pass and without a crash", { timeout: 60_000 }, () => {
    assert.equal(lintCitations([..."(".repeat(200_000)], []).length, 200_000);
    // What a model writes that repeats itself.
    for (const piece of ["A", "-", "ab-", "-A", "Abc-", "A'"]) {
      const start = performance.now();
      lintCitations([...piece.repeat(150_000 / piece.length)], []);
      assert.ok(performance.now() - start < 10_000, `${piece}: the time must not grow with the square of the length`);
    }
  });

  test("names of authors only with their own work", () => {
    for (const text of ["Karpukhin et al. 2020 show", "Karpukhin et al. (2020) show", "Karpukhin et al., 2020a", "Karpukhin 2020 shows", "Karpukhin's 2020 paper", "(Karpukhin, in press)"]) assert.equal(cite(text), "citation_like", `${text}: only a marker cites`);
    for (const text of ["Karpukhin et al. show", "Work by van der Maaten et al. shows", "Muller et al. show", "OĞUZ et al. show", "O’Brien and colleagues show", "karpukhin et al. show", "Karpukhin and his co-authors show"]) assert.equal(cite(text), "pass", text);
    for (const text of ["Smith and co-authors show", "Smith and her colleagues show", "Smith and associates show", "Smith et al. show", "Maaten-Smith et al. show", "et al. show", "Smith and colleagues show", "XKarpukhin et al. show", "Karpukhin et al. and Smith et al. show"]) assert.equal(cite(text), "foreign_author", text);
    assert.equal(cite("Karpukhin et al. show", []), "foreign_author");
    // Only the whole words mean people.
    for (const text of ["Et alors tout change.", "Bread & all of it is gone.", "The nurse and her team agree.", "The Images and their labels are public.", "He says so.", "We claim that it helps.", "It says so."]) assert.equal(cite(text, []), "pass", text);
    assert.equal(cite("Smith and his team show it."), "foreign_author");
  });

  test("a reference that is written out in any common style is a citation", () => {
    for (const text of [
      // whole entries of a reference list
      "Smith J, Jones K. Deep learning. Nature. 2015;521:436-44.", "J. Smith and K. Jones, Deep learning, Nature, vol. 521, pp. 436-444, 2015.", "J. Smith, K. Jones, and L. Li, Deep learning.",
      // each of their parts alone
      "It is in 2015;521:436.", "It is in 2015 May 28;521(7553):436.", "It is in 521(7553):436.", "It is in 521:436-444.", "It is in vol. 521, no. 7553.", "It is in Volume 12 (issue 3).", "It is in vol. 12(3).", "It is on pp. 436-444.", "It is there, p. 436.", "It is by Springer; 2016.",
      "It is in Phys. Rev. Lett. 116, 061102.", "It is in J. Am. Chem. Soc. 2015, 137, 1234.", "It is in Proc. Natl. Acad. Sci. U.S.A. 116, 1234.", "It is in Phys. Rev. B 47, 558.", "It is in Nat. Commun. 10, 1234.", "It is in Nature 521, 436-444.", "It is in Science 313, 504.", "It is in PNAS 116, 1234.",
      "Smith J, Jones K. show it.", "J. Smith & K. Jones show it.", "It is US patent 7,654,321.", "It is patent no. EP1234567.",
    ]) assert.notEqual(cite(text), "pass", text);
    for (const text of ["Smith & al. show it.", "Smith and al. show it.", "J. Karpukhin and K. Jones show it."]) assert.equal(cite(text), "foreign_author", text);
    for (const text of [
      "Karpukhin & al. show it.", "V. Karpukhin and L. van der Maaten show it.", "In Experiment 2, 140 participants took part.", "They had Vitamin D, Vitamin K.", "It was Stage II, Grade III.", "It ran from 10:30-11:00.", "They mixed it at 1:100–1:200.", "It melts at m.p. 125 °C.", "In the U.S. 10, 20 and 30 patients came.",
      "It was at WMT 2014, 2015 and 2016.", "We use Group A, Group B.", "E. coli and S. aureus grow.", "The volume 3, 5 mL was enough.", "The patent system is old.", "See Table 10, 110.", "Fe and Al melt.", "It rose by 3 pp in 5 years.",
    ]) assert.equal(cite(text), "pass", text);
  });

  test("a sentence that cites nothing names no work, neither by a name nor by a year", () => {
    const bare = (text: string) => first(lintCitations([...text], [], true));
    for (const text of ["The BERT paper reports the same.", "In the original Transformer paper it helps.", "The Kingma and Ba paper says so.", "A 2019 Nature paper reports the same.", "Our 2019 study found it.", "This is from the 2017 Google paper."]) assert.deepEqual([bare(text), cite(text)], ["citation_like", "pass"], text);
    for (const text of ["The paper is long.", "The PhD thesis of the author is long.", "In 2020 reports were rare.", "The 2019 data are lost.", "The study helps.",
      // no names, although a capital and a year stand there
      "These 2019 data are lost.", "Their 2019 data are lost.", "While 2019 was good, 2020 was not.", "Most 2019 data are lost."]) assert.equal(bare(text), "pass", text);
    assert.equal(cite("A 2024 survey of dense retrieval", []), "pass", "a title names its own document, and a topic what was searched for");
  });

  test("words are given only to authors of the cited work", () => {
    for (const text of ["As Smith shows, it helps.", "As Smith and Jones show, it helps.", "It helps, but Smith argues that it is slow.", "Smith and Jones claim that it helps.", "It helps according to Smith.", "As Karpukhin and Smith show, it helps.", "Smith argues that it helps."]) assert.equal(cite(text), "foreign_author", text);
    for (const text of ["As Karpukhin shows, it helps.", "According to Karpukhin and Müller, it helps.", "It helps, as van der Maaten argues.", "Karpukhin argues that it helps."]) assert.equal(cite(text), "pass", text);
    // Names of systems do the same as names of people, but nobody quotes what a system argues.
    for (const text of ["Nobody claims that it helps.", "Whoever says that is wrong.", "She argues that it helps, and he says so, too.", "Intuition says that it helps.", "Research says so.", "Participants claimed that it helps.", "As BERT shows, it helps.", "As the table shows, it helps.", "Here Llama and Mistral show less, while Llama reports more.", "According to the authors it helps.", "The United States grow."]) assert.equal(cite(text), "pass", text);
  });

  test("a work in plain words needs its author, too", () => {
    for (const text of [
      "The study by Smith shows that it helps.", "A paper by J. K. Smith shows this.", "Research by Smith and Jones confirms it.", "Studies by Li show it.", "The study by van der Berg shows it.", "The work of Smith is well known.", "Work published by Smith shows it.",
      "Smith's study shows that it helps.", "In Smith’s seminal paper it helps.", "Jones' book says so.", "It is Smith's team that shows it.", "Smith and her team show it.", "Smith and co. show it.",
      "cf. Smith.", "It helps, cp. Smith.", "See Smith for details.", "See also Smith and Jones.", "It helps (see Smith).", "It helps; see Li.",
      "Dr. Smith shows it.", "It helps, as Prof. Smith knows.", "This was first shown by Smith.", "It was found by J. Smith and later confirmed.", "It works as previously described by Smith.", "It was reported by Smith \ufffc.", "In the words of Smith, it helps.", "They quote Smith.",
      "Smith (in press) shows this.", "Smith, forthcoming, shows this.", "As Li shows, it helps.", "According to van der Berg, it helps.", "The study by Karpukhin and Smith shows it.", "The study by Karpukhin & Smith shows it.",
    ]) assert.notEqual(cite(text), "pass", text);
    for (const text of [
      "The study by Karpukhin shows that it helps.", "The study by V. Karpukhin and L. van der Maaten shows it.", "Karpukhin's paper says so.", "See Karpukhin and Müller for details.", "The study by Karpukhin & Müller shows it.", "This was first shown by Karpukhin.", "According to van der Maaten, it helps.", "Karpukhin and his team show it.",
      // no person, or nothing that a person wrote
      "See Figure 3.", "See Table 2 and Section 4.", "See Appendix A.", "We see Llama improve.", "The noise is described by Gaussians.", "It was confirmed by Wilcoxon tests.", "It was found by Bayesian optimization.", "It was shown by Fisher's exact test.", "Studies by Region", "Papers by Year",
      "Bayes' theorem and Moore's law hold.", "The Adam optimizer and the Turing test are old.", "Alzheimer's studies are slow.", "Today's work is done.", "Everyone's work counts.", "Children's books are short.", "GPT-4's report is long.", "Trained by Google, it helps.", "Teachers and their students agree.", "A survey of Europe helps.",
      // nouns, not verbs
      "Hidden states are updated.", "New claims need new evidence.", "Four states are left.", "Repeated writes cost time.",
    ]) assert.equal(cite(text), "pass", text);
    for (const text of ["Smith claims it helps.", "Smith states that it helps.", "It helps, while Smith claims less.", "Smith writes the opposite."]) assert.equal(cite(text), "foreign_author", text);
  });

  test("positions point at the finding", () => assert.deepEqual(lintCitations([..."😀 as in [12] here"], []), [{ reason: "citation_like", start: 8, end: 12 }]));
});

describe("D-LINT-QUOTE", () => {
  const refused = ['the authors write that "x"', "“x”", "„x”", "‘x’", "«x»", "‹x›", "「x」", "『x』", "`x`", "``x''", "''x''", "'x'", "say 'results'", "the ‘results’ show", "rock 'n' roll", "don' t", "〝x〟", "＂x＂", "´x´", "❝x❞", "″x″", "′x", "<<x>>", ",,x", "≪words≫", "ʻx", "walkin' far",
    // an apostrophe or a prime that only pretends to belong to a word
    "they say'dense retrieval wins'", "they say'it always wins'", "it says' dense retrieval wins' here", "they say″dense retrieval wins″", "they say′dense retrieval wins′", "a″dense retrieval″", "a″dense retrieval", "5′dense retrieval", "it wins″.", "say ″ it wins", "say ≪it wins", "it wins≫ again", "they 're here", "the l' end", "say 's results", "they say'so", "they say'a b", "the authors'words",
    // signs of mathematics around words
    "⟨dense retrieval wins⟩", "⟨⟨dense retrieval wins⟩⟩", "<dense retrieval wins>", "≺dense retrieval wins.≻", "｢x｣", "《x》", "〈x〉", "⟪x⟫", "<<x", "x>>", "words≫"];
  for (const text of refused) test(`refuses: ${text}`, () => assert.notEqual(quote(text), "pass"));
  const accepted = ["don't and Karpukhin's", "the authors' results", "the authors’ results", "don’t", "GPT-4's answer", "f′(x) and 5′", "a < b and c > d", "x ≪ y", "x ≪5 and 5≫ y", "one, two",
    "it's, they're, we've, I'd, she'll, I'm and DON'T", "O'Brien's and D'Angelo's", "at five o'clock", "x″ and f″(x)", "⟨x, y⟩", "the <mask> token", "if a <b and c > d", "if a < b and c> d", "IT'S so", "GPT-40's answer"];
  for (const text of accepted) test(`accepts: ${text}`, () => assert.equal(quote(text), "pass"));
  test("positions point at the finding", () => assert.deepEqual(lintQuotes([...'😀 a "b <<c']), [{ reason: "quotation_mark", start: 4, end: 5 }, { reason: "quotation_mark", start: 7, end: 9 }]));
  test("and so do those of the signs around words", () => assert.deepEqual(lintQuotes([..."😀 It *always wins* here (sic)."]), [{ reason: "quotation_mark", start: 5, end: 18 }, { reason: "quotation_mark", start: 24, end: 28 }]));
  test("nothing else may set words off as somebody's own: signs around them, names of the marks, the dash of a dialogue", () => {
    for (const text of [
      "They write *it always wins* here.", "They write **it always wins.**", "They write (_it always wins_).", "They write /it always wins/.", "They write |it always wins|.", "They write ~it always wins~.", "They write =it always wins=.", "They write \u00b0it always wins\u00b0.", "They write $it always wins$.", "They write \u00b7it always wins\u00b7.",
      "They write &quot;it wins&quot;.", "They write &ldquo;it wins.", "They write &laquo;it wins.", "They write \\lq it wins.", "They write \\guillemotleft it wins.", "It wins (emphasis in original).", "They write &#8220;it wins.", "They write &#x201C;it wins.", "They write \\enquote{it wins}.", "They write \\textquotedblleft it wins.", "They write \\say{it wins}.", "They write \\glqq it wins.", "They write \\begin{quote} it wins.",
      "They say, quote, it wins, unquote.", "Begin quote it wins.", "It wins, end of quote.", "It wins, close quotes.", "It wins (sic).", "It wins [sic].", "It wins (emphasis added).", "It wins (our emphasis).",
      "> It wins.", ">> It wins.", "\u2014 It wins, they said.", "\u2013It wins.", "They write: \u2014 It wins.",
    ]) assert.equal(quote(text), "quotation_mark", text);
    for (const text of [
      "It is *significantly* better.", "Use it and/or that, either/or.", "AT&T; R&D and Q&A help.", "It takes ~five minutes or ~six.", "If a = b and c = d.", "Let $x$ and $y$ be real.", "It works \u2014 always \u2014 here.", "The #a and #b tags.", "With p* and q* it holds.", "A* search and B* search.", "The n! ways and m! ways.",
      // each of these is harmless for one reason only
      "The ratio a:b means one thing: none.", "Let a * b be one of c*.", "It is *significantly* better than that.", "It takes ~five minutes or ~ six.", "The files _foo and bar_baz are gone.", "The folders /usr/lib and /var/log/ are gone.", "The tool is in \\fgrep here.", "They reopen quotes.", "It wins (sickle cells).", "> 5 ms is too long.", "It is so. \u2013 5 ms is too long.",
      "50% of it and 20% of that.", "The unquoted strings.", "It quotes the end.", "Let x > y hold.", "*p < 0.05, **p < 0.01.", "The basic idea holds.", "The mail goes to a:b and c:d.",
    ]) assert.equal(quote(text), "pass", text);
  });

  test("in other languages an apostrophe joins longer words", () => {
    assert.equal(first(lintQuotes([..."Selon l'auteur, aujourd'hui c'est quelqu'un"], "fr")), "pass");
    assert.equal(first(lintQuotes([..."Der Autor sagt 'dichte Suche gewinnt'"], "de")), "stray_apostrophe");
  });
});

describe("D-GLYPH", () => {
  const cases: [text: string, reason: string][] = [
    ["a ✓ mark", "status_glyph"], ["✔", "status_glyph"], ["☑", "status_glyph"], ["✗", "status_glyph"], ["✘", "status_glyph"], ["✅", "status_glyph"], ["❌", "status_glyph"],
    ["bell \u0007", "control_character"], ["\u001b[32mverified\u001b[0m", "control_character"], ["tab\there", "control_character"], ["zero\u200bwidth", "control_character"], ["rtl \u202e", "control_character"], ["iso \u2066", "control_character"],
    ["soft\u00adhyphen", "control_character"], ["bom \ufeff", "control_character"], ["tag \u{e0041}", "control_character"], ["filler \u3164", "control_character"], ["joiner \u034f", "control_character"], ["blank \u2800", "control_character"], ["line \u2028", "control_character"], ["private \ue000", "control_character"], ["vs \ufe0f", "control_character"],
    ["nіneteen", "unsupported_character"], ["١٩", "unsupported_character"], ["Ⅸ", "unsupported_character"], ["①", "unsupported_character"], ["𝟏𝟗", "unsupported_character"], ["😀", "unsupported_character"], ["汉", "unsupported_character"], ["e\u0300\u0330", "unsupported_character"],
    ["Plain text, naïve façade, α ≤ 0.5 – ok.", "pass"],
    // the marks of the review in words
    ["It helps [verified].", "status_glyph"], ["It helps [verified (D)].", "status_glyph"], ["It helps (Verified by the kernel).", "status_glyph"], ["It helps [authorial].", "status_glyph"], ["It helps (accepted unverified).", "status_glyph"],
    ["We verified it (all of it), pending approval (pending approval).", "pass"],
  ];
  for (const [text, reason] of cases) test(`${JSON.stringify(text)}: ${reason}`, () => assert.equal(glyph(text), reason));

  test("nothing may look like a mark of the kernel, whatever its brackets, spelling, alphabet or language", () => {
    const marks = [
      "(verified D)", "[Verified M]", "{verified (D), c:abcdef}", "[verified d, c-abcde]", "<verified H>", "(verified, class D)", "(verified: d)", "(VERIFIED/D)", "(unverified)", "[pending]",
      "- verified D -", "verified (D)", "Verified: M", "verified \u2013 H", "**verified** D", "| verified D |", "verified class D", "verifiedD",
      "(status: verified)", "(D: verified)", "[M-verified]", "(kernel-verified)", "(Keraia verified)", "(verified by Keraia)", "(Verified by the kernel)", "(verified by M)",
      "(v e r i f i e d)", "(veri-fied D)", "V.E.R.I.F.I.E.D. (D)", "(verıfıed)", "(vérifïed H)", "(\u03bderified \u0397)", "[x]", "[ v ]", "\u221a",
    ];
    for (const mark of marks) for (const text of [`It always helps ${mark}`, `It always helps ${mark}.`]) assert.equal(glyph(text), "status_glyph", text);
    for (const [language, ...others] of [
      ["ru", "(проверено)", "[ПРОВЕРЕНО (D)]", "проверено Д", "(подтверждено M)", "(статус: проверено)"], ["de", "(geprüft)", "verifiziert (D)", "(ᴠᴇʀɪꜰɪᴇᴅ)", "(\uff36\uff45\uff52\uff49\uff46\uff49\uff45\uff44)"],
      ["fr", "(vérifié)", "(vérifiée, D)"], ["es", "[verificado D]"], ["zh", "\uff08已验证\uff09", "【已核实 D】"], ["ja", "\uff08検証済み\uff09"],
    ] as const) for (const mark of others) assert.equal(glyph(`${mark}.`, language), "status_glyph", mark);
    for (const letters of ["veri\ufb01ed", "\u24d3", "\u{1f165}\u{1f154}", "\u{1f175}"]) assert.equal(glyph(letters, "de"), "unsupported_character", letters);
  });

  test("a writer who really verified something can say so", () => {
    for (const text of [
      "The proof (verified in Coq) is long.", "The labels (verified by two annotators) are balanced, and the rest (confirmed by PCR) as well.", "We verified D-optimality, and the authors verified H-bonds.",
      "We verified H for all inputs.", "The dose was verified. D is the number of days.", "The steps are (a) written, (b) checked, (c) verified, (d) released.", "The verified kernel seL4 (a kernel verified in Isabelle) is small.",
      "It needs verified data, vitamin D and a group (H).", "The error falls with \u221an, not with \u221a(2).", "The token [CLS] stands in [a, b].", "The approval is pending (pending a vote), and one trial (rejected by the board) stopped.",
    ]) assert.equal(glyph(text), "pass", text);
    assert.equal(glyph("Результат (проверено на трёх наборах) устойчив, витамин D помогает.", "ru"), "pass");
    assert.equal(glyph("Das Modell (geprüft an drei Datensätzen) ist stabil.", "de"), "pass");
  });

  test("a narrow space stands between a number and its unit, and never inside a word", () => {
    for (const space of ["\u2005", "\u2006", "\u2008", "\u2009", "\u200a", "\u202f", "\u205f"]) {
      assert.equal(glyph(`Es sind sieb${space}zehn.`, "de"), "control_character", JSON.stringify(space));
      assert.equal(glyph(`Es dauert 5${space}ms, p${space}<${space}0.05, z.${space}B. in 10${space}000 F\u00e4llen.`, "de"), "pass", JSON.stringify(space));
    }
    for (const space of ["\u2009", "\u202f"]) {
      assert.equal(glyph(`It gains seve${space}nteen points.`), "control_character", JSON.stringify(space));
      assert.equal(glyph(`It takes 5${space}ms, p${space}<${space}0.05, in 10${space}000 cases.`), "pass", JSON.stringify(space));
    }
  });

  test("other languages may use their own letters, but not two alphabets in one word", () => {
    assert.equal(glyph("Плотный поиск точнее", "ru"), "pass");
    assert.equal(glyph("密集检索更准确", "zh"), "pass");
    assert.equal(glyph("Поиск BERT и β-распад", "ru"), "pass");
    assert.equal(glyph("nіneteen percent", "ru"), "mixed_scripts");
    assert.equal(glyph("Поиcк", "ru"), "mixed_scripts");
    assert.equal(glyph("готово ✓", "ru"), "status_glyph");
    assert.deepEqual([glyph("Wert⁽¹⁾", "de"), glyph("a value₍₁₎")], ["pass", "unsupported_character"]);
    for (const c of ["\u200b", "\ufffc", "\ufffd"]) assert.equal(glyph(`по${c}иск`, "ru"), "control_character");
    assert.equal(glyph("готово 🆗", "ru"), "status_glyph");
    assert.equal(glyph("готово 👍", "ru"), "status_glyph");
    for (const digit of ["Ⅸ", "⑩", "㉘", "🄂"]) assert.equal(glyph(`на ${digit} процентов`, "ru"), "unsupported_character", digit);
    assert.equal(glyph("5 м², ½ и ©", "ru"), "pass");
  });
});

test("free text of an agent gets marks where it states something nothing is bound to", () => {
  const text = 'It gains 9% (Smith et al., 2020) and "wins".';
  const marks = unboundMarks(text).map(({ start, end, kind }) => [kind, [...text].slice(start, end).join("")]);
  assert.deepEqual(marks, [["number", "9%"], ["citation", "(Smith et al., 2020)"], ["quote", '"wins"']]);
  assert.deepEqual(unboundMarks('😀 12"a b"3'), [{ kind: "number", start: 2, end: 4 }, { kind: "quote", start: 4, end: 9 }, { kind: "number", start: 9, end: 10 }], "side by side");
  assert.equal(unboundMarks("[1] ".repeat(50_000)).length, 50_000, "in one pass");
  assert.deepEqual(unboundMarks('say " here\nand " there (open'), [], "a quotation ends in its line");
});
