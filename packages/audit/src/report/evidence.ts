// SPDX-License-Identifier: AGPL-3.0-only

// What a sentence rests on: the passages with the words in question, and the works they come from.

import type { Evidence, LedgerEvent, Sha256, SourceId, Ulid } from "@keraia/schema";
import { type ClaimVersion, type DocumentView, type FragmentView, requiredSourceChecks } from "@keraia/kernel/document";
import { cslItem, plainText } from "@keraia/kernel/registry";
import { type Html, type Part, foreign, html, join, link, shown } from "./html.ts";
import { ACCESS, SOURCE_STATUS, VERSIONS, flagWords, words } from "./words.ts";

/** A passage has at most 1,200 characters by the rules of `segment@1`. Longer ones are cut around the marked words. */
const LONGEST_PASSAGE = 2_400;
const AROUND = 600;

interface Range { start: number; end: number }

/** The passage with the words in question marked. `marks` count from its beginning. */
export function passage(chars: readonly string[], marks: readonly Range[]): Html {
  const spans: Range[] = [];
  for (const { start, end } of marks.filter(({ start, end }) => start >= 0 && start < end && end <= chars.length).toSorted((a, b) => a.start - b.start || a.end - b.end)) {
    const last = spans.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else spans.push({ start, end });
  }
  const from = chars.length > LONGEST_PASSAGE ? Math.max(0, (spans[0]?.start ?? 0) - AROUND) : 0;
  const to = Math.min(chars.length, Math.max(from + LONGEST_PASSAGE, (spans.at(-1)?.end ?? 0) + AROUND));
  const text = (start: number, end: number) => shown(chars.slice(start, end).join(""));
  let at = from;
  const parts: Part[] = [];
  for (const { start, end } of spans) {
    parts.push(text(at, start), html`<mark>${text(start, end)}</mark>`);
    at = end;
  }
  const left = (count: number) => count > 0 && html`<p class="small">\u2026 ${count} characters of the passage are left out here \u2026</p>\n`;
  return html`${left(from)}<blockquote lang=""><bdi class="u">${parts}${text(at, to)}</bdi></blockquote>\n${left(chars.length - to)}`;
}

/** Numbers of works in the order in which the report names them first. */
export class Works {
  readonly #numbers = new Map<SourceId, number>();
  readonly view: DocumentView;
  /** Snapshots that sentences rest on, by the work that is cited. */
  readonly read = new Map<SourceId, Map<Sha256, FragmentView>>();
  constructor(view: DocumentView) { this.view = view; }

  number(source: SourceId): number {
    let number = this.#numbers.get(source);
    if (number === undefined) this.#numbers.set(source, (number = this.#numbers.size + 1));
    return number;
  }
  cite(sources: readonly SourceId[]): Html { return html`<span class="one">[${join(sources.map((source) => { const n = this.number(source); return html`<a href="#s${n}">${n}</a>`; }), ", ")}]</span>`; }
  get all(): readonly [SourceId, number][] { return [...this.#numbers]; }

  fragment(id: Ulid): FragmentView | null {
    const found = this.view.fragment(id);
    if (found) this.read.set(found.source, (this.read.get(found.source) ?? new Map<Sha256, FragmentView>()).set(found.snapshot, found));
    return found;
  }
}

/** Authors, year, title and place, as far as the record has them. */
export function record(csl: Record<string, unknown>): Html {
  const item = cslItem(csl);
  const names = (item.author ?? item.editor ?? []).map((name) => plainText("literal" in name ? name.literal : name.family)).filter((name) => name !== "");
  const [year, title, container] = [item.issued?.["date-parts"][0]?.[0], plainText(item.title ?? ""), plainText(item["container-title"] ?? "")];
  return html`${names.length > 0 && html`${foreign(names.slice(0, 6).join(", "))}${names.length > 6 && ` and ${names.length - 6} more`} `}${year !== undefined && `(${year}) `}${title === "" ? "without a title" : foreign(title)}${container !== "" && html`. ${foreign(container)}`}`;
}

export function address(source: SourceId): Html {
  const [kind, name] = [source.slice(0, source.indexOf(":")), source.slice(source.indexOf(":") + 1)];
  if (kind === "doi") return link(`https://doi.org/${encodeURIComponent(name.toWellFormed()).replaceAll("%2F", "/")}`, source);
  return kind === "arxiv" ? link(`https://arxiv.org/abs/${name}`, source) : kind === "url" ? link(name) : foreign(source);
}

type CheckEvent = LedgerEvent<"check.recorded">;
type SourceCode = keyof typeof SOURCE_STATUS;
export interface SourceStatus { code: SourceCode; event: CheckEvent | null }
/** Which checks say something about a source that was read in this way; the last word on each. */
export function statusOf(view: DocumentView, { source, snapshot, facts }: FragmentView): SourceStatus[] {
  const web = facts.origin === "web";
  const required: readonly SourceCode[] = requiredSourceChecks({ web, registry: facts.origin.startsWith("registry:") });
  return [...new Set<SourceCode>([...required, ...(web ? [] : (["D-SNAPSHOT-ID", "D-VERSION"] as const))])].flatMap((code) => {
    const ofFile = code === "D-SNAPSHOT-ID" || code === "D-WEB-ID";
    const event = ofFile ? [facts.source, source].flatMap((id) => view.sourceCheck(id, code, snapshot) ?? []).sort((a, b) => a.seq - b.seq).at(-1) ?? null : view.sourceCheck(source, code);
    return event || required.includes(code) ? [{ code, event }] : [];
  });
}

export function statusWords({ code, event }: SourceStatus): Html {
  if (!event) return html`<strong>${SOURCE_STATUS[code].missing}</strong>`;
  const { data } = event;
  const said = `${SOURCE_STATUS[code][data.verdict]}${"reason" in data ? `: ${words(data.reason)}` : ""}`;
  return html`${data.verdict === "pass" ? said : html`<strong>${said}</strong>`}${"reinstated" in data && ", after an earlier notice was taken back"}${data.flags.length > 0 && `; ${data.flags.map(flagWords).join(", ")}`}`;
}

/** The passages of a version, each once, with everything that the version takes from it. */
export function evidenceOf(works: Works, version: ClaimVersion, linkTo: (code: SourceCode) => Html): Html[] {
  const byFragment = Map.groupBy(version.content.evidence, ({ fragment }) => fragment);
  return [...byFragment].map(([id, items]) => {
    const found = works.fragment(id);
    if (!found) return html`<p>The ledger has no passage for one reference of this sentence.</p>\n`;
    const { record: place, facts, chars, source } = found;
    const where = [`${ACCESS[facts.access]} of the ${VERSIONS[facts.readVersion]}`, place.page !== undefined && `page ${place.page}`, place.section && html`section ${foreign(place.section.label)}`];
    // What is not well is worth a link to what the check means. What passed is explained with the source.
    const status = ({ code, event }: SourceStatus): Part => [statusWords({ code, event }), event?.data.verdict !== "pass" ? html` (${linkTo(code)})` : code === "D-RETRACT" && ` (asked ${event.ts.slice(0, 10)})`];
    return html`<div class="evidence">
<p class="small">${works.cite([source])} ${record(works.view.source(source).csl)}. Read: ${join(where, ", ")}.</p>
${chars ? passage(chars, items.flatMap(({ span }) => span ?? []).map(({ start, end }) => ({ start: start - place.start, end: end - place.start }))) : absent(found)}${items.map((item) => usedFor(item, chars === undefined))}<p class="small">Status of the source: ${join(statusOf(works.view, found).map(status), "; ")}.</p>
</div>\n`;
  });
}

const absent = ({ record: { start, end, exactHash } }: FragmentView): Html =>
  html`<p class="small">The bundle does not have this passage, because its text may not be passed on. It is characters ${start} to ${end} of the extracted text, <code>${exactHash}</code>. Whoever has the source can compare it.</p>\n`;

/** What the marks in the passage do not show: words that are nowhere in it, and those of a passage that is not here. */
function usedFor({ anchor, span, quote, relation }: Evidence, hidden: boolean): Part {
  if (quote !== undefined && hidden && relation !== "supportedBy") return html`<p class="small">${relation === "value" ? "Taken from it" : "Quoted from it"}, as the ledger has it:</p>\n<blockquote lang=""><bdi class="u"><mark>${shown(quote)}</mark></bdi></blockquote>\n`;
  if (!anchor || (span && !hidden)) return undefined;
  // A paraphrase quotes nothing. All of the words, because a "not" may stand between the two parts of an anchor.
  const pointed = quote !== undefined ? foreign(quote) : "exact" in anchor ? foreign(anchor.exact) : html`${foreign(anchor.start)} \u2026 ${foreign(anchor.end)}`;
  return html`<p class="small">The author pointed at: ${pointed}${!span && ". These words were not found there"}.</p>\n`;
}
