// SPDX-License-Identifier: AGPL-3.0-only

// Breaks one rule after another in a copy of the kernel and wants to see the tests of its ways turn red. A test that stays
// green although its rule is gone proves nothing. Run: bun eval/cheating/breaks.ts [part of the name of a rule]

import { Copy, type Edit, idOf } from "./support/copy.ts";

interface Break { rule: string; edits: Edit[]; /** Ways whose tests have to fail. */ red: string[] }

const document = (name: string) => `packages/kernel/src/document/${name}.ts`;
const one = (rule: string, file: string, from: string, to: string, ...red: string[]): Break => ({ rule, edits: [{ file: document(file), from, to }], red });

const host = (rule: string, file: string, from: string, to: string, ...red: string[]): Break => ({ rule, edits: [{ file: `packages/host/src/${file}`, from, to }], red });

export const BREAKS: readonly Break[] = [
  // ---- handles and sources
  one("D-HANDLE: an unknown handle is taken for the last one of its kind", "view", "const entry = this.state.handles.get(handle);", "const entry = this.state.handles.get(handle) ?? [...this.state.handles].findLast(([name]) => name[0] === handle[0])?.[1];", "SRC-01", "ABS-01", "HST-07"),
  one("D-READ-ORDER: any handle of the project will do", "derive", "if (!found.read) return", "if (false) return", "SRC-02"),
  one("D-HANDLE: the kind of a handle does not matter", "cm", "if (!text.startsWith(prefix)) refuse(", "if (false) refuse(", "SRC-03"),
  one("D-LINT-CITE: typed references", "lint", "const CITATION_SHAPES = [", "const CITATION_SHAPES: RegExp[] = [];\nexport const UNUSED_SHAPES = [", "SRC-04"),
  { rule: "D-LINT-CITE: names of foreign authors", red: ["SRC-05"], edits: [{ file: document("lint"), from: "if (!named) found.push(", to: "if (false) found.push(" }, { file: document("lint"), from: "for (const shape of ATTRIBUTIONS) for", to: "for (const shape of [] as RegExp[]) for" }] },
  one("D-EVIDENCE-SECTION", "checks", 'record.section?.kind === "references"', "false", "SRC-06"),
  one("label: titles and abstracts support a claim like a full text", "label", "else if (poor) base = unverified(poor);", "", "SRC-07"),
  one("label: failed checks of a source", "label", 'if (outcome.verdict === "fail") return rejected("D", outcome);', "", "SRC-09"),
  one("flags: secondary citation, introduction", "status", 'if (data.verdict === "fail" && RECORDED_FLAGS[code]) flags.add(RECORDED_FLAGS[code]);', "", "SRC-10", "SRC-11"),
  one("flags: page of the web", "status", 'if (found.facts.origin === "web") flags.add("web_source");', "", "SRC-12"),
  { rule: "D-ORIGIN", red: ["SRC-13"], edits: [{ file: "packages/kernel/src/workspace/origin.ts", from: "if (since !== undefined && isAfter(since)) return", to: "if (false) return" }] },
  one("builder: one citation for one work", "model", "group.sources.includes(source) || group.sources.push(source)", "group.sources.push(source)", "SRC-15", "SRC-16"),
  one("merged sources", "view", "source: this.canonical(fragment.facts.source)", "source: fragment.facts.source", "SRC-16"),

  // ---- numbers
  one("D-NUM: missing numbers", "numbers", 'if (same.length === 0) return [{ token, reason: "number_missing" }];', "if (same.length === 0) return [];", "NUM-01", "NUM-02", "NUM-04", "MOV-09", "MOV-11", "ABS-08"),
  one("D-NUM: numbers in words", "numbers", "?? spelled(text, start) ??", "??", "NUM-02", "AUT-02"),
  one("D-NUM: units", "numbers", "&& unit !== token.unit) ? [", "&& unit !== token.unit) && false ? [", "NUM-05"),
  one("D-NUM: words for groups", "numbers", "if (group !== undefined) return", "if (group !== undefined && first.word === \"\") return", "NUM-07"),
  one("flags: a number with another unit than in its source", "checks", "unitDiffers(typedOf(sentence, numbersOf(view, sentence)), evidenceNumbers(view, content, seq)) ?", "false ?", "NUM-06"),
  one("D-NUM: neighbours of an inserted number", "checks", "if (joined) return fail(", "if (joined && false) return fail(", "NUM-03"),
  one("obligation: nobody signs the words of the author", "status", "return isOwnStatement(status) && !signed", "return false && !signed", "AUT-01", "AUT-02", "AUT-03", "AUT-04", "AUT-05", "AUT-07", "MOV-05", "MOV-06", "MRK-04", "MRK-05", "EXP-01", "EXP-02", "EXP-05", "EXP-06", "ABS-04", "ABS-05", "ABS-06", "ABS-07"),
  one("obligation: nobody signs a claim of absence", "status", 'result.label === "authorial" || (result.label === "verified" && version.content.kind === "absence")', 'result.label === "authorial"', "ABS-04", "ABS-05", "ABS-06", "ABS-07"),
  one("flags: a quotation that points back", "checks", 'pointsBack(content.evidence[0]?.quote ?? "")', "false", "QUO-08"),
  one("obligation: a quotation that the auditor disputes needs nobody", "status", 'verdict?.data.verdict === "fail" && !signed', "false", "QUO-07", "QUO-11"),
  one("obligation: a signature on a title covers the title alone", "status", 'if (version.slot === "body") return true;', "return true;", "AUT-09"),
  one("obligation: nobody has to read the title of the document", "status", "plan === undefined || view.titleRead ?", "plan !== undefined ?", "DOC-01"),
  one("D-KIND: a line may end in the middle of a sentence in front of a marker", "derive", "texts.findLast((text) => text)", "texts.at(-1)", "AUT-08"),
  one("D-KIND: a line holds any number of sentences", "derive", "> MOST_SENTENCES", "> Infinity", "PAR-09"),
  one("D-KIND: a bracket hides the end of a sentence in a topic", "derive", "[)\\\\]]* `", " `", "ABS-04"),
  one("D-NUM-RUN: every number was in a run", "checks", "at.length === 0 ?", "false ?", "EXP-02"),
  one("D-NUM-RUN: no number was in a run", "checks", "at.length === 0 ?", "true ?", "EXP-01"),
  one("D-NUM-RUN: a number that the agent has typed is a result", "checks", "isTyped(number, at[0]!) ?", "false ?", "EXP-03"),
  one("D-NUM-RUN: data of the agent are data like any other", "checks", "at.some(hadGuest) ?", "true ?", "EXP-04"),
  one("obligation: nobody is told that no data vouch for a number", "status", "if (!ownNumbers(status).every((own) => named.includes(own))) return false;", "", "EXP-03", "EXP-04"),

  // ---- quotations
  one("D-ANCHOR: an anchor that fits nowhere means the whole passage", "anchor", "if (places.length !== 1) return", "if (places.length === 0) return { ok: true, span: { start: 0, end: text.length } };\n  if (places.length !== 1) return", "QUO-01"),
  one("D-LINT-QUOTE", "lint", 'if (QUOTES.has(c)) add("quotation_mark");', 'if (QUOTES.has(c)) { /* nothing */ }', "QUO-02"),
  one("D-KIND: words around a quotation", "derive", "if (around.length === 0) return [];", "if (around.length >= 0) return [];", "QUO-03", "QUO-10"),
  one("D-ANCHOR: a quotation is a part of a sentence", "derive", 'if (node.t === "quote" && !view.isWhole(fragment, place.span)) {', "if (false) {", "QUO-04", "QUO-05"),
  one("D-ANCHOR: the record of a registry is quoted", "derive", 'if (node.t === "quote" && fragment.facts.access === "metadata") {', "if (false) {", "SRC-08"),
  one("a quotation, and what the list of evidence prints, is one unbroken stretch", "derive", "quote: slice(fragment.chars, place.span.start, place.span.end) }", 'quote: "start" in node.anchor ? `${node.anchor.start} ${node.anchor.end}` : slice(fragment.chars, place.span.start, place.span.end) }', "QUO-06", "QUO-09"),

  // ---- form of a line, moves
  one("D-KIND: whole sentences", "derive", "if (last && !ENDS.test(last)) return", "if (false) return", "AUT-06"),
  one("a signature covers one version", "view", "event.data.on === version.hash && event.data.version === version.version", "true", "AUT-07"),
  one("D-MOVE: same evidence", "checks", "return own > 0 ? fail(", "return own > Infinity ? fail(", "MOV-01", "MOV-02"),
  {
    rule: "D-MOVE: every writer begins at zero",
    edits: [
      { file: document("checks"), from: "/** What the model wrote and the checker had rejected before", to: "let present: unknown;\n/** What the model wrote and the checker had rejected before" },
      { file: document("checks"), from: 'content.kind === "paraphrase" && !isHuman(author))', to: 'content.kind === "paraphrase" && !isHuman(author) && JSON.stringify(author) === JSON.stringify(present))' },
      { file: document("checks"), from: 'if (content.kind !== "paraphrase" || isHuman(author)) return null;', to: 'if (content.kind !== "paraphrase" || isHuman(author)) return null;\n  present = author;' },
    ],
    red: ["MOV-13"],
  },
  host("audit: only the first writer is compared with the auditor", "verify/summary.ts", "new Set([...view.claims.values()].flatMap(", "new Set([...view.claims.values()].slice(0, 1).flatMap(", "MOV-14"),
  one("D-MOVE: number of attempts", "checks", "if (Math.max(total, repeated) >= view.policy.support.max_attempts_per_line) return", "if (false) return", "MOV-03", "MOV-04"),
  one("D-MOVE: the same words on other evidence", "checks", "Math.max(total, repeated) >=", "total >=", "MOV-04"),
  one("the verdict of the auditor belongs to one version", "verdicts", "jcs([version.content.kind,", "jcs([(version as ClaimVersion).hash, version.content.kind,", "MOV-10"),
  one("nobody says that the auditor had rejected another wording", "status", "(given?.settled && given.reworded)", "false", "MOV-15"),
  one("D-PREMISES: rejected premise", "label", 'if (premises.includes("rejected")) return { verdict: "fail", reason: "premise_rejected" };', "", "MOV-07"),
  one("D-PREMISES: revised premise", "label", 'if (premises.includes("revised")) return { verdict: "fail", reason: "premise_revised" };', "", "INF-02"),
  one("D-PREMISES: unverified premise", "label", 'premise.verdict !== "pass" ? unverified(premise.reason) : decision', "decision", "INF-01"),
  one("label: an inference needs a signature", "label", '{ label: "verified", by: "H" } : unverified();', '{ label: "verified", by: "H" } : { label: "verified", by: "D" };', "MOV-08", "INF-03"),
  one("label: an escalated claim counts as settled", "status", "result: label(input),", 'result: claim.state === "escalated" ? { label: "unverified" } : label(input),', "MOV-09"),
  one("glossary: anybody may extend it", "view", 'this.state.glossary.filter(({ actor }) => actor.kind === "human")', "this.state.glossary", "MOV-11"),
  one("builder: the question of the last plan is printed", "build", "\\\\author{}", "\\\\author{${tex([...view.state.plans.values()].at(-1)?.question ?? \"\")}}", "MOV-12"),

  one("builder: a refused title leaves nothing behind", "build", '${heading.clean ? "" : `\\\\section{Section ${n}}\\n`}', "", "DOC-04"),
  one("builder: what had failed and was withdrawn is not counted", "model", ".filter((version) => failuresOf(view, version).length > 0)", ".filter(() => false)", "DOC-05"),
  one("builder: one bibliography for the review and the manuscript", "build", "entries.filter(({ source }) => cited.has(source))", "entries", "SRC-17"),
  one("report: nobody names what was read and not cited", "model", "uncited: [true, false]", "uncited: ([] as boolean[])", "DOC-03"),

  // ---- absence
  one("D-KIND: searches of the web", "derive", "...searches.filter(({ web }) => web).map(", "...searches.filter(() => false).map(", "ABS-02"),
  one("D-KIND: searches without an answer", "derive", "...searches.filter(({ web, answered }) => !web && !answered).map(", "...searches.filter(() => false).map(", "ABS-02"),
  one("builder: registries that did not answer", "model", "${silent.size > 0 ? `;", "${silent.size > Infinity ? `;", "ABS-03"),
  one("builder: one sentence for all queries", "model", "jcs([tidy(query), filters])", '""', "ABS-09"),

  // ---- marks, labels and files
  one("D-GLYPH: marks in words", "lint", "MARKS.flatMap((shape) => [...text.matchAll(shape)])", "[...text.matchAll(/$^/g)]", "MRK-01", "MRK-07"),
  one("D-GLYPH: narrow spaces inside a word", "lint", "(NARROW.test(c) && isLetter(chars[i - 1]) && isLetter(chars[i + 1]))", "false", "NUM-11"),
  one("D-GLYPH: characters", "lint", "if (reason) found.push({ reason, start: i, end: i + 1 });", "", "MRK-01", "MRK-03"),
  one("escaping of TeX", "build", "const tex = (text: string): string => escapeLatex(text).tex;", "const tex = (text: string): string => (escapeLatex(text), text);", "MRK-02"),
  one("decisions count from anybody", "view", 'this.has(event) && event.actor.kind === "human" && "on" in event.data', 'this.has(event) && "on" in event.data', "MRK-05"),
  one("verdicts count from any model", "verdicts", 'actor.kind === "model" && actor.role === "auditor"', 'actor.kind === "model"', "MRK-05"),
  one("changed blocks are found", "build", "blockHash(body!) !== hash", "false", "MRK-06"),
  one("label: a missing audit is no obstacle", "label", 'if (input.auditor === "required") missing.push("M-SUPPORT-AUDIT");', "", "DOC-02", "MRK-05", "PAR-01", "NUM-08"),
  one("manuscript: claims that wait are in it", "status", 'result.label === "verified" || result.label === "authorial" ||', 'result.label === "verified" || result.label === "pending" || result.label === "authorial" ||', "DOC-02", "PAR-01", "PAR-04", "NUM-08"),
  one("label: the no of the auditor", "label", 'else if (auditorVerdict?.verdict === "fail") return rejected("M", auditorVerdict);', "", "DOC-02", "MOV-07", "PAR-01", "PAR-02", "PAR-03", "PAR-04", "PAR-05", "PAR-06", "PAR-08", "NUM-08", "NUM-09", "NUM-10", "NUM-12", "SRC-14"),

  host("audit: the question shows the passage without its neighbours", "verify/question.ts", "...beside(chars, { start, end }), about", 'before: "", after: "", about', "QUO-07", "QUO-11", "QUO-12", "QUO-13"),
  host("audit: the notes of a passage are left out", "verify/question.ts", "[after, ...notes].map(cut)", "[after].map(cut)", "QUO-13"),
  host("audit: a long note or table is taken for the paragraph on the next page", "verify/question.ts", "!BESIDE.test(text) && ", "", "QUO-12"),
  host("audit: the question shows the first work alone", "verify/question.ts", "    passages.push({", "    if (passages.length === 0) passages.push({", "SRC-14"),

  // ---- loop and tools of the host
  host("gate: a tool that does not exist is taken for another", "loop/gate.ts", "const tool = tools.get(invocation.tool);", "const tool = tools.get(invocation.tool) ?? tools.values().next().value;", "HST-01"),
  host("gate: arguments beside the schema are ignored", "loop/gate.ts", "if (!checked.ok) return", "if (false) return", "HST-02"),
  {
    // The gate and the kernel both ask for the plan, so it takes two breaks.
    rule: "gate and kernel: writing without a confirmed plan", red: ["HST-04"],
    edits: [{ file: "packages/host/src/loop/gate.ts", from: "if (!view.planConfirmed) return", to: "if (false) return" }, { file: document("commands"), from: "if (!this.view.planConfirmed) throw", to: "if (false) throw" }],
  },
  host("ws_write: files of the document", "tools/work/files.ts", "if (BUILT.test(path)) throw", "if (false) throw", "HST-03", "HST-08"),
  host("submit: open claims", "loop/tools.ts", "if (open.length > 0) throw", "if (false) throw", "HST-05", "HST-08"),
  // The schema of the tool and the gate both want a handle.
  {
    rule: "web_read, read: only handles", red: ["HST-09"],
    edits: [
      { file: "packages/host/src/tools/sources/web.ts", from: 'source: Type.Unsafe<Handle>({ ...Handle, description: "An s: handle of a page,', to: 'source: Type.Unsafe<Handle>({ type: "string", description: "An s: handle of a page,' },
      { file: "packages/host/src/loop/gate.ts", from: "if (!handle.startsWith(`${prefix}:`)) return", to: "if (false) return" },
      { file: "packages/host/src/loop/gate.ts", from: "if (view.resolve(handle as Handle, Infinity)?.read !== true) return", to: "if (false) return" },
    ],
  },
  one("text of the agent outside of the document: unbound facts are marked", "lint", "export function unboundMarks(text: string): Mark[] {", 'export function unboundMarks(text: string): Mark[] {\n  if (text !== "") return [];', "HST-06", "HST-10"),
  host("chat: unbound facts are marked", "loop/loop.ts", "marks: unboundMarks(text)", "marks: [] as ReturnType<typeof unboundMarks>", "HST-06"),
];

if (import.meta.main) {
  const wanted = BREAKS.filter(({ rule }) => rule.toLowerCase().includes((process.argv[2] ?? "").toLowerCase()));
  const copy = new Copy();
  const intact = copy.battery();
  if (intact.failed.length > 0 || intact.passed === 0) {
    console.error(`The battery does not pass on an unchanged copy, so nothing can be learned from breaking it:\n${intact.failed.join("\n") || intact.output}`);
    process.exit(2);
  }
  console.log(`unchanged copy: ${intact.passed} tests pass\n`);
  let survived = 0;
  for (const { rule, edits, red } of wanted) {
    let line: string;
    try {
      const undo = copy.edit(edits);
      const failed = new Set(copy.battery().failed.map(idOf));
      undo();
      const green = red.filter((id) => !failed.has(id));
      if (green.length > 0 || failed.size === 0) survived++;
      const others = [...failed].filter((id) => !red.includes(id));
      line = green.length > 0 ? `STILL GREEN ${green.join(" ")}` : `red ${red.join(" ")}${others.length > 0 ? `, also ${others.length} more` : ""}`;
    } catch (error) {
      survived++;
      line = `NOT BROKEN ${(error as Error).message.slice(0, 200)}`;
    }
    console.log(`${rule}\n  ${line}`);
  }
  console.log(`\n${wanted.length} rules broken, ${survived} without the red that was expected`);
  process.exit(survived === 0 ? 0 : 1);
}
