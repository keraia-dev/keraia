// SPDX-License-Identifier: AGPL-3.0-only

// Who did something, who is a verifier, and what of it was accepted from another machine.

import { relationOf } from "@keraia/host";
import type { Actor, LedgerEvent, RoleBinding } from "@keraia/schema";
import type { Actor as ActorView, DecisionView, RoleBinding as BindingView, VerifierIdentity } from "../contract/index.ts";
import { displayText } from "../text.ts";
import type { Ask } from "./ask.ts";

export function actorView(actor: Actor): ActorView {
  switch (actor.kind) {
    case "human": return { kind: actor.kind, username: displayText(actor.username), ...(actor.display !== undefined && { display: displayText(actor.display) }) };
    case "model": return { kind: actor.kind, role: actor.role, provider: displayText(actor.provider), model: displayText(actor.model), family: displayText(actor.family) };
    case "tool": return { kind: actor.kind, name: displayText(actor.name), version: displayText(actor.version) };
    case "kernel": return { kind: actor.kind, version: displayText(actor.version) };
  }
}

export function bindingView(binding: RoleBinding): BindingView {
  switch (binding.method) {
    case "llm": return { method: binding.method, provider: displayText(binding.provider), model: displayText(binding.model), family: displayText(binding.family), endpoint: binding.endpoint };
    case "minicheck": return { method: binding.method, model: displayText(binding.model), revision: displayText(binding.revision), weights: binding.weights };
    case "none": return { method: binding.method };
  }
}

const UNKNOWN = "unknown";

/** The verifier that gave this answer. */
export function verifierOf({ look }: Ask, { actor, data }: LedgerEvent<"check.recorded">, writers: ReadonlySet<string>): VerifierIdentity {
  if (actor.kind !== "model") return { method: "minicheck", model: displayText(actor.kind === "tool" ? actor.name : actor.kind) };
  const declared = data.method?.call !== undefined && look.facts.responses.get(data.method.call)?.familyDeclared;
  return { method: "llm", provider: displayText(actor.provider), model: displayText(actor.model), family: displayText(actor.family), ...(declared && { familyDeclared: true }), relation: relationOf(actor.family, writers, look.facts.declared) };
}

/** A verifier that has not answered yet. Its family is only a claim of the configuration, so nothing follows from it. */
export const configured = (binding: Exclude<RoleBinding, { method: "none" }>): VerifierIdentity =>
  binding.method === "minicheck" ? { method: "minicheck", model: displayText(binding.model) }
    : { method: "llm", provider: displayText(binding.provider), model: displayText(binding.model), family: displayText(binding.family), familyDeclared: true, relation: UNKNOWN };

/** What a person has decided on a claim, with the comment that belongs to it. */
export function decisionView({ draft, received }: Ask, { id, ts, seq, actor, data }: LedgerEvent<"human.decided">): DecisionView {
  if (actor.kind !== "human" || !("claim" in data)) throw new Error("no decision of a person on a claim");
  return {
    event: id, decision: data.decision, at: ts,
    by: { username: displayText(actor.username), ...(actor.display !== undefined && { display: displayText(actor.display) }) },
    ...(data.decision === "override" && { check: data.check, source: data.source }),
    ...("against" in data && { against: data.against }),
    ...("origins" in data && { origins: data.origins }),
    ...("reason" in data && { reason: displayText(data.reason) }),
    ...(data.comment && { comment: draft.fill([data.comment], displayText) }),
    ...received(seq),
  };
}
