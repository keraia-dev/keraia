// SPDX-License-Identifier: AGPL-3.0-only

// A sentence of the document with its label, the reason for it, its evidence, and everything that anybody recorded about it.

import type { CheckCode, LedgerEvent, Sha256, Ulid } from "@keraia/schema";
import { type ClaimModel, type ClaimRecord, type ClaimVersion, type DocumentModel, type DocumentView, type GivenVerdict, type Run, auditorVerdicts } from "@keraia/kernel/document";
import { Works, evidenceOf, statusOf } from "./evidence.ts";
import { type Html, type Part, foreign, html, join } from "./html.ts";
import { KINDS, flagWords, labelWords, outcomeWords, when, who, why, words } from "./words.ts";

type Decision = LedgerEvent<"human.decided">;
/** The parts of a decision about one version of a sentence. */
type OnClaim = Extract<Decision["data"], { on: Sha256 }>;

/** The handle, or the end of the ID if the event that gave the handle is hidden. */
const shortName = ({ id, handle }: ClaimRecord): string => handle ?? id.slice(-6);

export class Claims {
  readonly model: DocumentModel;
  readonly view: DocumentView;
  readonly works: Works;
  /** Checks that the report names; the list at its end explains them. */
  readonly named = new Set<CheckCode>();
  readonly #events: ReadonlyMap<number, LedgerEvent>;
  readonly #verdictOn: (version: ClaimVersion) => GivenVerdict | null;
  readonly #language: string | undefined;
  readonly #direction: "rtl" | "ltr";

  constructor(model: DocumentModel, events: readonly LedgerEvent[]) {
    this.model = model;
    this.view = model.view;
    this.works = new Works(model.view);
    this.#events = new Map(events.map((event) => [event.seq, event]));
    this.#verdictOn = auditorVerdicts(model.view);
    this.#language = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(model.view.language) ? model.view.language : undefined;
    this.#direction = /^(?:ar|dv|fa|he|ps|sd|ug|ur|yi)(?:-|$)/i.test(model.view.language) ? "rtl" : "ltr";
  }

  check(code: CheckCode): Html {
    this.named.add(code);
    return html`<a href="#${code}">${code}</a>`;
  }
  /** The short name of a sentence, as a link. */
  name(claim: Ulid): Html {
    const known = this.view.claims.get(claim);
    return known ? html`<a href="#${claim}">${shortName(known)}</a>` : html`<code>${claim}</code>`;
  }
  names(claims: readonly Ulid[]): Html { return html`${join(claims.map((claim) => this.name(claim)), ", ")}`; }

  decision(claim: ClaimRecord): OnClaim | undefined {
    return this.view.decisionsOn(claim.current).flatMap(({ data }) => ("on" in data && data.decision !== "override" ? [data] : [])).at(-1);
  }

  /** Results about sources that would count against a version if a person had not set them aside. */
  lifted(version: ClaimVersion): Html[] {
    const found = version.content.evidence.flatMap(({ fragment }) => this.view.fragment(fragment) ?? []).flatMap((fragment) => statusOf(this.view, fragment).map(({ code, event }) => ({ source: fragment.source, code, data: event?.data })));
    return this.view.decisionsOn(version).flatMap(({ data }) => {
      if (data.decision !== "override") return [];
      const now = found.find(({ source, code }) => source === data.source && code === data.check)?.data;
      return now && now.verdict === data.observed.verdict && ("reason" in now ? now.reason : undefined) === data.observed.reason ? [html`${this.check(data.check)} ${outcomeWords(data.observed)}`] : [];
    });
  }

  sentence(runs: readonly Run[]): Html {
    const part = (run: Run): Part => {
      if (run.t === "cite") return html` ${this.works.cite(run.sources)}`;
      if (run.t === "kernel") return run.text;
      const text = foreign(run.text, Infinity);
      return run.t === "quote" ? html`\u201c${text}\u201d` : run.t === "value" ? html`<ins>${text}</ins>` : text;
    };
    return html`${runs.map(part)}`;
  }

  card(claim: ClaimModel): Html {
    const { claim: record, version, result } = this.model.statuses.get(claim.claim)!;
    const against = "against" in (this.decision(record) ?? {});
    const lifted = this.lifted(version);
    const evidence = evidenceOf(this.works, version, (code) => this.check(code));
    return html`<article class="claim ${claim.label}" id="${claim.claim}">
<h4 class="label">${labelWords(claim)} <a href="#${claim.claim}">${shortName(record)}</a></h4>
<div class="body">
<p class="${version.slot === "heading" ? "said title" : "said"}" dir="${this.#direction}"${this.#language !== undefined && html` lang="${this.#language}"`}>${this.sentence(claim.runs)}</p>
<p class="why">${version.slot === "heading" ? "Section title" : KINDS[claim.kind]}. ${why(claim.kind, result, { against, lifted: lifted.length > 0 })}${lifted.length > 0 && html` A person set aside what a check of the source found: ${join(lifted, ", ")}.`}${claim.kind === "authorial" && (this.decision(record)?.decision === "sign" ? " A person signed it." : " Nobody has signed it.")}</p>
${claim.flags.length > 0 && html`<p>Note: ${claim.flags.map(flagWords).join("; ")}.</p>\n`}<div class="more">
${(version.content.premises ?? []).length > 0 && html`<p class="small">It follows from ${this.names(version.content.premises!)}.</p>\n`}${this.#searches(version)}${evidence}${this.#checks(version)}${this.#history(record)}</div>
</div>
</article>
`;
  }

  /** Everything that a statement about a search rests on, with the records that came back: a reader can look at them. */
  #searches({ content: { traces = [] } }: ClaimVersion): Html | false {
    return traces.length > 0 && html`<ul class="small">\n${traces.flatMap((id) => this.view.state.traces.get(id) ?? []).map(({ ts, data: { query, filters, registries, results } }) => {
      const answers = results.map(({ registry, count, ids }) => html`${registry} reported ${count}, returned ${ids.length}${ids.length > 0 && html` (${foreign(ids.join(", "), 2_000)})`}`);
      const silent = registries.filter((name) => !results.some(({ registry }) => registry === name)).map((name) => `${name} did not answer`);
      const limits = Object.entries(filters).map(([name, value]) => html`, ${name} ${foreign(value)}`);
      return html`<li>${when(ts)}, \u201c${foreign(query, Infinity)}\u201d${limits}: ${join([...answers, ...silent], "; ")}.</li>\n`;
    })}</ul>\n`;
  }

  #checks(version: ClaimVersion): Html {
    const last = new Map(this.view.checksOf(version).filter(({ data }) => data.code.startsWith("D-")).map(({ data }) => [data.code, data]));
    const passed = [...last.values()].filter(({ verdict }) => verdict === "pass").map(({ code }) => { this.named.add(code); return html`<span class="one">${code}</span>`; });
    const others = [...last.values()].filter(({ verdict }) => verdict !== "pass").map((data) => html`${this.check(data.code)} ${outcomeWords(data)}`);
    const missing = this.model.statuses.get(version.claim)!.result.missing?.flatMap((code) => (code === "premise" ? [] : [html`${this.check(code)} without a result`])) ?? [];
    return html`<p class="small">Rules: ${join([...others, ...missing, passed.length > 0 && html`passed ${join(passed, ", ")}`], "; ")}.</p>\n`;
  }

  /** In the order of the ledger: every version, every verdict of a model, every decision of a person, every pause. */
  #history(claim: ClaimRecord): Html {
    const at = (seq: number) => when(this.#events.get(seq)!.ts);
    const rows: { seq: number; row: Html }[] = [];
    for (const version of claim.versions) {
      const [n, counts] = [version.version, this.#verdictOn(version)];
      const old = version !== claim.current && html` It read: ${foreign(version.content.cm, Infinity)}`;
      rows.push({ seq: version.seq, row: html`Version ${n} was written by ${who(version.author)}${version.postAudit && " after an audit"}.${old}` });
      for (const event of this.view.checksOf(version).filter(({ data }) => data.code.startsWith("M-"))) {
        const { actor, data } = event;
        const counting = data.code !== "M-SUPPORT-AUDIT" ? "" : counts?.event !== event ? " This verdict does not count." : counts.settled ? " This verdict counts." : " This verdict counts once its audit has ended.";
        const said = data.verdict === "pass" ? "judged that the passages support the sentence" : data.verdict === "fail" ? "judged that the passages do not support the sentence" : "did not come to a judgement";
        rows.push({ seq: event.seq, row: html`${data.code === "M-SUPPORT-AUDIT" ? "The auditor," : "The first check,"} ${who(actor)}, ${said}${"reason" in data && `: ${words(data.reason)}`}${data.issue !== undefined && data.issue !== "none" && ` (${data.issue})`}${data.score !== undefined && `, score ${data.score}`} (${this.check(data.code)}, version ${n}).${counting}` });
      }
      for (const event of this.view.decisionsOn(version)) rows.push({ seq: event.seq, row: html`${who(event.actor)} ${this.#decided(event.data as OnClaim)}` });
    }
    for (const { seq, state } of claim.states.slice(1)) {
      const event = this.#events.get(seq)!;
      if (state === "retracted") rows.push({ seq, row: html`${who(event.actor)} took the sentence out${event.type === "claim.retracted" && `: ${words(event.data.reason)}`}.` });
      else if (state !== "active") rows.push({ seq, row: state === "parked" ? html`The agent gave up on it for now.` : html`The agent asked a person about it.` });
    }
    rows.sort((a, b) => a.seq - b.seq);
    return html`<ol class="small">${rows.map(({ seq, row }) => html`<li>${at(seq)}. ${row}</li>\n`)}</ol>\n`;
  }

  #decided(data: OnClaim): Html {
    const version = `version ${data.version}`;
    const [does, reason] = ((): [Part, string?] => {
      switch (data.decision) {
        case "sign": return "against" in data ? [`signed ${version} against the verdict of the auditor`, data.reason] : [`signed ${version}`];
        case "override": return [html`set the result \u201c${outcomeWords(data.observed)}\u201d of ${this.check(data.check)} for ${this.works.cite([data.source])} aside in ${version}`, data.reason];
        case "reject": return [`rejected ${version}`];
        case "accept_unverified": return [`kept ${version} without verification`];
        case "request_revision": return [`sent ${version} back for revision`];
        case "retract": return [`took ${version} out`];
      }
    })();
    return html`${does}${data.comment && ", with a comment in the chat record"}.${reason !== undefined && html` Reason: ${foreign(reason, Infinity)}`}`;
  }

  /** A sentence that is no part of the document any more, as it was typed. */
  gone(claim: ClaimRecord): Html {
    return html`<article class="claim" id="${claim.id}">
<h4 class="label">taken out <a href="#${claim.id}">${shortName(claim)}</a></h4>
<div class="body">
<p class="said">${foreign(claim.current.content.cm, Infinity)}</p>
<div class="more">
${this.#history(claim)}</div>
</div>
</article>
`;
  }
}
