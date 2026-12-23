// SPDX-License-Identifier: AGPL-3.0-only

import { pendingChecks, roleUsage, stepsOf } from "@keraia/host";
import type { LedgerEvent, Ulid } from "@keraia/schema";
import type { AwaitingEscalation, AwaitingPlan, AwaitingQuery, ClaimDiagnostic, Escalation, PendingInput, Plan, PlanState, Session, SessionItem, SessionSummary, ToolCall, WorkText } from "../contract/index.ts";
import { refuse } from "../codes.ts";
import { displayText } from "../text.ts";
import type { Ask } from "./ask.ts";
import { UNREADABLE } from "./draft.ts";
import type { ItemFact, SessionFact, ToolFact } from "./facts.ts";
import { pageOf } from "./page.ts";
import { actorView, bindingView } from "./people.ts";
import type { Asking, answers } from "./routes.ts";
import { summaryOf } from "./tool-line.ts";
import { workText } from "./work-text.ts";

const CHANGED_FILES = 20;
const LINE_BYTES = 512;

const sessionIn = ({ look }: Ask, id: Ulid): SessionFact & { started: NonNullable<SessionFact["started"]> } => {
  const session = look.facts.sessions.get(id);
  if (!session?.started) throw refuse("not_found");
  return session as SessionFact & { started: NonNullable<SessionFact["started"]> };
};

/** The session at the end of the branch: it stands for the whole branch. */
function branchOf({ look }: Ask, { id }: SessionFact): Ulid {
  const seen = new Set<Ulid>();
  for (let next: Ulid | undefined = id; next !== undefined && !seen.has(next); next = look.facts.sessions.get(next)?.next) seen.add(id = next);
  return id;
}

export function sessionSummary(ask: Asking, session: SessionFact): SessionSummary {
  const { id, document, first, started, ended, paused, busy, tools, asker } = session;
  // Whoever runs the session knows better than the ledger, which learns of a turn only when something is sent.
  const activity = ask.core.live.activity?.(id);
  const state = ended ? "ended" : activity ? activity.state : paused ? "paused" : busy || tools.size > 0 ? "running" : "idle";
  const continues = started?.data.continues?.session;
  return {
    session: id, document, branch: branchOf(ask, session), state, ...(state === "paused" && paused && { pausedFor: paused.data.reason }), startedAt: first.ts, ...(ended && { endedAt: ended.ts }), ...(continues && { continues }), ...(asker && { askedBy: { ...asker } }),
  };
}

export function escalationView({ look, draft }: Ask, id: Ulid): Escalation {
  const raised = look.facts.escalations.get(id)!;
  const answered = look.facts.answered.get(id);
  const { kind, message, options, claim } = raised.data;
  const session = look.facts.sessions.get(raised.session!);
  const work = (blob: typeof message) => draft.fill([blob], (text) => workText(text, 16 * 1024, blob.sha256));
  return {
    escalation: id, session: raised.session!, kind, message: work(message), options: options.map(work), ...(claim && { claim: { claim: claim.claim, version: claim.version } }),
    state: answered ? "answered" : session?.ended ? "closed" : "open", raisedAt: raised.ts,
    ...(answered && { answer: draft.fill([answered.data.answer], displayText), ...(answered.data.option !== undefined && { option: answered.data.option }) }),
  };
}

export function planState({ look }: Ask, { seq, data }: LedgerEvent<"plan.recorded">): PlanState {
  if (look.facts.confirmed.has(data.plan)) return newerConfirmed(look, data.document, seq) ? "superseded" : "confirmed";
  return [...look.facts.plans.values()].some((other) => other.data.document === data.document && other.seq > seq) ? "superseded" : "proposed";
}
const newerConfirmed = (look: Ask["look"], document: string, seq: number): boolean =>
  [...look.facts.plans.values()].some((other) => other.data.document === document && other.seq > seq && look.facts.confirmed.has(other.data.plan));

/** The question a session waits with. A pause for another reason needs no answer, only a word to go on. */
function awaiting(ask: Asking, { paused, items, tools, ended }: SessionFact): Session["awaiting"] {
  if (!paused || ended) return null;
  switch (paused.data.reason) {
    case "plan_confirmation": {
      const plan = items.findLast((item) => item.kind === "plan")?.event;
      return plan ? ({ kind: "plan", plan: plan.data.plan } satisfies AwaitingPlan) : null;
    }
    case "escalation": {
      const id = paused.data.escalation ?? items.findLast((item) => item.kind === "escalation")?.event.data.escalation;
      return id === undefined ? null : ({ kind: "escalation", escalation: escalationView(ask, id) } satisfies AwaitingEscalation);
    }
    case "query_confirmation": {
      const call = [...tools.values()].at(-1)?.called;
      if (!call) return null;
      const query: WorkText = ask.draft.fill([call.data.arguments], (args) => workText(field(args, "query"), 16 * 1024, call.data.arguments.sha256), () => workText(UNREADABLE, LINE_BYTES));
      return { kind: "query", invocation: call.data.invocation, provider: ask.config.web.search, query } satisfies AwaitingQuery;
    }
    default: return null;
  }
}

function field(json: string, name: string): string {
  try {
    const value = (JSON.parse(json) as Record<string, unknown> | null)?.[name];
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

const pendingInput = ({ draft, received }: Ask, { id, ts, seq, data }: LedgerEvent<"input.received">): PendingInput => ({
  input: id, mode: data.mode, receivedAt: ts, text: draft.fill([data.text], displayText), ...received(seq),
});

function sessionView(ask: Asking, id: Ulid): Omit<Session, "cursor"> {
  const session = sessionIn(ask, id);
  const { roles, tools, sandbox, autoConfirmPlan } = session.started.data;
  const summary = sessionSummary(ask, session);
  const activity = ask.core.live.activity?.(id);
  const planned = session.items.some(({ kind }) => kind === "plan") && [...ask.look.facts.confirmed.values()].some((event) => event.session === id);
  return {
    ...summary, ...(summary.state === "running" && activity?.turn && { turn: activity.turn }),
    steps: activity?.steps ?? stepsOf(ask.state, id, ask.core.limits.sessionSteps), autoConfirmPlan: autoConfirmPlan === true && !planned && !session.ended,
    awaiting: awaiting(ask, session), ...(activity?.waiting && { waiting: activity.waiting }),
    pendingInputs: [...session.unread.values()].map((input) => pendingInput(ask, input)), pendingChecks: ask.look.facts.documents.has(session.document) ? pendingChecks(ask.state, id) : 0, live: ask.core.live.unfinished?.(id) ?? null,
    roles: { generator: bindingView(roles.generator), ...(roles.colleague && { colleague: bindingView(roles.colleague) }), extractor: bindingView(roles.extractor), checker: bindingView(roles.checker), auditor: bindingView(roles.auditor) },
    tools: tools.names.map(displayText), sandbox: sandbox.active ? { active: true, kind: sandbox.kind, version: displayText(sandbox.version) } : { active: false, kind: "none" },
    usage: roleUsage(ask.state, ask.config.models, ({ session: by }) => by === id || (by !== undefined && ask.look.facts.sessions.get(by)?.asker?.session === id)),
  };
}

// ---- the conversation

/** A tool says in its result what became of each line. Whatever does not look like that is left out, not guessed. */
function diagnosticsOf(output: string): ClaimDiagnostic[] | undefined {
  let lines: unknown;
  try {
    lines = (JSON.parse(output) as { lines?: unknown } | null)?.lines;
  } catch {
    return undefined;
  }
  if (!Array.isArray(lines)) return undefined;
  return lines.flatMap((line: unknown): ClaimDiagnostic[] => {
    if (typeof line !== "object" || line === null) return [];
    const { line: number, claim, handle, problems } = line as { line?: unknown; claim?: { claim?: Ulid; version?: number }; handle?: ClaimDiagnostic["handle"]; problems?: readonly ClaimDiagnostic["problems"][number][] };
    if (typeof number !== "number") return [];
    const found = Array.isArray(problems) ? problems : [];
    return [{
      line: number, accepted: !found.some(({ verdict }) => verdict === "fail"), ...(claim?.claim && { claim: claim.claim }), ...(claim?.version && { version: claim.version }), ...(handle && { handle }),
      problems: found.map(({ code, verdict, reason }) => ({ code, verdict, reason })),
    }];
  });
}

function toolCall(ask: Ask, { seq, ts, data }: LedgerEvent<"tool.called">, { ended, refs: found }: ToolFact): ToolCall {
  const { source, ...rest } = found;
  const run = found.run === undefined ? undefined : ask.look.facts.runs.get(found.run)?.ended;
  const reason = ended && "reason" in ended.data ? ended.data.reason : undefined;
  const state = !ended ? "running" : ended.type === "tool.completed" ? "completed" : reason === "interrupted" ? "interrupted" : ended.type === "tool.failed" ? "failed" : "denied";
  const lines = ended?.type === "tool.completed" && (data.tool === "write_section" || data.tool === "revise") ? ended.data.output : undefined;
  const call: ToolCall = {
    kind: "tool_call", seq, at: ts, invocation: data.invocation, call: data.call, tool: displayText(data.tool), state, ...(reason && { reason }), ...(ended?.data.durationMs !== undefined && { durationMs: ended.data.durationMs }),
    summary: ask.draft.fill([data.arguments], (args) => workText(summaryOf(data.tool, args), LINE_BYTES)),
    refs: { ...rest, ...(source && { source }) }, ...(run?.data.exit !== undefined && { exit: run.data.exit }),
    ...(run && { changed: run.data.changed.slice(0, CHANGED_FILES).map(({ path }) => path) }),
  };
  return lines ? { ...call, diagnostics: ask.draft.fill([lines], (output) => diagnosticsOf(output) ?? []) } : call;
}

function itemView(ask: Asking, item: ItemFact, textBytes: number): SessionItem {
  const { draft, look, received } = ask;
  const { seq, ts: at } = item.event;
  switch (item.kind) {
    case "input": {
      const { id, hash, actor, data: { text: blob, mode, origin } } = item.event;
      const text = draft.fill([blob], displayText);
      return origin === "user"
        ? { kind: "user_message", seq, at, input: id, mode, text, delivered: look.facts.delivered.has(hash), ...received(seq) }
        : { kind: "service_message", seq, at, input: id, origin, ...(origin === "agent" && actor.kind === "model" && { from: { provider: displayText(actor.provider), model: displayText(actor.model), family: displayText(actor.family) } }), text };
    }
    case "message": {
      const { call, text } = item.event.data;
      const stop = look.facts.responses.get(call)?.stop;
      return { kind: "agent_message", seq, at, call, content: draft.fill([text], (whole) => workText(whole, textBytes, text.sha256)), final: stop !== "tool_use", ...(stop === "length" && { cut: true }) };
    }
    case "tool": return toolCall(ask, item.event, item.tool);
    case "plan": return { kind: "plan", seq, at, plan: item.event.data.plan, version: item.event.data.version, state: planState(ask, item.event) };
    case "escalation": return { kind: "escalation", seq, at, escalation: escalationView(ask, item.event.data.escalation) };
    case "pause": return { kind: "pause", seq, at, reason: item.event.data.reason };
    case "epoch": return { kind: "epoch", seq, at, epoch: item.event.data.epoch, reason: item.event.data.reason };
  }
}

function planView(ask: Ask, id: Ulid): Omit<Plan, "cursor"> {
  const { look, received } = ask;
  const recorded = look.facts.plans.get(id);
  if (!recorded) throw refuse("not_found");
  const { plan, document, version, question, scope, outline } = recorded.data;
  const confirmed = look.facts.confirmed.get(id);
  return {
    plan, document, version, state: planState(ask, recorded), question: displayText(question),
    scope: {
      registries: scope.registries, ...(scope.yearFrom !== undefined && { yearFrom: scope.yearFrom }), ...(scope.yearTo !== undefined && { yearTo: scope.yearTo }),
      include: scope.include.map(displayText), exclude: scope.exclude.map(displayText),
    },
    outline: outline.map(({ section, title }) => ({ section, title: displayText(title) })), proposedBy: actorView(recorded.actor),
    ...(confirmed && { confirmedBy: actorView(confirmed.actor) }), auto: confirmed?.data.auto ?? false, ...(confirmed && received(confirmed.seq)),
  };
}

export const sessionRoutes = (answer: ReturnType<typeof answers>) => ({
  listSessions: answer<"listSessions">((ask, { document, state, ...paging }) => {
    const all = [...ask.look.facts.sessions.values()].filter((session) => session.started && !session.asker && (document === undefined || session.document === document) && (state === undefined || sessionSummary(ask, session).state === state)).reverse();
    const { items, nextPage } = pageOf(all, ({ first }) => [-first.seq], [0], paging);
    return { items: items.map((session) => sessionSummary(ask, session)), nextPage };
  }),
  getSession: answer<"getSession">((ask, { session }) => sessionView(ask, session)),
  listSessionItems: answer<"listSessionItems">((ask, { session, ...paging }) => {
    const { items, nextPage } = pageOf(sessionIn(ask, session).items.toReversed(), ({ event }) => [-event.seq], [0], paging);
    return { items: items.map((item) => itemView(ask, item, ask.core.limits.itemTextBytes)), nextPage };
  }, { refuses: true }),
  getPlan: answer<"getPlan">((ask, { plan }) => planView(ask, plan)),
});
