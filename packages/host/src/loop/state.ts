// SPDX-License-Identifier: AGPL-3.0-only

// What the ledger says about sessions. The loop keeps nothing besides it: whether a session runs, what its next request
// contains and which call comes next is always read from here. So a server that died and one that did not go on alike.

import type { Projection } from "@keraia/kernel/core";
import type { Actor, BlobRef, ClaimRef, EventData, Handle, LedgerEvent, ModelError, RecordedConfig, Sha256, Slug, Ulid } from "@keraia/schema";

type Origin = EventData<"input.received">["origin"];
export type PauseReason = EventData<"session.paused">["reason"];

export interface Input {
  readonly id: Ulid;
  readonly hash: Sha256;
  readonly seq: number;
  readonly at: string;
  readonly text: BlobRef;
  readonly mode: "queue" | "steer";
  readonly origin: Origin;
  /** Addresses in the text. Sending the message was the consent to read them. */
  readonly links?: { readonly handle: Handle; readonly url: string }[];
  /** For the question of another model: its call of `ask_colleague`. */
  readonly asked?: Ulid;
}

export interface Invocation {
  readonly id: Ulid;
  readonly toolCallId: string;
  readonly tool: string;
  readonly arguments: BlobRef;
  readonly seq: number;
  end?: { readonly seq: number; readonly how: "completed" | "failed" | "denied"; readonly reason?: string; readonly content?: BlobRef };
}

/** One call of the model of the session with all its attempts, and the batch of tool calls that came of it. */
export interface Step {
  readonly call: Ulid;
  readonly epoch: number;
  /** Which step it is since the counter was last set back. */
  readonly nth: number;
  /** The turn it belongs to. */
  readonly turn: Ulid;
  /** In a conversation whose answer another session waits for: the steps of that one so far, this included. */
  readonly shared?: number;
  /** The first `model.requested`. */
  readonly seq: number;
  /** The last `model.requested`: what the model knew when it wrote the answer is what stands before it. */
  asked: number;
  readonly provider: string;
  readonly inputs: readonly Input[];
  answer?: { readonly seq: number; readonly stop: "end" | "tool_use" | "length" | "refusal"; readonly raw: BlobRef; readonly author: Extract<Actor, { kind: "model" }>; readonly tokens?: number };
  failure?: { readonly seq: number; readonly error: ModelError };
  text?: BlobRef;
  readonly invocations: Invocation[];
}

export interface SessionRecord {
  readonly id: Ulid;
  readonly document: Slug;
  readonly seq: number;
  readonly startedAt: string;
  /** Absent only between `session.branched` and `session.started` of the same command. */
  started?: EventData<"session.started">;
  /** `isBranch`: another branch begins here, so nothing that waits comes along. */
  readonly parent?: { readonly session: Ulid; readonly seq: number; readonly isBranch: boolean };
  /** Set for a conversation: the session that has asked, and the call of `ask_colleague` with which it began. */
  readonly asker?: { readonly session: Ulid; readonly invocation: Ulid };
  /** The session that goes on from this one. */
  next?: Ulid;
  ended?: { readonly at: string };
  pause?: { readonly reason: PauseReason; readonly escalation?: Ulid };
  /** The last pause that broke off a turn. An answer that was asked for before it is evidence and nothing more. */
  broken: number;
  epoch: { readonly number: number; readonly seq: number; readonly reason: EventData<"context.epoch_started">["reason"]; readonly digest?: BlobRef };
  /** No answered request has contained them. In the order of the ledger; those of the session before come first. */
  waiting: Input[];
  readonly steps: Step[];
  /** Steps since a person last set the counter back, those of colleagues included. In a conversation: since the last question. */
  used: number;
  /** `asked`: the call of `ask_colleague` that the turn answers. */
  turn?: { readonly id: Ulid; readonly since: number; readonly asked?: Ulid };
  /** When a person last stopped it. */
  stopped?: number;
  /** The query a person has let go. */
  confirmed?: Ulid | undefined;
  /** The document was submitted, and nobody has asked for anything since. */
  submitted: boolean;
  /** Tool calls in a row that the gate or the kernel refused. */
  refused: number;
  /** Up to where the generator has heard of verdicts of the checker, and of changes made by people. */
  readonly told: { checks: number; changes: number };
  lastInput?: { readonly input: Input; readonly command?: string };
}

/** Which role the model of this session has. */
export const roleOf = ({ asker }: Pick<SessionRecord, "asker">): "generator" | "colleague" => (asker ? "colleague" : "generator");

export interface PlanRecord {
  readonly id: Ulid;
  readonly seq: number;
  readonly session: Ulid;
  readonly data: EventData<"plan.recorded">;
  readonly by: Actor;
  /** One per branch that has the plan. */
  readonly confirmations: Confirmation[];
}
export interface Confirmation { readonly seq: number; readonly session: Ulid; readonly auto: boolean; readonly by: Actor }

export interface Question extends EventData<"escalation.raised"> {
  readonly session: Ulid;
  readonly raisedAt: string;
  answer?: BlobRef;
}

/** A change by a person that the generator has to know before it writes over it. */
export interface Edit { readonly seq: number; readonly session?: Ulid; readonly claim: ClaimRef }

export interface SessionsState {
  readonly sessions: Map<Ulid, SessionRecord>;
  readonly plans: Map<Ulid, PlanRecord>;
  readonly questions: Map<Ulid, Question>;
  readonly invocations: Map<Ulid, { readonly session: Ulid; readonly invocation: Invocation }>;
  /** Of every question to a colleague, by the call that has asked it: the conversation it went into. In the order of the ledger. */
  readonly conversations: Map<Ulid, Ulid>;
  readonly configs: Map<Sha256, RecordedConfig>;
  /** Of the settings in force. */
  config?: Sha256;
  readonly policies: Set<Sha256>;
  readonly documents: Set<Slug>;
  /** What a person chose; otherwise the first session of a document began its active branch. */
  readonly selected: Map<Slug, Ulid>;
  readonly first: Map<Slug, Ulid>;
  readonly edits: Edit[];
  /** The other decisions of people about claims. The generator is not told of them, but nothing it wrote before one replaces what it is about. */
  readonly decided: Edit[];
  readonly observed: { readonly seq: number; readonly paths: readonly string[] }[];
  /** Of the last command that changed a claim. */
  wrote?: string;
}

/** An answer to these is what a turn is for. Everything else waits until there is one. */
const STARTERS: ReadonlySet<Origin> = new Set<Origin>(["user", "escalation_answer", "plan_confirmed", "revision_request", "agent"]);
const BY_A_PERSON: ReadonlySet<Origin> = new Set<Origin>(["user", "escalation_answer"]);
export const isStarter = ({ origin }: Input): boolean => STARTERS.has(origin);
export const isByAPerson = ({ origin }: Input): boolean => BY_A_PERSON.has(origin);
/** Whether the steps are counted anew from here: a person has looked, or a conversation gets its next question. */
export const setsBack = (input: Input): boolean => isByAPerson(input) || input.asked !== undefined;
/** Questions that a session takes along when another one goes on from it. */
const OPEN_QUESTIONS: ReadonlySet<PauseReason> = new Set<PauseReason>(["escalation", "plan_confirmation"]);
/** Refusals that the model can only cause itself. Ten of them in a row, and nobody is helped by an eleventh. */
const OWN_FAULT: ReadonlySet<string> = new Set([
  "unknown_tool", "invalid_arguments", "not_allowed", "unknown_handle", "wrong_handle_kind", "plan_not_confirmed", "claims_unresolved", "path_forbidden", "content_changed", "document_submitted",
]);

/** The last answer was text, so there is nothing more to do for this turn. */
export const isFinal = (step: Step | undefined): boolean =>
  step?.answer !== undefined && step.answer.stop !== "length" && step.text !== undefined && step.invocations.length === 0;
/** Whether the answer counts. One that came after a stop has neither text nor calls in the ledger. */
export const isHeard = ({ answer, text, invocations }: Step): boolean => answer !== undefined && (text !== undefined || invocations.length > 0);

const editsClaim = (state: SessionsState, { seq, session, actor, data }: LedgerEvent<"claim.asserted" | "claim.revised" | "claim.retracted">) => {
  if (actor.kind === "human") state.edits.push({ seq, ...(session && { session }), claim: { claim: data.claim, version: data.version } });
};

type Handler<T extends LedgerEvent["type"]> = (record: SessionRecord, event: LedgerEvent<T>, state: SessionsState) => void;
/** For events of a session. Those without one are not its history. */
const own = <T extends LedgerEvent["type"]>(handle: Handler<T>) => (state: SessionsState, event: LedgerEvent<T>): void => {
  const record = event.session === undefined ? undefined : state.sessions.get(event.session);
  if (record) handle(record, event, state);
};
const wrote = (state: SessionsState, { command }: LedgerEvent) => { if (command) state.wrote = command.key; };

const closes = (how: "completed" | "failed" | "denied") => (state: SessionsState, event: LedgerEvent<"tool.completed" | "tool.failed" | "tool.denied">): void => {
  const found = state.invocations.get(event.data.invocation);
  if (!found) return;
  const { invocation } = found;
  const reason = "reason" in event.data ? event.data.reason : undefined;
  invocation.end = { seq: event.seq, how, ...(reason && { reason }), ...(event.data.content && { content: event.data.content }) };
  const record = state.sessions.get(found.session)!;
  // A section the kernel did not take leaves no trace but this: the call completed and recorded no claim.
  const nothingWritten = how === "completed" && (invocation.tool === "write_section" || invocation.tool === "revise") && (event.command === undefined || state.wrote !== event.command.key);
  if (nothingWritten || (how === "denied" && OWN_FAULT.has(reason!))) record.refused += 1;
  else if (how === "completed") record.refused = 0;
};

const newRecord = (event: LedgerEvent<"session.started" | "session.branched">, parent?: NonNullable<SessionRecord["parent"]>, asker?: SessionRecord["asker"]): SessionRecord => ({
  id: event.session!, document: event.data.document, seq: event.seq, startedAt: event.ts, ...(parent && { parent }), ...(asker && { asker }), broken: -1,
  epoch: { number: 0, seq: event.seq, reason: "session_started" }, waiting: [], steps: [], used: 0, submitted: false, refused: 0, told: { checks: event.seq, changes: event.seq },
});

export const sessionsState: Projection<SessionsState> = {
  init: () => ({
    sessions: new Map(), plans: new Map(), questions: new Map(), invocations: new Map(), conversations: new Map(), configs: new Map(), policies: new Set(), documents: new Set(), selected: new Map(), first: new Map(), edits: [], decided: [], observed: [],
  }),
  on: {
    "config.recorded": (state, { data }) => { state.configs.set(state.config = data.hash, data.config); },
    "policy.recorded": (state, { data }) => { state.policies.add(data.hash); },
    "document.created": (state, { data }) => { state.documents.add(data.document); },
    "document.branch_selected": (state, { data }) => { state.selected.set(data.document, data.branch); },

    "session.branched": (state, event) => {
      const { parent, from, asked } = event.data;
      if (event.session) state.sessions.set(event.session, newRecord(event, { session: parent, seq: from, isBranch: true }, asked === undefined ? undefined : { session: parent, invocation: asked }));
    },
    "session.started": (state, event) => {
      const { session, data } = event;
      if (!session) return;
      if (!state.first.has(data.document)) state.first.set(data.document, session);
      const before = data.continues && state.sessions.get(data.continues.session);
      const record = state.sessions.get(session) ?? newRecord(event, data.continues && { ...data.continues, isBranch: false });
      record.started = data;
      state.sessions.set(session, record);
      if (!before || before.next !== undefined) return;
      before.next = session;
      // What nobody has answered yet belongs to whoever goes on.
      record.waiting = before.waiting;
      before.waiting = [];
      if (before.pause && OPEN_QUESTIONS.has(before.pause.reason)) record.pause = before.pause;
    },
    "session.paused": own((record, { seq, data }) => {
      record.pause = { reason: data.reason, ...(data.escalation && { escalation: data.escalation }) };
      if (data.reason !== "query_confirmation") record.broken = seq;
      if (data.reason === "user") record.stopped = seq;
    }),
    "session.resumed": own((record, { id, seq, command, data }) => {
      const { reason } = record.pause ?? {};
      delete record.pause;
      record.refused = 0;
      // The query belongs to the turn that asked for it.
      if (reason === "query_confirmation") {
        if (data.cause === "query_confirmed") record.confirmed = record.steps.at(-1)?.invocations.find(({ end }) => !end)?.id;
        return;
      }
      const { lastInput } = record;
      // The question of an agent comes from no client, so it has no command. It stands right in front of what it resumes.
      const isCause = lastInput && (command ? lastInput.command === command.key : lastInput.input.asked !== undefined && lastInput.input.seq === seq - 1);
      const cause = isCause ? lastInput.input : undefined;
      record.turn = { id: cause?.id ?? id, since: seq, ...(cause?.asked !== undefined && { asked: cause.asked }) };
      // A plan is confirmed for the turn that proposed it.
      if (data.cause !== "plan_confirmed") record.used = 0;
    }),
    "session.ended": own((record, { ts }) => { record.ended = { at: ts }; }),
    "context.epoch_started": own((record, { seq, data }) => {
      record.epoch = { number: data.epoch, seq, reason: data.reason, ...(data.digest && { digest: data.digest }) };
      // The digest shows every claim as it is.
      if (data.digest) record.told.checks = record.told.changes = seq;
    }),

    "input.received": own((record, { id, hash, seq, ts, command, data }, { conversations }) => {
      const input: Input = { id, hash, seq, at: ts, ...data, links: [] };
      record.waiting.push(input);
      record.lastInput = { input, ...(command && { command: command.key }) };
      if (data.origin === "checker_result") record.told.checks = seq;
      if (data.origin === "workspace_changed") record.told.changes = seq;
      if (data.asked !== undefined) conversations.set(data.asked, record.id);
    }),
    "handle.issued": own((record, { command, data: { handle, target } }) => {
      const { lastInput } = record;
      if (command && lastInput?.command === command.key && (target.kind === "web" || target.kind === "work")) lastInput.input.links!.push({ handle, url: target.kind === "web" ? target.url : target.id });
    }),
    "model.requested": own((record, { seq, data }, state) => {
      if (data.role !== roleOf(record)) return;
      const last = record.steps.at(-1);
      if (last?.call === data.call) {
        last.asked = seq;
        delete last.failure;
        return;
      }
      const inputs = (data.inputs ?? []).flatMap((hash) => record.waiting.find((input) => input.hash === hash) ?? []);
      // A steer that came before the last word belongs to the turn it was meant for. Otherwise this is a new one.
      if (!record.turn || (isOver(record) && !inputs.some((input) => isEarlySteer(record, input)))) record.turn = { id: inputs.find(isStarter)?.id ?? record.turn?.id ?? data.call, since: seq - 1 };
      // A question that nobody waits for any more is a message like others: a person may go on from it.
      const asked = inputs.findLast((input) => askerIn(state, input.asked))?.asked;
      if (asked !== undefined) record.turn = { ...record.turn, asked };
      if (inputs.some(setsBack)) record.used = 0;
      if (inputs.some(isStarter)) record.submitted = false;
      record.used += 1;
      // One limit for both: the steps of a colleague are steps of the turn that waits for it.
      const asker = askerIn(state, record.turn.asked);
      if (asker) asker.used += 1;
      record.steps.push({ call: data.call, epoch: data.epoch ?? 0, nth: record.used, turn: record.turn.id, ...(asker && { shared: asker.used }), seq, asked: seq, provider: data.provider, inputs, invocations: [] });
    }),
    "model.responded": own((record, { seq, data }) => {
      const step = record.steps.at(-1);
      if (step?.call !== data.call) return;
      if (data.outcome === "error") {
        step.failure = { seq, error: data.error };
        return;
      }
      const { usage } = data;
      step.answer = {
        seq, stop: data.stop, raw: data.raw, author: { kind: "model", role: roleOf(record), provider: step.provider, model: data.model, family: data.family },
        ...(usage && { tokens: usage.input + usage.cacheRead + usage.cacheWrite + usage.output }),
      };
      record.waiting = record.waiting.filter((input) => !step.inputs.includes(input));
    }),
    "assistant.visible": own((record, { data }) => {
      const step = record.steps.at(-1);
      if (step?.call === data.call) step.text = data.text;
    }),
    "tool.called": own((record, { seq, data }, state) => {
      const step = record.steps.at(-1);
      if (step?.call !== data.call) return;
      const invocation: Invocation = { id: data.invocation, toolCallId: data.toolCallId, tool: data.tool, arguments: data.arguments, seq };
      step.invocations.push(invocation);
      state.invocations.set(data.invocation, { session: record.id, invocation });
    }),
    "tool.completed": closes("completed"),
    "tool.failed": closes("failed"),
    "tool.denied": closes("denied"),

    "plan.recorded": (state, { seq, session, actor, data }) => { if (session) state.plans.set(data.plan, { id: data.plan, seq, session, data, by: actor, confirmations: [] }); },
    "plan.confirmed": (state, { seq, session, actor, data }) => {
      if (session && (actor.kind === "human" || data.auto)) state.plans.get(data.plan)?.confirmations.push({ seq, session, auto: data.auto, by: actor });
    },
    "escalation.raised": (state, { session, ts, data }) => { if (session) state.questions.set(data.escalation, { ...data, session, raisedAt: ts }); },
    "escalation.answered": (state, { data }) => {
      const question = state.questions.get(data.escalation);
      if (question) question.answer = data.answer;
    },
    "document.submitted": own((record) => { record.submitted = true; }),

    "claim.asserted": (state, event) => { wrote(state, event); editsClaim(state, event); },
    "claim.revised": (state, event) => { wrote(state, event); editsClaim(state, event); },
    "claim.retracted": (state, event) => { wrote(state, event); editsClaim(state, event); },
    "human.decided": (state, { seq, session, data }) => {
      if ("claim" in data) (data.decision === "retract" ? state.edits : state.decided).push({ seq, ...(session && { session }), claim: { claim: data.claim, version: data.version } });
    },
    "workspace.observed": (state, { seq, data }) => {
      if (data.at !== "recovery" && data.changes.length > 0) state.observed.push({ seq, paths: data.changes.map(({ path }) => path) });
    },
  },
};

// ---- what follows from it

const isOver = ({ turn, steps }: SessionRecord): boolean => !turn || (isFinal(steps.at(-1)) && steps.at(-1)!.asked > turn.since);
const isEarlySteer = ({ steps }: SessionRecord, { mode, origin, seq }: Input): boolean => mode === "steer" && origin === "user" && seq < (steps.at(-1)?.answer?.seq ?? -1);

/** Without the messages of a part of the ledger that a person accepted from elsewhere: nobody here has sent them (START-18). */
export const waitingOf = (record: SessionRecord, received: number): Input[] => record.waiting.filter(({ seq }) => seq > received);

export type Standing = { readonly state: "running"; readonly turn: Ulid } | { readonly state: "paused"; readonly reason: PauseReason } | { readonly state: "idle" | "ended" };

export function standingOf(record: SessionRecord, received: number): Standing {
  if (record.ended) return { state: "ended" };
  if (record.pause) return { state: "paused", reason: record.pause.reason };
  const waiting = waitingOf(record, received);
  if (!isOver(record) || waiting.some((input) => isEarlySteer(record, input))) return { state: "running", turn: record.turn!.id };
  const starter = waiting.find(isStarter);
  return starter ? { state: "running", turn: starter.id } : { state: "idle" };
}

/** What a turn is about that was broken off before the model had answered: the messages of the failed request, or the one that nobody has asked about yet. */
function interrupted({ steps }: SessionRecord, waiting: readonly Input[]): readonly Input[] {
  const last = steps.at(-1);
  if (last?.failure) return last.inputs;
  return !last || isFinal(last) ? waiting.filter(isStarter).slice(0, 1) : [];
}

/**
 * What the next request brings: an answer to a question of the agent first, then in order of arrival whatever steers, every
 * message of the kernel, and what this turn is about. Other queued messages wait until the session is idle.
 */
export function deliverable(record: SessionRecord, received: number): Input[] {
  const standing = standingOf(record, received);
  if (standing.state !== "running") return [];
  const waiting = waitingOf(record, received);
  const subject = interrupted(record, waiting);
  const due = waiting.filter((input) => input.origin !== "user" || input.mode === "steer" || input.id === standing.turn || subject.includes(input));
  return [...due.filter(({ origin }) => origin === "escalation_answer"), ...due.filter(({ origin }) => origin !== "escalation_answer")];
}

/** The session that waits for the answer to this question, as long as its call is open. */
export function askerIn({ sessions, invocations }: SessionsState, asked: Ulid | undefined): SessionRecord | undefined {
  const found = asked === undefined ? undefined : invocations.get(asked);
  return found && !found.invocation.end ? sessions.get(found.session) : undefined;
}
/** The question that a conversation works on now. None if a person has begun the turn or gone on with it, or if nothing runs. */
export function questionIn(record: SessionRecord, received: number): Ulid | undefined {
  const standing = standingOf(record, received);
  if (standing.state !== "running") return undefined;
  return standing.turn === record.turn?.id ? record.turn.asked : waitingOf(record, received).find(isStarter)?.asked;
}

export const openCalls = (record: SessionRecord): Invocation[] => record.steps.at(-1)?.invocations.filter(({ end }) => !end) ?? [];
export const hasOpenRequest = (record: SessionRecord): boolean => {
  const last = record.steps.at(-1);
  return last !== undefined && !last.answer && !last.failure;
};

/** Whether the history of a session can end at this event, so that a branch may begin after it: no request and no call is on its way (RUN-20). */
export const isSettledAt = (state: SessionsState, session: Ulid, seq: number): boolean => lineageOf(state, session).every(({ record, until }) => record.steps.every((step) => {
  const isPast = (at: number | undefined) => at !== undefined && at <= Math.min(until, seq);
  return !isPast(step.seq) || (isPast(step.answer?.seq ?? step.failure?.seq) && step.invocations.every(({ end }) => isPast(end?.seq)));
}));

/** The session at the end of the line that goes through this one. Its ID names the branch. */
export function headOf(state: SessionsState, session: Ulid): SessionRecord {
  let record = state.sessions.get(session);
  if (!record) throw new RangeError(`session ${session} is not in the ledger`);
  while (record.next !== undefined) record = state.sessions.get(record.next)!;
  return record;
}
export function activeHead(state: SessionsState, document: Slug): SessionRecord | undefined {
  const session = state.selected.get(document) ?? state.first.get(document);
  return session === undefined ? undefined : headOf(state, session);
}

/** The session and those it goes back to, each up to the event where its own history leaves it. */
export function lineageOf(state: SessionsState, session: Ulid): { record: SessionRecord; until: number }[] {
  const lineage: { record: SessionRecord; until: number }[] = [];
  let until = Infinity;
  for (let record = state.sessions.get(session); record; record = record.parent && state.sessions.get(record.parent.session)) {
    lineage.push({ record, until });
    until = Math.min(until, record.parent?.seq ?? -1);
  }
  return lineage;
}

const reachOf = (state: SessionsState, session: Ulid) => {
  const limits = new Map(lineageOf(state, session).map(({ record, until }) => [record.id, until]));
  return (event: { readonly session: Ulid; readonly seq: number }) => event.seq <= (limits.get(event.session) ?? -1);
};
/** Plans of a history, the newest last. */
export const plansOf = (state: SessionsState, session: Ulid): PlanRecord[] => [...state.plans.values()].filter(reachOf(state, session));
/** The plan the kernel lets the generator write under: the one that was confirmed last in this history. */
export function planInForce(state: SessionsState, session: Ulid): (PlanRecord & { readonly confirmed: Confirmation }) | undefined {
  const isHere = reachOf(state, session);
  return plansOf(state, session).flatMap((plan) => plan.confirmations.filter(isHere).map((confirmed) => ({ ...plan, confirmed }))).toSorted((a, b) => a.confirmed.seq - b.confirmed.seq).at(-1);
}
