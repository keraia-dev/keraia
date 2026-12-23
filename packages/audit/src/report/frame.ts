// SPDX-License-Identifier: AGPL-3.0-only

// What every report has, whatever it is about: what the bundle does not prove, what is missing from it, and the terms.

import type { BundleHead, CheckCode, ExcludedBlob, LedgerEvent, RedactedEvent } from "@keraia/schema";
import { Html, type Part, foreign, html, join } from "./html.ts";
import { CONTENT_POLICY, STYLE } from "./style.ts";
import { CHECKS, plural, when, who } from "./words.ts";

export interface Section { readonly id: string; readonly title: string; readonly parts: Iterable<Html> }

/** What a report is about: a document or a bibliography. */
export interface Subject {
  readonly title: Html;
  /** For the window of the browser, in words of the kernel alone. */
  readonly name: string;
  /** The first line: what this is, and who signed it. */
  readonly state: Html;
  readonly facts: readonly (readonly [string, Part])[];
  /** Checks that the sections have named so far. */
  readonly named: ReadonlySet<CheckCode>;
  sections(): Iterable<Section>;
}

const OWN = { limits: "What this bundle does not prove", missing: "What is not in this bundle", promises: "What this bundle promises", terms: "Terms and versions" } as const;

export function* page(subject: Subject, head: BundleHead, events: readonly (LedgerEvent | RedactedEvent)[], excluded: readonly ExcludedBlob[]): Generator<Html> {
  const sections = [...subject.sections()];
  const last = events.at(-1);
  yield html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CONTENT_POLICY}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="x-dns-prefetch-control" content="off">
<title>${subject.name}, audit report</title>
<style>`;
  yield new Html(STYLE);
  yield html`</style>
</head>
<body>
<a class="skip" href="#limits">Skip to the report</a>
<header>
${subject.state}
<h1>${subject.title}</h1>
<dl>
${subject.facts.map(([name, value]) => html`<dt>${name}</dt><dd>${value}</dd>\n`)}<dt>Head of the ledger</dt><dd>event ${head.head.seq}, <code>${head.head.hash}</code>${last && "ts" in last && html`, ${when(last.ts)}`}</dd>
</dl>
<nav aria-label="Contents">
<p>${join([["limits", OWN.limits], ...sections.map(({ id, title }) => [id, title]), ["missing", OWN.missing], ["promises", OWN.promises], ["terms", OWN.terms]].map(([id, title]) => html`<a href="#${id}">${title}</a>`), " \u00b7 ")}</p>
</nav>
</header>
<main>
${limits(head)}`;
  for (const { id, title, parts } of sections) {
    yield html`<section aria-labelledby="${id}">\n<h2 id="${id}">${title}</h2>\n`;
    yield* parts;
    yield html`</section>\n`;
  }
  yield missing(head, events, excluded);
  yield html`<section aria-labelledby="promises">\n<h2 id="promises">${OWN.promises}</h2>\n${list(head, "claim")}</section>\n`;
  yield terms(subject, head);
  yield html`</main>\n</body>\n</html>\n`;
}

const list = ({ guarantees }: BundleHead, kind: "claim" | "non_claim"): Html =>
  html`<ul class="promises">\n${guarantees.entries.filter((entry) => entry.kind === kind).map(({ id, text }) => html`<li>${text} <code>${id}</code></li>\n`)}</ul>\n`;

/** Comes before everything else, because a reader who stops here must have read it. */
const limits = (head: BundleHead): Html => html`<section aria-labelledby="limits">
<h2 id="limits">${OWN.limits}</h2>
<div class="warning">
<p><strong>A bundle that somebody has written anew from beginning to end passes every check.</strong> Its hashes and signatures hold no secret, so anybody can compute them. Whoever kept the digest or the head of an earlier bundle can tell that this is another one, and a person knows what they signed.</p>
<p>This report was made together with the bundle, before anybody had checked it. The command <code>keraia-kernel verify</code> with the name of the file checks the bundle without a network and without a model, and compares this page byte for byte.</p>
</div>
<p>Nor does it prove any of these. What it promises <a href="#promises">stands further down</a>.</p>
${list(head, "non_claim")}</section>
`;

type Whose = "this document" | "another document" | "the project";
const BLOB_CLASSES: Readonly<Record<ExcludedBlob["blob"]["class"], string>> = { public: "Public files", source_text: "Texts of sources", chat: "Chat with the agent", work: "Files of the agent and output of its commands", model_traffic: "Traffic with models" };
const EXCLUSIONS: Readonly<Record<ExcludedBlob["reason"], string>> = { not_selected: "nobody chose to include them", not_redistributable: "they have text of a source that may not be passed on" };

function missing(head: BundleHead, events: readonly (LedgerEvent | RedactedEvent)[], excluded: readonly ExcludedBlob[]): Html {
  const own = "document" in head ? head.document.id : null;
  const hidden = new Map<string, Map<Whose, number>>();
  for (const event of events) if ("redacted" in event) {
    const whose: Whose = event.doc === null ? "the project" : event.doc === own ? "this document" : "another document";
    const counts = hidden.get(event.type) ?? new Map<Whose, number>();
    hidden.set(event.type, counts.set(whose, (counts.get(whose) ?? 0) + 1));
  }
  const asked = "included" in head ? ([["chat", "chat"], ["work", "work"], ["modelTraffic", "model_traffic"]] as const).filter(([key]) => head.included[key]).map(([, kind]) => BLOB_CLASSES[kind].toLowerCase()) : [];
  const owners: readonly Whose[] = ["this document", "another document", "the project"];
  const groups = Map.groupBy(excluded, ({ blob, reason }) => `${BLOB_CLASSES[blob.class]}: ${EXCLUSIONS[reason]}`);
  const losses = events.flatMap((event): Html[] => {
    if (event.type !== "ledger.recovered" || "redacted" in event) return [];
    const { lost, unprovenEnd } = event.data;
    return [
      ...(lost ? [html`<li>${when(event.ts)}: the events ${lost.from} to ${lost.head.seq} are lost. ${who(event.actor)} accepted that. The ledger had once ended with <code>${lost.head.hash}</code>.</li>\n`] : []),
      ...(unprovenEnd ? [html`<li>${when(event.ts)}: nothing proves that the ledger was complete before event ${event.seq}, because the record of its end was ${unprovenEnd.head}. ${who(event.actor)} accepted that.</li>\n`] : []),
    ];
  });
  return html`<section aria-labelledby="missing">
<h2 id="missing">${OWN.missing}</h2>
${losses.length > 0 && html`<h3>Lost events</h3>\n<ul>\n${losses}</ul>\n`}<h3>Hidden events</h3>
${hidden.size === 0 ? html`<p>None. Every event of the project is in the bundle.</p>\n` : html`<p>The bundle shows of these events only the type and the document. They belong to other documents of the project or to another branch of this one.</p>
<table>
<tr><th scope="col">Type</th>${owners.map((whose) => html`<th scope="col">Of ${whose}</th>`)}</tr>
${[...hidden].sort(([a], [b]) => (a < b ? -1 : 1)).map(([type, counts]) => html`<tr><th scope="row">${type}</th>${owners.map((whose) => html`<td>${counts.get(whose) ?? 0}</td>`)}</tr>\n`)}</table>
`}<h3>Files that are only named</h3>
${asked.length > 0 && html`<p>On request the bundle also has: ${asked.join(", ")}.</p>\n`}${groups.size === 0 ? html`<p>None. The bundle has every file that its events name.</p>\n` : [...groups].map(([why, blobs]) => html`<h4>${why}</h4>\n<ul class="small">\n${blobs.map(({ blob }) => html`<li><code>${blob.sha256}</code>${"sources" in blob && blob.sources.length > 0 && html` ${join(blob.sources.map((source) => foreign(source)), ", ")}`}</li>\n`)}</ul>\n`)}</section>
`;
}

function terms({ named }: Subject, { format, report, algorithms, guarantees }: BundleHead): Html {
  return html`<section aria-labelledby="terms">
<h2 id="terms">${OWN.terms}</h2>
<p>Labels stand alone in their column, in words. <bdi class="u">Words in this typeface</bdi> were written by a model, a source, a registry or a person. A mark, a colour or a verdict among them is a part of that text and comes from nobody else. <bdi class="u"><span class="x">U+202E</span></bdi> stands for a character that a reader would not see.</p>
<h3>What a check says when it passes</h3>
<dl>
${(Object.entries(CHECKS) as [CheckCode, string][]).filter(([code]) => named.has(code)).map(([code, text]) => html`<dt id="${code}">${code}</dt><dd>${text}</dd>\n`)}</dl>
<h3>Versions</h3>
<dl>
<dt>Format</dt><dd>${format}</dd>
<dt>Report</dt><dd>${report}</dd>
<dt>List of promises</dt><dd>${guarantees.id}, <code>${guarantees.sha256}</code></dd>
<dt>${plural(algorithms.length, "algorithm")}</dt><dd>${algorithms.join(", ")}</dd>
</dl>
</section>
`;
}
