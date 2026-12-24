// SPDX-License-Identifier: AGPL-3.0-only

// The checker: judges each paraphrase as soon as it has passed the checks of class D, so that the agent hears of a wrong
// one while it still writes (spec 9.2). Nobody asks for it. The work follows from the ledger: whenever something happens in
// a session, every present paraphrase without a verdict is asked about (AUDIT-10). So it needs no list that a crash loses,
// and whoever waits for the checks, such as `submit`, waits for the ledger to have them.

import { type ClaimVersion, type DocumentView, attemptsOn, documentState, parkClaim, statementOf } from "@keraia/kernel/document";
import type { ClaimRef, LedgerEvent, Sha256, Slug, Ulid } from "@keraia/schema";
import type { HostPorts, State } from "../ports.ts";
import { Refusal } from "../refusal.ts";
import { type Answered, Cancelled, Unusable, type Verifier } from "./ask.ts";
import { verdictEvent } from "./audits.ts";
import { activeView, homeOf, verifyState, viewIn } from "./facts.ts";
import type { Asked } from "./question.ts";
import { type VerifyPorts, promptOf, verifierOf } from "./roles.ts";
import { checkerVerdict, unchecked } from "./select.ts";

/** Questions that are asked at the same time, for all documents. */
const AT_ONCE = 4;

interface Question extends Asked {
  readonly document: Slug;
  readonly session: Ulid;
  readonly of: ClaimRef;
  readonly hash: Sha256;
  readonly verifier: Verifier;
}

/**
 * After which events there may be something to ask: a claim is new, or a check that rejected it now passes, or the session
 * goes on after the process that knew of the claims has died. At a submission, an audit and a gate, `again`.
 */
function occasionOf({ type, data }: LedgerEvent): "new" | "again" | undefined {
  switch (type) {
    case "claim.asserted": case "claim.revised": case "session.resumed": case "input.received": return "new";
    case "check.recorded": return data.code.startsWith("D-") && "claim" in data.target ? "new" : undefined;
    case "document.submitted": case "audit.started": case "release.started": return "again";
    default: return undefined;
  }
}

/** What the verifiers do themselves. It opens no question about another claim. */
const isOfVerifier = ({ type, data }: LedgerEvent): boolean => type.startsWith("model.") || (type === "check.recorded" && data.code.startsWith("M-"));

export class Checks {
  readonly #ports: VerifyPorts & Pick<HostPorts, "life">;
  readonly #leaving = new AbortController();
  readonly #queue: Question[] = [];
  /** Hashes of the versions that wait or are being asked about. */
  readonly #open = new Set<Sha256>();
  readonly #workers = new Set<Promise<void>>();
  /** The session of each `submit` that waits in this process. One that a crash left open in the ledger waits for nothing. */
  readonly #handingIn = new Map<Ulid, Ulid>();

  constructor(ports: VerifyPorts & Pick<HostPorts, "life">) {
    this.#ports = ports;
    ports.journal.follow((events) => {
      const documents = new Map<Slug, { again: boolean }>();
      const sessions = ports.journal.read((state) => new Map(events.flatMap(({ session }) => (session === undefined ? [] : [[session, state.of(documentState).sessions.get(session)?.document]]))));
      for (const event of events) {
        this.#watch(event);
        const occasion = occasionOf(event);
        const document = occasion && ("document" in event.data ? event.data.document : event.session && sessions.get(event.session));
        if (document) documents.set(document, { again: occasion === "again" || documents.get(document)?.again === true });
      }
      // Much can lift a rejection: a person, a source that is another one now. Whoever waits asks after each event, so nobody
      // waits for an answer that no one was asked for, and nobody pays for a document at rest.
      if (!events.every(isOfVerifier)) for (const document of ports.journal.read((state) => this.#awaited(state))) if (!documents.has(document)) documents.set(document, { again: false });
      for (const [document, how] of documents) this.ask(document, how);
    });
    ports.life.onLeaving("sessions", async () => {
      this.#leaving.abort();
      this.#queue.length = 0;
      await Promise.all(this.#workers);
    });
  }

  #watch({ type, session, data }: LedgerEvent): void {
    if (type === "tool.called" && data.tool === "submit" && session) this.#handingIn.set(data.invocation, session);
    else if (type === "tool.completed" || type === "tool.failed" || type === "tool.denied") this.#handingIn.delete(data.invocation);
  }

  /** Documents that somebody waits to hand in. Whoever waits in a branch that was left is about to hear so. */
  #awaited(state: State): Slug[] {
    const { heads } = state.of(verifyState);
    return [...new Set(this.#handingIn.values())].flatMap((session) => {
      const document = state.of(documentState).sessions.get(session)?.document;
      return document && heads.get(document) === session ? [document] : [];
    });
  }

  /** Asks about everything the checker has not judged in the active branch. `again`: also where it failed for a technical reason (AUDIT-07). */
  ask(document: Slug, { again = false }: { again?: boolean } = {}): void {
    if (this.#leaving.signal.aborted) return;
    for (const question of this.#ports.journal.read((state) => this.#missing(state, document, again))) {
      this.#open.add(question.hash);
      this.#queue.push(question);
    }
    for (let free = Math.min(AT_ONCE - this.#workers.size, this.#queue.length); free > 0; free -= 1) {
      const worker: Promise<void> = this.#work().finally(() => { this.#workers.delete(worker); });
      this.#workers.add(worker);
    }
  }

  #missing(state: State, document: Slug, again: boolean): Question[] {
    const view = activeView(state, document);
    if (!view) return [];
    const versions = unchecked(state, view, { again }).filter(({ hash }) => !this.#open.has(hash));
    if (versions.length === 0) return [];
    const { checkers, docs } = state.of(verifyState);
    let verifier: Verifier;
    try {
      const found = verifierOf(this.#ports, view, "checker", checkers.get(view.session)!, docs.get(document)!);
      // The entry under [models] is another one since the session began.
      if (!found) throw new Refusal("not_configured", { setting: "roles.checker" });
      verifier = found;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      // Whoever waits for these checks must not wait for ever.
      verifier = { ask: () => Promise.reject(error) };
    }
    return versions.map(({ claim, version, hash, content }) => ({
      document, session: view.session, of: { claim, version }, hash, verifier, statement: statementOf(content), fragments: [...new Set(content.evidence.map(({ fragment }) => fragment))],
    }));
  }

  async #work(): Promise<void> {
    // The caller goes on first: a listener has to be done soon.
    await null;
    for (let question = this.#queue.shift(); question; question = this.#queue.shift()) {
      try {
        await this.#check(question);
      } catch (error) {
        // Nothing can be recorded any more, or the server stops. The question is still open in the ledger.
        if (!(error instanceof Cancelled) && !(error instanceof Refusal)) this.#ports.log.write("error", "check_failed", { claim: question.of.claim, error: (error as Error).name });
      } finally {
        this.#open.delete(question.hash);
      }
    }
  }

  async #check(question: Question): Promise<void> {
    const record = (tx: Parameters<Parameters<Verifier["ask"]>[2]>[0], answer: Answered) => {
      tx.append(verdictEvent(tx, "M-SUPPORT-CHECK", homeOf(tx, question.session, question.of, question.hash), question.of, answer));
    };
    try {
      await question.verifier.ask(question, this.#leaving.signal, record);
    } catch (error) {
      if (!(error instanceof Unusable) && !(error instanceof Refusal && error.code === "not_configured")) throw error;
      // The provider lets nobody in. `submit` waits for a result, so there is one, and the next submission asks again.
      await this.#ports.journal.record((tx) => { record(tx, this.#nobody(tx, question)); });
    }
    await this.#park(question);
  }

  #nobody(state: State, { session }: Question): Answered {
    const binding = state.of(verifyState).checkers.get(session)!;
    const prompt = promptOf(viewIn(state, session), "checker");
    if (binding.method !== "llm") throw new Error("only a model can be out of reach");
    const { provider, model, family } = binding;
    return { judgement: { verdict: "inconclusive", reason: "provider_error" }, actor: { kind: "model", role: "checker", provider, model, family }, ...(prompt && { method: { prompt: prompt.sha256 } }), inputs: [] };
  }

  /**
   * Hands paraphrases that the checker did not pass to a person once their evidence has used up its attempts (spec 9.4).
   * A line is looked at only when all its paraphrases have a result, so their order does not matter (AUDIT-09).
   */
  async #park({ session, of, hash }: Question): Promise<void> {
    const { journal } = this.#ports;
    const next = (state: State): { claim: Ulid; session: Ulid } | undefined => {
      const view = viewIn(state, homeOf(state, session, of, hash));
      const judged = view.claims.get(of.claim)?.versions.find(({ version }) => version === of.version);
      if (!judged) return undefined;
      const words = wordsOf(view, judged);
      // Attempts on a part of some evidence count for all of it, so lines that rest on more are looked at as well.
      const near = [...view.claims.values()].filter(({ state: now, current }) => now !== "retracted" && current.content.kind === "paraphrase" && isPart(words, wordsOf(view, current)))
        .map((claim) => ({ claim, line: [...wordsOf(view, claim.current)].sort().join(), verdict: checkerVerdict(state, view, claim.current) }));
      const waiting = new Set(near.flatMap(({ line, verdict }) => (verdict ? [] : [line])));
      const left = near.find(({ claim: { state: now, current }, line, verdict }) => now === "active" && current.author.kind !== "human" && !waiting.has(line) && verdict?.data.verdict !== "pass" &&
        attemptsOn(view, current.content.evidence.map(({ fragment }) => fragment)).total >= view.policy.support.max_attempts_per_line);
      return left && { claim: left.claim.id, session: view.session };
    };
    // One command for each, because a command of the kernel reads the ledger before it appends.
    while (journal.read(next)) {
      await journal.record((tx) => {
        const claim = next(tx);
        if (claim) parkClaim(tx.kernel, claim);
      });
    }
  }
}

const isPart = (part: ReadonlySet<string>, whole: ReadonlySet<string>): boolean => [...part].every((words) => whole.has(words));
/** What a paraphrase rests on. The same words are the same evidence, also in another copy. */
const wordsOf = (view: DocumentView, { content }: ClaimVersion): ReadonlySet<string> => new Set(content.evidence.map(({ fragment }) => view.fragment(fragment)?.record.exactHash ?? fragment));

/** Paraphrases of a session whose first result is still to come. RUN waits with `submit` until there are none, and shows the number. */
export const pendingChecks = (state: State, session: Ulid): number => unchecked(state, viewIn(state, session), { again: false }).length;
