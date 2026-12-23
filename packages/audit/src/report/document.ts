// SPDX-License-Identifier: AGPL-3.0-only

// The report of a draft or a release: the text sentence by sentence, the works behind it, who checked it, who decided what.

import type { BundleHead, ClaimRef, EventData, EventType, LedgerEvent, Obligation, Ulid } from "@keraia/schema";
import { foldEvents } from "@keraia/kernel/core";
import { type ClaimModel, DocumentView, type ReadText, documentModel, documentState, searchAccount } from "@keraia/kernel/document";
import { Claims } from "./claims.ts";
import { address, record, statusOf, statusWords } from "./evidence.ts";
import type { Section } from "./frame.ts";
import { type Html, type Part, foreign, html, join, link } from "./html.ts";
import { MOST_PROBES, catchRate, clopperPearson, residualError } from "@keraia/kernel/release";
import { ACCESS, LABELS, VERSIONS, flagWords, labelWords, plural, when, who, words } from "./words.ts";

type Of<T extends EventType> = LedgerEvent<T>;
type DocumentHead = Extract<BundleHead, { document: unknown }>;
const BATCH = 1_000;

/** Gives nothing now and then while it reads the ledger, so that whoever takes the parts can do something else in between. */
export function* openDocument(head: DocumentHead, events: readonly LedgerEvent[], read: ReadText): Generator<Html, DocumentReport> {
  const state = documentState.init();
  for (let i = 0; i < events.length; i += BATCH) {
    foldEvents(events.slice(i, i + BATCH), documentState, state);
    yield html``;
  }
  return new DocumentReport(head, events, new Claims(documentModel(new DocumentView(state, head.document.branch, read)), events));
}

export class DocumentReport {
  readonly #head: DocumentHead;
  readonly #claims: Claims;
  readonly #all: readonly ClaimModel[];
  readonly #events: readonly LedgerEvent[];
  readonly #signed: Of<"release.signed"> | undefined;

  constructor(head: DocumentHead, events: readonly LedgerEvent[], claims: Claims) {
    this.#head = head;
    this.#events = events;
    this.#claims = claims;
    this.#all = claims.model.sections.flatMap(({ heading, paragraphs }) => [heading, ...paragraphs.flat()]);
    if (head.profile !== "release") return;
    this.#signed = this.#of("release.signed").find(({ hash }) => hash === head.release.signed);
    if (!this.#signed) throw new RangeError("the chain does not have the signature that the head names");
  }

  #of<T extends EventType>(type: T): Of<T>[] { return this.#events.filter((event) => event.type === type) as unknown as Of<T>[]; }

  get title(): Html { return foreign(this.#claims.view.title); }
  get name(): string { return `${this.#signed ? "Release" : "Draft"} of ${this.#head.document.slug}`; }
  get state(): Html { return this.#signed ? html`<p class="state signed">Release. Signed by ${who(this.#signed.actor)} on ${when(this.#signed.ts)}.</p>` : html`<p class="state open">Draft. Nobody has signed it.</p>`; }
  get facts(): readonly (readonly [string, Part])[] { return [["Document", html`<code>${this.#head.document.hash}</code>, ${this.#head.document.slug}`]]; }
  get named() { return this.#claims.named; }

  *sections(): Generator<Section> {
    yield { id: "glance", title: "At a glance", parts: this.#glance() };
    yield { id: "text", title: "The text, sentence by sentence", parts: this.#text() };
    yield { id: "out", title: "What was left out", parts: this.#out() };
    yield { id: "sources", title: "Sources", parts: this.#sources() };
    yield { id: "auditor", title: "Who wrote and who checked", parts: this.#auditor() };
    yield { id: "decisions", title: this.#signed ? "What the signature covers" : "Decisions about the document", parts: this.#decisions() };
  }

  // ---- overview ----

  *#glance(): Generator<Html> {
    const count = ({ label, by }: Pick<ClaimModel, "label" | "by">) => this.#all.filter((claim) => claim.label === label && claim.by === by).length;
    yield html`<table>
<caption>${plural(this.#all.length, "sentence or title", "sentences and titles")}</caption>
<tr><th scope="col">Label</th><th scope="col">Count</th><th scope="col">What it means</th></tr>
${LABELS.map((entry) => html`<tr><th scope="row">${labelWords(entry)}</th><td>${count(entry)}</td><td>${entry.means}</td></tr>\n`)}</table>
`;
    const { view, model } = this.#claims;
    const decided = (test: (data: EventData<"human.decided">) => boolean) => this.#all.filter(({ claim }) => view.decisionsOn(model.statuses.get(claim)!.version).some(({ data }) => test(data)));
    const flags = [...new Set(this.#all.flatMap(({ flags }) => flags))].sort();
    const groups: [string, readonly ClaimModel[]][] = [
      ["Signed against the auditor", decided((data) => "against" in data)], ["Kept although nothing verified it", this.#all.filter(({ label }) => label === "accepted_unverified")],
      ["Not verified", this.#all.filter(({ label }) => label === "unverified" || label === "pending")], ["Left out after a check or by a person", model.removed], ["A person set a result about the source aside", decided(({ decision }) => decision === "override")],
      ...flags.map((flag): [string, readonly ClaimModel[]] => [`Note: ${flagWords(flag)}`, this.#all.filter(({ flags }) => flags.includes(flag))]),
    ];
    const found = groups.filter(([, claims]) => claims.length > 0);
    if (found.length > 0) yield html`<h3>Look at these first</h3>\n<dl>\n${found.map(([name, claims]) => html`<dt>${name}</dt><dd>${this.#claims.names(claims.map(({ claim }) => claim))}</dd>\n`)}</dl>\n`;
  }

  // ---- the text ----

  *#text(): Generator<Html> {
    yield html`<p class="views"><a href="#reading">Show only sentences and labels</a> or <a href="#text">show the evidence, too</a>.</p>\n<div id="reading">\n`;
    for (const { slug, heading, paragraphs } of this.#claims.model.sections) {
      const claims = [heading, ...paragraphs.flat()];
      yield html`<section>\n<h3>Section ${slug}</h3>\n`;
      for (const claim of claims) if (claim.review) yield this.#claims.card(claim);
      const out = claims.filter(({ review }) => !review);
      yield html`${out.length > 0 && html`<p class="small">${plural(out.length, "sentence was", "sentences were")} left out here: ${this.#claims.names(out.map(({ claim }) => claim))}.</p>\n`}</section>\n`;
    }
    yield html`</div>\n`;
  }

  *#out(): Generator<Html> {
    const { model } = this.#claims;
    const gone = [...model.statuses.values()].filter(({ result }) => result.label === "none").map(({ claim }) => claim);
    yield model.removed.length === 0 ? html`<p>No sentence was rejected.</p>\n` : html`<h3>Rejected</h3>\n<p>These are in no text that Keraia writes.</p>\n`;
    for (const claim of model.removed) yield this.#claims.card(claim);
    if (gone.length === 0) return;
    yield html`<h3>Taken out or replaced</h3>\n<p>Earlier work, as it was typed. Nothing here was checked again.</p>\n`;
    for (const claim of gone) yield this.#claims.gone(claim);
  }

  // ---- sources ----

  *#sources(): Generator<Html> {
    const { works, view } = this.#claims;
    const { registries, unanswered, read, cited, uncited } = searchAccount(this.#claims.model);
    yield html`<p>${registries.map(({ registry, searches, reported, returned }) => `${registry}: ${plural(searches, "search", "searches")}, ${plural(reported, "record")} reported, ${returned} returned. `)}${unanswered.length > 0 && `Did not answer: ${unanswered.join(", ")}. `}Of the works that the agent was shown, it read ${read.full_text} in full, ${read.abstract} only as an abstract and ${read.metadata} only as a registry record. The document cites ${cited}.</p>\n`;
    for (const [source, n] of works.all) {
      const { csl } = view.source(source);
      const aliases = (view.state.sources.get(source)?.aliases ?? []).filter((id) => id !== source);
      yield html`<article id="s${n}">
<h3>[${n}] ${record(csl)}</h3>
<p>${address(source)}${aliases.length > 0 && html`, also ${join(aliases.map((id) => foreign(id)), ", ")}`}</p>
<ul>
${[...(works.read.get(source)?.values() ?? [])].map((found) => {
        const { facts, snapshot } = found;
        const url = facts.finalUrl ?? facts.url;
        return html`<li>Read: ${ACCESS[facts.access]} of the ${VERSIONS[facts.readVersion]} from ${originOf(facts.origin)}, ${when(facts.fetchedAt)}${facts.origin === "web" && url !== undefined && html`, ${link(url)}`}. License: ${facts.license.spdx === null ? "none stated" : foreign(facts.license.spdx)}. File <code>${snapshot}</code>.
<ul>
${statusOf(view, found).map((status) => html`<li>${this.#claims.check(status.code)}: ${statusWords(status)}.${asked(status.event)}</li>\n`)}</ul></li>\n`;
      })}</ul>
</article>
`;
    }
    if (uncited.length > 0) yield html`<h3>Read and not cited</h3>\n<ul>\n${uncited.map(({ source, opposes }) => html`<li>${record(view.source(source).csl)}. ${address(source)}.${opposes && " A model found that it says the opposite of a sentence of the agent."}</li>\n`)}</ul>\n`;
  }

  // ---- who checked ----

  *#auditor(): Generator<Html> {
    const { view } = this.#claims;
    const authors = new Map<string, number>();
    for (const { claim } of this.#all) { const { text } = who(this.#claims.model.statuses.get(claim)!.version.author); authors.set(text, (authors.get(text) ?? 0) + 1); }
    const families = new Set([...view.claims.values()].flatMap(({ current: { author } }) => (author.kind === "model" ? [author.family] : [])));
    yield html`<ul>
${[...new Set(this.#all.map(({ claim }) => this.#claims.model.statuses.get(claim)!.version.author))].filter((author, i, all) => all.findIndex((other) => who(other).text === who(author).text) === i).map((author) => html`<li>${plural(authors.get(who(author).text)!, "sentence or title", "sentences and titles")} written by ${who(author)}.</li>\n`)}<li>Commands of the agent ran ${{ active: "in a sandbox in every session", partly: "in a sandbox in some sessions only", none: "without a sandbox" }[this.#head.sandbox]}.</li>
</ul>
`;
    const { caught, total, by, declared } = catchRate(this.#events, view);
    if (view.auditor.method === "none") yield html`<p>The present session has no auditor. No verdict of a model counts in this document.</p>\n`;
    else {
      const family = by?.kind === "model" ? by.family : undefined;
      const relation = family === undefined || family === "unknown" ? "Its family is not known." : `${declared ? "Only the configuration vouches for its family. " : ""}${families.has(family) ? "It is of the same family as a model that wrote sentences, so both may share a blind spot." : families.has("unknown") ? "Whether it is of the family that wrote the sentences is not known." : "It is of another family than the models that wrote the sentences."}`;
      yield html`<p>${by ? html`The auditor is ${who(by)}. ${by.kind === "model" && relation}` : "No completed audit has a verdict of it."}</p>\n`;
      const { low, high } = clopperPearson(Math.min(caught, MOST_PROBES), Math.min(total, MOST_PROBES));
      yield total === 0 ? html`<p>Nobody knows how much this auditor notices: no audit with planted errors has ended.</p>\n`
        : html`<p>It caught ${caught} of ${plural(total, "planted error")}${total <= MOST_PROBES && ` (95% interval from ${low} to ${high})`}. That measures how well it notices distortions of this kind. It is not the rate of its errors on real sentences.</p>\n`;
    }
    const ends = new Map(this.#of("audit.completed").map((event) => [event.data.audit, event]));
    const audits = this.#of("audit.started").filter((event) => view.has(event) && event.data.document === view.document);
    if (audits.length > 0) yield html`<table>
<caption>Audits</caption>
<tr><th scope="col">Began</th><th scope="col">Auditor</th><th scope="col">Verdicts</th><th scope="col">Planted errors caught</th><th scope="col">Passed by the first check, failed here</th></tr>
${audits.map(({ ts, data: { audit, auditor, claims } }) => {
      const end = ends.get(audit)?.data;
      const name = auditor.method === "none" ? "none" : foreign(auditor.model);
      return html`<tr><th scope="row">${when(ts)}</th><td>${name}</td>${end ? html`<td>${end.outcome === "aborted" && "Broken off. "}${end.verdicts.pass} pass, ${end.verdicts.fail} fail, ${end.verdicts.inconclusive} undecided</td><td>${end.probes.caught} of ${end.probes.total} (${end.probes.low} to ${end.probes.high})</td><td>${end.gap.auditorFailed} of ${end.gap.checkerPassed}</td>` : html`<td>Never ended; ${plural(claims.length, "sentence")} planned</td><td>not known</td><td>not known</td>`}</tr>\n`;
    })}</table>
`;
    yield this.#sample();
  }

  /** What a person looked at of the sentences that only the auditor confirmed. */
  #sample(): Html {
    const { view } = this.#claims;
    const draws = this.#of("release.sampled").filter((event) => view.has(event) && (this.#head.profile !== "release" || event.data.release === this.#head.release.id));
    if (draws.length === 0) return html`<p>No sample of the sentences that only the auditor confirmed was drawn for a person.</p>\n`;
    const release = draws.at(-1)!.data.release;
    const drawn = new Map(draws.filter(({ data }) => data.release === release).flatMap(({ data }) => data.claims).map((ref) => [ref.claim, ref]));
    const results = [...drawn.values()].flatMap(({ claim: id, version }): boolean[] => {
      const claim = view.claims.get(id);
      const then = claim?.versions.find((known) => known.version === version);
      if (!claim || !then) return [];
      const decision = view.decisionsOn(then).findLast(({ data }) => data.decision !== "override")?.data.decision;
      const later = claim.current.version > version;
      return later || decision !== undefined || claim.state === "retracted" ? [later || decision === "reject" || decision === "retract" || decision === "request_revision"] : [];
    });
    const { reviewed, errors, bound } = residualError(results.filter(Boolean).length, results.length);
    return html`<p>For a person, ${plural(drawn.size, "sentence was", "sentences were")} drawn at random from those that only the auditor confirmed: ${this.#claims.names([...drawn.keys()])}. ${reviewed === 0 ? "None of them has been reviewed, so nothing is known about the others." : `Reviewed: ${reviewed}. Turned out wrong: ${errors}. With 95% confidence at most ${bound} of the statements that only the auditor confirmed are errors that this person would find.`}</p>\n`;
  }

  // ---- decisions ----

  *#decisions(): Generator<Html> {
    if (this.#signed) yield* this.#statement(this.#signed.data.statement);
    const { view } = this.#claims;
    const rows = this.#of("human.decided").filter((event) => view.has(event) && !("on" in event.data)).map((event) => html`<li>${when(event.ts)}. ${who(event.actor)} ${this.#decided(event.data)}</li>\n`);
    const plans = this.#of("plan.confirmed").filter((event) => view.has(event)).map((event) => html`<li>${when(event.ts)}. ${who(event.actor)} confirmed the plan${event.data.auto && ", because a person had waived the question"}. It asks: ${foreign(view.state.plans.get(event.data.plan)?.question ?? "", Infinity)}</li>\n`);
    yield html`${this.#signed && html`<h3>Other decisions about the document</h3>\n`}<p>Decisions about a sentence stand with the sentence.</p>\n${rows.length + plans.length === 0 ? html`<p>None.</p>\n` : html`<ul>\n${plans}${rows}</ul>\n`}`;
  }

  #decided(data: EventData<"human.decided">): Part {
    switch (data.decision) {
      case "sign_plan": return "signed the plan.";
      case "acknowledge": return html`accepted for the release: ${this.#obligation(data.obligation)}. Reason: ${foreign(data.reason, Infinity)}`;
      case "consent_online": return `allowed Keraia to ask ${data.services.join(", ")} about ${plural(data.files, "file")}.`;
      case "choose_models": return html`chose the models${data.destinations.map(({ entry, service, roles, sends }) => html`; ${foreign(entry)} (${service === null ? "at an address that they typed" : foreign(service)}) as ${roles.join(", ")} gets ${sends.map(words).join(", ")}`)}.`;
      default: return `${words(data.decision)}.`;
    }
  }

  #obligation({ code, claim, source, count, flag, check, reason, probes }: Obligation): Html {
    return html`${words(code)}${claim && html`, ${this.#claims.name(claim.claim)}`}${source !== undefined && html`, ${foreign(source)}`}${count !== undefined && `, ${count}`}${flag && `, ${flagWords(flag)}`}${check && html`, ${this.#claims.check(check)}`}${reason && `, ${words(reason)}`}${probes && `, ${probes.caught} of ${probes.total} planted errors caught`}`;
  }

  *#statement(statement: EventData<"release.signed">["statement"]): Generator<Html> {
    const claims = (refs: readonly ClaimRef[]) => refs.length > 0 && this.#claims.names(refs.map(({ claim }): Ulid => claim));
    const reasons = new Map(this.#of("human.decided").map((event) => [event.hash, event.data]));
    const list = (rows: readonly Part[]) => rows.length > 0 && html`<ul>\n${rows.map((row) => html`<li>${row}</li>\n`)}</ul>`;
    const rows: [string, Part][] = [
      ["The author\u2019s own words", claims(statement.authorial)], ["Kept without verification", claims(statement.acceptedUnverified)], ["Signed", claims(statement.signed)],
      ["Signed against the auditor", list(statement.signedAgainstAuditor.map(({ claim, reason }) => html`${this.#claims.name(claim)}: ${foreign(reason, Infinity)}`))],
      ["Results about a source set aside", list(statement.overrides.map((hash) => { const data = reasons.get(hash); return data?.decision === "override" ? html`${this.#claims.name(data.claim)}, ${foreign(data.source)}: ${foreign(data.reason, Infinity)}` : html`<code>${hash}</code>`; }))],
      ["Accepted although a condition was not met", list(statement.acknowledged.map(({ obligation, decision }) => { const data = reasons.get(decision); return html`${this.#obligation(obligation)}${data?.decision === "acknowledge" && html`: ${foreign(data.reason, Infinity)}`}`; }))],
      ["Rejected and left out", claims(statement.rejected)], ["Taken out by a person", claims(statement.retracted)],
      ["Web pages", list(statement.webSources.map(({ url, fetchedAt }) => html`${link(url)}, read ${when(fetchedAt)}`))],
      ["Terms whose numbers were compared with no source", list(statement.glossaryTerms.map(({ term, claims }) => html`${foreign(term)}: ${this.#claims.names(claims.map(({ claim }) => claim))}`))],
      ["The plan", statement.signedPlan !== undefined && "signed, too"],
    ];
    yield html`<p>The signature is the record of a decision with the name of an account on a computer. It is no cryptographic signature and proves nothing about who made it.</p>\n<dl>\n${rows.map(([name, value]) => html`<dt>${name}</dt><dd>${value || "none"}</dd>\n`)}</dl>\n`;
  }
}

const originOf = (origin: string): string => (origin === "web" ? "the web" : origin.startsWith("oa:") ? `an open copy (${origin.slice(3)})` : origin.startsWith("library:") ? "the library of the project" : "the record of a registry");

/** Who was asked for a result and when, and who did not answer. */
export function asked(event: Of<"check.recorded"> | null): Part {
  const answers = new Map<string, boolean>();
  for (const response of event?.data.responses ?? []) answers.set(response.registry, (answers.get(response.registry) ?? false) || response.fetch.outcome !== "undetermined");
  return event !== null && answers.size > 0 && ` Asked on ${event.ts.slice(0, 10)}: ${[...answers].map(([name, answered]) => `${name}${answered ? "" : " (no answer)"}`).join(", ")}.`;
}
