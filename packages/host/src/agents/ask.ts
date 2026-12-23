// SPDX-License-Identifier: AGPL-3.0-only

// The one way in which agents talk: a tool of the writer. It opens a conversation beside the document or goes on with the
// last one, waits until the colleague has answered, and hands over what may cross. What goes wrong with the colleague is a
// result like any other: the writer goes on alone, and no other model takes its place.

import { KERNEL_ACTOR, jcs, newUlid } from "@keraia/kernel/core";
import { DocumentView, documentState } from "@keraia/kernel/document";
import type { ToolSpec } from "@keraia/providers";
import { type BlobRef, type Handle, type NewEvent, OneOf, type RoleBinding, Strict, Type, type Ulid } from "@keraia/schema";
import { isBroken } from "../loop/gate.ts";
import { endingText } from "../loop/history.ts";
import { type SessionRecord, type SessionsState, planInForce, sessionsState } from "../loop/state.ts";
import type { LoopTool } from "../loop/tools.ts";
import { type HostPorts, type State, ToolDenied, ToolFailed, type Transaction } from "../ports.ts";
import { Refusal } from "../refusal.ts";
import { type Choice, choose, cross, handlesIn } from "./crossing.ts";
import { type Exchange, exchangeOf, lastConversation, questionsIn, shownIn, wasStopped } from "./exchange.ts";
import { QUESTIONS, TOOLS } from "./limits.ts";
import { colleaguePrompt } from "./prompt.ts";
import { type Silence, answerText, nameOf, questionText } from "./texts.ts";

type Bound = Extract<RoleBinding, { method: "llm" }>;

export interface ColleaguePorts extends Pick<HostPorts, "clock" | "journal" | "blobs" | "models" | "steps"> {
  /** Tools of the loop with these names, as far as it has them. */
  specs(names: readonly string[]): ToolSpec[];
  /**
   * Resolves when the colleague no longer works on the question. If `signal` fires, it stops the colleague and rejects.
   * Clients see whom the session waits for, and its place among the running ones is free meanwhile.
   */
  untilAnswered(session: Ulid, invocation: Ulid, colleague: string, signal: AbortSignal): Promise<void>;
  /** When the provider of a conversation takes requests again, if it has said so to this process. */
  until(conversation: Ulid): string | undefined;
  /** Whether the last answer in this conversation leaves this model too little room for another question. */
  isFull(conversation: SessionRecord, model: string): boolean;
}
export interface ColleagueSettings {
  /** Steps of the writer until a person has to look. Those of the colleague count among them. */
  readonly steps: number;
  readonly received: number;
}

const Handles = (prefix: "c" | "e", description: string) => Type.String({ pattern: `^${prefix}:[0-9a-hjkmnp-tv-z]{5}$`, description });
const ARGUMENTS = Strict({
  purpose: OneOf("find", "second_opinion", "counter_evidence"),
  question: Type.String({ minLength: 1, maxLength: 4_000, description: "One question, with everything the colleague has to know: it does not see your work." }),
  claim: Type.Optional(Handles("c", "The claim it is about. It goes along with its passages. Needed for counter_evidence.")),
  passages: Type.Optional(Type.Array(Handles("e", "Handle of a passage"), { maxItems: 10, description: "Passages it is to read. second_opinion needs these or a claim." })),
  follow_up: Type.Optional(Type.Boolean({ description: "Go on in the last conversation, for example to answer what the colleague asked back." })),
});

const refuse = (reason: ToolDenied["reason"], content: string): never => { throw new ToolDenied(reason, content); };

/** The writer, the call it waits for and what it was let to choose. */
function placeOf(state: Pick<State, "of">, session: Ulid) {
  const sessions = state.of(sessionsState);
  const record = sessions.sessions.get(session)!;
  const bound = record.started!.roles.colleague;
  return { sessions, record, step: record.steps.at(-1)!, name: sessions.configs.get(record.started!.config)!.roles.colleague, bound: bound?.method === "llm" ? bound : undefined };
}
const viewOf = (state: Pick<State, "of">, session: Ulid) => new DocumentView(state.of(documentState), session, () => undefined);

export function askColleague(ports: ColleaguePorts, { steps, received }: ColleagueSettings): LoopTool {
  const { clock, journal, blobs, models, steps: seams } = ports;

  /** Everything that forbids a question now. Asked before the work and again at the commit. */
  function admit(state: Pick<State, "of">, session: Ulid): Bound {
    const { sessions, record, bound } = placeOf(state, session);
    if (!bound) return refuse("not_configured", "The person has not chosen a colleague for this session.");
    const questions = questionsIn(record);
    if (wasStopped(sessions, record, questions)) refuse("not_allowed", "The person has stopped the colleague. You cannot ask it again before they have said something. Go on without it.");
    if (questions.length >= QUESTIONS) refuse("not_allowed", `You have asked ${QUESTIONS} questions in this turn, and that is the limit. Go on with what you know.`);
    // One step for the colleague, and one for the writer to say how things stand.
    if (record.used + 2 > steps) refuse("limit_reached", "You have no steps left for a colleague: a person has to look at the work first.");
    return bound;
  }

  /** `undefined`: a new conversation, and nobody had asked for the last one. */
  function goOn(state: Pick<State, "of">, session: Ulid, isWanted: boolean): { conversation?: SessionRecord; anew?: string } {
    if (!isWanted) return {};
    const { sessions, record, name } = placeOf(state, session);
    const last = lastConversation(sessions, session);
    const anew = whyAnew(sessions, record, last) ?? (ports.isFull(last!, name!) ? "there is no room left in the last one" : undefined);
    return anew === undefined ? { conversation: last! } : { anew };
  }

  async function ask(given: typeof ARGUMENTS.static, { invocation, session, signal }: Parameters<LoopTool["run"]>[0]) {
    const { purpose, question, claim, passages = [], follow_up = false } = given;
    if (purpose === "counter_evidence" && claim === undefined) refuse("invalid_arguments", "For counter_evidence name the claim that the evidence is to speak against.");
    if (purpose === "second_opinion" && claim === undefined && passages.length === 0) refuse("invalid_arguments", "For a second opinion name the passages to read, or the claim that rests on them.");
    const { bound, name, own, chosen } = journal.read((state) => {
      const view = viewOf(state, session);
      if (claim !== undefined && !isThere(view, claim as Handle)) refuse("not_allowed", `${claim} is no longer in the document.`);
      const { name, step } = placeOf(state, session);
      const call = step.invocations.find(({ id }) => id === invocation)!;
      return { bound: admit(state, session), name: name!, own: sourcesIn(call.arguments), chosen: choose(state, { view, document: view, handles: [...passages as Handle[], ...handlesIn(question)], claims: claim === undefined ? [] : [claim as Handle] }) };
    });
    try {
      models.open(name);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      refuse("not_configured", `${nameOf(bound)} cannot be asked (${isoOf(clock)}): its settings or its key are missing. Only the person can change that. Go on without it. No other model was asked.`);
    }
    const choice = await chosen(blobs);
    await seams.reach("question.ready");
    const { value } = await journal.record((tx) => {
      const { record, step } = placeOf(tx, session);
      if (signal.aborted || isBroken(record, step)) throw new ToolFailed("aborted", endingText("aborted"));
      admit(tx, session);
      const { conversation, anew } = goOn(tx, session, follow_up);
      const id = conversation?.id ?? newUlid(tx.kernel.runtime);
      const events = conversation ? [] : opening(tx, { record, step, invocation, id, bound }, ports.specs(TOOLS.filter((tool) => record.started!.tools.names.includes(tool))));
      tx.append(...events);
      // The handles come before the question: behind it they would be addresses that a person has sent.
      const crossing = cross(conversation ? tx : knowing(tx, id, record, step.seq - 1), id, choice, "the one who asks");
      const text = questionText({ by: nameOf(step.answer!.author), purpose, words: question, crossing });
      tx.append({ type: "input.received", actor: step.answer!.author, session: id, data: { text: message(tx, text, [...own, ...choice.sources]), mode: "queue", origin: "agent", asked: invocation } });
      if (conversation?.pause) tx.append({ type: "session.resumed", actor: KERNEL_ACTOR, session: id, data: { cause: "input" } });
      return { anew };
    });
    await seams.reach("question.asked");
    await ports.untilAnswered(session, invocation, bound.model, signal);
    return { bound, own, ...value };
  }

  return {
    spec: {
      name: "ask_colleague",
      description: "Asks another model. `find`: it searches and reads for you. `second_opinion`: it reads passages, or a claim with its passages, and says what they say. `counter_evidence`: it looks for what speaks against a claim. It sees the plan, your question and what you name, and nothing else. It answers in words, and the kernel shows you the passages it names. What it says is no evidence. Your work waits for the answer.",
      parameters: ARGUMENTS as unknown as Record<string, unknown>,
    },
    async run(call) {
      const { invocation, session } = call;
      const { bound, own, anew } = await ask(call.arguments as typeof ARGUMENTS.static, call);
      const { exchange, until, shown } = journal.read((state) => {
        const sessions = state.of(sessionsState);
        const found = exchangeOf(sessions, invocation, received)!;
        return { exchange: found, until: ports.until(found.conversation), shown: shownIn(sessions.sessions.get(found.conversation)!) };
      });
      const read = (texts: readonly BlobRef[]) => Promise.all(texts.map(async (text) => new TextDecoder().decode(await blobs.read(text))));
      const words = (await read(exchange.texts)).filter((text) => text.trim() !== "").join("\n\n");
      const given = new Set((await read(shown)).flatMap(handlesIn));
      const choice: Choice = await journal.read((state) => choose(state, { view: viewOf(state, exchange.conversation), document: viewOf(state, session), handles: handlesIn(words), given }))(blobs);
      const silence = silenceOf(exchange, isoOf(clock), until);
      const by = nameOf(exchange.by ?? bound);
      return (tx) => {
        const crossing = cross(tx, session, choice, "the colleague");
        return {
          content: answerText({ by, words, crossing, hasPerson: exchange.hasPerson, ...(silence && { silence }), ...(anew !== undefined && { anew }) }),
          output: {
            conversation: exchange.conversation, status: silence ? "silent" : "answered", ...(silence?.pause && { reason: silence.pause }), ...(silence?.failure && { failure: silence.failure }),
            passages: crossing.passages, works: crossing.works, notGiven: choice.foreign, ...(anew !== undefined && { isNew: true }),
          },
          sources: [...new Set([...own, ...exchange.sources, ...choice.sources])],
        };
      };
    },
  };
}

const isThere = (view: DocumentView, handle: Handle): boolean => {
  const claim = view.claim(handle);
  return claim !== null && claim.state !== "retracted" && !view.decisionsOn(claim.current).some(({ data }) => data.decision === "retract");
};
const isoOf = (clock: Pick<HostPorts["clock"], "now">): string => new Date(clock.now()).toISOString();
const sourcesIn = (blob: BlobRef) => ("sources" in blob ? blob.sources : []);
/** Traffic between models, with every source whose words may be in it, so that an export can leave it out. */
const message = (tx: Transaction, text: string, sources: readonly string[]): BlobRef => tx.kernel.blobs.put(text, { class: "model_traffic", sources: [...new Set(sources)] as never });

function silenceOf({ isAnswered, pause, failure }: Exchange, at: string, until: string | undefined): Silence | undefined {
  return isAnswered ? undefined : { ...(pause && { pause }), ...(failure && { failure }), ...(until !== undefined && pause === "provider_error" && { until }), at };
}

/** Why the last conversation cannot go on. The colleague in it has answered under other conditions, and its answers would not say so. */
function whyAnew(sessions: SessionsState, { id, started }: SessionRecord, last: SessionRecord | undefined): string | undefined {
  if (!last || last.ended) return "there is none to go on with";
  const [now, then] = [started!, last.started!];
  if (jcs(now.roles.colleague ?? null) !== jcs(then.roles.colleague ?? null)) return "the colleague is another one now";
  if (planInForce(sessions, id)?.confirmed.seq !== planInForce(sessions, last.id)?.confirmed.seq) return "the plan has changed since";
  const settingsOf = ({ config, policy, instructions, prompts }: typeof now) => jcs([config, policy, instructions?.sha256 ?? null, prompts.colleague?.sha256 ?? null]);
  return settingsOf(now) === settingsOf(then) ? undefined : "the settings have changed since";
}

/** The first events of a conversation: a side branch that begins before the request in which the writer asked, where nothing was on its way. */
function opening(tx: Transaction, { record, step, invocation, id, bound }: { record: SessionRecord; step: SessionRecord["steps"][number]; invocation: Ulid; id: Ulid; bound: Bound }, specs: readonly ToolSpec[]): NewEvent[] {
  const { document, started } = record;
  const { config, policy, instructions, algorithms, sandbox, prompts, roles } = started!;
  const none = { method: "none" } as const;
  const { blobs } = tx.kernel;
  return [
    { type: "session.branched", actor: KERNEL_ACTOR, session: id, data: { document, parent: record.id, from: step.seq - 1, asked: invocation } },
    {
      type: "session.started", actor: KERNEL_ACTOR, session: id,
      data: {
        document, config, policy, ...(instructions && { instructions }), algorithms, sandbox, plugins: [],
        prompts: { colleague: prompts.colleague ?? blobs.put(colleaguePrompt(), { class: "public" }), ...(prompts.extractor && { extractor: prompts.extractor }) },
        tools: { names: specs.map(({ name }) => name), schemas: blobs.putJson(JSON.parse(JSON.stringify(specs)) as unknown[], { class: "public" }) },
        roles: { generator: none, colleague: bound, extractor: roles.extractor, checker: none, auditor: none },
      },
    },
    { type: "context.epoch_started", actor: KERNEL_ACTOR, session: id, data: { epoch: 0, reason: "session_started" } },
  ];
}

/** The same transaction for a session that this very command begins: what it has been given is what its history has. */
function knowing(tx: Transaction, id: Ulid, { id: parent, document }: SessionRecord, seq: number): Transaction {
  const documents = tx.of(documentState);
  const patched = { ...documents, sessions: new Map([...documents.sessions, [id, { document, parent: { session: parent, seq } }]]) };
  return {
    head: tx.head, kernel: tx.kernel, append: (...events) => tx.append(...events),
    of: ((projection: unknown) => (projection === documentState ? patched : tx.of(projection as typeof documentState))) as Transaction["of"],
  };
}

