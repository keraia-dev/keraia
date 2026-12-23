// SPDX-License-Identifier: AGPL-3.0-only

// What happened while the generator was not looking. One message is made of it when the next request is due and not
// before, so verdicts and edits start no turn, arrive once, and say how things are at that moment (RUN-08, RUN-24).

import { KERNEL_ACTOR } from "@keraia/kernel/core";
import { DocumentView, documentState } from "@keraia/kernel/document";
import type { NewEvent } from "@keraia/schema";
import type { Transaction } from "../ports.ts";
import { supportOf } from "./knowledge.ts";
import { type SessionRecord, sessionsState } from "./state.ts";
import { presentText } from "./tools.ts";

const LISTED = 100;

type Notice = { readonly origin: "checker_result" | "workspace_changed"; readonly text: string };

const listed = (head: string, lines: readonly string[]): string => [head, ...lines.slice(0, LISTED), ...(lines.length > LISTED ? [`(and ${lines.length - LISTED} more)`] : [])].join("\n");

export function noticesOf(state: Pick<Transaction, "of">, record: SessionRecord): Notice[] {
  const sessions = state.of(sessionsState);
  const view = new DocumentView(state.of(documentState), record.id, () => undefined);
  const verdicts = [...view.claims.values()].flatMap((claim) => {
    const last = view.checksOf(claim.current, "M-SUPPORT-CHECK").at(-1);
    const support = supportOf(view, claim);
    return claim.state === "active" && last && last.seq > record.told.checks && support !== undefined ? [`- ${claim.handle}: ${support}`] : [];
  });
  const edited = new Set(sessions.edits.filter((edit) => edit.seq > record.told.changes && view.has(edit)).flatMap(({ claim }) => view.claims.get(claim.claim) ?? []));
  const paths = new Set(sessions.observed.filter(({ seq }) => seq > record.told.changes).flatMap((change) => change.paths));
  const changes = [
    ...(edited.size > 0 ? [listed("A person has changed the document. Present text:", [...edited].map((claim) => presentText(view, claim)))] : []),
    ...(paths.size > 0 ? [listed("Files in work/ were changed outside of this session:", [...paths].map((path) => `- ${JSON.stringify(path)}`))] : []),
  ];
  return [
    ...(verdicts.length > 0 ? [{ origin: "checker_result" as const, text: listed("The support check has answered. Where it failed, quote the fragment with {q}, bind other fragments, retract the claim or escalate it: another wording of the same evidence is not accepted.", verdicts) }] : []),
    ...(changes.length > 0 ? [{ origin: "workspace_changed" as const, text: changes.join("\n\n") }] : []),
  ];
}

export const noticeEvents = (tx: Transaction, record: SessionRecord): NewEvent[] => noticesOf(tx, record).map(({ origin, text }) => (
  { type: "input.received", actor: KERNEL_ACTOR, session: record.id, data: { text: tx.kernel.blobs.put(text, { class: "chat" }), mode: "steer", origin } }
));
