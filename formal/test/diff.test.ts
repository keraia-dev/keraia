// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { describe, test } from "node:test";
import { GENESIS, jcs } from "../../packages/kernel/src/core/index.ts";
import { glossary, hashOf } from "../../packages/kernel/test/support/events.ts";
import type { LedgerEvent, Sha256 } from "../../packages/schema/src/index.ts";
import { type Operation, Random, type Report, askModel, compare, search } from "../diff/harness.ts";
import { KNOWN, type Known } from "../diff/known.ts";
import { answerRead } from "../diff/ledger.ts";
import { operations } from "../diff/operations.ts";
import type { Mistake } from "./support/mistake.ts";

const operation = (name: string): Operation => operations.find((op) => op.name === name)!;
const casesFor = (op: string): number => (op === "claim.label" || op.startsWith("registry.") ? 5000 : 1500);
const reports = new Map<string, Report>();
const reportOf = (name: string): Report => {
  if (!reports.has(name)) reports.set(name, compare(operation(name), { cases: casesFor(name), seed: 1 }));
  return reports.get(name)!;
};

describe("kernel and model", () => {
  for (const { name } of operations) {
    test(`agree on ${name}, and every kind of outcome occurs`, () => {
      const { mismatches, missing } = reportOf(name);
      assert.deepEqual(mismatches.slice(0, 3), [], `${mismatches.length} mismatches`);
      assert.deepEqual(missing, []);
    });
  }
});

// Each entry of known.ts fails here until the kernel is mended. The test above is strict about everything else.
describe("the kernel keeps the rules about", () => {
  for (const { name, ops, what } of KNOWN) {
    test(name, { todo: what }, () => assert.deepEqual(ops.flatMap((op) => (reportOf(op).known[name] ?? []).map((mismatch) => mismatch.case.id)), []));
  }

  test("the numbers of a command", () => {
    let prev: Sha256 = GENESIS;
    const events = [0, 1].map((seq) => {
      const command = { key: "k".repeat(16), fingerprint: `hmac-sha256:${"0".repeat(64)}` as const, index: seq, count: 1 };
      const event = { v: 1, seq, prev, hash: prev, id: `01JE${String(seq).padStart(22, "0")}`, ts: "2026-12-03T00:00:00.000Z", doc: null, ...glossary("a"), command } as LedgerEvent;
      prev = hashOf(event);
      return { ...event, hash: prev };
    });
    const file = Buffer.from(events.map((event) => `${jcs(event)}\n`).join("")).toString("hex");
    const answer = askModel([{ id: "1", op: "ledger.read", in: { file, stubs: false } }]).get("1");
    assert.deepEqual(answer, { ok: false });
    assert.deepEqual(answerRead({ file, stubs: false }), answer);
  });
});

test("another seed makes other cases, and the number of a case makes it alone", () => {
  // Every case differs here, so the report names all of them.
  const made = (cases: number, seed: number) => compare({ ...operation("jcs"), kernel: () => "other" }, { cases, seed }).mismatches.map((mismatch) => mismatch.case);
  const all = [1, 2, 11].flatMap((seed) => made(400, seed));
  assert.equal(new Set(all.map(({ id }) => id)).size, 1200);
  assert.deepEqual(made(1, Number(all[700]!.id.slice("jcs-".length))), [all[700]]);
});

test("a search makes the same cases as one long run, and ends with the first round that shows a mismatch", () => {
  const op = operation("jcs");
  const all = compare({ ...op, kernel: () => "other" }, { cases: 1600, seed: 1 }).mismatches.map((mismatch) => ({ id: mismatch.case.id, input: JSON.stringify(mismatch.case.in) }));
  const onlyCase = (from: number) => all.find(({ input }, i) => i >= from && all.filter((one) => one.input === input).length === 1)!;
  const [early, late] = [onlyCase(0), onlyCase(1100)];
  const { mismatches, cases } = search({ ...op, kernel: (input) => (JSON.stringify(input) === late.input ? "other" : op.kernel(input)) }, { cases: 5000, seed: 1 });
  assert.deepEqual([mismatches[0]?.case.id, cases], [late.id, 1500]);
  // What occurred in an earlier round did occur.
  const { missing, cases: whole } = search({ ...op, outcomes: ["early"], outcome: (_, input) => (JSON.stringify(input) === early.input ? "early" : "later") }, { cases: 1600, seed: 1 });
  assert.deepEqual([missing, whole], [[], 1600]);
});

test("an operation does not count the same case over and over", () => {
  for (const { name, cases = 300, generate } of operations) {
    const random = new Random(1);
    const different = new Set(Array.from({ length: cases }, () => JSON.stringify(generate(new Random(random.int(0, 2 ** 32 - 1))))));
    assert.ok(different.size > cases / 2, `${name}: ${different.size} of ${cases}`);
  }
});

test("a known difference is explained only by the answer that the model gives to the case as the kernel misreads it", () => {
  const blind: Known = { name: "blind", ops: ["jcs"], what: "sees null everywhere", misread: () => [{ value: null }] };
  const answering = (answer: string) => compare({ ...operation("jcs"), kernel: () => answer }, { cases: 20, seed: 1 }, [blind]);
  const { mismatches, known } = answering("null");
  assert.equal(mismatches.length, 0);
  assert.ok(known["blind"]!.length > 10);
  assert.ok(answering("nil").mismatches.length > 10);
  assert.deepEqual(answering("nil").known, {});
});

test("a kernel that breaks down differs from the model, and so does a case that nobody could make", () => {
  const op = operation("jcs");
  const fail = () => { throw new Error("out of order"); };
  assert.equal(compare({ ...op, kernel: fail }, { cases: 3, seed: 1 }).mismatches.length, 3);
  assert.equal(compare({ ...op, generate: fail }, { cases: 3, seed: 1 }).mismatches.length, 3);
});

test("an operation whose generator never reaches an outcome is reported", () => {
  assert.deepEqual(compare({ ...operation("jcs"), generate: () => ({ value: 1 }) }, { cases: 5, seed: 1 }).missing, ["refused"]);
});

/** One mistake in the source of the kernel each; the comparison has to notice every one. */
const MISTAKES: readonly [mistake: string, op: string, Mistake][] = [
  ["hashes with another function", "sha256", { file: "core/hash.ts", from: 'hash("sha256", data, "hex")', to: 'hash("sha512-256", data, "hex")' }],
  ["leaves the keys of an object as they come", "jcs", { file: "core/jcs.ts", from: "keys.sort();", to: ";" }],
  ["sorts keys by code points", "jcs", { file: "core/jcs.ts", from: "keys.sort();", to: 'keys.sort((a, b) => { const points = (text: string) => [...text].map((c) => c.codePointAt(0)!.toString(16).padStart(6, "0")).join(); return points(a) < points(b) ? -1 : 1; });' }],
  ["writes integers that other languages round", "jcs", { file: "core/jcs.ts", from: "Number.isSafeInteger(value)", to: "Number.isInteger(value)" }],
  ["takes the hash of a stub on trust", "ledger.read", { file: "core/chain.ts", from: "headerHash(stub) !== stub.hash", to: "false" }],
  ["accepts another spelling of a line", "ledger.read", { file: "core/chain.ts", from: "canonical !== text", to: "false" }],
  ["accepts another spelling of a stub", "ledger.read", { file: "core/chain.ts", from: "jcs(stub) !== text", to: "false" }],
  ["reads bytes that are no UTF-8", "ledger.read", { file: "core/chain.ts", from: "fatal: true", to: "fatal: false" }],
  ["skips a byte order mark", "ledger.read", { file: "core/chain.ts", from: "ignoreBOM: true", to: "ignoreBOM: false" }],
  ["overlooks a gap in the numbers", "ledger.read", { file: "core/chain.ts", from: "item.seq !== line", to: "false" }],
  ["overlooks a missing line", "ledger.read", { file: "core/chain.ts", from: "item.prev !== this.#prev", to: "false" }],
  ["overlooks a missing last line feed", "ledger.read", { file: "core/chain.ts", from: "this.end < size", to: "false" }],
  ["overlooks that a command lost its last event", "ledger.read", { file: "core/chain.ts", from: "whole.count < items.length", to: "false" }],
  ["lets one command interrupt another", "ledger.read", { file: "core/chain.ts", from: "(!continues && first <= batch.last) || ", to: "" }],
  ["mixes commands with different keys", "ledger.read", { file: "core/chain.ts", from: " && command.key === batch.key", to: "" }],
  ["mixes commands with different contents", "ledger.read", { file: "core/chain.ts", from: " && command.fingerprint === batch.fingerprint", to: "" }],
  ["leaves the session out of an event", "ledger.seal", { file: "core/chain.ts", from: '`,"session":"${session}"`', to: '""' }],
  ["puts another digest into a stub", "ledger.redact", { file: "core/chain.ts", from: "body: sealEvent(event).body", to: "body: hash" }],

  ["counts only places that do not overlap", "anchor.locate", { file: "document/anchor.ts", from: "found.push(i);", to: "(found.push(i), i += part.length - 1);" }],
  ["takes the first place of several", "anchor.locate", { file: "document/anchor.ts", from: "places.length !== 1", to: "places.length === 0" }],
  ["cuts words in two", "anchor.locate", { file: "document/anchor.ts", from: "insideWord(text, span.start) || insideWord(text, span.end)", to: "false" }],
  ["looks for the end in front of the start", "anchor.locate", { file: "document/anchor.ts", from: "occurrences(chars, last, to)", to: "occurrences(chars, last)" }],
  ["takes `\\s` for whitespace", "anchor.locate", { file: "document/fold.ts", from: "SPACES.has(c)", to: "/\\s/.test(c)" }],
  ["counts the length of an anchor in UTF-16 units", "anchor.locate", { file: "document/anchor.ts", from: "part.length < MIN_CHARS", to: 'part.join("").length < MIN_CHARS' }],
  ["has a piece in its table that could join the next letter", "latex.table", { file: "document/latex.ts", from: "table.set(c, `${command}{}`)", to: "table.set(c, command)" }],
  ["leaves the dot on an i under a mark that has no character of its own", "latex.escape", { file: "document/latex.ts", from: 'base === "i" || base === "j" ? `\\\\${base}` : base', to: "base" }],
  ["leaves a backslash as it is", "latex.escape", { file: "document/latex.ts", from: "piece ??= UNICODE_LATEX.get(c);", to: 'piece ??= c === "\\\\" ? c : UNICODE_LATEX.get(c);' }],
  ["does not keep ligatures apart", "latex.escape", { file: "document/latex.ts", from: 'tex += "{\\\\kern0pt}";', to: ";" }],
  ["drops an accent", "latex.escape", { file: "document/latex.ts", from: "if (marks.length > 0) piece = accented(c, marks)!;", to: "" }],
  ["leaves braces to BibTeX", "latex.escape", { file: "document/latex.ts", from: "wrap && /^[{}]$/.test(c)", to: "false" }],

  ["forgets where a grandparent was left", "history.has", { file: "document/view.ts", from: "Math.min(limit, place.seq)", to: "place.seq" }],
  ["leaves out the event that was branched from", "history.has", { file: "document/view.ts", from: "seq <= (this.#lineage.get(session) ?? -1)", to: "seq < (this.#lineage.get(session) ?? -1)" }],
  ["lets a branch continue something else", "history.has", { file: "document/state.ts", from: "...(parent && { parent }), ...(asker", to: "...((data.continues ?? parent) && { parent: data.continues ?? parent }), ...(asker" }],
  ["lets a session cite what another branch has read", "claim.derive", { file: "document/view.ts", from: "issue.seq < seq && this.has(issue)", to: "issue.seq < seq" }],
  ["lets a source be read after the claim", "claim.derive", { file: "document/view.ts", from: "issue.seq < seq && this.has(issue)", to: "this.has(issue)" }],
  ["counts offsets from the start of the fragment", "claim.derive", { file: "document/derive.ts", from: "start: start + place.span.start, end: start + place.span.end", to: "start: place.span.start, end: place.span.end" }],
  ["records the words of the anchor and not those of the source", "claim.derive", { file: "document/derive.ts", from: "quote: slice(fragment.chars, place.span.start, place.span.end)", to: 'quote: tidy("exact" in node.anchor ? node.anchor.exact : node.anchor.start)' }],
  ["lets a later search take the place of the one that a claim names", "claim.derive", { file: "document/state.ts", from: "if (!state.traces.has(event.data.trace)) state.traces.set", to: "state.traces.set" }],
  ["quotes a piece of a sentence", "claim.derive", { file: "document/derive.ts", from: 'node.t === "quote" && !view.isWhole(fragment, place.span)', to: "false" }],
  ["takes a search of the web for one of registries", "claim.derive", { file: "document/derive.ts", from: "search.registries.some(", to: "search.registries.every(" }],
  ["lets an outage show that something is absent", "claim.derive", { file: "document/derive.ts", from: "answered: search.results.length > 0", to: "answered: true" }],
  ["cites a fragment of bytes that nobody stored", "claim.derive", { file: "document/state.ts", from: "[state.snapshots.get(snapshot), state.texts.get(text)]", to: '[state.snapshots.get(snapshot) ?? ({ source: "doi:10.1000/x", origin: "oa:test", access: "full_text", hidden: false } as const), state.texts.get(text)]' }],
  ["names the work that the same file was stored as later", "claim.derive", { file: "document/view.ts", from: "this.canonical(fragment.facts.source)", to: "this.canonical(this.state.snapshots.get(fragment.snapshot)!.source)" }],

  ["does not compare a repeated check with the record", "ledger.check", { file: "document/replay.ts", from: "again.verdict !== data.verdict || again.reason !== reason || ", to: "" }],
  ["does not compare a claim with its line", "ledger.check", { file: "document/checks.ts", from: "return jcs({ ...derived, evidence }) === jcs(recorded);", to: "return true;" }],
  ["does not compare words with the anchor when the text is not at hand", "ledger.check", { file: "document/derive.ts", from: "text === tidy(anchor.exact)", to: "true" }],
  ["compares only one end of the words with the anchor when the text is not at hand", "ledger.check", { file: "document/derive.ts", from: "text.startsWith(tidy(anchor.start)) && text", to: "text.startsWith(tidy(anchor.start)) || text" }],
  ["does not compare words with their place when the text is not at hand", "ledger.check", { file: "document/derive.ts", from: "[...quote].length !== span.end - span.start", to: "false" }],
  ["lets a quotation leave its fragment", "ledger.check", { file: "document/derive.ts", from: "span.start < start || span.end > end || ", to: "" }],
  ["takes the text of one article for that of another", "ledger.check", { file: "document/replay.ts", from: " || !extracted.has(`${data.snapshot} ${data.text}`)", to: "" }],
  ["counts a claim without a session as one of every session", "ledger.check", { file: "document/view.ts", from: '(event.session === undefined && (event.type === "claim.asserted" || event.type === "claim.revised"))', to: "false" }],
  ["lets a claim rest on what was recorded after it", "ledger.check", { file: "document/derive.ts", from: "recorded && recorded.seq < seq", to: "recorded" }],
  ["says that it compared a text that it does not have", "ledger.check", { file: "document/replay.ts", from: 'if (again.reason === "text_unavailable") return { result: "open" };', to: 'if (again.reason === "text_unavailable") return { result: "same" };' }],
  ["lets a text that is missing excuse an anchor that is wrong", "ledger.check", { file: "document/checks.ts", from: 'failure?.verdict === "fail"', to: "false" }],
  ["forgives an anchor that fits nowhere or twice if a place is recorded", "ledger.check", { file: "document/derive.ts", from: 'anchors.set(id, { code: "D-ANCHOR", verdict: "fail", reason: place.reason });', to: "" }],
  ["lets a citation rest on a place without words", "ledger.check", { file: "document/derive.ts", from: "if (quote === undefined || (kind", to: "if (quote === undefined) return false; if ((kind" }],

  ["does not ask for a missing check", "claim.label", { file: "document/label.ts", from: "REQUIRED_CHECKS[kind].filter((code) => !checks[code])", to: "[]" }],
  ["overlooks that a person rejected the claim", "claim.label", { file: "document/label.ts", from: 'if (decision === "reject") return rejected("H");', to: "" }],
  ["lets one decision lift every check of a source", "claim.label", { file: "document/label.ts", from: "source.overrides.includes(code)", to: "source.overrides.length > 0" }],
  ["lets a paraphrase rest on a title", "claim.label", { file: "document/label.ts", from: "else if (poor) base = unverified(poor);", to: "" }],
  ["builds on premises that are younger than the inference", "document.labels", { file: "document/status.ts", from: "premise.current.seq >= version.seq", to: "false" }],
  ["counts a deterministic check that a model recorded", "document.labels", { file: "document/view.ts", from: '(actor.kind === "kernel" && !(OF_GLOSSARY', to: "(true && !(OF_GLOSSARY" }],
  ["counts a check of a source that a model recorded", "document.labels", { file: "document/view.ts", from: 'event.actor.kind !== "kernel" || event.data.code !== code', to: "event.data.code !== code" }],
  ["forgets a signature when a check of a source is lifted later", "document.labels", { file: "document/status.ts", from: ' !== "override")?.data', to: ' !== "")?.data' }],
  ["lets a registry that knows nothing undo a retraction", "document.labels", { file: "document/view.ts", from: 'if (last && isRetraction(last) && !isRetraction(event) && !("reinstated" in event.data)) continue;', to: "" }],
  ["counts numbers that were checked with another glossary", "document.labels", { file: "document/view.ts", from: "!(OF_GLOSSARY.has(data.code) && seq < this.#glossaryChanged) && ", to: "" }],
  ["counts numbers that were checked before the last change of the glossary", "document.labels", { file: "document/view.ts", from: "this.#glossaryChanges().at(-1)?.seq", to: "this.#glossaryChanges().at(0)?.seq" }],
  ["counts checks that were made under another policy", "document.labels", { file: "document/view.ts", from: " && !(OF_POLICY.has(data.code) && this.#policyOf(session!) !== this.policyHash)", to: "" }],
  ["counts the decision of a model", "document.labels", { file: "document/view.ts", from: 'event.actor.kind === "human" && "on" in event.data', to: '"on" in event.data' }],
  ["counts a decision about another wording", "document.labels", { file: "document/view.ts", from: "event.data.on === version.hash && ", to: "" }],
  ["counts checks that name no session", "document.labels", { file: "document/view.ts", from: "event.session !== undefined && this.has(event)", to: "this.has(event)" }],
  ["counts the checks of another branch", "document.labels", { file: "document/view.ts", from: "event.session !== undefined && this.has(event)", to: "event.session !== undefined" }],
  ["lifts a result that the person never saw", "document.labels", { file: "document/status.ts", from: "sameOutcome(checks[data.check], data.observed)", to: "true" }],
  ["counts the verdict of an auditor who was replaced", "document.labels", { file: "document/verdicts.ts", from: "firstVerdicts(answers).get(verifierOf(last))", to: "[...firstVerdicts(answers).values()][0]" }],
  ["counts the verdict of the model that wrote the claim", "document.labels", { file: "document/verdicts.ts", from: ' && actor.role === "auditor"', to: "" }],
  ["asks the auditor until the answer pleases", "document.labels", { file: "document/verdicts.ts", from: "if (!earlier || isTechnical(earlier)) found.set(verifier, event);", to: "found.set(verifier, event);" }],
  ["counts a verdict that was given outside of an audit", "document.labels", { file: "document/verdicts.ts", from: " && audits.some(({ from, to }) => from < seq && seq < to)", to: "" }],
  ["counts the audit of another auditor", "document.labels", { file: "document/verdicts.ts", from: " && identity(event.data.auditor) === identity(view.auditor)", to: "" }],
  ["counts a pass before the audit is over", "document.labels", { file: "document/verdicts.ts", from: "settled: audits.some(({ to, completed }) => completed && to > event.seq),", to: "settled: true," }],
  ["overlooks that a preprint was merged into its article", "document.labels", { file: "document/view.ts", from: "source = next;", to: "" }],

  ["takes silence for a no", "registry.identity", { file: "registry/identity.ts", from: "silence ??= more.silence;", to: ";" }],
  ["forgets that a record which OpenAlex named is not at hand", "registry.identity", { file: "registry/identity.ts", from: "silence ??= record?.silence;", to: "" }],
  ["compares the work that OpenAlex only named", "registry.identity", { file: "registry/identity.ts", from: "return record?.works ?? [];", to: "return [work];" }],
  ["fails an entry because one registry has its authors in another order", "registry.identity", { file: "registry/identity.ts", from: "isReordered(one) && !isAgreed", to: "false" }],
  ["believes OpenAlex and Crossref that the authors stand in another order", "registry.identity", { file: "registry/identity.ts", from: 'a.registry === "dblp" && lists', to: "lists" }],
  ["believes two registries of which each has the authors in an order of its own", "registry.identity", { file: "registry/identity.ts", from: ' && compareAuthors(a.authors, false, b.authors, true).status === "same"', to: "" }],
  ["believes DBLP and arXiv, from which DBLP copies, that the authors stand in another order", "registry.identity", { file: "registry/identity.ts", from: '!b.ids.some((id) => id.startsWith("arxiv:")) && ', to: "" }],
  ["takes any `Editorial` by a namesake for the one that is cited", "registry.identity", { file: "registry/identity.ts", from: 'isVague && one.fit === "match"', to: "false" }],
  ["wants the place of a thesis with a short title to agree", "registry.identity", { file: "registry/identity.ts", from: '!["book", "thesis", "report"].includes(claim.kind)', to: "true" }],
  ["waits for an answer although it asked nobody", "registry.identity", { file: "registry/identity.ts", from: "    if (inquiry.open.length > 0) return { outcome: PENDING, comparisons };", to: "    return { outcome: PENDING, comparisons };" }],
  ["takes a paper of the same people from another decade for the work under a new title", "registry.identity", { file: "registry/identity.ts", from: ' && disagreement.year !== "far"', to: "" }],
  ["says that a work does not exist before it looked for half of the title", "registry.identity", { file: "registry/identity.ts", from: "[...registries, ...registries].entries()", to: "registries.entries()" }],
  ["asks only DBLP for half of the title", "registry.identity", { file: "registry/identity.ts", from: 'registry === "crossref" || (registry === "dblp" && author === undefined)', to: 'registry !== "dblp" || author === undefined' }],
  ["asks for half of the title although it has something like all of it", "registry.identity", { file: "registry/identity.ts", from: "if (isAgain && comparisons.length > 0) break;", to: "" }],
  ["narrows a list of OpenAlex by a surname that can be spelt in two ways", "registry.identity", { file: "registry/identity.ts", from: ' || (registry !== "dblp" && hasApostrophe(claim))', to: "" }],
  ["does not ask arXiv for a preprint", "registry.identity", { file: "registry/identity.ts", from: '["dblp", "openalex", "arxiv", "crossref"]', to: "[...EVERYWHERE]" }],
  ["trusts a copy that only OpenAlex has before it asked everybody", "registry.identity", { file: "registry/identity.ts", from: "flags.length === 0 && !isCopy", to: "flags.length === 0" }],
  ["is content with a copy while somebody is silent about the article", "registry.identity", { file: "registry/identity.ts", from: "isCopy && silence ? unsure(silence) : outcome", to: "outcome" }],
  ["forgets that nobody said what a preprint was called at first", "registry.identity", { file: "registry/identity.ts", from: "if (answer.silence !== undefined) return { state: \"silent\", reason: answer.silence };", to: "" }],
  ["needs the word of OpenAlex where DBLP has all papers", "registry.identity", { file: "registry/identity.ts", from: 'isIndexedByDblp(claim.venue ?? "") ? ["dblp", "crossref"] : registries', to: "registries" }],
  ["does not need the word of OpenAlex anywhere", "registry.identity", { file: "registry/identity.ts", from: 'isIndexedByDblp(claim.venue ?? "") ? ["dblp", "crossref"] : registries', to: '["dblp", "crossref"]' }],
  ["says that a work does not exist although nobody knows its journal", "registry.identity", { file: "registry/identity.ts", from: "if (!journals?.names.some((journal) => isJournal(journal, claim.venue!))) return unknown;", to: "" }],
  ["forgets that nobody said whether there is such a journal", "registry.identity", { file: "registry/identity.ts", from: "if (journals?.silence) return { outcome: unsure(journals.silence), ...seen };", to: "" }],
  ["doubts a conference because OpenAlex does not have its name", "registry.identity", { file: "registry/identity.ts", from: " && !isIndexedByDblp(claim.venue)", to: "" }],
  ["takes the first half of the title for all of it", "registry.identity", { file: "registry/identity.ts", from: "words.slice(middle)]", to: "words.slice(0, middle)]" }],
  ["forgets that DBLP was silent about half of the title", "registry.identity", { file: "registry/identity.ts", from: "...(silence && { silence })", to: "" }],
  ["takes a DOI that is missing in the answer of doi.org for a known one", "registry.identity", { file: "registry/inquiry.ts", from: 'agency === undefined ? { state: "silent", reason: answer.silence ?? "registry_unavailable" } : ', to: "" }],
  ["takes a record that was cut off for one that does not exist", "registry.identity", { file: "registry/inquiry.ts", from: 'answer.complete ? { state: "absent" }', to: 'true ? { state: "absent" }' }],
  ["takes a list that is cut off for a complete one", "registry.identity", { file: "registry/identity.ts", from: 'search.isCut ? { ...search, silence: "ambiguous_match" } : search', to: "search" }],
  ["calls a DOI unknown because its agency has no record to show", "registry.identity", { file: "registry/identity.ts", from: '{ state: "silent", reason: agency.state === "silent" ? agency.reason : csl?.silence ?? "no_independent_record" }', to: '{ state: "absent" }' }],
  ["does not follow a DOI that a journal gave up when it moved", "registry.identity", { file: "registry/identity.ts", from: "registries.length === 1 && !hasMoved ? aliasOf(inquiry, doi) : undefined", to: "undefined as ReturnType<typeof aliasOf> | undefined" }],
  ["takes any two records for forms of one work", "registry.identity", { file: "registry/identity.ts", from: "return ids(a).some((id) => ids(b).includes(id));", to: "return true;" }],
  ["takes a preprint with a new title and its article for two works", "registry.identity", { file: "registry/identity.ts", from: ' && !all.some(({ fit, work }) => fit === "match" && isOneWork(work, one.work))', to: "" }],
  ["takes a work of other people for the same one because of its title", "registry.identity", { file: "registry/identity.ts", from: ' && compareAuthors(a.authors, false, b.authors, b.authorsComplete).status === "same"', to: "" }],
  ["fails an entry although one of the records may be the work", "registry.identity", { file: "registry/identity.ts", from: 'comparisons.some(({ fit }) => fit === "unconfirmed")', to: "false" }],
  ["takes a paper with the same title in another venue for the work", "registry.identity", { file: "registry/identity.ts", from: 'venue !== "same" || ', to: "" }],
  ["convicts a paper of one author by its year although it need not be the same", "registry.identity", { file: "registry/identity.ts", from: ' && claim.authors.length > 1;', to: ";" }],
  ["convicts a paper by its year although only some of the authors are known", "registry.identity", { file: "registry/identity.ts", from: 'authors.status === "same" && claim.authors.length > 1', to: "claim.authors.length > 1" }],
  ["narrows a list by a part of a surname that others share", "registry.identity", { file: "registry/identity.ts", from: "wordsOf(first.family).at(-1)", to: "wordsOf(first.family)[0]" }],
  ["does not ask for the first version of a preprint that only its title led to", "registry.identity", { file: "registry/identity.ts", from: "preprint && earlierVersion(claim, preprint, inquiry)", to: "undefined as Comparison | Lookup | undefined" }],
  ["looks only at the title of a first version", "registry.identity", { file: "registry/identity.ts", from: "{ ...earlier, years: work.years }", to: "{ ...work, titles: earlier.titles }" }],
  ["judges an article by the year of its first version", "registry.identity", { file: "registry/identity.ts", from: "{ ...earlier, years: work.years }", to: "earlier" }],
  ["does not know that a preprint may have had other authors", "registry.identity", { file: "registry/identity.ts", from: 'fit === "authors" || (["title", "other"]', to: '(["title", "other"]' }],
  ["takes two identifiers without a title for those of one work", "registry.identity", { file: "registry/identity.ts", from: '(isSplit ? "ambiguous_match" : undefined)', to: "undefined" }],
  ["lets any record of the title confirm an identifier under which there is a similar one", "registry.identity", { file: "registry/identity.ts", from: 'disagreement.title.status !== "close" || isLinked(work, disagreement.work)', to: "true" }],
  ["takes any preprint with the title for that of the article", "registry.identity", { file: "registry/identity.ts", from: "preprint && isLinked(preprint.work, article.work)", to: "preprint" }],
  ["does not know that two preprints on arXiv are two works", "registry.identity", { file: "registry/identity.ts", from: '(areBothOnArxiv && has(work, "arxiv:")) || ', to: "" }],
  ["judges only the first identifier that disagrees", "registry.identity", { file: "registry/identity.ts", from: "disagreements.map((disagreement)", to: "disagreements.slice(0, 1).map((disagreement)" }],
  ["forgets that nobody answered for one identifier because another one disagrees", "registry.identity", { file: "registry/identity.ts", from: "(doubt ? { outcome: unsure(doubt), ...seen } : judged[0]!)", to: "judged[0]!" }],
  ["takes a list for half of a title for complete that was cut off", "registry.identity", { file: "registry/identity.ts", from: 'half.isCut ? "ambiguous_match" : half.silence', to: "half.silence" }],
  ["doubts two identifiers without a title although a registry links them", "registry.identity", { file: "registry/identity.ts", from: "!isLinked(work, matched[0]!.work) && !isOneTitle(work.titles[0], matched[0]!.work.titles)", to: "!isOneTitle(work.titles[0], matched[0]!.work.titles)" }],
  ["takes the DOI of the second part for that of the first", "registry.identity", { file: "registry/identity.ts", from: 'disagreement.fit !== "other" && !isSibling', to: 'disagreement.fit !== "other"' }],
  ["convicts a paper because the DOI is that of its volume", "registry.identity", { file: "registry/identity.ts", from: "known.filter((one) => !isVolume(one))", to: "known" }],
  ["convicts a book because the DOI is that of a chapter", "registry.identity", { file: "registry/identity.ts", from: ' || (claim.kind === "book" && isOneTitle(claim.title, work.venues))', to: "" }],
  ["takes all of an address for the DOI in it", "registry.identity", { file: "registry/identity.ts", from: 'return found.state !== "known" || found.agency !== null;', to: "return true;" }],
  ["takes every DOI in a note for that of the work", "registry.identity", { file: "registry/identity.ts", from: 'return found.state === "found" && trusting(compareWork(claim, found.work)).fit === "match";', to: 'return found.state === "found";' }],
  ["calls a DOI unknown under which a registry has a record", "registry.identity", { file: "registry/identity.ts", from: 'isKnown ? unsure("registries_disagree") : ', to: "" }],
  ["looks only at the preprint where the article is cited", "registry.retraction", { file: "registry/status.ts", from: "articleOf(named, others, inquiry, claim);", to: "{} as ReturnType<typeof articleOf>;" }],
  ["forgets that nobody could look up the article", "registry.retraction", { file: "registry/status.ts", from: "silence ??= unread;", to: "" }],
  ["forgets a gap as soon as it has one record", "registry.retraction", { file: "registry/status.ts", from: "works.length > 0 ? !doubted : ", to: "works.length === 0 && " }],
  ["does not look for the article among the forms that OpenAlex has", "registry.retraction", { file: "registry/status.ts", from: "[own, merged].flatMap", to: "[own].flatMap" }],
  ["does not look for the article where the record of the preprint leads", "registry.retraction", { file: "registry/status.ts", from: "[own, merged].flatMap", to: "[merged].flatMap" }],
  ["does not follow a link to the published form", "registry.retraction", { file: "registry/status.ts", from: "[...lookup.work.published, ...lookup.work.ids]", to: "lookup.work.ids" }],
  ["looks for an article although the record names the journal itself", "registry.retraction", { file: "registry/status.ts", from: " || isThere(own.work)", to: "" }],
  ["takes any article in the journal for the one that is cited", "registry.retraction", { file: "registry/status.ts", from: " && isForm(own.work, found.work)", to: "" }],
  ["does not know an article that got a new title", "registry.retraction", { file: "registry/status.ts", from: '|| !["different", "unknown"].includes(compareAuthors(preprint.authors, false, article.authors, article.authorsComplete).status)', to: "" }],
  ["knows an article only by its people", "registry.retraction", { file: "registry/status.ts", from: '!["different", "unknown"].includes(compareTitles(preprint.titles[0], article.titles).status)', to: "false" }],
  ["takes silence for an empty answer", "registry.retraction", { file: "registry/inquiry.ts", from: 'if (answer.silence !== undefined) return { state: "silent", reason: answer.silence };', to: "" }],
  ["does not look at the record that OpenAlex has under a key of its own", "registry.retraction", { file: "registry/status.ts", from: '[named, ...others].find((id) => id.startsWith("openalex:"))', to: "undefined as SourceId | undefined" }],
  ["lets OpenAlex alone retract a work", "registry.retraction", { file: "registry/status.ts", from: 'verdict: over ? "fail"', to: 'verdict: over || disputed ? "fail"' }],
  ["lets one record without notices hide the retraction in another", "registry.retraction", { file: "registry/status.ts", from: "works.some(({ notices }) => isOver(notices))", to: "works.every(({ notices }) => isOver(notices))" }],
  ["does not know a work by its title if a registry has one of the people wrong", "registry.retraction", { file: "registry/status.ts", from: ' || (fit === "authors" && authors.status === "mismatch")', to: "" }],
  ["takes the record of a namesake for one of the work", "registry.retraction", { file: "registry/status.ts", from: ' && authors.status === "mismatch")', to: ")" }],
  ["counts a retraction that was taken back later", "registry.retraction", { file: "registry/status.ts", from: ".sort().at(-1);", to: ".sort().at(0);" }],
  ["does not know a DOI that OpenAlex only covers", "registry.retraction", { file: "registry/inquiry.ts", from: " ?? answer.works.find(({ covers }) => covers?.includes(id!))", to: "" }],
  ["does not say that a retraction was taken back", "registry.retraction", { file: "registry/status.ts", from: 'has("reinstated") && { reinstated: true }', to: "false" }],
  ["takes the notice on an article for one on its preprint", "registry.retraction", { file: "registry/status.ts", from: "doubted = !isOther && ", to: "doubted = " }],
];

describe("the comparison notices a kernel that", { concurrency: 2 }, () => {
  for (const [mistake, op, change] of MISTAKES) {
    test(mistake, async () => {
      const { status, output } = await run(op, change);
      assert.equal(status, 1, output);
      assert.match(output, new RegExp(`^FAIL ${op.replace(".", "\\.")}: \\d+ cases, [1-9]`, "m"));
    });
  }
});

/** `diff/run.ts` in a process of its own, with this mistake in the kernel that it loads. Most of them show at once, the rarest once in a few thousand cases. */
function run(op: string, mistake: Mistake): Promise<{ status: number | null; output: string }> {
  const args = ["--import", join(import.meta.dirname, "support/mistake.ts"), join(import.meta.dirname, "../diff/run.ts"), "--op", op, "--search", "--cases", "20000"];
  const child = spawn(process.execPath, args, { env: { ...process.env, KERAIA_MISTAKE: JSON.stringify(mistake) } });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (part: string) => { output += part; });
  return new Promise((resolve, reject) => { child.on("error", reject).on("close", (status) => resolve({ status, output })); });
}
