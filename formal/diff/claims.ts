// SPDX-License-Identifier: AGPL-3.0-only

// Histories and evidence: `packages/kernel/src/document/{view,derive,checks,replay}.ts` against
// `Keraia/Model/{History,Claim}.lean`.

import type { Anchor, Evidence, TextStructure, Ulid } from "../../packages/schema/src/index.ts";
import { HandleError, foldEvents } from "../../packages/kernel/src/core/index.ts";
import { checkAlgorithm, checkClaim } from "../../packages/kernel/src/document/checks.ts";
import { parseLine } from "../../packages/kernel/src/document/cm.ts";
import { deriveClaim, lineOf } from "../../packages/kernel/src/document/derive.ts";
import { requiredSourceChecks } from "../../packages/kernel/src/document/label.ts";
import { replay } from "../../packages/kernel/src/document/replay.ts";
import { SEGMENTER, segment } from "../../packages/kernel/src/document/segment.ts";
import { type ClaimContent, documentState } from "../../packages/kernel/src/document/state.ts";
import { labelClaims } from "../../packages/kernel/src/document/status.ts";
import { WHITESPACE, insideWord } from "../../packages/kernel/src/document/text.ts";
import { DocumentView, type ReadText } from "../../packages/kernel/src/document/view.ts";
import { parsePolicy } from "../../packages/kernel/src/project/settings.ts";
import { locate } from "../../packages/kernel/src/document/anchor.ts";
import { anchorFor, passage } from "./document.ts";
import { type Operation, type Random, kernelOf, withKernel } from "./harness.ts";
import { DOCUMENT, type Data, Log, PERSON, SESSIONS, WRITER, startSession } from "./log.ts";

const viewOf = (log: Log, session: string, read: ReadText = () => undefined) => new DocumentView(foldEvents(log.events, documentState), session as Ulid, read);

/** Sessions that continue each other in every possible way, rings included, with other events in between. */
function historyCase(random: Random) {
  const log = new Log();
  for (const id of random.next() < 0.5 ? SESSIONS : SESSIONS.toReversed()) {
    startSession(random, log, id, true);
    for (let n = random.int(0, 3); n > 0; n--) log.add("input.received", {}, undefined, random.pick(SESSIONS));
  }
  const viewer = random.pick(SESSIONS);
  const places = Array.from({ length: 12 }, () => ({ seq: random.int(0, log.pairs.length), ...(random.next() < 0.9 && { session: random.pick([...SESSIONS, "s9"]) }) }));
  return withKernel({ ledger: log.model, viewer, places }, () => {
    const view = viewOf(log, viewer);
    return places.map((place) => view.has(place as { seq: number; session?: Ulid }));
  });
}

// ---- texts, searches and lines ----

/** An extractor hands over no control characters but the line feed. */
const SPACES = WHITESPACE.filter((c) => c === "\n" || !/\p{Cc}/u.test(c));

const E = ["e:aaaaa", "e:bbbbb", "e:ccccc", "e:ddddd", "e:zzzzz"];
const Q = ["q:aaaaa", "q:bbbbb", "q:zzzzz"];
const TRACES = ["t0", "t1"];
type Target = { fragment: string } | { search: string };
type Chars = readonly string[];

interface Source { snapshot: string; digest: string; chars: Chars; structure: TextStructure }
/** Half of the texts have sentences, because only these can be quoted. */
const prose = (random: Random): string[] => [...Array.from({ length: random.int(2, 5) }, () => `${random.pick(["The", "Every", "No"])} ${Array.from({ length: random.int(2, 5) }, () => random.pick(["rate", "значит", "检索", "9%", "model", "wins", "é"])).join(" ")} improves results.`).join(" ").normalize("NFC")];
/** Two texts, each with a boundary that no fragment crosses. They are long enough for both parts of a range. */
const sources = (random: Random): Source[] => [0, 1].map((i) => {
  const chars = random.next() < 0.5 ? prose(random) : [...passage(random, SPACES), " ", ...passage(random, SPACES)];
  const cut = random.int(1, chars.length - 1);
  return { snapshot: `snapshot${i}`, digest: `sha256:text${i}`, chars, structure: { pages: [], references: null, citations: [], sections: [{ start: 0, end: cut, label: "A", kind: "results" }] } };
});

const store = (log: Log, { snapshot }: Source, source = `doi:10.1000/${snapshot}`) => log.add("snapshot.stored", { content: { sha256: snapshot }, source, origin: "oa:test", access: "full_text" }, { type: "stored", snapshot, source });
const extract = (log: Log, { snapshot, digest }: Source) => log.add("snapshot.extracted", { snapshot, outcome: "ok", text: { sha256: digest }, structure: { sha256: `structure of ${digest}` } }, { type: "extracted", snapshot, text: digest });
/** An extraction that failed says nothing. */
const failToExtract = (log: Log, { snapshot }: Source) => log.add("snapshot.extracted", { snapshot, outcome: "failed", reason: "unsupported" });
const reader = (texts: readonly Source[], atHand: (source: Source) => boolean): ReadText => ({ sha256 }) => {
  const source = texts.find(({ digest }) => sha256.endsWith(digest))!;
  return sha256.startsWith("structure") ? JSON.stringify(source.structure) : atHand(source) ? source.chars.join("") : undefined;
};
const divide = (log: Log, { digest }: Source, snapshot: string, table: readonly { id: string; start: number; end: number }[]) =>
  log.add("fragments.segmented", { snapshot, text: digest, segmenter: SEGMENTER, selectors: {}, fragments: table }, { type: "segmented", snapshot, text: digest, table: table.map(({ id, start, end }) => ({ id, start, end })) });

/** Records a search, or something else in its place. */
function search(random: Random, log: Log, trace: string): void {
  if (random.next() < 0.05) { log.add("input.received", {}); return; }
  const registries = Array.from({ length: random.int(1, 3) }, () => random.pick(["openalex", "dblp", "crossref", random.next() < 0.3 ? "web:searxng" : "datacite"]));
  const answered = registries.filter(() => random.next() < 0.7);
  log.add("search.performed", { trace, query: "", filters: {}, registries, results: answered.map((registry) => ({ registry, count: 1, ids: [] })) }, { type: "search", id: trace, registries, answered });
}
const issue = (log: Log, handle: string, target: Target, session?: string) =>
  log.add("handle.issued", { handle, document: DOCUMENT, target: "fragment" in target ? { kind: "fragment", fragment: target.fragment } : { kind: "search", trace: target.search } }, { type: "issued", handle, target }, session);

/** A line for the kernel's own parser, and what the parser read, from which the model starts. */
function compose(random: Random, texts: readonly (readonly [handle: string, chars: Chars])[], traces: readonly string[]) {
  let last = 0;
  /** Two of them in one line name different handles, if there are any. */
  const marker = (anchored: boolean, quotes = false): string => {
    last = (last + random.int(1, Math.max(1, texts.length - 1))) % texts.length;
    const [handle, chars] = texts[last]!;
    const sentences = quotes ? chars.join("").split(/(?<=\.)\s+/u).filter((one) => /^\p{Lu}.*\.$/su.test(one)) : [];
    const parts = anchored ? (sentences.length > 0 && random.next() < 0.7 ? [random.pick(sentences)] : Object.values(anchorFor(random, chars))).map((words) => `"${words.replaceAll(/[\r\n]/g, " ")}"`) : [];
    return `[[${[handle, parts.join(" … ")].filter(Boolean).join(" ")}]]`;
  };
  for (;;) {
    const cm = random.pick([
      () => `{q} ${marker(true, true)}`,
      () => `{q} ${marker(true, true)}`,
      () => `{p} Retrieval helps ${marker(random.next() < 0.7)}.`,
      () => `{p} Retrieval helps ${marker(random.next() < 0.8)} and costs little ${marker(random.next() < 0.8)}.`,
      () => `{p} Retrieval helps ${marker(random.next() < 0.8)} and costs little ${marker(random.next() < 0.8)}.`,
      () => `{n ${Array.from({ length: random.int(1, 2) }, () => random.pick(traces)).join(",")}} No trials of this kind.`,
    ])();
    const parsed = parseLine(cm);
    if (!parsed.ok) continue;
    const markers = parsed.line.content.flatMap((node) => (node.t === "text" ? [] : [{ handle: node.handle, quotes: node.t === "quote", ...anchorOf(node) }]));
    return { cm, markers, traces: parsed.line.traces };
  }
}
/** The model takes texts in NFC. */
const anchorOf = ({ anchor }: { anchor?: object }) => anchor && { anchor: Object.fromEntries(Object.entries(anchor).map(([key, value]) => [key, (value as string).normalize("NFC")])) };
const evidenceOf = ({ evidence }: Pick<ClaimContent, "evidence">) => evidence.map((item) => ({ fragment: item.fragment, quotes: item.relation === "quotes", ...anchorOf(item), ...(item.span && { span: item.span }), ...(item.quote !== undefined && { quote: item.quote }) }));

/** The offsets at which a cut would split a word: the kernel's answer, and part of what the model is given. */
const insideOf = (fragments: ReadonlyMap<string, Chars>) => [...fragments].map(([fragment, chars]) => ({ fragment, at: Array.from({ length: chars.length + 1 }, (_, at) => at).filter((at) => insideWord(chars, at)) }));
/** The places of quotations that are whole sentences: the kernel's answer, and part of what the model is given. Where the model finds a place that the kernel does not, it is none. */
const wholeOf = (view: DocumentView, fragments: Iterable<string>, lines: readonly { markers: readonly { quotes: boolean; anchor?: object }[] }[]) => [...fragments].flatMap((id) => {
  const fragment = view.fragment(id as Ulid);
  if (!fragment?.chars) return [];
  return lines.flatMap(({ markers }) => markers).flatMap(({ quotes, anchor }) => {
    const place = quotes && anchor ? locate(fragment.chars!, anchor as Anchor) : undefined;
    return place?.ok && view.isWhole(fragment, place.span) ? [{ fragment: id, ...place.span }] : [];
  });
});
const given = (texts: readonly Source[], atHand: (source: Source) => boolean) => texts.filter(atHand).map(({ digest, chars }) => ({ text: digest, is: chars.join("") }));

/** The kernel does not open a ledger in which one handle stands for two things. */
function wholeIn(log: Log, viewer: string, read: ReadText, fragments: Iterable<string>, lines: Parameters<typeof wholeOf>[2]) {
  try {
    return wholeOf(viewOf(log, viewer, read), fragments, lines);
  } catch (error) {
    if (error instanceof HandleError) return [];
    throw error;
  }
}

// ---- one line ----

function deriveCase(random: Random) {
  const log = new Log();
  const texts = sources(random);
  const open = new Set(texts.filter(() => random.next() < 0.95));
  const atHand = (source: Source) => open.has(source);
  const sessions = SESSIONS.slice(0, random.int(1, 3));
  for (const id of sessions) startSession(random, log, id);
  const [stored, extracted] = [new Set(texts.filter(() => random.next() < 0.95)), new Set(texts.filter(() => random.next() < 0.95))];
  for (const source of stored) store(log, source);
  for (const source of texts) (extracted.has(source) ? extract : failToExtract)(log, source);

  // The same ID may be given out twice, and then the last place counts.
  const fragments = new Map<string, Chars>();
  const ids = ["f0", "f1", "f2"];
  for (let n = random.int(2, 4); n > 0; n--) {
    const source = random.pick(texts);
    const table = Array.from({ length: random.int(1, 2) }, () => {
      const start = random.int(0, 5);
      const piece = { id: random.pick(ids), start, end: random.int(start + 1, source.chars.length + 3) };
      fragments.set(piece.id, source.chars.slice(piece.start, piece.end));
      return piece;
    });
    // What is recorded after a table does not belong to its fragments, not even the same file as another work.
    if (random.next() < 0.1) random.pick([() => store(log, source, "doi:10.1000/another"), () => store(log, source), () => extract(log, source)])();
    divide(log, source, source.snapshot, table);
  }
  if (random.next() < 0.1) { const source = random.pick(texts); store(log, source, "doi:10.1000/another"); extract(log, source); }
  for (const trace of [...TRACES, ...(random.next() < 0.2 ? TRACES : [])]) search(random, log, trace);

  const stands = new Map<string, Target>();
  const shown: { handle: string; session: string }[] = [];
  for (let n = random.int(5, 12); n > 0; n--) {
    const handle = random.pick([...E.slice(0, 4), ...Q.slice(0, 2)]);
    const target = stands.get(handle) ?? (handle.startsWith("e:") === random.next() < 0.97 ? { fragment: random.pick(ids) } : { search: random.pick(TRACES) });
    stands.set(handle, random.next() < 0.995 ? target : { fragment: "f9" });
    shown.push({ handle, session: random.pick(sessions) });
    issue(log, handle, target, random.next() < 0.05 ? undefined : shown.at(-1)!.session);
  }
  const seq = random.next() < 0.8 ? log.pairs.length : random.int(6, log.pairs.length);
  const viewer = random.next() < 0.8 ? random.pick(shown).session : random.pick(sessions);
  // Mostly handles that this session has seen, sometimes others, and now and then one that nobody was ever given.
  const pick = (all: readonly string[]) => { const own = all.filter((handle) => shown.some((one) => one.handle === handle && one.session === viewer)); return own.length > 0 && random.next() < 0.7 ? own : random.next() < 0.7 ? all.slice(0, -1) : all; };
  const cited = pick(E).map((handle) => {
    const target = stands.get(handle);
    return [handle, (target && "fragment" in target && fragments.get(target.fragment)) || texts[0]!.chars] as const;
  });
  const { cm, markers, traces } = compose(random, cited, pick(Q));
  const input = { ledger: log.model, seq, viewer, markers, traces, inside: insideOf(fragments), whole: wholeIn(log, viewer, reader(texts, atHand), fragments.keys(), [{ markers }]), texts: given(texts, atHand) };
  return withKernel(input, () => {
    let id = 0;
    try {
      const view = viewOf(log, viewer, reader(texts, atHand));
      const { content, refusals, anchors } = deriveClaim(view, cm, seq, "body", () => `new-${id++}` as Ulid);
      if (!content) return { refused: refusals.map(({ code, reason }) => [code, reason]) };
      const problems = content.evidence.map(({ id }) => anchors.get(id));
      return { evidence: evidenceOf(content).map((item, i) => ({ ...item, ...(problems[i] && { problem: [problems[i].code, problems[i].verdict, problems[i].reason] }) })), sources: content.evidence.map(({ fragment }) => view.fragment(fragment)!.source), traces: content.traces ?? [] };
    } catch (error) {
      if (error instanceof HandleError) return { refused: [["ledger", "handle_reused"]] };
      throw error;
    }
  });
}

// ---- a ledger with claims in it, honest or forged ----

/** Spoils one piece of evidence. A forger can compute every hash again, and writes down that every check was passed. */
type Spoil = (random: Random, item: Evidence, fragments: readonly string[]) => void;
/** Spoils one end of the words. Without the text of the source little gives this away. */
const spoilOneEnd: Spoil = (random, item) => { const chars = [...item.quote!]; chars[random.pick([0, chars.length - 1])] = "x"; item.quote = chars.join(""); };
/** Moves the place, often out of its fragment. */
const move: Spoil = (random, item) => { const by = random.pick([-1, 1, 40, 400]); item.span = { start: Math.max(0, item.span!.start + by), end: Math.max(0, item.span!.end + by) }; };
const lengthen: Spoil = (random, item) => { item.span = { start: item.span!.start, end: item.span!.end + random.pick([-1, 1]) }; };
const OF_WORDS: readonly Spoil[] = [
  spoilOneEnd, spoilOneEnd, spoilOneEnd, spoilOneEnd,
  (random, item) => { item.quote = changeOne(random, item.quote!, ["x", "9"]); },
  (random, item) => { item.quote = item.quote!.replace(/\s/u, () => random.pick(["\n", "\u00a0", "  ", "  ", ""])); },
  (random, item) => { item.quote = random.pick([`${item.quote}s`, [...item.quote!].slice(1).join(""), ""]); },
  (_, item) => { delete item.quote; },
];
const OF_PLACES: readonly Spoil[] = [move, move, move, lengthen, lengthen, lengthen, (_, item) => { item.span = { start: item.span!.start, end: item.span!.start }; }, (_, item) => { delete item.span; delete item.quote; }];
const OF_EVIDENCE: readonly Spoil[] = [
  (_, item) => { item.span ??= { start: 0, end: 1 }; },
  (_, item) => { item.quote ??= "a"; },
  (random, item, fragments) => { item.fragment = random.pick(fragments) as Ulid; },
  (random, item) => { if (item.anchor && "exact" in item.anchor) item.anchor = { exact: changeOne(random, item.anchor.exact, ["x"]) }; else delete item.anchor; },
  (_, item) => { item.relation = item.relation === "quotes" ? "supportedBy" : "quotes"; },
];
function forge(random: Random, content: ClaimContent, fragments: readonly string[]): void {
  const { evidence, traces } = content;
  if (traces) content.traces = random.pick([[], traces.toReversed(), [...traces, TRACES[1] as Ulid], [random.pick(TRACES) as Ulid]]);
  if (evidence.length === 0) return;
  if (random.next() < 0.05) { if (random.next() < 0.5) evidence.pop(); else evidence.reverse(); return; }
  for (const item of random.next() < 0.5 ? evidence : [random.pick(evidence)]) random.pick([...(item.quote ? OF_WORDS : []), ...(item.span ? OF_PLACES : []), ...OF_EVIDENCE])(random, item, fragments);
}
/** An anchor that is too short, fits twice or begins inside a word has no place. The forger names the first one that reads like it. */
function claimPlace(item: Evidence, chars: Chars, start: number): void {
  const folded = (text: string) => text.normalize("NFC").split(/\s+/u).join(" ");
  const find = (words: string, after: number) => {
    const wanted = folded(words.trim());
    for (let from = after; from < chars.length; from++) for (let to = from + 1; to <= chars.length; to++) if (folded(chars.slice(from, to).join("")) === wanted) return { from, to };
    return undefined;
  };
  if (!item.anchor) return;
  const first = find("exact" in item.anchor ? item.anchor.exact : item.anchor.start, 0);
  const last = "exact" in item.anchor ? first : first && find(item.anchor.end, first.to);
  if (!first || !last) return;
  item.span = { start: start + first.from, end: start + last.to };
  item.quote = chars.slice(first.from, last.to).join("");
}
const changeOne = (random: Random, text: string, by: readonly string[]) => { const chars = [...text]; chars[random.int(0, chars.length - 1)] = random.pick(by); return chars.join(""); };

/** The checks that the model covers. The others are recorded as the kernel finds them, and a claim that fails one of them is left out. */
const COVERED = new Set<string>(["D-KIND", "D-HANDLE", "D-READ-ORDER", "D-ANCHOR"]);

function ledgerCase(random: Random) {
  const texts = sources(random);
  const open = new Set(texts.filter(() => random.next() < 0.45));
  const atHand = (source: Source) => open.has(source);
  const table = (source: Source) => segment(source.chars.join(""), source.structure, "full_text").map((piece, n) => ({ id: `${source.snapshot}-f${n}`, ...piece }));
  const fragments = new Map(texts.flatMap((source) => table(source).map(({ id, start, end }): [string, Chars] => [id, source.chars.slice(start, end)])));
  const stands = new Map<string, Target>([...E.slice(0, 4).map((handle, i): [string, Target] => [handle, { fragment: random.pick(table(texts[i % 2]!)).id }]), ...Q.slice(0, 2).map((handle, i): [string, Target] => [handle, { search: TRACES[i]! }])]);

  // Here everybody has read everything, and every search went well. This is where the content of a forged claim comes from.
  const world = new Log();
  world.add("session.started", { document: DOCUMENT, policy: "policy", roles: {} }, undefined, "all");
  for (const source of texts) { store(world, source); extract(world, source); divide(world, source, source.snapshot, table(source)); }
  for (const trace of TRACES) world.add("search.performed", { trace, query: "", filters: {}, registries: ["openalex"], results: [{}] });
  for (const [handle, target] of stands) issue(world, handle, target);
  const everything = viewOf(world, "all", reader(texts, () => true));

  // And this is what happened.
  const log = new Log();
  log.add("policy.recorded", { hash: "policy", policy: parsePolicy({ schema: "keraia/policy@1" }) });
  const sessions = SESSIONS.slice(0, random.int(1, 3));
  for (const id of sessions) startSession(random, log, id);
  // Sometimes a source or a search is recorded after the first claim, which may already rest on it.
  let late: Source | string | undefined = random.next() < 0.15 ? random.pick([...texts, ...TRACES]) : undefined;
  for (const source of texts) {
    if (source !== late && random.next() < 0.97) store(log, source);
    if (source !== late) (random.next() < 0.97 ? extract : failToExtract)(log, source);
    const about = { source: `doi:10.1000/${source.snapshot}`, snapshot: source.snapshot };
    for (const code of requiredSourceChecks({ web: false, registry: false })) log.add("check.recorded", { target: about, code, verdict: "pass", flags: [], inputs: [] });
  }
  // Sometimes the table says that the text was taken from the other article.
  for (const [i, source] of texts.entries()) if (source !== late) divide(log, source, (random.next() < 0.1 ? texts[1 - i]! : source).snapshot, table(source));
  for (const trace of TRACES) if (trace !== late) search(random, log, trace);
  const comeLate = (to: Log) => {
    if (typeof late === "string") to.add("search.performed", { trace: late, query: "", filters: {}, registries: ["openalex"], results: [{ registry: "openalex", count: 1, ids: [] }] }, { type: "search", id: late, registries: ["openalex"], answered: ["openalex"] });
    else if (late) { store(to, late); extract(to, late); divide(to, late, late.snapshot, table(late)); }
  };

  const checkedIn = new Map<string, string>();
  const claim = (id: string): void => {
    const shown = log.pairs.flatMap(({ event }) => (event.type === "handle.issued" && event.session ? [{ handle: event.data.handle as string, session: event.session as string }] : []));
    const session = random.next() < 0.8 && shown.length > 0 ? random.pick(shown).session : random.pick(sessions);
    const known = shown.filter((one) => one.session === session || random.next() < 0.1).map(({ handle }) => handle);
    const pick = (all: readonly string[]) => { const own = all.filter((handle) => known.includes(handle)); return own.length > 0 && random.next() < 0.95 ? own : all; };
    const { cm, markers, traces } = compose(random, pick(E.slice(0, 4)).map((handle) => [handle, fragments.get((stands.get(handle) as { fragment: string }).fragment)!]), pick(Q.slice(0, 2)));
    let n = 0;
    const content = structuredClone(deriveClaim(everything, cm, Infinity, "body", () => `${id}-${n++}` as Ulid).content!);
    const { evidence } = content;
    const placeless = evidence.filter(({ anchor, span }) => anchor && !span);
    // That no anchor fits is one thing that can be wrong, not the usual one.
    if (placeless.length > 0 && placeless.length === evidence.length && random.next() < 0.7) return claim(id);
    if (placeless.length > 0 && random.next() < 0.7) for (const item of placeless) { const { chars, record } = everything.fragment(item.fragment)!; claimPlace(item, chars!, record.start); }
    else if (random.next() < 0.5) forge(random, content, [...fragments.keys()]);
    // He is careful about everything else that would give him away.
    evidence.forEach((item, i) => { item.id = `${id}-${i}` as Ulid; });
    for (const node of content.ir) if (node.t === "absence") node.traces = content.traces ?? [];
    content.line = lineOf(DOCUMENT, evidence.map(({ fragment }) => fragment));

    const seq = log.pairs.length;
    const byThen = log.copy();
    comeLate(byThen);
    const results = checkClaim(viewOf(byThen, session, reader(texts, () => true)), { seq, author: WRITER as never, slot: "body", content });
    if (results.some(({ code, verdict }) => !COVERED.has(code) && verdict === "fail")) return;
    // Some claims name no session, and sometimes their checks do not either.
    const [own, theirs] = random.next() < 0.93 ? [session, session] : [undefined, random.next() < 0.5 ? session : undefined];
    const { hash } = log.add("claim.asserted", { claim: id, version: 1, document: DOCUMENT, section: "a", slot: "body", paragraph: 0, ord: seq, ...content },
      { type: "claim", markers, traces, evidence: evidenceOf(content), searches: content.traces ?? [] }, own, WRITER);
    comeLate(log);
    late = undefined;
    for (const { code, verdict, reason, flags } of results) log.add("check.recorded", { target: { claim: id, version: 1 }, code, algorithm: checkAlgorithm(code), inputs: [], flags, ...(COVERED.has(code) ? { verdict: "pass" } : { verdict, ...(reason && { reason }) }) }, undefined, theirs);
    if (content.kind === "paraphrase") log.add("human.decided", { claim: id, version: 1, on: hash, decision: "sign" }, undefined, theirs, PERSON);
    checkedIn.set(id, theirs ?? session);
  };
  const show = () => { const [handle, target] = random.pick([...stands]); issue(log, handle, target, random.next() < 0.03 ? undefined : random.pick(sessions)); };
  for (let n = random.int(4, 9); n > 0; n--) show();
  for (let n = random.int(1, 3); n > 0; n--) { claim(`c${n}`); show(); }

  // The kernel stands behind a claim if it labels it verified and finds no difference when it repeats the checks, and behind a table if it gets the same one.
  const lines = log.model.filter(({ type }) => type === "claim") as unknown as Parameters<typeof wholeOf>[2];
  return withKernel({ ledger: log.model, texts: given(texts, atHand), inside: insideOf(fragments), whole: wholeOf(everything, fragments.keys(), lines) }, () => {
    const read = reader(texts, atHand);
    // Without a text the check of numbers is open, too, and must not hide what the others say.
    const repeated = [...replay(log.events, read)].filter(({ code }) => code === undefined || COVERED.has(code));
    const reported = (as: string) => new Set<string | number>(repeated.filter(({ result }) => result === as).map(({ claim: of, seq }) => of?.claim ?? seq));
    const [different, open] = [reported("different"), reported("open")];
    const entries = log.events.flatMap((event): { seq: number; key: string | number; holds: boolean }[] => {
      if (event.type === "fragments.segmented") return [{ seq: event.seq, key: event.seq, holds: !different.has(event.seq) }];
      if (event.type !== "claim.asserted") return [];
      const { claim: key } = event.data;
      return [{ seq: event.seq, key, holds: !different.has(key) && labelClaims(viewOf(log, checkedIn.get(key)!, read)).get(key)?.result.label === "verified" }];
    });
    return { wrong: entries.filter(({ holds }) => !holds).map(({ seq }) => seq), open: entries.filter(({ holds, key }) => holds && open.has(key)).map(({ seq }) => seq) };
  });
}

export const claimOperations: readonly Operation[] = [
  {
    name: "history.has", generate: historyCase, kernel: kernelOf,
    outcome: (answer: boolean[]) => (answer.every(Boolean) ? "all seen" : answer.some(Boolean) ? "some seen" : "none seen"), outcomes: ["some seen", "none seen"],
  },
  {
    name: "claim.derive", generate: deriveCase, kernel: kernelOf,
    outcome: ({ refused, evidence }: { refused?: [string, string][]; evidence?: { span?: object; quotes: boolean; problem?: string[] }[] }) =>
      refused?.[0]![1] ?? evidence!.find(({ problem }) => problem)?.problem?.[2] ?? (evidence!.length === 0 ? "searches only" : evidence!.some(({ quotes }) => quotes) ? "quoted" : evidence!.some(({ span }) => span) ? "placed" : "cited"),
    outcomes: ["quoted", "placed", "cited", "searches only", "unknown_handle", "wrong_handle_kind", "not_read_before", "web_trace", "missing_trace", "handle_reused", "anchor_not_found", "cut_sentence", "text_unavailable"],
  },
  {
    name: "ledger.check", generate: ledgerCase, kernel: kernelOf,
    outcome: ({ wrong, open }: { wrong: number[]; open: number[] }, { ledger }: { ledger: Data[] }) => (!ledger.some(({ type }) => type === "claim") ? "no claims" : `${wrong.length === 0 ? "everything holds" : "something does not hold"}${open.length > 0 ? ", something is open" : ""}`),
    outcomes: ["everything holds", "something does not hold", "everything holds, something is open", "something does not hold, something is open"],
  },
];
