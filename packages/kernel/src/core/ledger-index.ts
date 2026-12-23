// SPDX-License-Identifier: AGPL-3.0-only

import { type DocumentId, type LedgerEvent, type NewEvent, PROJECT_EVENTS, type SessionCounts, type Ulid } from "@keraia/schema";
import { LedgerError } from "./ledger-error.ts";

/** What earlier events decide about later ones: which document they belong to, which commands are done, what a session did. */
export class LedgerIndex {
  readonly #documents = new Map<string, DocumentId>();
  readonly #sessions = new Map<Ulid, DocumentId>();
  /** `seq` of the first event of every command. */
  readonly #commands = new Map<string, number>();
  /** Events without a session are counted under `undefined`. */
  readonly #counts = new Map<Ulid | undefined, SessionCounts>();

  static of(events: readonly LedgerEvent[]): LedgerIndex {
    const index = new LedgerIndex();
    for (const event of events) index.load(event);
    return index;
  }

  /** While a batch is tried out: how to take back each entry. */
  #undo: (() => void)[] | undefined;

  /** Forgets what `learn` has taught if it throws. That costs as much as the batch, and not as much as the ledger. */
  attempt<T>(learn: () => T): T {
    const undo: (() => void)[] = this.#undo = [];
    try {
      return learn();
    } catch (error) {
      for (const step of undo.reverse()) step();
      throw error;
    } finally {
      this.#undo = undefined;
    }
  }

  #set<K, V>(map: Map<K, V>, key: K, value: V): void {
    const [had, before] = [map.has(key), map.get(key)];
    this.#undo?.push(() => { if (had) map.set(key, before!); else map.delete(key); });
    map.set(key, value);
  }

  /** `add` for an event from a file. What it refuses there was not written by this kernel, or was changed later. */
  load(event: LedgerEvent): void {
    try {
      this.add(event);
    } catch (cause) {
      throw new LedgerError("corrupt", (cause as Error).message, { line: event.seq, cause });
    }
  }

  commandAt(key: string): number | undefined { return this.#commands.get(key); }

  countsOf(session: Ulid | undefined): SessionCounts {
    return this.#counts.get(session) ?? { events: 0, claims: 0, checks: { pass: 0, fail: 0, inconclusive: 0 } };
  }

  /**
   * The document of a new event: that of its session or of the slug in its data, otherwise the one the
   * caller names. `mint` makes the ID when a slug appears for the first time. That is usually `session.started`,
   * long before `document.created`, so the ID stands for the slug and not for the finished plan.
   */
  documentOf(event: NewEvent, mint: () => DocumentId): DocumentId | null {
    const known = this.#known(event);
    if (event.doc === undefined) {
      if (known !== undefined) return known;
      if (slugOf(event) !== undefined) return mint();
      if (PROJECT_EVENTS.includes(event.type)) return null;
      // A forgotten document would hide the event from the reader of a bundle, so silence does not mean "none".
      throw wrong("neither session nor data tells the document: say which one in doc, or null");
    }
    this.#verify(event.doc, known);
    return event.doc;
  }

  /** Learns from a complete event, and refuses one that contradicts the earlier ones. */
  add(event: LedgerEvent): void {
    const { session, doc, command, seq } = event;
    const slug = slugOf(event);
    const known = this.#known(event);
    if (known === undefined && slug !== undefined) {
      if (doc === null || this.#isTaken(doc)) throw wrong("a new document needs an ID of its own");
      this.#set(this.#documents, slug, doc);
    } else {
      this.#verify(doc, known);
    }
    if (session !== undefined) this.#set(this.#sessions, session, doc!);
    if (command?.index === 0) {
      if (this.#commands.has(command.key)) throw new LedgerError("command_exists", `the command ${command.key} is already in the ledger`);
      this.#set(this.#commands, command.key, seq);
    }
    const counts = this.countsOf(session);
    if (event.type === "session.ended" && !sameCounts(event.data.counts, counts)) throw new LedgerError("corrupt", "the counts of session.ended are not those of the session");
    const verdict = event.type === "check.recorded" ? event.data.verdict : undefined;
    this.#set(this.#counts, session, {
      events: counts.events + 1,
      claims: counts.claims + (event.type === "claim.asserted" ? 1 : 0),
      checks: verdict ? { ...counts.checks, [verdict]: counts.checks[verdict] + 1 } : counts.checks,
    });
  }

  /** The document that the session and the slug of an event stand for, if they have appeared before. */
  #known(event: NewEvent | LedgerEvent): DocumentId | undefined {
    const { session } = event;
    const slug = slugOf(event);
    const ofSession = session === undefined ? undefined : this.#sessions.get(session);
    if (slug === undefined) {
      if (session !== undefined && ofSession === undefined) throw wrong(`session ${session} has not started: its first event names the document`);
      return ofSession;
    }
    const ofSlug = this.#documents.get(slug);
    if (ofSession !== undefined && ofSlug !== ofSession) throw wrong(`session ${session} works on another document than ${slug}`);
    return ofSlug;
  }

  #verify(doc: DocumentId | null, known: DocumentId | undefined): void {
    if (known !== undefined ? doc !== known : doc !== null && !this.#isTaken(doc)) throw wrong("doc is unknown, or not the document of the session or slug");
  }

  #isTaken(doc: DocumentId): boolean {
    for (const taken of this.#documents.values()) if (taken === doc) return true;
    return false;
  }
}

const wrong = (message: string) => new LedgerError("wrong_document", message);

/** Every payload that names a document does so under this key. */
const slugOf = ({ data }: NewEvent | LedgerEvent): string | undefined => (data as { document?: string } | undefined)?.document;

const sameCounts = (a: SessionCounts, b: SessionCounts): boolean =>
  a.events === b.events && a.claims === b.claims && a.checks.pass === b.checks.pass && a.checks.fail === b.checks.fail && a.checks.inconclusive === b.checks.inconclusive;
