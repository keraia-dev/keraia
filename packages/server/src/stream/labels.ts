// SPDX-License-Identifier: AGPL-3.0-only

// Which claims are shown in another way than before, and by which event. Nothing here knows the rules of a label: the
// kernel computes all labels of a document before and after, and this compares. So a cause that nobody thought of is
// found as well, as long as `scopeOf` says that the document has to be looked at.
//
// Several commands may be compared at once, and a client may have read between two of them. So a claim is named with the
// last event that could have changed it, also if it is again what it was before the first one (STREAM-28).

import type { Projection } from "@keraia/kernel/core";
import { DocumentView, documentState, labelClaims } from "@keraia/kernel/document";
import type { EventData, EventType, LedgerEvent, Slug, Ulid } from "@keraia/schema";
import type { Affected } from "../contract/index.ts";
import { ClaimRules, type Clock, type History, type State } from "../ports/index.ts";

type Claim = Affected["claims"][number];

interface Labelled extends Claim {
  /** Everything an answer says about its label: the basis, and what stands beside it without being a part of it. */
  readonly shown: string;
  /** Itself, the works and snapshots it cites, its premises with theirs, and for a title what is written under it (`textOf`). */
  readonly restsOn: ReadonlySet<string>;
}
interface Labels {
  readonly claims: ReadonlyMap<Ulid, Labelled>;
  /** What any of them rests on. */
  readonly names: ReadonlySet<string>;
}
/** A title covers which claims stand under it and what they say, but not what a check or a person says about them. */
const textOf = (claim: Ulid): string => `text of ${claim}`;
const NONE: Labels = { claims: new Map(), names: new Set() };

/** More events than this, and it is cheaper to learn everything anew. */
const FAR = 10_000;

/** The session at the head of the active branch of each document (EVENTS.md, "Sessions and branches"). */
interface Heads { readonly heads: Map<Slug, Ulid>; readonly created: Set<Slug>; readonly branched: Set<Ulid> }
const branchHeads: Projection<Heads> = {
  init: () => ({ heads: new Map(), created: new Set(), branched: new Set() }),
  on: {
    "document.created": ({ created }, { data }) => { created.add(data.document); },
    "document.branch_selected": ({ heads }, { data }) => { heads.set(data.document, data.branch); },
    "session.branched": ({ branched }, { session }) => { if (session) branched.add(session); },
    "session.started": ({ heads, created, branched }, { session, data: { document, continues } }) => {
      if (!session || branched.has(session)) return;
      const head = heads.get(document);
      if (continues ? continues.session === head : head === undefined || !created.has(document)) heads.set(document, session);
    },
  },
};

/** What an event can change: a claim, those that cite something, all of the document of a claim, of a document or of the project, or nothing. */
type Scope = { claim: Ulid; written?: boolean } | { cited: readonly string[] } | { documentOf: Ulid } | { document: Slug } | "project" | undefined;
type Scoped<T extends EventType> = "none" | "project" | ((data: EventData<T>, subjects: Subjects) => Scope);

/** What the later events of an audit or a question do not repeat: its document, its claim. */
interface Subjects { readonly audits: Map<Ulid, Slug>; readonly questions: Map<Ulid, Ulid> }
const subjects: Projection<Subjects> = {
  init: () => ({ audits: new Map(), questions: new Map() }),
  on: {
    "audit.started": ({ audits }, { data }) => { audits.set(data.audit, data.document); },
    "claim.escalated": ({ questions }, { data }) => { questions.set(data.escalation, data.claim); },
  },
};

const ofClaim = ({ claim }: { claim: Ulid }): Scope => ({ claim });
const written = ({ claim }: { claim: Ulid }): Scope => ({ claim, written: true });
const ofDocument = ({ document }: { document: Slug }): Scope => ({ document });

/** A type without an entry does not compile. A test compares the outcome with labels computed anew after every event. */
const SCOPES: { readonly [T in EventType]: Scoped<T> } = {
  "claim.asserted": written, "claim.revised": written, "claim.retracted": written, "claim.parked": ofClaim, "claim.escalated": ofClaim,
  "human.decided": (data) => ("claim" in data ? { claim: data.claim, written: data.decision === "retract" } : undefined),
  // Whoever audits last is in office, and then the verdicts of another auditor do not count for any claim.
  "check.recorded": ({ code, target }) => ("claim" in target ? (code === "M-SUPPORT-AUDIT" ? { documentOf: target.claim } : { claim: target.claim }) : "source" in target ? { cited: [target.source, ...(target.snapshot ? [target.snapshot] : [])] } : "snapshot" in target ? { cited: [target.snapshot] } : undefined),
  "source.merged": ({ from, into }) => ({ cited: [from, into] }),
  // A fragment keeps the facts of its snapshot from when it was cut. If the same one is cut again, it has new ones.
  "fragments.segmented": ({ snapshot }) => ({ cited: [snapshot] }),
  // The auditor, its prompt and the policy belong to the session.
  "session.started": ofDocument, "session.branched": ofDocument, "document.branch_selected": ofDocument, "document.created": ofDocument,
  // Verdicts of an audit count when it is complete.
  "audit.started": ofDocument,
  "audit.completed": ({ audit }, { audits }) => (audits.has(audit) ? { document: audits.get(audit)! } : "project"),
  "escalation.answered": ({ escalation }, { questions }) => (questions.has(escalation) ? { claim: questions.get(escalation)! } : undefined),
  "glossary.updated": "project", "policy.recorded": "project",

  "project.initialized": "none", "config.recorded": "none", "plan.recorded": "none", "plan.confirmed": "none",
  "session.paused": "none", "session.resumed": "none", "session.ended": "none", "context.epoch_started": "none",
  "input.received": "none", "model.requested": "none", "model.responded": "none", "assistant.visible": "none",
  "tool.called": "none", "tool.completed": "none", "tool.failed": "none", "tool.denied": "none",
  "exec.started": "none", "exec.completed": "none", "workspace.written": "none", "workspace.observed": "none",
  "search.performed": "none", "source.registered": "none", "snapshot.stored": "none", "snapshot.extracted": "none", "handle.issued": "none", "bibkey.assigned": "none", "probe.recorded": "none",
  "document.submitted": "none", "document.built": "none", "release.started": "none", "release.gated": "none", "release.sampled": "none", "release.signed": "none", "bundle.exported": "none",
  "queue.item_created": "none", "escalation.raised": "none",
  "ledger.lock_recovered": "none", "ledger.recovered": "none", "bibliography.recorded": "none",
};

function scopeOf({ type, data }: LedgerEvent, known: Subjects): Scope {
  const scoped = SCOPES[type] as Scoped<EventType>;
  return scoped === "none" ? undefined : scoped === "project" ? scoped : scoped(data as never, known);
}

interface Asked { readonly event: LedgerEvent; readonly scope: NonNullable<Scope> }

/** The first and the last event that could have changed something. */
interface Span { readonly first: LedgerEvent; readonly last: LedgerEvent }
const spanOf = (spans: readonly (Span | undefined)[]): Span | undefined =>
  spans.reduce((all, span) => (!all || !span ? all ?? span : { first: span.first.seq < all.first.seq ? span.first : all.first, last: span.last.seq > all.last.seq ? span.last : all.last }), undefined);
/** More than one command, so somebody may have read in between. Nobody reads in the middle of one. */
const isLonger = ({ first, last }: Span): boolean => first !== last && (first.command === undefined || first.command.key !== last.command?.key);

/** Which events could have changed a claim: those that concern the whole document, and those about anything it rests on. */
function causesIn(relevant: readonly Asked[]): { readonly wide: Span | undefined; of(claim: Labelled): Span | undefined } {
  let wide: Span | undefined;
  const named = new Map<string, Span | undefined>();
  for (const { event, scope } of relevant) {
    const span = { first: event, last: event };
    if (scope === "project" || "document" in scope || "documentOf" in scope) wide = spanOf([wide, span]);
    else for (const name of "claim" in scope ? [scope.claim, ...(scope.written ? [textOf(scope.claim)] : [])] : scope.cited) named.set(name, spanOf([named.get(name), span]));
  }
  return { wide, of: ({ restsOn }) => spanOf([wide, ...[...restsOn].map((name) => named.get(name))]) };
}

export class LabelWatch {
  readonly #history: Pick<History, "head" | "read" | "after">;
  readonly #clock: Pick<Clock, "turn">;
  readonly #most: number;
  readonly #known = new Map<Slug, Labels>();
  /** Position that `#known` reflects. */
  #at = -1;
  /** By `seq` of the event that caused it. */
  readonly #found = new Map<number, { claims: Claim[]; more: boolean }>();
  readonly #failed: (document: Slug, error: unknown) => void;
  #preparing: Promise<void> | undefined;

  /** `most`: claims in one frame. `failed`: labels could not be computed; clients are told to read the document. */
  constructor(options: { history: Pick<History, "head" | "read" | "after">; clock: Pick<Clock, "turn">; most: number; failed: (document: Slug, error: unknown) => void }) {
    this.#history = options.history;
    this.#clock = options.clock;
    this.#most = options.most;
    this.#failed = options.failed;
  }

  /** Learns the present labels, one document per turn of the event loop. Needed before the first client is live. */
  prepare(): Promise<void> {
    return this.#preparing ??= this.#learn().finally(() => { this.#preparing = undefined; });
  }

  async #learn(): Promise<void> {
    const at = this.#history.head.seq;
    if (this.ready && at - this.#at < FAR) return this.follow();
    this.#at = -1;
    for (const document of this.#history.read((state) => [...state.of(branchHeads).heads.keys()])) {
      this.#history.read((state) => { this.#known.set(document, this.#labelsOf(state, document) ?? NONE); });
      await this.#clock.turn();
    }
    this.#at = at;
    this.follow();
  }

  get ready(): boolean { return this.#at !== -1; }

  /**
   * Compares the present labels with those known, if anything was recorded in between that could have changed one.
   * `given` are the last events of the ledger, for a caller who has them at hand.
   */
  follow(given: readonly LedgerEvent[] = []): void {
    if (!this.ready || this.#history.head.seq === this.#at) return;
    const events = given[0]?.seq === this.#at + 1 ? given : this.#history.after(this.#at, Infinity);
    this.#history.read((state) => {
      const asked = events.flatMap((event) => {
        const scope = scopeOf(event, state.of(subjects));
        return scope === undefined ? [] : [{ event, scope }];
      });
      if (asked.length > 0) for (const document of state.of(branchHeads).heads.keys()) this.#compare(state, document, asked);
    });
    this.#at = this.#history.head.seq;
  }

  #labelsOf(state: State, document: Slug): Labels | undefined {
    try {
      return labelsOf(state, document);
    } catch (error) {
      this.#failed(document, error);
      return undefined;
    }
  }

  #compare(state: State, document: Slug, asked: readonly Asked[]): void {
    const before = this.#known.get(document) ?? NONE;
    const homes = state.of(documentState).claimDocuments;
    const concerns = ({ scope }: Asked, { names }: Labels): boolean => scope === "project" || ("document" in scope ? scope.document === document
      : "cited" in scope ? scope.cited.some((name) => names.has(name)) : homes.get("claim" in scope ? scope.claim : scope.documentOf) === document);
    if (!asked.some((one) => concerns(one, before))) return;
    const after = this.#labelsOf(state, document);
    this.#known.set(document, after ?? NONE);
    // A source may be cited since the same look only.
    const relevant = asked.filter((one) => concerns(one, before) || (after && concerns(one, after)));
    const last = relevant.at(-1)!.event;
    if (!after) return this.#note(last);

    const causes = causesIn(relevant);
    const { wide } = causes;
    // In between the document may have been another one, with claims that nobody knows now, or in the hands of another auditor.
    const told = wide && isLonger(wide) ? wide.last.seq : -1;
    if (told !== -1) this.#note(wide!.last);
    for (const [id, claim] of after.claims) {
      const cause = causes.of(claim);
      if (before.claims.get(id)?.shown !== claim.shown || (cause && isLonger(cause) && cause.last.seq > told)) this.#note(cause?.last ?? last, claim);
    }
    // Claims of a branch that is no longer the document have no label any more.
    if ([...before.claims.keys()].some((claim) => !after.claims.has(claim))) this.#note(last);
  }

  /** Without a claim: something changed that no list can name. */
  #note({ seq }: LedgerEvent, labelled?: Claim): void {
    const found = this.#found.get(seq) ?? { claims: [], more: false };
    this.#found.set(seq, found);
    if (labelled && found.claims.length < this.#most) {
      const { claim, version, document, label, by } = labelled;
      found.claims.push({ claim, version, document, label, ...(by && { by }) });
    } else found.more = true;
  }

  /** What an event has changed. Each answer is given once. */
  take(seq: number): Affected | undefined {
    const affected = this.#found.get(seq);
    this.#found.delete(seq);
    return affected;
  }

  /** Nobody asks for what was found so far. */
  drop(): void { this.#found.clear(); }
}

function labelsOf(state: State, document: Slug): Labels {
  const head = state.of(branchHeads).heads.get(document);
  const known = state.of(documentState);
  if (head === undefined || !known.claimEvents.has(document)) return NONE;
  // Labels rest on recorded facts, so no text has to be read for them.
  const view = new DocumentView(known, head, () => undefined);
  // Compared only with others of this process, so the rules by which it was computed do not matter.
  const rules = new ClaimRules(view, "");
  const claims = new Map<Ulid, Labelled>();
  const under = Map.groupBy([...view.claims.values()].filter(({ slot }) => slot === "body"), ({ section }) => section);
  // The kernel puts what it had to look into first.
  for (const [id, status] of labelClaims(view)) {
    const { claim: { state: standing, slot, section }, version, result: { label }, flags } = status;
    const by = rules.by(status);
    const cites = version.content.evidence.flatMap(({ fragment }) => {
      const found = view.fragment(fragment);
      return found ? [found.source, found.facts.source, found.snapshot] : [];
    });
    const premises = (version.content.premises ?? []).flatMap((premise) => [premise, ...(claims.get(premise)?.restsOn ?? [])]);
    const below = slot === "heading" ? (under.get(section) ?? []).map((claim) => textOf(claim.id)) : [];
    // A claim that was taken out has no label; the contract shows it as rejected.
    claims.set(id, {
      claim: id, version: version.version, document, label: label === "none" ? "rejected" : label, ...(by && { by }),
      shown: [rules.basis(status), standing, ...flags].join(" "), restsOn: new Set([id, ...cites, ...premises, ...below]),
    });
  }
  return { claims, names: new Set([...claims.values()].flatMap(({ restsOn }) => [...restsOn])) };
}
