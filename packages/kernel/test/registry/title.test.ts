// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { bareTitle, compareTitles, formsOfTitle, isEnglish, noticeInTitle, plainText, wordsOf } from "../../src/registry/index.ts";
import { forAll } from "../support/random.ts";

const status = (claimed: string | undefined, ...registered: string[]) => compareTitles(claimed, registered).status;

describe("words of a title", () => {
  test("markup, entities, TeX and Unicode forms of one title give the same words", () => {
    const forms: [string, string][] = [
      ["Don&apos;t Stop: B&amp;B", "Don’t stop – B & B"],
      ["<i>Ab initio</i> study of H<sub>2</sub>O", "Ab initio study of H2O"],
      ["$\\ell_1$-regularized {L}earning", "ℓ1-Regularized Learning"],
      ["An $\\alpha$-divergence", "An α-divergence"],
      ["Fast $(1+\\varepsilon)$-Approximation", "Fast (1+ε)-approximation"],
      ["The $\\Delta\\Delta G$ of $\\vartheta$ and $\\Omega$", "The ΔΔG of ϑ and Ω"],
      ["Regret of $\\widetilde{\\mathcal{O}}(\\sqrt{T})$", "Regret of Õ(√T)"],
      ["Schr\\\"{o}dinger operators", "Schrödinger operators"],
      ["Every Prime $p\\equiv 1\\pmod 4$", "Every Prime p ≡ 1 (mod 4)"],
      ["Worth 16×16 Words", "Worth 16x16 words"],
      ["Straße und Łódź", "Strasse und Lodz"],
      ["Pre-training", "pretraining"],
      ["<mml:math><mml:mi>x</mml:mi></mml:math> rays", "x rays"],
      // MathML puts what stands before a symbol behind it.
      ["The $^1S_0$ Range", "The <mml:math altimg=\"si1.svg\"><mml:mmultiscripts><mml:mrow><mml:mi>S</mml:mi></mml:mrow><mml:mrow><mml:mn>0</mml:mn></mml:mrow><mml:none/><mml:mprescripts/><mml:none/><mml:mrow><mml:mn>1</mml:mn></mml:mrow></mml:mmultiscripts></mml:math> Range"],
    ];
    for (const [a, b] of forms) assert.equal(wordsOf(a).join(""), wordsOf(b).join(""), `${a} / ${b}`);
  });

  test("a formula that a publisher files twice, as text and in TeX, is there once; a repetition that belongs to the title stays", () => {
    // As Crossref and OpenAlex have articles of the Journal of Graph Theory and of Mathematische Nachrichten.
    const filed: [string, string, string][] = [
      ["The mod $k$ chromatic index of graphs is $O(k)$", "The mod k $k$ chromatic index of graphs is O(k) $O(k)$", "The mod k k chromatic index of graphs is O ( k ) O(k)"],
      ["Planar Legendrian $\\Theta$-graphs", "Planar Legendrian Θ ${\\rm{\\Theta }}$‐graphs", "Planar Legendrian Θ Theta -graphs"],
      ["The $(t-1)$-chromatic Ramsey number for paths", "The (t−1) $(t-1)$‐chromatic Ramsey number for paths", "The ( t - 1 ) (t-1) -chromatic Ramsey number for paths"],
      ["Properly colored and rainbow $C_4$'s in edge-colored graphs", "Properly colored and rainbow C4 ${C}_{4}$'s in edge‐colored graphs", "Properly colored and rainbow C 4 C_4 's in edge-colored graphs"],
      ["Optimal bound for $(P_2+P_3, \\overline{P_2+P_3})$-free graphs", "Optimal bound for (P2+P3,P2+P3¯ ${P}_{2}+{P}_{3},\\bar{{P}_{2}+{P}_{3}}$)‐free graphs", "Optimal bound for (P2+P3,P2+P3¯ P_2+P_3,P_2+P_3)‐free graphs"],
      ["Regularity of solutions of the $\\sigma_k$-Loewner problem", "Regularity of solutions of the σk$\\sigma _k$‐Loewner problem", "Regularity of solutions of the σk σ k -Loewner problem"],
      ["The structure of $\\mathrm{Spin}(7)$ bundles", "The structure of Spin(7) $\\mathrm{Spin}(7)$ bundles", "The structure of Spin(7) Spin ( 7 ) bundles"],
      ["Groups with triangle-free graphs on $p$-regular classes", "Groups with triangle‐free graphs on p$p$‐regular classes", "Groups with triangle-free graphs on p p-regular classes"],
    ];
    for (const [title, crossref, openalex] of filed) {
      for (const one of [crossref, openalex]) assert.ok(formsOfTitle(one).some((form) => wordsOf(form).join("") === wordsOf(title).join("")), one);
      assert.equal(wordsOf(formsOfTitle(crossref)[0]!).join(""), wordsOf(title).join(""), "TeX shows for certain which is the copy");
      assert.ok(formsOfTitle(crossref).includes(crossref), "people export the title as it was filed");
    }
    for (const title of ["Production of W Bosons in p p Collisions", "Production of W Bosons in p p Collisions at $\\sqrt{s}=13$ TeV"]) assert.equal(formsOfTitle(title)[0], title);
    for (const title of ["Sorting in O(n log log n) Time", "The Red Fox Vulpes vulpes", "Colorings with (2, 2) Colors", "A 2 × 2 Problem", "SU(2), SU(2) and More", "$C_4$ and $C_4$-free Graphs", "", "k"]) assert.deepEqual(formsOfTitle(title), [title]);
  });

  test("where a publisher filed blank lines for a formula, nobody knows which one, and the rest has to agree", () => {
    // As Crossref has two articles of Chinese Physics C.
    const [shell, decay] = ["Seniority and \n\t\t\t\t\t\n\t    \n\t    \n\t   configurations in neutron-rich Nickel isotopes *", "Semileptonic decay of Λ\n   <sub>\n   <i>b</i>\n   </sub>\n   →\n   <i>N</i>\n   (1520)\n   \n   \n from QCD light-cone sum rules*"];
    for (const [title, written] of [[shell, "Seniority and $(9/2)^n$ configurations in neutron-rich nickel isotopes"], [decay, "Semileptonic decay of $\\Lambda_b\\to N(1520)\\ell^-\\bar\\nu_\\ell$ from {QCD} light-cone sum rules"]] as const) {
      const { status: found, kind, registered } = compareTitles(written, [title]);
      assert.deepEqual([found, kind, registered!.includes("…")], ["variant", undefined, true], written);
    }
    for (const other of ["Seniority and $(9/2)^n$ configurations in neutron-rich tin isotopes", "Seniority and configurations of $(9/2)^n$ in neutron-rich nickel isotopes"]) assert.notEqual(status(other, shell), "variant", other);
    assert.equal(status("Seniority and configurations in neutron-rich nickel isotopes", shell), "same", "copied from Crossref");
    assert.equal(status("Decays of $B$ into $K$ Mesons", "Decays\n \n \n Mesons"), "different", "too little is left");
  });

  test("text that only looks like markup stays", () => {
    assert.equal(plainText("P < 0.05 and n > 3"), "P < 0.05 and n > 3");
    assert.deepEqual(wordsOf("GPT-4 vs. C++"), ["gpt", "4", "vs", "c"]);
  });
});

describe("comparing titles", () => {
  test("the same title in another form is the same", () => {
    assert.equal(status("{BERT}: Pre-training of Deep Bidirectional Transformers", "BERT: Pre-training of deep bidirectional transformers."), "same");
    assert.equal(status("Ileal-lymphoid-nodular hyperplasia in children", "RETRACTED: Ileal-lymphoid-nodular hyperplasia in children"), "same");
  });

  test("dates and isotopes are written in either order", () => {
    // Crossref has the isotopes of physics journals in MathML, with the number behind the letter.
    const boron = 'Improved Limit from <mml:math><mml:mmultiscripts><mml:mi mathvariant="normal">B</mml:mi><mml:mprescripts/><mml:none/><mml:mn>8</mml:mn></mml:mmultiscripts></mml:math> Decay';
    for (const [written, registered] of [["Improved Limit from $^{8}\\mathrm{B}$ Decay", boron], ["Fission of $^{235}$U Nuclei", "Fission of U-235 nuclei"], ["Structure of Pb-208", "Structure of <sup>208</sup>Pb"], ["The March 11, 2011 Tohoku Earthquake", "The 11 March 2011 Tohoku earthquake"],
      ["Nine Transients on 12 April 1950", "Nine transients on April 12th 1950"], ["The Eruption of 3 May", "The eruption of May 3rd"], ["Sunspots on 1 Sept. 1859", "Sunspots on 1st Sept. 1859"]] as const) assert.equal(status(written, registered), "same", written);
    for (const [written, registered] of [["The Flare of 12 April 1950", "The Flare of 13 April 1950"], ["The Flare of 12 April 1950", "The Flare of 12 May 1950"], ["Decay of $^{8}$B in Flight", "Decay of $^{9}$B in Flight"], ["Fission of $^{235}$U in Water", "Fission of $^{235}$Np in Water"]] as const) assert.equal(status(written, registered), "close", written);
  });

  test("that a work is in another language is not a part of its title", () => {
    for (const title of ["On Solvability of the Problem (In Russian)", "On Solvability of the Problem [in Chinese].", "On Solvability of the Problem, in French"]) assert.deepEqual([status(title, "On solvability of the problem"), bareTitle(title)], ["same", "On Solvability of the Problem"]);
    assert.equal(status("Gender and Politeness in Japanese", "Gender and politeness"), "close", "what the work is about");
  });

  test("an omitted or added subtitle and a slip of the pen are variants, and the reader is told which", () => {
    const image = compareTitles("An Image is Worth 16x16 Words", ["An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale"]);
    assert.deepEqual([image.status, image.kind], ["variant", "subtitle"]);
    assert.equal(status("Decoupled Weight Decay Regularization: A Study", "Decoupled weight decay regularization"), "variant");
    const typo = compareTitles("Highly acurate protein structure prediction with AlphaFold", ["Highly accurate protein structure prediction with AlphaFold"]);
    assert.deepEqual([typo.status, typo.kind, typo.changed], ["variant", "spelling", [["acurate", "accurate"]]]);
    assert.equal(status("Effect of the Temperature on Growth of Bacteria", "Effect of Temperature on the Growth of Bacteria"), "variant");
    assert.deepEqual(compareTitles("Data base for the desgin of everything", ["Database for the design of everything"]).changed, [["desgin", "design"]], "a blank more is no difference");
  });

  test("a changed word, number or numeral is never a variant", () => {
    const near = compareTitles("Deep Residual Learning for Speech Recognition", ["Deep Residual Learning for Image Recognition"]);
    assert.deepEqual([near.status, near.changed], ["close", [["speech", "image"]]]);
    assert.equal(status("A Survey of Results on GPT-3 for Medicine", "A Survey of Results on GPT-4 for Medicine"), "close");
    assert.equal(status("Fine-tuning Llama2 for Medical Question Answering", "Fine-tuning Llama3 for Medical Question Answering"), "close");
    assert.equal(status("Theory of Everything, Part II: Proofs", "Theory of Everything, Part III: Proofs"), "close");
    assert.equal(status("Attention is all you need", "Attention is not all you need"), "close");
  });

  test("a word that begins differently is another word, never a slip", () => {
    for (const [a, b] of [["Increased", "Decreased"], ["Hypertension", "Hypotension"], ["Intraoperative", "Interoperative"], ["Symmetric", "Asymmetric"], ["Neural", "Neutral"], ["Adoptive", "Adaptive"], ["Macroscopic", "Microscopic"], ["Endogenous", "Exogenous"], ["Conversation", "Conservation"], ["Adsorption", "Absorption"], ["Reversible", "Irreversible"], ["Casual", "Causal"]] as const) {
      const { status: result, changed } = compareTitles(`${a} Transport of Things in the Cells of Mice`, [`${b} Transport of Things in the Cells of Mice`]);
      assert.deepEqual([result, changed], ["close", [[a.toLowerCase(), b.toLowerCase()]]], `${a} / ${b}`);
    }
    const isUnclear = (a: string, b: string) => compareTitles(`${a} Transport of Things in Mice`, [`${b} Transport of Things in Mice`]).isUnclear === true;
    assert.deepEqual([isUnclear("Neural", "Neutral"), isUnclear("Learning", "Lerning"), isUnclear("Neural", "Nuclear"), isUnclear("Type 1", "Type 2"), isUnclear("Fast", "Fats")], [true, true, false, false, false]);
  });

  test("British and American spelling, doubled letters and endings are slips", () => {
    for (const [a, b] of [["Behaviour", "Behavior"], ["Modelling", "Modeling"], ["Haemoglobin", "Hemoglobin"], ["Tumour", "Tumor"], ["Organisation", "Organization"], ["Leukaemia", "Leukemia"], ["Sulphur", "Sulfur"], ["Networks", "Network"], ["Center", "Centre"], ["Occurence", "Occurrence"]] as const) {
      assert.equal(status(`${a} in the Cells of Growing Mice`, `${b} in the Cells of Growing Mice`), "variant", `${a} / ${b}`);
    }
  });

  test("what publishers put before the title of a retracted work is not a part of it", () => {
    // All of them stand so in Crossref: Elsevier, Springer, IEEE, Hindawi, Wiley.
    const title = "Eversion Carotid Endarterectomy and Its Consequences";
    for (const [text, effect] of [[`RETRACTED: ${title}`, "retracted"], [`RETRACTED ARTICLE: ${title}`, "retracted"], [`Retracted Chapter: ${title}`, "retracted"], [`[Retracted] ${title}`, "retracted"], [`<i>Retracted</i>: ${title}`, "retracted"], [`<i>Retracted:</i>\n    ${title}`, "retracted"], [`Notice of Retraction: ${title}`, "retracted"], [`Notice of Retraction<BR>${title}`, "retracted"], [`WITHDRAWN: ${title}`, "withdrawn"], [`REMOVED: ${title}`, "withdrawn"], [`TEMPORARY REMOVAL: ${title}`, "withdrawn"], [`Notice of Violation of IEEE Publication Principles: ${title}`, "concern"], [`Notice of Violation of IEEE Publication Principles - ${title}`, "concern"]] as const) {
      assert.equal(status(title, text), "same", text);
      assert.equal(noticeInTitle(text), effect, text);
    }
    for (const text of ["ARTICLE WITHDRAWN", "Withdrawn article", "REMOVED"]) assert.deepEqual([status(title, text), noticeInTitle(text)], ["unknown", "withdrawn"], text);
    for (const text of ["Removal of Temporary Fasteners on Wing Panels", "Retracted Papers: Why They Are Still Cited", "Withdrawn from Use: Old Drugs", title]) assert.equal(noticeInTitle(text), undefined, text);
  });

  test("what stands before a colon is left out as often as what stands behind it", () => {
    // Science printed the name of the section before the title; `BERT:` is missing in many lists.
    assert.equal(status("Plant physiology: plant biology in the Genome Era", "Plant Biology in the Genome Era"), "variant");
    assert.equal(status("Plant physiology:plant biology in the Genome Era", "Plant Biology in the Genome Era"), "variant");
    assert.equal(status("Pre-training of Deep Bidirectional Transformers for Language Understanding", "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding"), "variant");
    assert.equal(status("RoBERTa: Pre-training of Deep Bidirectional Transformers for Language Understanding", "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding"), "close", "one name for another");
    // Dryad, Dataverse, Copernicus and Pensoft give DOIs to what belongs to an article.
    for (const text of ["Data from", "Replication Data for", "Supplementary material", "Figure 3 from", "Comment", "Reply to Smith", "Erratum", "Part II", "II"]) assert.equal(status("Plant Biology in the Genome Era", `${text}: Plant Biology in the Genome Era`), "close", text);
  });

  test("a reply bears the title of the article, and often its authors, but it is another work", () => {
    // So in Crossref: JAMA, the Journal of the American Statistical Association, the BMJ.
    const title = "Falsification End Points for Observational Studies";
    for (const text of [`${title}\u2014Reply`, `${title}: Rejoinder`, `${title}: Authors' reply`, `${title}. Comment`, `${title}: Discussion`]) assert.deepEqual([status(title, text), status(text, title), status(text, text)], ["close", "close", "same"], text);
    assert.equal(status(title, `${title}: A Reply to Our Critics`), "variant");
  });

  test("an addition in brackets at the end is a variant", () => {
    assert.equal(status("Bootstrap Methods and Their Many Applications (with discussion)", "Bootstrap Methods and Their Many Applications"), "variant");
    assert.equal(status("Bootstrap Methods and Their Many Applications", "Bootstrap Methods and Their Many Applications [Invited]"), "variant");
  });

  test("a short head does not stand for a title", () => {
    assert.notEqual(status("Deep Learning", "Deep Learning: A Critical Appraisal of Everything"), "variant");
    for (const head of ["What Is It Like", "Elektrokardiographische Untersuchungen"]) assert.equal(status(head, `${head}: A Critical Appraisal of Everything`), "variant", "four words are enough, and so are long ones");
  });

  test("other titles are different, a missing one is unknown", () => {
    assert.equal(status("Deep Residual Learning for Image Recognition", "Generative Adversarial Nets"), "different");
    assert.equal(status(undefined, "Generative Adversarial Nets"), "unknown");
    assert.equal(status("Generative Adversarial Nets"), "unknown");
  });

  test("the best of several registered titles counts", () => {
    assert.equal(status("Fixing Weight Decay Regularization in Adam", "Decoupled Weight Decay Regularization", "Fixing Weight Decay Regularization in Adam"), "same");
  });

  test("property: replacing one content word of a title never leaves it the same", () => {
    const vocabulary = ["neural", "graph", "protein", "quantum", "sparse", "kernel", "robust", "causal", "market", "climate", "speech", "vision", "policy", "tensor", "genome"];
    forAll(300, (random) => {
      const title = Array.from({ length: random.int(5, 10) }, () => random.pick(vocabulary));
      const at = random.int(0, title.length - 1);
      const other = random.pick(vocabulary.filter((word) => word !== title[at]));
      const { status: result } = compareTitles(title.with(at, other).join(" "), [title.join(" ")]);
      assert.ok(result === "close" || result === "different", result);
    });
  });

  test("letters that the registry lost can be any", () => {
    assert.equal(status("Über die partiellen Differenzengleichungen der mathematischen Physik", "\ufffdber die partiellen Differenzengleichungen der mathematischen Physik"), "same");
    assert.equal(status("Untersuchungen ueber das logische Schließen. I", "Untersuchungen \ufffdber das logische Schlie\ufffden. I"), "same");
    assert.notEqual(status("Untersuchungen über das logische Schließen. II", "Untersuchungen \ufffdber das logische Schlie\ufffden. I"), "same");
    assert.equal(status("О распределении простых чисел", `${"\ufffd".repeat(400)}`), "unknown", "and nothing left is no title");
  });

  test("a part is the same with the word and without it; two parts cited as one are not another title", () => {
    assert.equal(status("Structure in Real Banach Spaces. I", "Structure in Real Banach Spaces, Part I"), "same");
    assert.equal(compareTitles("Structure in real Banach spaces. I and II", ["Structure in Real Banach Spaces. Part I"]).isUnclear, true);
    assert.equal(compareTitles("Structure in real Banach spaces. II", ["Structure in Real Banach Spaces. Part I"]).isUnclear, undefined);
    assert.equal(compareTitles("Structure in real Banach spaces II", ["Structure in Real Banach Spaces"]).isUnclear, undefined);
  });

  test("a title is English by its common words, or by its endings if it has none, and never on a doubt", () => {
    const english = ["PyTorch: An Imperative Style, High-Performance Deep Learning Library", "XGBoost: A Scalable Tree Boosting System", "Attention Is All You Need", "The van der Waals Forces between Atoms of a Gas", "Sparse Attention Networks"];
    const other = ["Undervisning och lärande i skolan", "Utdanning og forskning for barn", "La formation des maîtres", "Zur Theorie der Gesellschaftsspiele", "Deep Neural Protein Vision", "Обучение с подкреплением", "Ñòàòèñòèêà learning"];
    assert.deepEqual([english.filter((title) => !isEnglish(title)), other.filter(isEnglish)], [[], []]);
  });

  test("the edition of a book is not a part of its title", () => {
    assert.equal(compareTitles("Reinforcement learning: An introduction", ["Reinforcement learning - an introduction, 2nd Edition"]).status, "same");
    assert.equal(compareTitles("The Elements of Statistical Learning (2nd ed.)", ["The Elements of Statistical Learning"]).status, "same");
    assert.notEqual(compareTitles("Notes on the Second Edition of a Dictionary", ["Notes on the Dictionary"]).status, "same");
  });
});
