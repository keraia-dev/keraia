// SPDX-License-Identifier: AGPL-3.0-only

// Documents at one position of the ledger. Labels, order and hashes are computed once for all answers of that position.
// Nothing here outlives it: with the next event the objects of the ledger state have changed under it.

import { type QueueKind, type SessionsState, activeHead, needsIn, sessionsState } from "@keraia/host";
import { hashJson } from "@keraia/kernel/core";
import { type ClaimModel, type ClaimRecord, type ClaimStatus, type ClaimVersion, DocumentView, type DocumentState, documentIr, documentModel, documentState, labelClaims } from "@keraia/kernel/document";
import type { Handle, LedgerPosition, Sha256, Slug, SourceId, Ulid } from "@keraia/schema";
import { ClaimRules, type State } from "../ports/index.ts";
import { type Facts, facts } from "./facts.ts";
import { type Place, byPlace } from "./page.ts";

/** Documents stay until so many claims are held. The one in use is held whatever its size. */
const CLAIMS_HELD = 20_000;

export class DocumentLook {
  readonly look: Look;
  readonly slug: Slug;
  readonly view: DocumentView;
  readonly statuses: ReadonlyMap<Ulid, ClaimStatus>;
  readonly rules: ClaimRules;
  #sections: Map<Slug, number> | undefined;
  #ordered: ClaimStatus[] | undefined;
  #hash: Sha256 | undefined;
  #model: Map<Ulid, ClaimModel> | undefined;
  #needsOf: ((status: ClaimStatus) => QueueKind[]) | undefined;

  constructor(look: Look, session: Ulid, projection: string) {
    this.look = look;
    this.view = look.viewOf(session);
    this.slug = this.view.document;
    this.statuses = labelClaims(this.view);
    this.rules = new ClaimRules(this.view, projection);
  }

  /** Hash of the document IR: what a person signs. */
  get hash(): Sha256 { return (this.#hash ??= hashJson(documentIr(this.view))); }

  /** Why a person has to look at a claim now, by the rule that also makes the items of the queue. */
  needsOf(status: ClaimStatus): QueueKind[] { return (this.#needsOf ??= needsIn(this.view))(status); }

  /** In the order of the plan; then sections it does not have, in the order in which they were first written. */
  get sections(): ReadonlyMap<Slug, number> {
    if (!this.#sections) {
      this.#sections = new Map(this.view.outline.map((slug, i) => [slug, i]));
      for (const { section } of this.view.claims.values()) if (!this.#sections.has(section)) this.#sections.set(section, this.#sections.size);
    }
    return this.#sections;
  }

  placeOf = ({ claim }: ClaimStatus): Place => [this.look.indexOf(this.slug), this.sections.get(claim.section)!, claim.slot === "heading" ? 0 : 1, claim.paragraph, claim.ord, claim.id];

  /** All claims in document order, headings first, the retracted ones in their old places. */
  get ordered(): readonly ClaimStatus[] { return (this.#ordered ??= [...this.statuses.values()].sort(byPlace(this.placeOf))); }

  /** The pieces of a claim as the kernel composes them for every renderer. */
  runsOf({ claim }: ClaimStatus): ClaimModel["runs"] | undefined {
    if (!this.#model) {
      this.#model = modelsIn(this.view);
      // Nobody renders a retracted claim any more, but the lists still show what was taken out.
      if ([...this.statuses.values()].some(({ result: { label } }) => label === "none")) {
        const ghost = this.look.viewOf(this.view.session);
        for (const record of ghost.claims.values()) if (record.state === "retracted") record.state = "active";
        for (const [id, model] of modelsIn(ghost)) if (!this.#model.has(id)) this.#model.set(id, model);
      }
    }
    return this.#model.get(claim.id)?.runs;
  }

  /** The claim as if this version were still the present one: how it would be labelled and drawn now. */
  asVersion(record: ClaimRecord, version: ClaimVersion): { status: ClaimStatus; runs: ClaimModel["runs"] | undefined; rules: ClaimRules } {
    const view = this.look.viewOf(this.view.session);
    const claim = view.claims.get(record.id)!;
    [claim.current, claim.state] = [version, "active"];
    return { status: labelClaims(view).get(record.id)!, runs: modelsIn(view).get(record.id)?.runs, rules: new ClaimRules(view, this.look.projection) };
  }
}

function modelsIn(view: DocumentView): Map<Ulid, ClaimModel> {
  const { sections } = documentModel(view);
  return new Map(sections.flatMap(({ heading, paragraphs }) => [heading, ...paragraphs.flat()]).map((claim) => [claim.claim, claim]));
}

export class Look {
  readonly head: LedgerPosition;
  readonly facts: Facts;
  readonly kernel: DocumentState;
  readonly projection: string;
  readonly #sessions: SessionsState;
  readonly #documents = new Map<Ulid, DocumentLook>();
  #index: Map<Slug, number> | undefined;
  #handles: { traces: Map<Ulid, Handle>; read: Map<SourceId, number> } | undefined;
  #canonical = new Map<SourceId, SourceId>();

  readonly #most: number;

  constructor(state: State, projection: string, most: number) {
    this.#most = most;
    this.head = state.head;
    this.facts = state.of(facts) as Facts;
    this.kernel = state.of(documentState) as DocumentState;
    this.#sessions = state.of(sessionsState) as SessionsState;
    this.projection = projection;
  }

  /** Without texts: everything that is shown was cut out and recorded when the claim was written. */
  viewOf(session: Ulid): DocumentView { return new DocumentView(this.kernel, session, () => undefined); }

  /** A document as a session sees it. */
  session(session: Ulid): DocumentLook {
    let found = this.#documents.get(session);
    this.#documents.delete(session);
    found ??= new DocumentLook(this, session, this.projection);
    this.#documents.set(session, found);
    for (const oldest of this.#documents.keys()) {
      if (oldest === session || this.held <= this.#most) break;
      this.#documents.delete(oldest);
    }
    return found;
  }

  /** Claims whose labels are in memory. */
  get held(): number { return [...this.#documents.values()].reduce((sum, { statuses }) => sum + statuses.size, 0); }

  /** The active branch of a document that exists. */
  document(slug: Slug): DocumentLook | undefined {
    const head = this.kernel.documents.has(slug) ? activeHead(this.#sessions, slug) : undefined;
    return head?.started ? this.session(head.id) : undefined;
  }

  /** All documents, or the one that is asked for. One after the other, because each is as large as it likes. */
  *documents(only?: Slug): Generator<DocumentLook> {
    for (const slug of only === undefined ? this.facts.documents.keys() : [only]) {
      const document = this.document(slug);
      if (document) yield document;
    }
  }

  indexOf(slug: Slug): number {
    this.#index ??= new Map([...this.facts.documents.keys()].map((name, i) => [name, i]));
    return this.#index.get(slug) ?? -1;
  }

  canonical(source: SourceId): SourceId {
    let found = this.#canonical.get(source);
    if (found === undefined) {
      found = source;
      const seen = new Set<SourceId>();
      for (let next: SourceId | undefined = source; next !== undefined && !seen.has(next); next = this.kernel.merged.get(next)) seen.add(found = next);
      this.#canonical.set(source, found);
    }
    return found;
  }

  get #issued() {
    if (!this.#handles) {
      this.#handles = { traces: new Map(), read: new Map() };
      for (const [handle, { target, issued }] of this.kernel.handles) {
        if (target.kind === "search") this.#handles.traces.set(target.trace, handle);
        else if (target.kind === "fragment") {
          const file = this.facts.files.get(target.snapshot);
          if (!file) continue;
          const source = this.canonical(file.stored.data.source);
          this.#handles.read.set(source, Math.max(this.#handles.read.get(source) ?? -1, ...issued.map(({ seq }) => seq)));
        }
      }
    }
    return this.#handles;
  }
  handleOf(trace: Ulid): Handle | undefined { return this.#issued.traces.get(trace); }
  /** Where a passage of this work was last shown to the agent. */
  readAt(source: SourceId): number { return this.#issued.read.get(this.canonical(source)) ?? -1; }
}

/** The last look, as long as nothing was recorded. */
export class Looks {
  readonly #projection: string;
  #last: Look | undefined;
  readonly #most: number;
  /** `most`: claims whose labels are kept, of all documents together. */
  constructor(projection: string, most = CLAIMS_HELD) { this.#projection = projection; this.#most = most; }

  at(state: State): Look {
    if (this.#last?.head.hash !== state.head.hash) this.#last = new Look(state, this.#projection, this.#most);
    return this.#last;
  }
}
