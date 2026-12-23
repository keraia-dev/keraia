// SPDX-License-Identifier: AGPL-3.0-only

// D-ID and D-RETRACT: `packages/kernel/src/registry` against `Keraia/Model/Registry.lean`.
//
// The generator makes up what every registry answers to every question the kernel may put. The kernel
// derives its verdict from these answers; the model gets the same answers reduced to what it models:
// how well each record fits (by the kernel's `compareWork`), what was silent, what was cut off.

import type { CheckReason, SourceId } from "../../packages/schema/src/index.ts";
import type { Answer } from "../../packages/kernel/src/registry/answers.ts";
import { type Comparison, compareWork, deriveIdentity, trusting } from "../../packages/kernel/src/registry/identity.ts";
import { Answers } from "../../packages/kernel/src/registry/inquiry.ts";
import type { DoiRegistry, Question, TitleRegistry } from "../../packages/kernel/src/registry/questions.ts";
import { deriveRetraction } from "../../packages/kernel/src/registry/status.ts";
import { wordsOf } from "../../packages/kernel/src/registry/text.ts";
import { compareTitles, sharesWords } from "../../packages/kernel/src/registry/title.ts";
import { type ClaimedWork, type Notice, type WorkRecord, arxivIdOf, sourceIdOf } from "../../packages/kernel/src/registry/work.ts";
import { type Operation, type Random, kernelOf, withKernel } from "./harness.ts";
import { resolve } from "./known.ts";

const TITLE = "Dense Passage Retrieval for Open Domain Question Answering";
/** Under a title of one or two words there is always something by a namesake. That three words do not exist, nobody can say either. */
const SHORT = ["Open Problems", "Seven Open Problems"] as const;
/** DBLP and Crossref get the bare words of a title. OpenAlex and arXiv get it as it is written. */
const isPlain = (registry: TitleRegistry): boolean => registry === "dblp" || registry === "crossref";
/** What is asked for a title: all of it, and each half. */
function wordsFor(registry: TitleRegistry, title: string): readonly [all: string, ...halves: string[]] {
  const words = (isPlain(registry) ? title.toLowerCase() : title).split(" ");
  const middle = Math.ceil(words.length / 2);
  return [words.join(" "), words.slice(0, middle).join(" "), words.slice(middle).join(" ")];
}
/** Each of them is the first author of some entries. Only the last word of one surname tells whose it is, and only DBLP finds the other one however its apostrophe is spelt. */
const PEOPLE = [{ family: "Karpov", given: "Anna" }, { family: "O'Neil", given: "Sana" }, { family: "van der Berg", given: "Joost" }];
const OTHERS = [{ family: "Okafor", given: "Chidi" }, { family: "Lindqvist", given: "Maja" }];
const SILENCES: readonly CheckReason[] = ["offline", "timeout", "registry_unavailable", "text_unavailable"];

/** Entries for which it is known by construction who is asked about them, and who would know such a work: a conference of which DBLP has all papers, a journal, an article without one, a preprint of arXiv, which is asked itself, and a thesis or a book, which nobody has to know. */
const KINDS: readonly { indexed: boolean; inDblp: boolean; more: TitleRegistry[]; claim: Pick<ClaimedWork, "kind" | "venue" | "year"> }[] = [
  { indexed: true, inDblp: true, more: [], claim: { kind: "conference", venue: "NeurIPS", year: 2020 } },
  { indexed: true, inDblp: false, more: [], claim: { kind: "article", venue: "Journal of Wood Science", year: 2019 } },
  { indexed: true, inDblp: false, more: [], claim: { kind: "article", venue: "Journal of Wood Science", year: 2019 } },
  { indexed: true, inDblp: false, more: [], claim: { kind: "article", year: 2017 } },
  { indexed: true, inDblp: false, more: ["arxiv"], claim: { kind: "preprint", venue: "arXiv", year: 2021 } },
  { indexed: false, inDblp: false, more: [], claim: { kind: "thesis", venue: "PhD thesis", year: 2018 } },
  { indexed: false, inDblp: false, more: [], claim: { kind: "book", year: 2016 } },
];
/** Where a registry says that the work appeared, if it says the same as the entry. */
const placeOf = ({ venue }: ClaimedWork): string => venue ?? "Journal of Many Things";

const ARXIV = "10.48550/arxiv.2004.04906";
const PAGE = ["10.1000/one/meta", "10.1000/one"];
/** Where an entry can hold identifiers: as its own, in the address of a page, in the middle of a note. Without one, everything rests on the title. */
const HOLDS: readonly Partial<Pick<ClaimedWork, "dois" | "links" | "mentions">>[] = [
  {}, {}, {}, {}, {}, {}, { dois: ["10.1000/one"] }, { dois: ["10.1000/one"] }, { dois: [ARXIV] }, { dois: ["10.1000/one", "10.1000/two"] }, { dois: ["10.1000/one", ARXIV] },
  { links: [PAGE] }, { dois: ["10.1000/two"], links: [PAGE] }, { links: [PAGE, ["10.1000/two"]] }, { mentions: ["10.1000/one"] }, { mentions: ["10.1000/one", ARXIV] }, { dois: ["10.1000/two"], mentions: ["10.1000/one"] },
];

function claimOf(random: Random, { claim }: (typeof KINDS)[number]): ClaimedWork {
  const known = random.pick([PEOPLE, PEOPLE, PEOPLE, PEOPLE.toReversed(), [PEOPLE[1]!, PEOPLE[0]!, PEOPLE[2]!], PEOPLE.slice(0, 1), PEOPLE.slice(0, 1), []]);
  return { dois: [], links: [], mentions: [], ...random.pick(HOLDS), authors: [...known], truncated: false, editors: [], ...claim, ...(random.next() < 0.95 && { title: random.next() < 0.8 ? TITLE : random.pick(SHORT) }) };
}

/** Titles by how the kernel compares them with `TITLE`. */
const TITLES = {
  close: "Dense Passage Retrieval for Open Domain Speech Answering", typo: "Dense Pssage Retrieval for Open Domain Question Answering",
  similar: "Learning Dense Vectors for Passage Search and Question Answering at Scale", other: "Learning to Rank with Sparse Features",
};
type Difference = (claim: ClaimedWork) => Partial<WorkRecord>;
const NONE: Difference = () => ({});
/** What makes a work easy to confuse with the one that is meant: `Part II` for `Part I`, or another work with the same title. */
const TWINS: readonly Difference[] = [() => ({ titles: [TITLES.close] }), () => ({ authors: [...OTHERS] })];
/** A preprint got a new title before it appeared, and the entry has the first one. Under its other identifier is the article, or a work by others. */
const RENAMED: readonly Difference[] = [() => ({ titles: [TITLES.other] }), () => ({ titles: [TITLES.other], authors: [...OTHERS] })];
/** The first version of a preprint. It is older than the article, and may have had another title or other authors. */
const FIRST: readonly Difference[] = [NONE, ({ year }) => ({ years: [year! - 4] }), () => ({ titles: [TITLES.other] }), () => ({ authors: [...OTHERS] })];
/** Registries that have the authors in one order or in another. */
const ORDERS: readonly Difference[] = [NONE, () => ({ authors: [PEOPLE[2]!, PEOPLE[0]!, PEOPLE[1]!] })];
/** The ways in which a record can differ from the entry. If all records of a case do so in the same way, it is this one that decides. */
const DIFFERENCES: readonly Difference[] = [
  NONE, ...TWINS, ({ year }) => ({ years: [year! + 7] }), ({ year }) => ({ years: [year! + 1] }), () => ({ authors: [PEOPLE[1]!, PEOPLE[0]!, OTHERS[0]!] }), () => ({ authors: [] }),
  // As in a dictionary that has an article about the famous paper.
  ({ year }) => ({ authors: [], years: [year! + 7] }),
  // One author where the entry names several is a mistake, if the registry does not say that its list is cut.
  () => ({ authors: PEOPLE.slice(0, 1) }), () => ({ authors: PEOPLE.slice(0, 1), authorsComplete: false }), ({ year }) => ({ authors: PEOPLE.slice(0, 1), authorsComplete: false, years: [year! + 7] }),
  () => ({ titles: [TITLES.typo] }), () => ({ titles: [TITLES.similar] }), () => ({ titles: [TITLES.other] }), () => ({ titles: [TITLES.other], authors: [...OTHERS] }), ({ year }) => ({ titles: [TITLES.other], years: [year! + 7] }),
  () => ({ titles: [TITLES.other, TITLES.similar] }), () => ({ titles: [] }),
  // A volume bears the name that stands in the entry as the place of the work, and a chapter names the book.
  (claim) => ({ titles: [placeOf(claim)], authors: [...OTHERS] }), (claim) => ({ titles: [`${placeOf(claim)}: Selected Papers`], authors: [...OTHERS] }), ({ title = TITLE }) => ({ titles: [TITLES.other], authors: [...OTHERS], venues: [title] }),
];
/** The same difference in every record, or another one in each. */
const differences = (random: Random): (() => Difference) => { const one = random.pick(DIFFERENCES); return random.next() < 0.6 ? () => one : () => random.pick(DIFFERENCES); };

/** A record of the work that the entry describes, but for one difference. An entry with one author has forgotten the others, or there are none. */
function work(random: Random, claim: ClaimedWork, registry: string, id: SourceId, differ: Difference): WorkRecord {
  const [year, venue] = [claim.year!, placeOf(claim)];
  const isAlone = claim.authors.length === 1 && random.next() < 0.7;
  const preprint: SourceId[] = random.next() < 0.3 && !id.startsWith("arxiv:") ? ["arxiv:2004.04906"] : [];
  return {
    // The key that a registry gives to a record stands behind the identifiers that others know.
    registry, ids: id.startsWith("doi:") ? [id, ...preprint] : [...preprint, id], kind: random.pick([claim.kind, claim.kind, "preprint"]), titles: [claim.title ?? TITLE], authors: isAlone ? [PEOPLE[0]!] : [...PEOPLE], authorsComplete: true,
    editors: [], years: random.pick([[year], [year], [year, year + 1]]), venues: random.pick([[], [venue], [venue], ["Annals of Something Else"], ["Annals of Something Else", venue]]), notices: [],
    published: random.next() < 0.25 ? ["doi:10.1000/shared" as SourceId] : [], preprints: [], ...differ(claim),
  };
}

type TitleQuestion = Extract<Question, { ask: "title" }>;
type Reply = Partial<Pick<Answer, "silence" | "works" | "complete" | "agencies" | "names">>;

function answerTo(question: Question, said: Reply): Answer {
  const response = { registry: "registry" in question ? question.registry : "doi.org", fetch: { at: "2026-12-23T00:00:00.000Z" } } as never;
  return { question, response, works: [], total: 0, complete: said.silence === undefined, agencies: new Map(), names: [], ...said };
}

/** Everything there is to know in one case. Answers are made up when somebody asks, and stay as they are. Some questions stay open. The model gets them whether the kernel asked or not: otherwise a kernel that forgets to ask would seem to wait. */
class World extends Answers {
  readonly #random: Random;
  readonly #known = new Map<string, Answer | undefined>();
  /** Crossref takes many seconds for a title, so its answer is often the only one that is missing. */
  readonly #waits: boolean;
  readonly #openness: number;
  readonly #silence: number;
  readonly #reply: (question: Question) => Reply;
  readonly #claim: ClaimedWork;
  /** The word by which a list can be narrowed to those of the first author. */
  readonly #surname: string | undefined;
  constructor(random: Random, claim: ClaimedWork, reply: (question: Question) => Reply) {
    super();
    this.#random = random;
    this.#reply = reply;
    this.#waits = random.next() < 0.25;
    this.#openness = this.#waits ? 0 : random.pick([0, 0, 0, 0.05, 0.3]);
    this.#silence = this.#waits ? 0 : random.pick([0, 0, 0.1, 0.3]);
    this.#claim = claim;
    this.#surname = claim.authors[0] && "family" in claim.authors[0] ? claim.authors[0].family.split(" ").at(-1)!.replace("'", "").toLowerCase() : undefined;
  }

  override get(question: Question): Answer | undefined {
    const key = JSON.stringify(Object.entries(question).sort());
    if (!this.#known.has(key)) {
      if (question.ask === "title") {
        const { registry, words, author } = question;
        const [all, ...halves] = wordsFor(registry, this.#title);
        const isHalf = halves.includes(words) && registry !== "crossref" && (registry !== "dblp" || author !== undefined);
        if ((words !== all && !isHalf) || (author !== undefined && (author !== this.#surname || !this.#narrows(registry)))) throw new Error(`the kernel asks for another title: ${key}`);
      }
      const random = this.#random;
      const isOpen = random.next() < this.#openness || (this.#waits && question.ask === "title" && question.registry === "crossref");
      const said = isOpen ? undefined : random.next() < this.#silence ? { silence: random.pick(SILENCES) } : this.#reply(question);
      this.#known.set(key, said && answerTo(question, said));
    }
    return this.#known.get(key);
  }

  get #title(): string { return this.#claim.title ?? TITLE; }
  #narrows(registry: TitleRegistry): boolean { return this.#surname !== undefined && registry !== "arxiv" && (registry === "dblp" || this.#surname !== "oneil"); }

  /** What these registries say, if nobody else knows anything. */
  only(registries: readonly TitleRegistry[]): Answers {
    const get = (question: Question) => (question.ask === "openalex" || (question.ask === "title" && registries.includes(question.registry)) ? this.get(question) : answerTo(question, {}));
    return new (class extends Answers { override get(question: Question) { return get(question); } })();
  }

  /** What a registry says about the title, and what it says when asked again for the author. */
  title(registry: TitleRegistry, record: (work: WorkRecord) => unknown) {
    const question = { ask: "title", registry, words: wordsFor(registry, this.#title)[0] } as const;
    const narrows = this.#narrows(registry);
    return { first: this.#list(question, record), second: narrows ? this.#list({ ...question, author: this.#surname! }, record) : null, narrows, halves: [] as unknown[], clean: false };
  }

  /** The same with the halves of the title. Crossref is not asked for them, and DBLP only together with the author. */
  titleWithHalves(registry: TitleRegistry, record: (work: WorkRecord) => unknown) {
    const halves = registry === "crossref" || (registry === "dblp" && this.#surname === undefined) ? [] : wordsFor(registry, this.#title).slice(1);
    return { ...this.title(registry, record), halves: halves.map((words) => this.#list({ ask: "title", registry, words, ...(registry === "dblp" && { author: this.#surname! }) }, record)) };
  }

  /** OpenAlex only names works. Those with a title like that of the entry have to be asked for one by one, and as long as one is open, so is the answer. */
  #list(question: TitleQuestion, record: (work: WorkRecord) => unknown) {
    const answer = this.get(question);
    if (!answer) return null;
    const { silence = null, complete, works } = answer;
    const named = question.registry === "openalex" ? works.filter(({ titles }) => compareTitles(this.#claim.title, titles).status !== "different").map((work) => this.get({ ask: "openalex", id: openalexId(work) })) : [answer];
    if (named.some((one) => one === undefined)) return null;
    return { silence, complete, unread: named.find((one) => one !== answer && one!.silence !== undefined)?.silence ?? null, records: named.flatMap((one) => one!.works.map(record)) };
  }
}
const openalexId = ({ ids }: WorkRecord): string => ids.at(-1)!.slice("openalex:".length);

/** How a registry names its records. Crossref has only DOIs. */
const KEYS: Readonly<Record<TitleRegistry, string>> = { dblp: "dblp:conf/x/", openalex: "openalex:W", arxiv: "arxiv:2101.0000", crossref: "doi:10.1000/x" };
const idIn = (question: Question): SourceId => (question.ask === "dois" ? sourceIdOf(question.dois[0]!) : question.ask === "csl" ? sourceIdOf(question.doi) : `arxiv:${(question as { id: string }).id}`);
const doiOf = (id: SourceId) => (id.startsWith("doi:") ? id.slice(4) : id.startsWith("arxiv:") ? `10.48550/arxiv.${id.slice(6)}` : undefined);
/** Works for a title. What OpenAlex has, it only names, and `records` keeps it until somebody asks. */
function list(random: Random, records: Map<string, WorkRecord>, one: () => WorkRecord, cut: number): Reply {
  const works = Array.from({ length: random.int(0, 2) }, one);
  for (const work of works) if (work.registry === "openalex") records.set(openalexId(work), work);
  return { works: works.map((work) => (work.registry === "openalex" ? { ...work, authors: [], years: [], venues: [], notices: [] } : work)), complete: random.next() >= cut };
}
/** A record of OpenAlex by its key. By now it may have been merged into another one, or OpenAlex may be down. */
function byKey(random: Random, one: WorkRecord): Reply {
  const luck = random.next();
  return luck < 0.05 ? { works: [] } : luck < 0.2 ? { silence: random.pick(SILENCES) } : { works: [one] };
}

/** The answer to a question about one DOI: mostly its record. A list can also be cut off before it, or hold the record of another DOI. OpenAlex has some that only cover this one. */
function found(random: Random, question: Question, id: SourceId, one: WorkRecord): Reply {
  if (random.next() < 0.8) return { works: [one] };
  if (question.ask !== "dois") return { works: [] };
  const stranger: WorkRecord = { ...one, ids: ["doi:10.1000/stranger"] };
  return random.pick<Reply>([{ works: [] }, { works: [] }, { works: [], complete: false }, { works: [question.registry === "openalex" ? { ...stranger, covers: [id] } : stranger] }]);
}
/** The DOI under which the agency lists the work now, where a journal has moved. Mostly there is none. */
const successor = (random: Random): Reply => ({ names: random.pick([[], [], ["10.1000/new"], ["10.1000/two"]]) });
/** The journals that OpenAlex finds under a name. It is asked last, when all others have answered, so its own silence has to be frequent. */
const journals = (random: Random, name: string): Reply => (random.next() < 0.3 ? { silence: random.pick(SILENCES) } : { names: random.pick([[name], [name], ["Annals of Something Else", name], ["Annals of Something Else"], []]) });
/** What doi.org says about who registered a DOI. In its answer about several of them, one can be missing. */
const agencies = (random: Random, [doi]: readonly string[]): Reply => { const said = random.pick(["Crossref", "Crossref", "Crossref", "DataCite", "DataCite", "mEDRA", null, null, undefined]); return { agencies: new Map(said === undefined ? [] : [[doi!, said]]) }; };

const isOneTitle = (title: string | undefined, titles: readonly string[]): boolean => ["same", "variant"].includes(compareTitles(title, titles).status);
/** What the model gets of a comparison. The numbers and names that `identity.ts` keeps to itself are written here from their descriptions. */
function reduce(claim: ClaimedWork, comparison: Comparison) {
  const one = comparison.work;
  const { title, authors, year, venue, fit } = comparison;
  const score = [venue === "same", year === "same", one.kind === claim.kind, title.status === "same", authors.status === "same", one.ids[0]!.startsWith("doi:")].reduce((sum, good) => sum * 2 + Number(good), 0);
  const itself = title.status === "same" && venue === "same" && wordsOf(claim.title ?? "").length >= 3;
  return {
    ...UNSEEN, registry: one.registry, ids: one.ids, forms: [...one.published, ...one.preprints], fit, samePeople: authors.status === "same" || authors.status === "incomplete", otherPeople: authors.status === "different",
    reordered: fit === "authors" && authors.reordered && authors.extra.length + authors.omitted.length === 0,
    yearFar: year === "far", years: one.years, venues: one.venues, isPlace: isOneTitle(claim.venue, one.titles) || (claim.kind === "book" && isOneTitle(claim.title, one.venues)),
    // No two titles of the generator are variants of each other but a name with and without `Selected Papers`, and no two of its people bear one surname.
    titles: one.titles.map((words) => words.split(":")[0]!), authors: one.authors.map((person) => ("family" in person ? person.family : person.literal)), preprint: one.kind === "preprint",
    close: title.status === "close",
    similar: one.titles.some((words) => sharesWords(wordsOf(claim.title ?? ""), wordsOf(words))), score,
    sameButOne: itself && (fit === "authors" ? year === "same" : fit === "year" && authors.status === "same" && claim.authors.length > 1),
  };
}
/** A record of which nothing matters but what is added to it. */
const UNSEEN = {
  registry: "", ids: [] as readonly string[], forms: [] as readonly string[], fit: "other", samePeople: false, otherPeople: false, reordered: false, yearFar: false, years: [] as readonly number[], venues: [] as readonly string[], isPlace: false,
  titles: [] as readonly string[], authors: [] as readonly string[], preprint: false, close: false, similar: false, earlier: "notAsked" as unknown, score: 0, sameButOne: false, notices: [] as readonly object[],
};
/** Dictionaries have entries under the titles of famous papers, without authors and from another year. Under a short title the place has to agree. */
const ofTitle = (claim: ClaimedWork, one: WorkRecord) => {
  const comparison = compareWork(claim, one);
  const { fit, authors, venue } = comparison;
  const isVague = claim.title === SHORT[0] && !["thesis", "book"].includes(claim.kind) && venue !== "same";
  return { ...reduce(claim, comparison), ...(fit === "year" && authors.status === "unknown" ? { fit: "other" } : fit === "match" && isVague && { fit: "unconfirmed" }) };
};
const ofDoi = (claim: ClaimedWork, one: WorkRecord) => reduce(claim, trusting(compareWork(claim, one)));

/** The record of a DOI in an answer. */
const recordOf = (answer: Answer | undefined, id: SourceId) => answer?.works.find(({ ids, covers = [] }) => [...ids, ...covers].includes(id));

/** If the answer was cut off, the record may be in the rest. */
function abstractLookup(answer: Answer | undefined, record: (work: WorkRecord) => unknown, id?: SourceId) {
  if (!answer) return "open";
  if (answer.silence !== undefined) return { silent: answer.silence };
  const one = id === undefined ? answer.works[0] : recordOf(answer, id);
  return one ? { found: record(one) } : answer.complete ? "absent" : { silent: "registry_unavailable" };
}

/** Everything the registries say about a DOI, and about the one that has taken its place. Which of them to believe is what `resolveDoi` and the model decide. */
function aboutDoi(world: World, doi: string, record: (work: WorkRecord) => unknown, hasMoved = false): object {
  const [agency, arxiv] = [world.get({ ask: "agency", dois: [doi] }), arxivIdOf(doi)];
  const by = (registry: DoiRegistry) => abstractLookup(world.get({ ask: "dois", registry, dois: [doi] }), record, sourceIdOf(doi));
  const said = agency?.agencies.get(doi);
  const alias = hasMoved ? undefined : world.get({ ask: "alias", doi });
  return {
    successor: hasMoved ? null : !alias ? "open" : alias.names[0] === undefined ? null : aboutDoi(world, alias.names[0], record, true),
    id: sourceIdOf(doi), arxiv: arxiv !== undefined, crossref: by("crossref"), datacite: by("datacite"),
    agency: !agency ? "open" : said === undefined ? { silent: agency.silence ?? "registry_unavailable" } : said === null ? "missing" : said === "Crossref" ? "crossref" : said === "DataCite" ? "datacite" : "another",
    csl: abstractLookup(world.get({ ask: "csl", doi }), record), history: arxiv === undefined ? "absent" : abstractLookup(world.get({ ask: "arxiv-history", id: arxiv }), record),
  };
}

function identityCase(random: Random) {
  const kind = random.pick(KINDS);
  const isRenamed = random.next() < 0.05;
  const isUntitled = !isRenamed && random.next() < 0.05;
  /** Two parts of one work, both of them only on arXiv. */
  const isTwice = !isRenamed && !isUntitled && random.next() < 0.03;
  const { title, ...rest } = claimOf(random, kind);
  const claim: ClaimedWork = { ...rest, ...(title !== undefined && !isUntitled && { title }), ...((isRenamed || isUntitled) && { dois: ["10.1000/one", ARXIV], links: [], mentions: [] }), ...(isTwice && { dois: [ARXIV], links: [], mentions: [] }) };
  let next = 0;
  const records = new Map<string, WorkRecord>();
  const twin = isTwice || random.next() < 0.15 ? random.pick(TWINS) : undefined;
  const isMixedUp = claim.authors.length === 3 && claim.authors[0] !== PEOPLE[0] && random.next() < 0.5;
  const [ofDois, ofTitles] = isRenamed ? [() => random.pick(RENAMED), differences(random)] : isUntitled ? [() => random.pick([NONE, RENAMED[0]!]), () => NONE] : twin ? [() => twin, () => NONE] : [differences(random), isMixedUp ? () => random.pick(ORDERS) : random.next() < 0.3 ? () => NONE : differences(random)];
  const cut = random.pick([0, 0.5]);
  // Some works no registry finds, whoever is asked.
  const isUnheardOf = random.next() < 0.08;
  const world = new World(random, claim, (question) => {
    switch (question.ask) {
      case "agency": return agencies(random, question.dois);
      case "alias": return successor(random);
      case "venue": return journals(random, question.name);
      case "arxiv": return random.next() < 0.3 ? { silence: random.pick(SILENCES) } : { works: random.next() < 0.2 ? [] : [work(random, claim, "arxiv", `arxiv:${question.id}`, random.pick(FIRST))] };
      case "openalex": return byKey(random, records.get(question.id)!);
      case "title": return isUnheardOf ? { works: [], complete: random.next() >= cut } : list(random, records, () => {
        // Not every work has a DOI, and a search can find what an identifier of the entry stands for. Of two twins, each has its own.
        const one = work(random, claim, question.registry, `${KEYS[question.registry]}${next++}` as SourceId, ofTitles());
        if (isTwice) return { ...one, ids: ["arxiv:1911.00001", ...one.ids.filter((id) => !id.startsWith("arxiv:"))], published: [] };
        return random.next() < (twin ? 0.2 : 0.5) ? one : { ...one, ids: [`doi:10.1000/${twin ? "three" : random.pick(["one", "two", "three", "one/meta"])}`, ...one.ids] };
      }, cut);
      default: {
        const id = idIn(question);
        return found(random, question, id, work(random, claim, "registry" in question ? question.registry : question.ask === "csl" ? "doi.org" : "arxiv", id, ofDois()));
      }
    }
  });
  const answer = verdict(deriveIdentity(claim, world));

  /** With what arXiv says about the first version, where that decides. Its year does not count: the article came later. */
  const withEarlier = <T extends { fit: string; samePeople: boolean }>(reduced: T, one: WorkRecord) => {
    const arxiv = one.ids.find((id) => id.startsWith("arxiv:"));
    if (!arxiv || !(reduced.fit === "authors" || (["title", "other"].includes(reduced.fit) && reduced.samePeople))) return reduced;
    const first = world.get({ ask: "arxiv", id: arxiv.slice(6), version: claim.arxivVersion ?? 1 });
    return { ...reduced, earlier: !first ? "open" : first.silence !== undefined ? { silent: first.silence } : first.works.some((earlier) => compareWork(claim, { ...earlier, years: one.years }).fit === "match") };
  };
  const about = (doi: string) => aboutDoi(world, doi, (one) => withEarlier(ofDoi(claim, one), one));
  const identifiers = { dois: claim.dois.map(about), links: claim.links.map((readings) => readings.map(about)), mentions: claim.mentions.map(about) };
  const everybody: TitleRegistry[] = ["dblp", "openalex", ...kind.more, "crossref"];
  const [dblp, openalex, ...others] = everybody.map((registry, i) => {
    // Whether a record raises a flag is not modelled. The kernel says it, asked as if nobody but these registries knew anything.
    const { verdict: said, flags } = deriveIdentity({ ...claim, dois: [], links: [], mentions: [] }, world.only(everybody.slice(0, i + 1)));
    return { ...world.titleWithHalves(registry, (one) => withEarlier(ofTitle(claim, one), one)), clean: said === "pass" && flags.length === 0 };
  });
  const journal = claim.venue === undefined ? undefined : world.get({ ask: "venue", name: claim.venue });
  return withKernel({
    ...identifiers, journal: claim.venue === undefined ? null : !journal ? "open" : journal.silence !== undefined ? { silent: journal.silence } : journal.names.includes(claim.venue), hasTitle: claim.title !== undefined, hasAuthors: claim.authors.length > 0, indexed: kind.indexed && claim.title === TITLE, inDblp: kind.inDblp, dblp, openalex, arxiv: kind.more.length > 0 ? others[0] : world.title("arxiv", (one) => ofTitle(claim, one)), isPreprint: kind.more.length > 0, crossref: others.at(-1),
  }, () => answer);
}

/** Forms of one work have its title or its people. A record can also lead to another work, or tell neither. */
const LOOKS: readonly Pick<WorkRecord, "titles" | "authors">[] = [
  { titles: [TITLE], authors: PEOPLE }, { titles: [TITLE], authors: PEOPLE }, { titles: [TITLES.other], authors: PEOPLE }, { titles: [TITLE], authors: OTHERS }, { titles: [TITLES.other], authors: OTHERS }, { titles: [], authors: [] },
];
const isForm = (one: WorkRecord, other: WorkRecord): boolean => one.titles.some((title) => other.titles.includes(title)) || one.authors.some((person) => other.authors.includes(person));

const EFFECTS: readonly Notice["effect"][] = ["retracted", "withdrawn", "reinstated", "concern", "correction", "none", "unknown"];
const DATES = [undefined, "2019-05-01", "2020-01-01", "2020-01-01", "2021"];

function retractionCase(random: Random) {
  const claim = claimOf(random, random.pick(KINDS));
  const [doi, second, preprint, key] = ["doi:10.1000/one", "doi:10.1000/two", "arxiv:2004.04906", "openalex:W77"] as const;
  const [named, others] = random.pick<[SourceId, SourceId[]]>([[doi, []], [doi, []], [doi, [preprint]], [preprint, []], [preprint, []], [preprint, [doi]], [preprint, [second, doi]], ["dblp:conf/x/1", [doi]], ["dblp:conf/x/1", [preprint, doi]], ["dblp:conf/x/1", []], ["dblp:conf/x/1", []], ["dblp:conf/x/1", []], [key, []], [key, []], [key, [doi]], ["dblp:conf/x/1", [key]]]);
  // Often a history of retractions and reinstatements, where the dates decide.
  const notices = (): Notice[] => { const effects = random.next() < 0.5 ? EFFECTS : EFFECTS.slice(0, 3); return Array.from({ length: random.pick([0, 0, 0, 1, 2, 3, 4]) }, () => ({ effect: random.pick(effects), type: "x", ...pickDate(random) })); };
  const brief = (all: readonly Notice[]) => all.map(({ effect, date }) => ({ effect, date: date ?? "" }));
  let next = 0;
  const records = new Map<string, WorkRecord>();
  const ofTitles = differences(random);
  const world = new World(random, claim, (question) => {
    if (question.ask === "agency") return agencies(random, question.dois);
    if (question.ask === "alias") return successor(random);
    if (question.ask === "openalex") return byKey(random, records.get(question.id) ?? ({ ids: [`openalex:${question.id}`], notices: notices(), venues: [], titles: [] } as unknown as WorkRecord));
    if (question.ask === "title") return list(random, records, () => ({ ...work(random, claim, question.registry, `${KEYS.openalex}${next++}` as SourceId, ofTitles()), notices: notices() }), 0.4);
    const id = idIn(question);
    // OpenAlex keeps one record for a preprint and its article, under the DOI of either.
    const forms = random.pick([[id], [id], [id === doi ? preprint : doi, id], [second, id], [id, second, doi]]);
    const venues = id === preprint ? [] : random.pick([[], [placeOf(claim)], [placeOf(claim)], ["Annals of Something Else"]]);
    const ids = question.ask === "dois" && question.registry === "openalex" ? [...new Set(forms)] : [id];
    return found(random, question, id, { ids, notices: notices(), venues, published: random.pick([[], [], [doi], [second], [second, doi]]), authorsComplete: true, ...random.pick(LOOKS) } as unknown as WorkRecord);
  });
  const given = random.next() < 0.8 ? claim : undefined;
  const answer = verdict(deriveRetraction(named, others, world, given));

  const openalex = (id: SourceId) => world.get({ ask: "dois", registry: "openalex", dois: [doiOf(id)!] });
  /** What the agency of a DOI has under it, or under the one that took its place. */
  const recordOfAgency = (id: SourceId): WorkRecord | undefined => resolve(aboutDoi(world, doiOf(id)!, (one) => one)).found;
  const own = doiOf(named) === undefined ? undefined : recordOfAgency(named);
  // Only the notices and the venues of these records matter here.
  const form = (id: SourceId) => {
    const one = recordOfAgency(id);
    return {
      own: aboutDoi(world, doiOf(id)!, ({ notices, venues }) => ({ ...UNSEEN, venues, notices: brief(notices) })), openalex: abstractLookup(openalex(id), ({ notices }) => brief(notices), id),
      merged: (recordOf(openalex(id), id)?.ids[0] ?? id) !== id, sameWork: own !== undefined && one !== undefined && isForm(own, one),
    };
  };
  const inJournal = given?.venue !== undefined && given.kind !== "preprint";
  const linked = [own, own && recordOf(openalex(named), named)].flatMap((one) => (one ? [...one.published, ...one.ids] : [])).filter((id) => id.startsWith("doi:") && id !== named);
  const silent = { first: { silence: "no_identifier", complete: false, unread: null, records: [] }, second: null, narrows: false, halves: [], clean: false };
  return withKernel({
    named: doiOf(named) === undefined ? null : form(named), inJournal, venue: claim.venue ?? "", others: others.filter((id) => id !== key).map(form), further: linked.map(form),
    byKey: named === key || others.includes(key) ? abstractLookup(world.get({ ask: "openalex", id: "W77" }), ({ notices }) => brief(notices)) : null,
    title: !given ? null : given.title === undefined ? silent : world.title("openalex", (one) => ({ ...ofTitle(given, one), notices: brief(one.notices) })),
  }, () => answer);
}
const pickDate = (random: Random) => { const date = random.pick(DATES); return date === undefined ? {} : { date }; };

const verdict = ({ verdict: said, reason, reinstated }: { verdict: string; reason?: string; reinstated?: true }) => ({ verdict: said, ...(reason !== undefined && { reason }), ...(reinstated && { reinstated }) });
export const registryOperations: readonly Operation[] = [
  {
    name: "registry.identity", generate: identityCase, kernel: kernelOf,
    outcome: (answer: { verdict: string; reason?: string }) => (answer.verdict === "fail" ? answer.reason! : answer.verdict),
    outcomes: ["pass", "inconclusive", "identifier_not_found", "identifier_conflict", "not_found", "title_mismatch", "author_mismatch", "year_mismatch"],
  },
  {
    name: "registry.retraction", generate: retractionCase, kernel: kernelOf,
    outcome: (answer: { verdict: string; reason?: string; reinstated?: true }) => answer.reason ?? (answer.reinstated ? "reversed" : answer.verdict),
    outcomes: ["pass", "reversed", "retracted", "withdrawn", "registries_disagree", "unrecognized_notice", "no_identifier", "registry_unavailable", "offline"],
  },
];
