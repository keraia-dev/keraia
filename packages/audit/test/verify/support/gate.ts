// SPDX-License-Identifier: AGPL-3.0-only

// A document on its way to a release: the desk of the document tests, and what the gate records around it.

import type { Actor, EventData, EventType, Handle, LedgerEvent, Obligation, SourceId, Ulid } from "@keraia/schema";
import { readFrom } from "../../../../kernel/src/document/index.ts";
import { type ReleaseInput, nextSample, releaseObligations } from "../../../../kernel/src/release/release.ts";
import { Desk, type DeskOptions, KERNEL, PERSON, auditor } from "../../../../kernel/test/document/support/desk.ts";
import { RESULTS } from "../../../../kernel/test/document/support/example.ts";

type Verdict = "pass" | "fail" | "inconclusive";
const VERDICTS: Readonly<Record<string, Verdict>> = { f: "fail", p: "pass", i: "inconclusive" };

export class Gate extends Desk {
  readonly release: Ulid = this.id();

  constructor(options: DeskOptions = {}) { super({ auditor: true, ...options }); }

  /** What the gate knows now. `hours` later than the last event. */
  input(hours = 0): ReleaseInput {
    return { of: (projection) => this.ledger.project(projection), read: readFrom(this.blobs), branch: this.session, release: this.release, at: new Date(this.runtime.now() + hours * 3_600_000).toISOString() };
  }
  get open(): Obligation[] { return releaseObligations(this.input()); }
  get codes(): string[] { return this.open.map(({ code }) => code); }
  /** The obligations with one code, for what else a document lacks does not matter to a test. */
  found(code: Obligation["code"], input = this.input()): Obligation[] { return releaseObligations(input).filter((obligation) => obligation.code === code); }

  last<T extends EventType>(type: T): LedgerEvent<T> { return this.ledger.events.findLast((event) => event.type === type) as LedgerEvent<T>; }

  /** A paper of its own with one passage; returns the handle of the passage. */
  source(id: SourceId = "doi:10.1000/dense", options: Partial<Parameters<Desk["paper"]>[0]> = {}): Handle { return this.paper({ id, text: RESULTS, ...options })[0]!; }
  /** A line in a section of its own, whose title a person has signed. */
  claim(line: string, actor?: Actor): Handle {
    const claim = this.line(line, actor && { actor }).handle!;
    const { section } = this.view.claim(claim)!;
    this.decide([...this.view.claims.values()].find((one) => one.section === section && one.slot === "heading")!.handle!, "sign");
    return claim;
  }

  /** A whole audit by the auditor in office. `probes` has one letter for each: noticed (`f`), believed (`p`) or undecided (`i`). */
  audit(verdicts: Readonly<Record<string, Verdict>>, { probes = "ffffffffff", by = auditor(), outcome = "completed", kind = "antonym" }: { probes?: string; by?: Actor; outcome?: "completed" | "aborted"; kind?: EventData<"probe.recorded">["kind"] } = {}): Ulid {
    this.startAudit();
    const { audit } = this.last("audit.started").data;
    for (const [claim, verdict] of Object.entries(verdicts)) this.verdict(claim as Handle, "M-SUPPORT-AUDIT", verdict, by);
    this.probe(audit, probes, by, kind);
    this.endAudit(outcome);
    return audit;
  }
  probe(audit: Ulid, probes: string, by: Actor = auditor(), kind: EventData<"probe.recorded">["kind"] = "antonym"): void {
    for (const letter of probes) this.record({ type: "probe.recorded", actor: by, session: this.session, data: { probe: this.id(), audit, kind, of: { claim: this.id(), version: 1 }, statement: "It never helps.", fragments: [this.id()], verdict: VERDICTS[letter]! } });
  }

  /** Records the draw that is due, as the gate does. */
  draw(): EventData<"release.sampled"> | null {
    const data = nextSample(this.input());
    if (data) this.record({ type: "release.sampled", actor: KERNEL, session: this.session, data });
    return data;
  }
  accept(obligation: Obligation, { actor = PERSON, release = this.release }: { actor?: Actor; release?: Ulid } = {}): void {
    this.record({ type: "human.decided", actor, session: this.session, data: { decision: "acknowledge", release, obligation, reason: "I have looked at it." } });
  }
}

/** A whole sentence of the paper, which is all that a quotation may consist of. */
export const quoting = (passage: Handle): string => `{q} [[${passage} "The dense retriever outperforms" … "length of the passages is."]]`;
export const refOf = (desk: Desk, claim: Handle): { claim: Ulid; version: number } => { const { claim: id, version } = desk.view.claim(claim)!.current; return { claim: id, version }; };
