// SPDX-License-Identifier: AGPL-3.0-only

// What a question to a colleague leaves in the ledger (docs/agents/design.md, section 5), written the way the host does.

import type { Actor, EventData, Handle, LedgerEvent, Ulid } from "@keraia/schema";
import { type Desk, KERNEL } from "../../../kernel/test/document/support/desk.ts";

export interface Mate { model?: string; family?: string }
export interface Exchange { invocation: Ulid; conversation: Ulid }
interface Answer extends Mate {
  /** What the colleague does before it answers. The desk works in the conversation meanwhile. */
  during?: () => void;
  /** Its request fails, or a person stops it before it has made one. */
  how?: "answers" | "fails" | "is stopped";
  /** Goes on in this conversation. */
  follow?: Ulid;
}

export const WORDS = "CANARY: the colleague thinks that this holds.";
export const mate = ({ model = "mate-1", family = "faux/b" }: Mate = {}): Extract<Actor, { kind: "model" }> => ({ kind: "model", role: "colleague", provider: "faux", model, family });
const writer: Extract<Actor, { kind: "model" }> = { kind: "model", role: "generator", provider: "faux", model: "gen-1", family: "faux/a" };

const traffic = (desk: Desk, text: string) => desk.blobs.put(text, { class: "model_traffic", sources: [] });
const chat = (desk: Desk, text: string) => desk.blobs.put(text, { class: "chat" });

/** One request of a model with its answer. */
export function step(desk: Desk, session: Ulid, by: Extract<Actor, { kind: "model" }>, { error = false }: { error?: boolean } = {}): Ulid {
  const call = desk.id();
  const { role, provider, model, family } = by;
  desk.record(
    { type: "model.requested", actor: KERNEL, session, data: { call, attempt: 1, role, provider, model, family, params: traffic(desk, "{}"), epoch: 0 } },
    { type: "model.responded", actor: KERNEL, session, data: error ? { call, attempt: 1, outcome: "error", error: "quota" } : { call, attempt: 1, outcome: "ok", stop: "end", model, family, raw: traffic(desk, WORDS) } },
  );
  return call;
}

/** The writer of the present session asks, and gets its answer. */
export function ask(desk: Desk, { during = () => {}, how = "answers", follow, ...who }: Answer = {}): Exchange {
  const session = desk.session;
  const from = desk.ledger.head.seq;
  const invocation = desk.id();
  const by = mate(who);
  const { config, policy, tools, plugins, algorithms, sandbox } = (desk.ledger.events.find((event) => event.type === "session.started") as LedgerEvent<"session.started">).data;
  const none = { method: "none" as const };
  desk.record({ type: "tool.called", actor: KERNEL, session, data: { invocation, call: step(desk, session, writer), toolCallId: "call-1", tool: "ask_colleague", arguments: traffic(desk, "{}") } });
  const conversation = follow ?? desk.id();
  if (follow === undefined) {
    desk.record(
      { type: "session.branched", actor: KERNEL, session: conversation, data: { document: "review", parent: session, from, asked: invocation } },
      {
        type: "session.started", actor: KERNEL, session: conversation,
        data: { document: "review", config, policy, prompts: { colleague: desk.blobs.put("You answer.", { class: "public" }) }, tools, plugins, algorithms, sandbox, roles: { generator: none, extractor: none, checker: none, auditor: none, colleague: { method: "llm", provider: by.provider, model: by.model, family: by.family, endpoint: "remote" } } },
      },
      { type: "context.epoch_started", actor: KERNEL, session: conversation, data: { epoch: 0, reason: "session_started" } },
    );
  }
  desk.record({ type: "input.received", actor: writer, session: conversation, data: { text: traffic(desk, "Does it hold?"), mode: "queue", origin: "agent", asked: invocation } });
  desk.session = conversation;
  if (how !== "is stopped") during();
  desk.session = session;
  if (how === "answers") {
    const call = step(desk, conversation, by);
    desk.record({ type: "assistant.visible", actor: KERNEL, session: conversation, data: { call, text: chat(desk, WORDS), markup: chat(desk, "[]"), unbound: { numbers: 0, citations: 0, quotes: 0 } } });
  } else {
    if (how === "fails") step(desk, conversation, by, { error: true });
    desk.record({ type: "session.paused", actor: KERNEL, session: conversation, data: { reason: how === "fails" ? "provider_error" : "user" } });
  }
  desk.record({ type: "tool.completed", actor: KERNEL, session, data: { invocation, output: traffic(desk, "{}"), content: traffic(desk, WORDS), durationMs: 1 } } );
  return { invocation, conversation };
}

/** The same work without anything that a conversation has recorded, and without the texts it names. */
export const withoutTalk = (events: readonly LedgerEvent[]): LedgerEvent[] => {
  const talk = new Set(events.flatMap((event) => (event.type === "session.branched" && event.data.asked !== undefined ? [event.session] : [])));
  return events.filter(({ session }) => !talk.has(session));
};

export type Shown = EventData<"handle.issued">["target"];
export const handleOf = (desk: Desk, target: Shown, prefix: "e" | "q" | "s"): Handle => desk.show(target, prefix);
