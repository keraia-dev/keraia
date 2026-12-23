// SPDX-License-Identifier: AGPL-3.0-only

// The report of a checked bibliography: every entry as it stands in the file, and what registries said about it.

import type { BibliographyEntry, BundleHead, CheckCode, LedgerEvent, Verdict } from "@keraia/schema";
import type { ReadText } from "@keraia/kernel/document";
import { asked } from "./document.ts";
import { address, record, statusWords } from "./evidence.ts";
import type { Section } from "./frame.ts";
import { type Html, type Part, foreign, html, join } from "./html.ts";
import { type SOURCE_STATUS, plural } from "./words.ts";

type CheckEvent = LedgerEvent<"check.recorded">;
/** The colours of the labels of a document: a rule passed, a rule failed, nobody knows. */
const RESULTS: Readonly<Record<Verdict, readonly [look: string, name: string]>> = { pass: ["verified", "confirmed"], fail: ["rejected", "wrong"], inconclusive: ["unverified", "undecided"] };

export class BibliographyReport {
  readonly named = new Set<CheckCode>();
  readonly #head: Extract<BundleHead, { profile: "check-bib" }>;
  readonly #recorded: LedgerEvent<"bibliography.recorded">["data"];
  readonly #entries: { entry: BibliographyEntry; checks: CheckEvent[]; verdict: Verdict }[];

  constructor(head: Extract<BundleHead, { profile: "check-bib" }>, events: readonly LedgerEvent[], read: ReadText) {
    this.#head = head;
    const recorded = events.find((event): event is LedgerEvent<"bibliography.recorded"> => event.type === "bibliography.recorded" && event.data.bibliography === head.bibliography.id)?.data;
    const text = recorded && read(recorded.entries);
    if (!recorded || text === undefined) throw new RangeError("the chain does not have the bibliography that the head names");
    this.#recorded = recorded;
    const checks = new Map<number, CheckEvent[]>();
    for (const event of events) if (event.type === "check.recorded" && "entry" in event.data.target && event.data.target.bibliography === recorded.bibliography) checks.set(event.data.target.entry, [...(checks.get(event.data.target.entry) ?? []), event]);
    this.#entries = (JSON.parse(text) as BibliographyEntry[]).map((entry, i) => {
      const own = checks.get(i) ?? [];
      const verdicts = (["D-ID", "D-RETRACT"] as const).map((code) => own.findLast(({ data }) => data.code === code)?.data.verdict ?? "inconclusive");
      return { entry, checks: own, verdict: verdicts.includes("fail") ? "fail" : verdicts.includes("inconclusive") ? "inconclusive" : "pass" };
    });
  }

  get title(): Html { return html`Check of a bibliography`; }
  get name(): string { return "Check of a bibliography"; }
  get state(): Html {
    const count = (verdict: Verdict) => this.#entries.filter((entry) => entry.verdict === verdict).length;
    return html`<p class="state">Of ${plural(this.#entries.length, "entry", "entries")}, ${count("pass")} confirmed, ${count("fail")} wrong, ${count("inconclusive")} undecided.</p>`;
  }
  get facts(): readonly (readonly [string, Part])[] { return [["Checked file", html`<code>${this.#head.bibliography.file}</code>, ${this.#head.bibliography.format}`]]; }

  *sections(): Generator<Section> {
    yield { id: "entries", title: "Entries", parts: this.#list() };
    yield { id: "unread", title: "What was not read", parts: this.#unread() };
  }

  *#list(): Generator<Html> {
    yield html`<p>Confirmed means that registries have such a work and that no registry reported a retraction. It does not mean that the work supports what somebody cites it for.</p>\n`;
    for (const [i, { entry, checks, verdict }] of this.#entries.entries()) {
      const [look, name] = RESULTS[verdict];
      const resolved = checks.flatMap(({ data }) => data.resolved ?? []).at(-1);
      yield html`<article class="claim ${look}" id="entry-${i + 1}">
<h3 class="label">${name} <a href="#entry-${i + 1}">entry ${i + 1}</a></h3>
<div class="body">
<p class="said">${record(entry.csl)}</p>
<p class="small">Key in the file: ${entry.key === "" ? "none" : foreign(entry.key)}.${resolved !== undefined && html` Found as ${address(resolved)}.`}</p>
<ul>
${checks.map((event) => {
        const code = event.data.code as keyof typeof SOURCE_STATUS;
        this.named.add(code);
        return html`<li><a href="#${code}">${code}</a>: ${statusWords({ code, event })}.${asked(event)}</li>\n`;
      })}</ul>
</div>
</article>
`;
    }
  }

  *#unread(): Generator<Html> {
    const { problems = [], citeKeys = [] } = this.#recorded;
    const keys = new Set(this.#entries.map(({ entry }) => entry.key));
    const undefinedKeys = [...new Set(citeKeys)].filter((key) => key !== "*" && !keys.has(key));
    if (undefinedKeys.length > 0) yield html`<p>Cited without an entry: ${join(undefinedKeys.map((key) => foreign(key)), ", ")}.</p>\n`;
    yield problems.length === 0 ? html`<p>The parser reported no part of the file that it could not read.</p>\n` : html`<ul>\n${problems.map(({ line, code }) => html`<li>Line ${line}: ${code.replaceAll("_", " ")}.</li>\n`)}</ul>\n`;
  }
}
