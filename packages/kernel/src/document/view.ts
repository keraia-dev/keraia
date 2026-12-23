// SPDX-License-Identifier: AGPL-3.0-only

import type { CheckCode, EventData, Handle, HandleTarget, LedgerEvent, Policy, RoleBinding, Sha256, Slug, SourceId, Span, TextStructure, Ulid } from "@keraia/schema";
import { type BlobAddress, BlobError, type BlobStore } from "../core/index.ts";
import { type NumberToken, numberTokens } from "./numbers.ts";
import { fragmentTokens } from "./segment.ts";
import { type ClaimRecord, type ClaimStatus, type ClaimVersion, type DocumentState, type FragmentFacts, type PlanSignature, type TextFacts, contentOf } from "./state.ts";
import { isWhole } from "./whole.ts";

/** Content of a blob, or undefined if it is not at hand: a bundle leaves out texts that may not be shared. */
export type ReadText = (blob: BlobAddress) => string | undefined;

export const readFrom = (blobs: BlobStore): ReadText => (blob) => {
  try {
    return blobs.getText(blob);
  } catch (error) {
    if (error instanceof BlobError && error.code === "missing") return undefined;
    throw error;
  }
};

export interface FragmentView extends FragmentFacts {
  id: Ulid;
  source: SourceId;
  /** Text of the fragment as code points, if the text of the snapshot is at hand. */
  chars?: readonly string[];
  /** Numbers with their places in `chars`. */
  tokens?: NumberToken[];
}

type Placed = { seq: number; session?: Ulid };
type CheckEvent = LedgerEvent<"check.recorded">;

/** Checks whose result changes with the glossary, and those that change with the policy as well. */
const OF_GLOSSARY: ReadonlySet<CheckCode> = new Set(["D-NUM", "D-NUM-AUTHORIAL", "D-NUM-RUN"]);
const OF_POLICY: ReadonlySet<CheckCode> = new Set([...OF_GLOSSARY, "D-QUOTE-LEN", "D-ACCESS"]);

const LARGEST_WORK_FILE = 4_000_000;
/** Numbers of a table with nothing but commas between them. In prose that is one odd number, and `12,345.6` is one everywhere. */
const ROW = /(?<![\d.,])(?!\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![.,]?\d))[\d.]+(?:,[-+]?[\d.]+)+/g;

/**
 * A document as one session sees it: its own events, and those of its ancestors up to where it continues them
 * (EVENTS.md, "Sessions and branches"). Everything here follows from the ledger and the blobs.
 */
export class DocumentView {
  readonly state: DocumentState;
  readonly session: Ulid;
  readonly document: Slug;
  readonly #read: ReadText;
  readonly #lineage = new Map<Ulid, number>();
  readonly #texts = new Map<TextFacts, { chars: readonly string[]; structure: TextStructure } | undefined>();
  readonly #fragments = new Map<Ulid, FragmentView | null>();
  readonly #numbers = new Map<Sha256, ReadonlyMap<string, number>>();
  #claims: Map<Ulid, ClaimRecord> | undefined;

  constructor(state: DocumentState, session: Ulid, read: ReadText) {
    const facts = state.sessions.get(session);
    if (!facts) throw new RangeError(`session ${session} is not in the ledger`);
    this.state = state;
    this.session = session;
    this.document = facts.document;
    this.#read = read;
    let limit = Infinity;
    for (let place: { session: Ulid; seq: number } | undefined = { session, seq: Infinity }; place && !this.#lineage.has(place.session); place = state.sessions.get(place.session)?.parent) {
      limit = Math.min(limit, place.seq);
      this.#lineage.set(place.session, limit);
    }
  }

  /** Whether an event belongs to the history of this session. Events without a session belong to every history. */
  has({ seq, session }: Placed): boolean {
    return session === undefined || seq <= (this.#lineage.get(session) ?? -1);
  }

  /**
   * Whether an event belongs to this history or to a conversation it asked for. For accounts of what was done, never for
   * what a claim may rest on: that is `has`. A conversation counts as a whole, also what a person said in it later.
   */
  covers({ seq, session }: Placed): boolean {
    return this.has({ seq, ...(session !== undefined && { session }) }) || this.#asked(session);
  }

  /** Families of the models that answered in a conversation this history asked for. */
  colleagues(): ReadonlySet<string> {
    return new Set([...this.state.sessions].flatMap(([session, { families = [] }]) => (this.#asked(session) ? [...families] : [])));
  }

  #asked(session: Ulid | undefined): boolean {
    const asker = session === undefined ? undefined : this.state.sessions.get(session)?.asker;
    return asker !== undefined && this.has(asker);
  }

  get language(): string { return this.state.documents.get(this.document)?.language ?? "en"; }
  get title(): string { return this.state.documents.get(this.document)?.title ?? this.document; }

  /** The policy the session is bound to, so a later change does not reach into it. */
  get policyHash(): Sha256 {
    const hash = this.#policyOf(this.session);
    if (!hash || !this.state.policies.has(hash)) throw new RangeError("the ledger has no policy for this session");
    return hash;
  }
  get policy(): Policy { return this.state.policies.get(this.policyHash)!; }
  #policyOf(session: Ulid): Sha256 | undefined { return this.state.sessions.get(session)?.policy; }

  get auditor(): RoleBinding { return this.state.sessions.get(this.session)!.auditor ?? { method: "none" }; }
  get auditorPrompt(): Sha256 | undefined { return this.state.sessions.get(this.session)!.prompts?.auditor?.sha256; }

  /** Terms with digits that are names, so they have a letter. Only a person adds them; the last word counts. */
  get glossary(): string[] {
    const terms = new Set(this.policy.numbers.glossary);
    for (const { data } of this.#glossaryChanges()) {
      for (const term of data.added) terms.add(term);
      for (const term of data.removed) terms.delete(term);
    }
    return [...terms].filter((term) => /\p{L}/u.test(term));
  }
  #glossaryChanges() { return this.state.glossary.filter(({ actor }) => actor.kind === "human"); }

  /** The plan in force: the last one that a person confirmed, or the kernel for a person who chose that (`auto`). */
  get #plan(): EventData<"plan.recorded"> | undefined {
    const confirmed = this.state.confirmations.filter((event) => this.has(event) && (event.actor.kind === "human" || (event.actor.kind === "kernel" && event.data.auto)));
    return confirmed.map(({ data }) => this.state.plans.get(data.plan)).findLast((plan) => plan?.document === this.document);
  }
  get outline(): Slug[] { return this.#plan?.outline.map(({ section }) => section) ?? []; }
  get planConfirmed(): boolean { return this.state.documents.has(this.document) && this.#plan !== undefined; }
  get plan(): Ulid | undefined { return this.#plan?.plan; }
  /** The signature of a person under the plan in force. */
  get planSignature(): PlanSignature | undefined { return this.#planSignatures.findLast(({ data }) => data.plan === this.plan); }
  get #planSignatures() { return this.state.planSignatures.filter((event) => this.has(event) && event.actor.kind === "human"); }

  /**
   * How a person has read the title of the document: they have confirmed a plan that has it word for word, or signed one that
   * the kernel had confirmed. No claim stands behind this title, so nothing else says who answers for it.
   */
  get titleRead(): LedgerEvent<"plan.confirmed"> | PlanSignature | undefined {
    const confirmed = this.state.confirmations.filter((event) => this.has(event) && event.actor.kind === "human");
    return [...confirmed, ...this.#planSignatures].find(({ data }) => {
      const plan = this.state.plans.get(data.plan);
      return plan?.document === this.document && [plan.question, ...plan.outline.map(({ title }) => title)].includes(this.title);
    });
  }

  // ---- handles ----

  /** What a handle stands for, and whether this history issued it before `seq`. */
  resolve(handle: Handle, seq: number): { target: HandleTarget; read: boolean } | null {
    const entry = this.state.handles.get(handle);
    return entry ? { target: entry.target, read: entry.issued.some((issue) => issue.seq < seq && this.has(issue)) } : null;
  }

  // ---- sources ----

  /** The work a source was merged into, usually the published version of a preprint. */
  canonical(source: SourceId): SourceId {
    const seen = new Set<SourceId>();
    for (let next: SourceId | undefined = source; next !== undefined && !seen.has(next); next = this.state.merged.get(next)) {
      seen.add(next);
      source = next;
    }
    return source;
  }

  fragment(id: Ulid): FragmentView | null {
    let found = this.#fragments.get(id);
    if (found === undefined) this.#fragments.set(id, (found = this.#fragment(id)));
    return found;
  }

  #fragment(id: Ulid): FragmentView | null {
    const fragment = this.state.fragments.get(id);
    if (!fragment) return null;
    const { start, end } = fragment.record;
    const text = fragment.refs && this.#text(fragment.refs);
    return { ...fragment, id, source: this.canonical(fragment.facts.source), ...(text && { chars: text.chars.slice(start, end), tokens: fragmentTokens(text.chars, start, end, text.structure) }) };
  }

  /** Whether a place in a fragment is made of whole sentences. That takes the text around the fragment. Without the text nothing is. */
  isWhole({ refs, record }: FragmentView, { start, end }: Span): boolean {
    const text = refs && this.#text(refs);
    return text !== undefined && isWhole(text.chars, text.structure, record.start + start, record.start + end);
  }

  #text(refs: TextFacts) {
    if (!this.#texts.has(refs)) {
      const [text, structure] = [this.#read(refs.text), this.#read(refs.structure)];
      this.#texts.set(refs, text === undefined || structure === undefined ? undefined : { chars: [...text], structure: JSON.parse(structure) as TextStructure });
    }
    return this.#texts.get(refs);
  }

  /** Where each number first stands in a file of the work area. What is no text or too long has none; `undefined`: it is not at hand. */
  workNumbers(blob: BlobAddress): ReadonlyMap<string, number> | undefined {
    let found = this.#numbers.get(blob.sha256);
    if (found) return found;
    let text: string | undefined = "";
    try {
      text = this.#read(blob);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
    if (text === undefined) return undefined;
    if (text.length > LARGEST_WORK_FILE) text = "";
    const cells = text.replaceAll(ROW, (row) => row.replaceAll(",", "\n"));
    const tokens = [text, ...(cells === text ? [] : [cells])].flatMap((one) => numberTokens([...one])).sort((a, b) => b.start - a.start);
    this.#numbers.set(blob.sha256, (found = new Map(tokens.map(({ text, start }) => [text, start]))));
    return found;
  }

  /** The record of a registry about a work, and the names of its authors. */
  source(id: SourceId): { csl: Record<string, unknown>; authors: string[] } {
    const registered = this.state.sources.get(id);
    const text = registered && this.#read(registered.csl);
    const csl = text === undefined ? {} : (JSON.parse(text) as Record<string, unknown>);
    return { csl, authors: familyNames(csl["author"]) };
  }

  // ---- claims ----

  /** Every claim of this history in order of appearance, the retracted ones included. */
  get claims(): ReadonlyMap<Ulid, ClaimRecord> { return this.#folded(); }
  #folded() { return (this.#claims ??= this.#foldClaims()); }

  claim(ref: Handle | Ulid): ClaimRecord | null {
    if (!ref.startsWith("c:")) return this.claims.get(ref) ?? null;
    const target = this.resolve(ref as Handle, Infinity)?.target;
    return target?.kind === "claim" ? (this.claims.get(target.claim) ?? null) : null;
  }

  /** Shows a claim that is about to be recorded to the checks of the ones after it. */
  addDraft(version: ClaimVersion): void {
    this.#folded().set(version.claim, { id: version.claim, handle: null, section: "", slot: version.slot, paragraph: 0, ord: 0, versions: [version], current: version, states: [{ seq: version.seq, state: "active" }], state: "active" });
  }
  /** Shows a claim as retracted that the command under way will retract. */
  retractDraft(claim: ClaimRecord, seq: number): void { change(claim, seq, "retracted"); }

  stateAt(claim: ClaimRecord, seq: number): ClaimStatus | null { return claim.states.filter((change) => change.seq < seq).at(-1)?.state ?? null; }
  versionAt(claim: ClaimRecord, seq: number): ClaimVersion | null { return claim.versions.filter((version) => version.seq < seq).at(-1) ?? null; }

  #foldClaims(): Map<Ulid, ClaimRecord> {
    const claims = new Map<Ulid, ClaimRecord>();
    const handles = new Map<Ulid, Handle>();
    for (const [handle, { target }] of this.state.handles) if (target.kind === "claim") handles.set(target.claim, handle);
    for (const event of this.state.claimEvents.get(this.document) ?? []) {
      // A claim that names no session has no history in which its sources could have been read.
      if (!this.has(event) || (event.session === undefined && (event.type === "claim.asserted" || event.type === "claim.revised"))) continue;
      if (event.type === "escalation.answered") {
        for (const claim of claims.values()) if (claim.states.at(-1)!.escalation === event.data.escalation) change(claim, event.seq, "active");
        continue;
      }
      const { claim: id } = event.data;
      if (event.type === "claim.asserted") {
        const { section, slot, paragraph, ord } = event.data;
        const current = versionOf(event, slot, false);
        claims.set(id, { id, handle: handles.get(id) ?? null, section, slot, paragraph, ord, versions: [current], current, states: [{ seq: event.seq, state: "active" }], state: "active" });
        continue;
      }
      const claim = claims.get(id);
      // A retracted claim does not come back; it can only be written again.
      if (!claim || claim.state === "retracted") continue;
      if (event.type === "claim.revised") {
        claim.versions.push((claim.current = versionOf(event, claim.slot, event.data.postAudit)));
        change(claim, event.seq, "active");
      } else change(claim, event.seq, event.type === "claim.retracted" ? "retracted" : event.type === "claim.parked" ? "parked" : "escalated", event.type === "claim.escalated" ? event.data.escalation : undefined);
    }
    return claims;
  }

  // ---- checks and decisions ----

  /**
   * Results for a version of a claim, in ledger order: those of class D only from the kernel, and only if the glossary
   * and the policy they rest on are the present ones. One without a session could concern a version of the same number on another branch.
   */
  checksOf({ claim, version }: Pick<ClaimVersion, "claim" | "version">, code?: CheckCode): CheckEvent[] {
    const holds = ({ seq, session, actor, data }: CheckEvent) => !data.code.startsWith("D-") ||
      (actor.kind === "kernel" && !(OF_GLOSSARY.has(data.code) && seq < this.#glossaryChanged) && !(OF_POLICY.has(data.code) && this.#policyOf(session!) !== this.policyHash));
    return (this.state.checks.get(claim) ?? []).filter((event) => event.session !== undefined && this.has(event) && "claim" in event.data.target && event.data.target.version === version && (!code || event.data.code === code) && holds(event));
  }
  get #glossaryChanged(): number { return this.#glossaryChanges().at(-1)?.seq ?? -1; }

  /**
   * The result of a check of a source that is in force: the last one, but a registry that suddenly knows nothing does not
   * undo a retraction. Facts about a source hold for every branch, so the branch does not matter.
   */
  sourceCheck(source: SourceId, code: CheckCode, snapshot?: Sha256): CheckEvent | null {
    let last: CheckEvent | null = null;
    for (const event of this.state.checks.get(source) ?? []) {
      const { target } = event.data;
      if (event.actor.kind !== "kernel" || event.data.code !== code || !("source" in target) || (snapshot !== undefined && target.snapshot !== undefined && target.snapshot !== snapshot)) continue;
      if (last && isRetraction(last) && !isRetraction(event) && !("reinstated" in event.data)) continue;
      last = event;
    }
    return last;
  }

  /** Decisions of people about exactly this version; each names the hash of the event it was made on. */
  decisionsOn(version: ClaimVersion): LedgerEvent<"human.decided">[] {
    return (this.state.decisions.get(version.claim) ?? []).filter((event) => this.has(event) && event.actor.kind === "human" && "on" in event.data && event.data.on === version.hash && event.data.version === version.version);
  }
}

const isRetraction = ({ data }: CheckEvent) => data.code === "D-RETRACT" && "reason" in data && (data.reason === "retracted" || data.reason === "withdrawn");

function versionOf({ seq, hash, actor, data }: LedgerEvent<"claim.asserted" | "claim.revised">, slot: "heading" | "body", postAudit: boolean): ClaimVersion {
  return { claim: data.claim, version: data.version, seq, hash, author: actor, postAudit, slot, content: contentOf(data) };
}

function change(claim: ClaimRecord, seq: number, state: ClaimStatus, escalation?: Ulid): void {
  claim.states.push({ seq, state, ...(escalation && { escalation }) });
  claim.state = state;
}

/** Family names of CSL authors with and without their particles. The record comes from a registry, so its shape is not trusted. */
function familyNames(authors: unknown): string[] {
  if (!Array.isArray(authors)) return [];
  return authors.flatMap((author: unknown) => {
    const name = (typeof author === "object" && author !== null ? author : {}) as Record<string, unknown>;
    const part = (key: string) => (typeof name[key] === "string" ? name[key].trim() : "");
    const family = part("family");
    const particle = part("non-dropping-particle") || part("dropping-particle");
    return [family, particle && family && `${particle} ${family}`, part("literal")].filter((text) => text !== "");
  });
}
