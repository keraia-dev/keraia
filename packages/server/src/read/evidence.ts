// SPDX-License-Identifier: AGPL-3.0-only

// What becomes of a claim when the stored text behind it is gone or damaged (READ-14). A label rests on events, so the
// loss has to be one: D-ANCHOR `text_unavailable`, once for each version. When the right bytes are back, the checks run again.

import { activeHead, sessionsState } from "@keraia/host";
import { type BlobAddress, BlobError, KERNEL_ACTOR, newUlid } from "@keraia/kernel/core";
import { type ClaimVersion, DocumentView, checkAlgorithm, documentState, recheckClaims } from "@keraia/kernel/document";
import type { ClaimRef, NewEvent, Sha256, Ulid } from "@keraia/schema";
import { type Core, type Recovery, Refusal, type State } from "../ports/index.ts";

/** More checks than any claim has, and the most claims that one command checks again while others wait. */
const CHECKS_OF_A_CLAIM = 20;
const MOST_CLAIMS = 16;
const FILES_AT_ONCE = 32;

export interface Evidence {
  readonly recovery: Recovery;
  /** Whoever has read a stored text says how that went. */
  report(text: Sha256, readable: boolean): void;
  /** Resolves when everything that was reported is recorded, as far as anything can be recorded. */
  recorded(): Promise<void>;
}

interface Cited { readonly session: Ulid; readonly claim: ClaimRef; readonly texts: readonly BlobAddress[]; readonly isUnavailable: boolean }

export function createEvidence({ blobs, journal, clock, random, log, limits, life }: Pick<Core, "blobs" | "journal" | "clock" | "random" | "log" | "limits" | "life">): Evidence {
  const unreadable = new Set<Sha256>();
  const size = Math.max(1, Math.min(MOST_CLAIMS, Math.floor(limits.commandEvents / CHECKS_OF_A_CLAIM)));
  let isDue = false;
  let working: Promise<void> | undefined;

  const isLost = ({ texts, isUnavailable }: Cited): boolean => !isUnavailable && texts.some(({ sha256 }) => unreadable.has(sha256));
  const lossOf = ({ session, claim }: Cited): NewEvent<"check.recorded"> => ({
    type: "check.recorded", actor: KERNEL_ACTOR, session,
    data: { check: newUlid({ now: () => clock.now(), random }), target: claim, code: "D-ANCHOR", algorithm: checkAlgorithm("D-ANCHOR"), inputs: [], flags: [], verdict: "inconclusive", reason: "text_unavailable" },
  });

  /** Fails for a missing or damaged text only; every other error says nothing about the text. */
  async function canRead(text: BlobAddress): Promise<boolean> {
    try {
      await blobs.read(text);
      return true;
    } catch (error) {
      if (error instanceof BlobError) return false;
      throw error;
    }
  }

  function wake(): void {
    isDue = true;
    working ??= work().finally(() => {
      working = undefined;
      if (isDue) wake();
    });
  }

  async function work(): Promise<void> {
    try {
      while (isDue) {
        isDue = false;
        // An empty command would be one too: it takes a key and a turn of the writer for nothing.
        for (let more = journal.read(citedIn).some(isLost); more; await clock.turn()) {
          const { events } = await journal.record((tx) => tx.append(...citedIn(tx).filter(isLost).slice(0, limits.commandEvents).map(lossOf)));
          more = events.length === limits.commandEvents;
        }
        await restore();
      }
    } catch (error) {
      // Nothing can be recorded any more. The next start finds the same.
      if (!(error instanceof Refusal)) log.write("error", "evidence_failed", { error: (error as Error).name });
    }
  }

  /** Checks the claims again whose texts can all be read, with every byte compared to its hash. */
  async function restore(): Promise<void> {
    const known = new Map<Sha256, Promise<boolean>>();
    const back = new Map<Ulid, Ulid[]>();
    for (const { session, claim, texts } of journal.read(citedIn).filter(({ isUnavailable }) => isUnavailable)) {
      const found = await Promise.all(texts.map((text) => known.get(text.sha256) ?? known.set(text.sha256, canRead(text)).get(text.sha256)!));
      if (found.every(Boolean)) back.set(session, [...(back.get(session) ?? []), claim.claim]);
    }
    for (const [session, claims] of back) {
      for (let at = 0; at < claims.length; at += size) {
        const only = new Set(claims.slice(at, at + size));
        await journal.record((tx) => { recheckClaims(tx.kernel, { session, only }); });
        await clock.turn();
      }
    }
  }

  life.onChange(({ state }) => { if (state === "ready") wake(); });

  return {
    report(text, readable) {
      if (readable ? unreadable.delete(text) : !unreadable.has(text) && unreadable.add(text)) wake();
    },
    recorded: () => working ?? Promise.resolve(),
    recovery: {
      name: "evidence", order: 900,
      /** Whether every file is there. Whether it holds the right bytes shows when it is read. */
      async before(state) {
        const texts = [...new Map(citedIn(state).flatMap(({ texts }) => texts).map((text) => [text.sha256, text])).values()];
        for (let at = 0; at < texts.length; at += FILES_AT_ONCE) {
          await Promise.all(texts.slice(at, at + FILES_AT_ONCE).map(async (text) => {
            try {
              await blobs.open(text);
            } catch (error) {
              if (!(error instanceof BlobError)) throw error;
              unreadable.add(text.sha256);
            }
          }));
        }
        if (unreadable.size > 0) log.write("warn", "evidence_missing", { texts: unreadable.size });
      },
      // Before the first client is served, as far as one command goes. The rest follows at once.
      closing(tx) { tx.append(...citedIn(tx).filter(isLost).slice(0, limits.commandEvents).map(lossOf)); },
    },
  };
}

/** The claims of all documents that rest on stored texts, as their active branches have them. */
function citedIn(state: State): Cited[] {
  const kernel = state.of(documentState);
  return [...kernel.documents.keys()].flatMap((document) => {
    const head = activeHead(state.of(sessionsState), document);
    if (!head?.started) return [];
    const view = new DocumentView(kernel, head.id, () => undefined);
    return [...view.claims.values()].flatMap(({ state, current }): Cited[] => {
      if (state === "retracted" || current.content.evidence.length === 0) return [];
      return [{ session: head.id, claim: { claim: current.claim, version: current.version }, texts: textsOf(current), isUnavailable: isUnavailable(view, current) }];
    });
  });

  function textsOf({ content }: ClaimVersion): BlobAddress[] {
    return content.evidence.flatMap(({ fragment }) => kernel.fragments.get(fragment)?.refs?.text ?? []);
  }
}

function isUnavailable(view: DocumentView, version: ClaimVersion): boolean {
  const last = view.checksOf(version, "D-ANCHOR").at(-1)?.data;
  return last !== undefined && "reason" in last && last.reason === "text_unavailable";
}
