// SPDX-License-Identifier: AGPL-3.0-only

// RUN. One driver per session that has something to do. It asks the ledger what comes next, does exactly that, records
// it, and asks again. So nothing here has to be saved, and an answer, a call or a pause of another process is as good as
// one of this. What it holds in memory is only what cannot be recorded: who is running, and how to stop it.

import { KERNEL_ACTOR, newUlid } from "@keraia/kernel/core";
import { DocumentView, documentState, unboundMarks } from "@keraia/kernel/document";
import type { ModelRequest } from "@keraia/providers";
import type { BlobLabel, BlobRef, NewEvent, RecordedConfig, Ulid } from "@keraia/schema";
import { askColleague } from "../agents/ask.ts";
import { exchangeOf } from "../agents/exchange.ts";
import { freshStart, planFor, stepLimit, stepsLeft, wasLast } from "../agents/turn.ts";
import type { HostPorts, Leaving, ModelCallEnd, SessionActivity, State, Tool, Transaction, Waiting } from "../ports.ts";
import { ToolDenied, ToolFailed } from "../ports.ts";
import { Refusal } from "../refusal.ts";
import { closingOf, denied, denyRest, failed, limitReached, paused } from "./closing.ts";
import { hasChecker } from "./digest.ts";
import { dueEpoch, epochEvent, hasContent, isTooLong, thresholdOf, tokensOf } from "./epoch.ts";
import { type Verdict, isBroken, judge } from "./gate.ts";
import { endingText, messagesOf, partsOf, sourcesOf } from "./history.ts";
import { uncheckedClaims } from "./knowledge.ts";
import { noticeEvents, noticesOf } from "./notices.ts";
import { systemPrompt } from "./prompt.ts";
import { type Slot, Slots } from "./slots.ts";
import { type SessionRecord, askerIn, deliverable, hasOpenRequest, openCalls, planInForce, questionIn, roleOf, sessionsState, standingOf, waitingOf } from "./state.ts";
import { type LoopTool, ownTools } from "./tools.ts";

export interface LoopLimits {
  /** Steps until a person has to look. */
  readonly steps: number;
  readonly sessionsRunning: number;
  readonly linesPerSection: number;
}
/** Calls in a row that the gate or the kernel refused. After these the model is not going to find out by itself. */
export const REFUSED_CALLS = 10;
const CUT_ANSWERS = 3;

export interface LoopPorts extends Pick<HostPorts, "clock" | "random" | "steps" | "log" | "journal" | "blobs" | "live" | "life" | "calls" | "models"> {
  /** Of the other modules. */
  tools(): readonly Tool[];
}
export interface LoopOptions {
  readonly limits: LoopLimits;
  readonly registries: readonly string[];
  /** The last event of a ledger from elsewhere that a person has accepted, or -1. */
  readonly received: number;
}

export interface Loop {
  /**
   * From now on whatever is recorded sets sessions going. What was there before waits for a person, so this comes after
   * all recoveries: between the one that closes a request and the one that pauses its session, the work seems to go on (RUN-27).
   */
  start(): void;
  /** Tools a session with these settings has, in a fixed order. */
  toolsFor(config: RecordedConfig, hasSandbox: boolean): LoopTool[];
  /** Cancels what the session is doing. Call it right after the pause is recorded: what comes later is not acted on. */
  interrupt(session: Ulid): void;
  /** The same without a pause, for a session that is about to end. Resolves when all its calls are closed. The result lets it go on, unless it has ended. */
  halt(session: Ulid): Promise<() => void>;
}

type Next =
  | { readonly do: "rest" | "close" | "ask" | "limit" | "stop" }
  | { readonly do: "call"; readonly invocation: Ulid }
  | { readonly do: "epoch"; readonly reason: "refusal" | "plan_changed" };

/** What one driver holds. */
interface Run {
  abort: AbortController;
  slot: Slot | undefined;
  waiting: Waiting | undefined;
  /** Contents by hash, for as long as the session does something. */
  readonly texts: Map<string, Promise<string>>;
  done: Promise<void>;
}

/** The ledger went on while a request was put together, and the request does not say how things are. */
class Stale extends Error {}

const BASE_TOOLS = ["propose_plan", "search", "read", "find", "write_section", "revise", "submit", "escalate", "ask_colleague"];
const WORK_TOOLS = ["ws_read", "ws_write", "ws_edit"];

export function createLoop(ports: LoopPorts, options: LoopOptions): Loop {
  const { clock, random, steps, log, journal, blobs, live, life, calls } = ports;
  const { limits, received } = options;
  const runs = new Map<Ulid, Run>();
  const halted = new Set<Ulid>();
  const slots = new Slots(limits.sessionsRunning);
  /** Those who wait for something to be recorded. */
  const watches = new Set<() => void>();
  const shown = new Map<Ulid, string>();
  /** Of conversations: when the provider takes requests again. The ledger has the reason of a failure and not this. */
  const until = new Map<Ulid, string>();
  let isLeaving = false;

  const recordOf = (state: Pick<State, "of">, id: Ulid): SessionRecord => state.of(sessionsState).sessions.get(id)!;
  const own = [
    ...ownTools({ untilChecked }, { registries: options.registries, linesPerSection: limits.linesPerSection, received }),
    askColleague({
      clock, journal, blobs, steps, models: ports.models, untilAnswered, until: (id) => until.get(id), specs: (names) => specsOf(names),
      isFull: ({ steps: made }, model) => (made.findLast(({ answer }) => answer)?.answer?.tokens ?? 0) > thresholdOf(ports.models.open(model).capabilities.context_window),
    }, { steps: limits.steps, received }),
  ];
  let all: ReadonlyMap<string, LoopTool> | undefined;
  const toolMap = (): ReadonlyMap<string, LoopTool> => all ??= new Map([...own, ...ports.tools()].map((tool) => [tool.spec.name, tool]));

  const specsOf = (names: readonly string[]) => names.flatMap((name) => toolMap().get(name)?.spec ?? []);
  /** Name under `[models]`. */
  const modelOf = (state: Pick<State, "of">, record: SessionRecord): string => state.of(sessionsState).configs.get(record.started!.config)!.roles[roleOf(record)]!;

  /** Nobody waits for this answer any more: the session that has asked was stopped, or its call has ended. A turn that a person has begun in a conversation goes on. */
  function isUnwanted(state: Pick<State, "of">, record: SessionRecord): boolean {
    const asked = questionIn(record, received);
    if (asked === undefined) return false;
    const asker = askerIn(state.of(sessionsState), asked);
    return !asker || halted.has(asker.id) || isBroken(asker, asker.steps.at(-1)!);
  }

  // ---- what comes next

  function nextOf(state: State, id: Ulid): Next {
    const record = recordOf(state, id);
    const { state: standing } = standingOf(record, received);
    if (standing === "running" && !hasOpenRequest(record) && isUnwanted(state, record)) return { do: "stop" };
    const [open] = openCalls(record);
    if (open && record.pause?.reason === "query_confirmation") return { do: "rest" };
    if (open) return standing === "running" ? { do: "call", invocation: open.id } : { do: "close" };
    if (standing !== "running" || hasOpenRequest(record)) return { do: "rest" };
    if (stepsLeft(state.of(sessionsState), record, deliverable(record, received), limits.steps, received) <= 0 || record.refused >= REFUSED_CALLS) return { do: "limit" };
    const reason = dueEpoch(state, record);
    return reason ? { do: "epoch", reason } : { do: "ask" };
  }
  const next = (id: Ulid): Next => journal.read((state) => nextOf(state, id));

  // ---- drivers

  function wake(id: Ulid): void {
    if (isLeaving || halted.has(id) || runs.has(id) || next(id).do === "rest") return;
    const run: Run = { abort: new AbortController(), slot: undefined, waiting: undefined, texts: new Map(), done: Promise.resolve() };
    runs.set(id, run);
    run.done = drive(id, run);
  }

  async function drive(id: Ulid, run: Run): Promise<void> {
    try {
      while (!isLeaving && !halted.has(id)) {
        const what = next(id);
        // Everything a stop has to cancel hangs on this signal, and no `await` lies between the look at the ledger and here.
        run.abort = new AbortController();
        if (what.do === "rest") {
          await steps.reach("idle.enter");
          // Between this look and the end nothing can happen, so whatever is recorded later finds no driver and wakes one.
          if (next(id).do === "rest") return;
        } else await take(id, run, what);
      }
    } catch (error) {
      await broken(id, error);
    } finally {
      run.slot?.();
      runs.delete(id);
      show(id);
    }
  }

  function take(id: Ulid, run: Run, what: Next): Promise<void> {
    switch (what.do) {
      case "call": return call(id, run, what.invocation);
      case "ask": return ask(id, run);
      case "close": return change(id, (record) => denyRest(record, "interrupted"));
      case "limit": return change(id, (record) => limitReached(record, received));
      case "stop": return change(id, (record, tx) => (isUnwanted(tx, record) ? [...denyRest(record, "interrupted"), paused(id, "user")] : []));
      default: return change(id, (record, tx) => [record.asker ? freshStart(tx, record) : epochEvent(tx, record, (what as { reason: "refusal" }).reason)]);
    }
  }

  /** Records what follows from the ledger as it is then. */
  async function change(id: Ulid, events: (record: SessionRecord, tx: Transaction) => readonly NewEvent[]): Promise<void> {
    await journal.record((tx) => { tx.append(...events(recordOf(tx, id), tx)); });
  }

  /** A fault of our own ends the turn of one session, and the others do not notice (LIFE-03). */
  async function broken(id: Ulid, error: unknown): Promise<void> {
    if (error instanceof Refusal && (error.code === "read_only" || error.code === "outcome_unknown")) return;
    log.write("error", "session_broken", { session: id, error: error instanceof Refusal ? error.code : error instanceof Error ? error.name : "unknown" });
    await change(id, (record) => {
      const [first] = openCalls(record);
      const isRunning = standingOf(record, received).state === "running";
      return [...(first ? [failed(id, first.id, "exception"), ...denyRest(record, "interrupted", first.id)] : []), ...(isRunning ? [paused(id, "provider_error")] : [])];
    }).catch(() => {});
  }

  // ---- one request

  async function ask(id: Ulid, run: Run): Promise<void> {
    // Whoever has made a step stands at the end of the line for the next one.
    run.slot?.();
    run.slot = undefined;
    if (slots.isFull) wait(id, run, { on: "slot" });
    run.slot = await slots.enter(run.abort.signal);
    wait(id, run, undefined);
    if (!run.slot || next(id).do !== "ask") return;

    // Verdicts and edits are no concern of a colleague.
    if (journal.read((state) => { const record = recordOf(state, id); return !record.asker && noticesOf(state, record).length > 0; })) await change(id, (record, tx) => noticeEvents(tx, record));
    const load = (blob: BlobRef) => textOf(run, blob);
    const put = async (mustEnd: boolean) => {
      const asked = journal.read((state) => {
        const record = recordOf(state, id);
        const sessions = state.of(sessionsState);
        const { started, epoch } = record;
        const inputs = deliverable(record, received);
        const isLast = mustEnd || stepsLeft(sessions, record, inputs, limits.steps, received) <= 1;
        const parts = partsOf(record, inputs, isLast, (step) => wasLast(record, step, limits.steps));
        return {
          parts, isLast, basis: basisOf(state, record), inputs: inputs.map(({ hash }) => hash), epoch: epoch.number, role: roleOf(record), model: modelOf(state, record),
          prompt: started!.prompts[roleOf(record)]!, instructions: started!.instructions, plan: planFor(record, planInForce(sessions, id)), names: started!.tools.names,
        };
      });
      await steps.reach("history.read");
      const request: ModelRequest = {
        system: systemPrompt(await load(asked.prompt), asked.plan, asked.instructions && await load(asked.instructions)),
        messages: await messagesOf(asked.parts, load), tools: specsOf(asked.names), toolChoice: asked.isLast ? "none" : "auto", cacheKey: id,
      };
      return { asked, request };
    };
    let { asked, request } = await put(false);

    const window = ports.models.open(asked.model).capabilities.context_window;
    const size = () => journal.read((state) => ({ tokens: tokensOf(request, recordOf(state, id)), canShrink: hasContent(recordOf(state, id)) }));
    let { tokens, canShrink } = size();
    if (asked.role === "colleague") {
      // A conversation does not begin anew by itself: what it was about would be gone. It answers with what it has.
      if (tokens > thresholdOf(window) && !asked.isLast) {
        ({ asked, request } = await put(true));
        ({ tokens, canShrink } = size());
      }
    } else if (tokens > thresholdOf(window) && canShrink) return change(id, (record, tx) => (hasContent(record) && nextOf(tx, id).do === "ask" ? [epochEvent(tx, record, "size")] : []));
    if (tokens > window) return tooSmall(id, tokens, window);

    try {
      await calls.call({
        role: asked.role, model: asked.model, request, session: id, epoch: asked.epoch, inputs: asked.inputs, sources: sourcesOf(asked.parts), signal: run.abort.signal,
        waiting: (on) => wait(id, run, on ?? undefined),
        begin(tx) {
          const record = recordOf(tx, id);
          // Whoever recorded a pause, nothing is asked in it. An edit or a plan that came in between belongs into the request,
          // and an answer to an old one would be refused later.
          if (standingOf(record, received).state !== "running" || isUnwanted(tx, record) || basisOf(tx, record) !== asked.basis) throw new Stale();
        },
        settle: (ended) => settle(id, ended, sourcesOf(asked.parts), { tokens, window }, asked.isLast),
      });
    } catch (error) {
      if (!(error instanceof Stale)) throw error;
    }
  }

  /** What a request must not be older than: the epoch, the last edit and the plan. New messages are no reason: they wait for the next one, because only `inputs` says what a request contains (RUN-02). */
  function basisOf(state: Pick<State, "of">, record: SessionRecord): string {
    const sessions = state.of(sessionsState);
    const view = new DocumentView(state.of(documentState), record.id, () => undefined);
    return JSON.stringify([record.epoch.seq, sessions.edits.findLast((edit) => view.has(edit))?.seq, planInForce(sessions, record.id)?.confirmed.seq]);
  }

  async function tooSmall(id: Ulid, tokens: number, window: number): Promise<void> {
    log.write("warn", "context_too_small", { session: id, tokens, window });
    await change(id, (record) => (standingOf(record, received).state === "running" ? [paused(id, "context_too_small")] : []));
  }

  /** What an answer brings about. It stands in the command that records the answer, so there is never the one without the other. */
  async function settle(id: Ulid, { call, outcome }: ModelCallEnd, sources: BlobSources, size: { tokens: number; window: number }, isLast: boolean): Promise<(tx: Transaction) => void> {
    until.delete(id);
    if (!outcome.ok) {
      const { error } = outcome;
      // A provider may ask for a pause that no calendar has.
      if (error.retryAfterMs !== undefined) until.set(id, new Date(Math.min(clock.now() + error.retryAfterMs, 8.64e15)).toISOString());
      return (tx) => {
        const record = recordOf(tx, id);
        // Whoever stopped it has recorded why, or does so when all calls are closed.
        if (error.kind === "aborted" || standingOf(record, received).state !== "running") return;
        // Calls in the last step, where none is allowed, are no answer for packages/providers, so they do not get here one by one.
        if (error.kind === "malformed_output" && isLast) return tx.append(...limitReached(record, received));
        if (!isTooLong(error)) return tx.append(paused(id, error.kind === "content_policy" ? "refusal" : "provider_error"));
        log.write("warn", "context_too_small", { session: id, ...size });
        // One new beginning, and if that is too long as well, a person has to do something about it.
        tx.append(record.asker || (record.epoch.reason === "size" && !hasContent(record)) ? paused(id, "context_too_small") : epochEvent(tx, record, "size"));
      };
    }
    const { stop, text, toolCalls, discarded } = outcome.response;
    const traffic: BlobLabel = { class: "model_traffic", sources: [...sources] };
    const isSilent = toolCalls.length + discarded.length === 0;
    const isShown = stop !== "refusal" && (text !== "" || isSilent);
    const isColleague = journal.read((state) => roleOf(recordOf(state, id)) === "colleague");
    // The answer of a colleague is about to be shown to another model. It names its sources like all such traffic.
    const talk: BlobLabel = isColleague ? traffic : { class: "chat" };
    const visible = isShown ? { text: await blobs.store(text, talk), marks: unboundMarks(text) } : undefined;
    const markup = visible && await blobs.store(JSON.stringify(visible.marks), talk);
    const asked: { id: Ulid; event: NewEvent; reason?: ToolDenied["reason"] }[] = [];
    const add = async (toolCallId: string, tool: string, given: string, reason?: ToolDenied["reason"]) => {
      const invocation = newUlid({ now: () => clock.now(), random });
      // The ledger takes whole characters only, and half of one in a name must not cost the answer, which is paid for (RUN-33).
      asked.push({ id: invocation, event: { type: "tool.called", actor: KERNEL_ACTOR, session: id, data: { invocation, call, toolCallId: toolCallId.toWellFormed(), tool: tool.toWellFormed(), arguments: await blobs.store(given, traffic) } }, ...(reason && { reason }) });
    };
    for (const { id: toolCallId, name, arguments: given } of toolCalls) await add(toolCallId, name, JSON.stringify(given));
    for (const { id: toolCallId, name, reason } of discarded) await add(toolCallId, name, "{}", reason === "invalid_json" ? "invalid_arguments" : reason);
    const count = (kind: "number" | "citation" | "quote") => visible!.marks.filter((mark) => mark.kind === kind).length;

    return (tx) => {
      const record = recordOf(tx, id);
      const step = record.steps.at(-1)!;
      // The stop was recorded first: the answer is evidence, and nothing it asks for is done (RUN-11).
      if (isBroken(record, step) || halted.has(id) || isUnwanted(tx, record)) return;
      if (visible) tx.append({ type: "assistant.visible", actor: KERNEL_ACTOR, session: id, data: { call, text: visible.text, markup: markup!, unbound: { numbers: count("number"), citations: count("citation"), quotes: count("quote") } } });
      tx.append(...asked.map(({ event }) => event), ...asked.flatMap(({ id: invocation, reason }) => (reason ? [denied(id, invocation, reason)] : [])));
      const cutBefore = record.steps.slice(0, -1).toReversed().findIndex(({ answer }) => answer?.stop !== "length");
      if (stop === "refusal") tx.append(paused(id, "refusal"));
      else if (stop === "length" && (cutBefore === -1 ? record.steps.length - 1 : cutBefore) >= CUT_ANSWERS - 1) tx.append(paused(id, "output_truncated"));
      // A colleague that has answered in its last step is done. The writer is not: a person has to look.
      else if (isLast && !(isColleague && visible && asked.length === 0 && stop !== "length")) tx.append(...limitReached(record, received));
    };
  }

  // ---- one tool call

  async function call(id: Ulid, run: Run, invocation: Ulid): Promise<void> {
    const { signal } = run.abort;
    await steps.reach("tool.start");
    const { tool: name, arguments: blob } = journal.read((state) => ({ ...state.of(sessionsState).invocations.get(invocation)!.invocation }));
    const given = JSON.parse(await textOf(run, blob)) as unknown;
    if (signal.aborted) return;
    const verdict = journal.read((state): Verdict => {
      const record = recordOf(state, id);
      try {
        return judge(state, record, openCalls(record)[0]!, given, new Map([...toolMap()].filter(([tool]) => record.started!.tools.names.includes(tool))));
      } catch (error) {
        log.write("error", "gate_error", { session: id, invocation, error: error instanceof Error ? error.name : "unknown" });
        return { deny: "gate_error", content: "The gate failed, so the call did not run." };
      }
    });
    if ("ask" in verdict) return change(id, (record) => (standingOf(record, received).state === "running" ? [paused(id, "query_confirmation")] : []));

    const sources = "sources" in blob ? blob.sources : [];
    const began = clock.monotonic();
    const lasted = () => Math.round(clock.monotonic() - began);
    try {
      if ("deny" in verdict) throw new ToolDenied(verdict.deny, verdict.content);
      const finish = await verdict.go.run({ invocation, session: id, arguments: given, signal });
      await steps.reach("tool.end");
      await change(id, (record, tx) => {
        // Commit order decides: after a stop the call has no effect any more, and before one it has all of it (RUN-13, RUN-14).
        if (isBroken(record, record.steps.at(-1)!) || halted.has(id) || isUnwanted(tx, record)) throw new ToolFailed("aborted", endingText("aborted"));
        const { content, output, sources: more = [], rest, then = [] } = finish(tx) as ReturnType<Awaited<ReturnType<LoopTool["run"]>>>;
        const label: BlobLabel = { class: "model_traffic", sources: [...new Set([...sources, ...more])] };
        const put = (text: string) => tx.kernel.blobs.put(text, label);
        return [
          { type: "tool.completed", actor: KERNEL_ACTOR, session: id, data: { invocation, output: put(JSON.stringify(output ?? null)), content: put(content), durationMs: lasted() } },
          ...(rest ? denyRest(record, rest, invocation) : []), ...then,
        ];
      });
    } catch (error) {
      if (error instanceof Refusal && (error.code === "read_only" || error.code === "outcome_unknown")) throw error;
      await ended(id, invocation, name, error, signal, lasted(), sources);
    }
  }

  async function ended(id: Ulid, invocation: Ulid, tool: string, error: unknown, signal: AbortSignal, durationMs: number, sources: BlobSources): Promise<void> {
    const isRefusal = error instanceof ToolDenied;
    const isStopped = signal.aborted && !isRefusal;
    const known = isRefusal || error instanceof ToolFailed;
    if (!known && !isStopped) log.write("error", "tool_exception", { session: id, invocation, tool, error: error instanceof Error ? error.name : "unknown" });
    await change(id, (record, { kernel }) => {
      const reason = isStopped ? "aborted" : known ? error.reason : "exception";
      const content = kernel.blobs.put(isStopped || !known ? endingText(reason) : error.content, { class: "model_traffic", sources: [...sources] });
      const data = { invocation, content, durationMs };
      return [
        isRefusal ? { type: "tool.denied", actor: KERNEL_ACTOR, session: id, data: { ...data, reason: error.reason } } : { type: "tool.failed", actor: KERNEL_ACTOR, session: id, data: { ...data, reason: reason as ToolFailed["reason"] } },
        ...(isStopped ? denyRest(record, "interrupted", invocation) : []),
      ];
    });
  }

  function untilChecked(id: Ulid, holds: (state: State) => boolean, signal: AbortSignal): Promise<void> {
    return untilHolds(id, holds, signal, { on: "checks" });
  }

  async function untilAnswered(id: Ulid, invocation: Ulid, colleague: string, signal: AbortSignal): Promise<void> {
    // Whoever stops the writer stops its colleague. What the colleague does next, `nextOf` finds out from the ledger.
    const stop = () => {
      const conversation = journal.read((state) => state.of(sessionsState).conversations.get(invocation));
      if (conversation !== undefined) runs.get(conversation)?.abort.abort();
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      await untilHolds(id, (state) => !exchangeOf(state.of(sessionsState), invocation, received)?.isOpen, signal, { on: "colleague", name: colleague });
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  async function untilHolds(id: Ulid, holds: (state: State) => boolean, signal: AbortSignal, on: Waiting): Promise<void> {
    const run = runs.get(id)!;
    const isThere = () => journal.read(holds);
    if (isThere()) return;
    // Nothing of this session computes now, so somebody else gets its place. The next step asks for one again.
    run.slot?.();
    run.slot = undefined;
    wait(id, run, on);
    try {
      await new Promise<void>((resolve, reject) => {
        const watch = () => { if (isThere()) over(resolve); };
        const stop = () => over(() => reject(new ToolFailed("aborted", endingText("aborted"))));
        const over = (then: () => void) => {
          watches.delete(watch);
          signal.removeEventListener("abort", stop);
          then();
        };
        watches.add(watch);
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) stop();
      });
    } finally {
      wait(id, run, undefined);
    }
  }

  // ---- contents, and what clients see

  function textOf(run: Run, blob: BlobRef): Promise<string> {
    let text = run.texts.get(blob.sha256);
    if (!text) run.texts.set(blob.sha256, text = blobs.read(blob).then((bytes) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)));
    return text;
  }

  function wait(id: Ulid, run: Run, on: Waiting | undefined): void {
    run.waiting = on;
    show(id);
  }

  /** Each time it changes, and not when it does not. */
  function show(id: Ulid): void {
    const waiting = runs.get(id)?.waiting;
    const activity = journal.read((state) => activityOf(state, id, options, waiting));
    if (!activity) return;
    const text = JSON.stringify(activity);
    if (shown.get(id) === text) return;
    if (activity.state === "ended") shown.delete(id);
    else shown.set(id, text);
    live.session(activity);
  }

  async function leave(why: Leaving): Promise<void> {
    isLeaving = true;
    for (const { abort } of runs.values()) abort.abort();
    await Promise.all([...runs.values()].map(({ done }) => done));
    if (why !== "stopping" && why !== "restarting") return;
    // MODEL ends its calls in the same stage. A session is not paused before its request has its end.
    if (journal.read((state) => closingOf(state.of(sessionsState), received, "aborted").length) === 0) return;
    await journal.record((tx) => { tx.append(...closingOf(tx.of(sessionsState), received, "aborted")); }).catch(() => {});
  }

  return {
    start() {
      life.onLeaving("sessions", leave);
      journal.follow((events) => {
        for (const watch of [...watches]) watch();
        const named = new Set(events.flatMap(({ session }) => session ?? []));
        const { known, waiting } = journal.read((state) => {
          const { sessions } = state.of(sessionsState);
          const records = [...named].flatMap((id) => sessions.get(id) ?? []);
          // Each step of a colleague is one of whoever waits for it.
          return { known: records.map(({ id }) => id), waiting: records.flatMap(({ turn }) => askerIn(state.of(sessionsState), turn?.asked)?.id ?? []) };
        });
        for (const id of known) {
          show(id);
          wake(id);
        }
        for (const id of new Set(waiting)) show(id);
      });
    },
    toolsFor({ tools, web, roles: { colleague = "none" } }, hasSandbox) {
      const isOff = new Set([...(colleague === "none" ? ["ask_colleague"] : []), ...(tools.shell && hasSandbox ? [] : ["shell"]), ...(tools.workspace ? [] : WORK_TOOLS), ...(tools.web_read ? [] : ["web_read"]), ...(tools.web_search && web.search !== "none" ? [] : ["web_search"])]);
      const order = new Map(BASE_TOOLS.map((name, at) => [name, at]));
      return [...toolMap().values()].filter(({ spec: { name } }) => !isOff.has(name)).sort((a, b) => (order.get(a.spec.name) ?? order.size) - (order.get(b.spec.name) ?? order.size) || (a.spec.name < b.spec.name ? -1 : 1));
    },
    interrupt: (id) => runs.get(id)?.abort.abort(),
    async halt(id) {
      halted.add(id);
      const run = runs.get(id);
      run?.abort.abort();
      await run?.done;
      // A colleague that was asked has nobody to answer to any more. It ends before the session does.
      await Promise.all(journal.read((state) => [...state.of(sessionsState).sessions.values()].flatMap((record) => (record.asker?.session === id ? [record.id] : []))).map((conversation) => runs.get(conversation)?.done));
      // Also the query that waited for a person.
      if (journal.read((state) => openCalls(recordOf(state, id)).length > 0)) await change(id, (record) => denyRest(record, "interrupted"));
      return () => {
        if (halted.delete(id)) wake(id);
      };
    },
  };
}

type BlobSources = Extract<BlobRef, { class: "model_traffic" }>["sources"];

/** The steps that the limit counts: since the last word of a person, or for one question to a colleague. `steps` is the limit of the settings. */
export function stepsOf(state: State, id: Ulid, steps: number): SessionActivity["steps"] {
  const record = state.of(sessionsState).sessions.get(id);
  return { used: record?.used ?? 0, limit: record ? stepLimit(record, steps) : steps };
}

/** The short state for the stream. `undefined` for a session that is not there. */
export function activityOf(state: State, id: Ulid, { limits, received }: Pick<LoopOptions, "limits" | "received">, waiting?: Waiting): SessionActivity | undefined {
  const record = state.of(sessionsState).sessions.get(id);
  if (!record?.started) return undefined;
  const standing = standingOf(record, received);
  const view = new DocumentView(state.of(documentState), id, () => undefined);
  return {
    session: id, state: standing.state, ...(standing.state === "paused" && { pausedFor: standing.reason }), ...(standing.state === "running" && { turn: standing.turn, ...(waiting && { waiting }) }),
    steps: stepsOf(state, id, limits.steps), unreadInputs: waitingOf(record, received).length,
    pendingChecks: record.ended || !hasChecker(record) ? 0 : uncheckedClaims(view),
  };
}
