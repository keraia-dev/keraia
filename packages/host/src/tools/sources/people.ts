// SPDX-License-Identifier: AGPL-3.0-only

// Addresses that a person hands over outside of a message.

import { documentState } from "@keraia/kernel/document";
import type { Actor, BlobRef, HandleTarget, Slug, Ulid } from "@keraia/schema";
import { activeHead, sessionsState } from "../../loop/state.ts";
import type { State, Transaction } from "../../ports.ts";
import { areShown, issueHandles } from "./state.ts";

/** Whether the project has such a document, and the session that would get a message about it now. */
export function documentOf(state: State, document: Slug): { live: Ulid | undefined } | undefined {
  const head = activeHead(state.of(sessionsState), document);
  if (!head && !state.of(documentState).documents.has(document)) return undefined;
  return { live: head && !head.ended ? head.id : undefined };
}

/** What the generator is told. The addresses themselves come with their handles, as those in a message do. */
export const HANDED_OVER = "The user has added pages for you to read. They stand below with their handles.";

/**
 * Handles for the addresses. The live session hears of those it does not have by a message of the kernel, in the same
 * command, so that neither can be without the other. Without a live session they belong to every session that comes.
 * `false`: there was nothing to say.
 */
export function handOver(tx: Transaction, { document, targets, message, actor }: { document: Slug; targets: readonly Extract<HandleTarget, { kind: "web" | "work" }>[]; message: BlobRef; actor: Actor }): boolean {
  const { live } = documentOf(tx, document)!;
  if (areShown(tx, live, targets)) return false;
  if (live !== undefined) tx.append({ type: "input.received", actor, session: live, data: { text: message, mode: "queue", origin: "web_candidates" } });
  issueHandles(tx, live, targets, { actor, document });
  return true;
}
