// SPDX-License-Identifier: AGPL-3.0-only

// What stands in front of every tool call. The order is part of it: a call the session no longer wants is not looked at,
// one of an unknown shape is not looked into, and nothing about handles is said before a plan is confirmed.

import { DocumentView, documentState } from "@keraia/kernel/document";
import { type Handle, type HandlePrefix, check } from "@keraia/schema";
import type { State, ToolDenied } from "../ports.ts";
import { endingText } from "./history.ts";
import { type Invocation, type SessionRecord, type Step, planInForce, sessionsState } from "./state.ts";
import { type LoopTool, changesTheDocument } from "./tools.ts";

type Reason = ToolDenied["reason"];
export type Verdict = { readonly go: LoopTool } | { readonly ask: true } | { readonly deny: Reason; readonly content: string };

/** A pause that came after the answer ends what the answer asked for, also if the session has gone on since. */
export const isBroken = (record: SessionRecord, step: Step): boolean => record.ended !== undefined || record.broken > (step.answer?.seq ?? step.asked);

const PREFIXES: Readonly<Record<string, HandlePrefix>> = { source: "s", sources: "s", claim: "c", passages: "e" };

/** How JSON writes half of a character. It can be neither recorded nor sent, so no tool gets to see one (RUN-33). */
const HALF = /(?<!\\)(?:\\\\)*\\ud[89a-f]/;

const deny = (reason: Reason, content: string = endingText(reason)): Verdict => ({ deny: reason, content });

export function judge(state: State, record: SessionRecord, invocation: Invocation, given: unknown, tools: ReadonlyMap<string, LoopTool>): Verdict {
  const sessions = state.of(sessionsState);
  const step = record.steps.at(-1)!;
  if (isBroken(record, step)) return deny("interrupted");
  if ((planInForce(sessions, record.id)?.confirmed.seq ?? -1) > step.asked) return deny("plan_changed");

  const tool = tools.get(invocation.tool);
  if (!tool) return deny("unknown_tool", `There is no tool ${JSON.stringify(invocation.tool.slice(0, 80))}. There are: ${[...tools.keys()].join(", ")}.`);
  const { name, parameters } = tool.spec;
  const checked = check(parameters as unknown as Parameters<typeof check>[0], given);
  if (!checked.ok) return deny("invalid_arguments", `The arguments of ${name} do not fit: ${checked.path || "/"}: ${checked.problem}. Nothing ran.`);
  if (HALF.test(JSON.stringify(given))) return deny("invalid_arguments", "The arguments contain half of a character (a lone surrogate). Nothing ran.");

  const view = new DocumentView(state.of(documentState), record.id, () => undefined);
  if (changesTheDocument(name)) {
    if (!view.planConfirmed) return deny("plan_not_confirmed", "No plan is confirmed yet, so nothing can be written. Propose a plan with propose_plan, or answer the person.");
    if (record.submitted) return deny("document_submitted");
  }
  for (const [field, prefix] of Object.entries(PREFIXES)) {
    for (const handle of [(given as Record<string, unknown>)[field]].flat()) {
      if (typeof handle !== "string") continue;
      if (!handle.startsWith(`${prefix}:`)) return deny("wrong_handle_kind", `${field} takes a handle that begins with ${prefix}:, and ${JSON.stringify(handle.slice(0, 40))} does not.`);
      if (view.resolve(handle as Handle, Infinity)?.read !== true) return deny("unknown_handle", `${JSON.stringify(handle.slice(0, 40))} was not given to you here. Use a handle from a result of this session or from the summary.`);
    }
  }
  const asksFirst = name === "web_search" && sessions.configs.get(record.started!.config)?.web.confirm_queries === true;
  return asksFirst && record.confirmed !== invocation.id ? { ask: true } : { go: tool };
}
