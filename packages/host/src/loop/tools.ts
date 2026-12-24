// SPDX-License-Identifier: AGPL-3.0-only

// The tools with which the generator plans, writes and hands over. They change the document only through the commands of
// the document kernel, and what the kernel refuses comes back word for word: there is no second, softer check here.

import { KERNEL_ACTOR, newUlid } from "@keraia/kernel/core";
import { ClaimCommandError, type ClaimRecord, DocumentView, type WriteReport, documentIr, documentState, escalateClaim, retractClaim, reviseClaim, viewOf, writeSection } from "@keraia/kernel/document";
import { type EventData, type Handle, type NewEvent, OneOf, RegistryName, Slug, Strict, Type, type Ulid } from "@keraia/schema";
import { type Finish, type State, type Tool, ToolDenied, type Transaction } from "../ports.ts";
import { hasChecker } from "./digest.ts";
import { type KnownClaim, isTakenOut, knownClaims, uncheckedClaims } from "./knowledge.ts";
import { type PlanData, afterConfirmation, nextVersion } from "./plan.ts";
import { type SessionRecord, type SessionsState, type Step, activeHead, sessionsState, waitingOf } from "./state.ts";

type DenialReason = ToolDenied["reason"];
/** What a tool of this module says besides its result: how the rest of the answer ends, and what happens to the session. */
export type Outcome = ReturnType<Finish> & { readonly rest?: DenialReason; readonly then?: readonly NewEvent[] };
export interface LoopTool extends Pick<Tool, "spec"> {
  run(call: Parameters<Tool["run"]>[0]): Promise<(tx: Transaction) => Outcome>;
}

export interface OwnToolSettings {
  readonly registries: readonly string[];
  readonly linesPerSection: number;
  readonly received: number;
}
export interface OwnToolPorts {
  /** Resolves as soon as `holds` is true at the head of the ledger, and rejects when `signal` fires. Clients see that the session waits for checks. */
  untilChecked(session: Ulid, holds: (state: State) => boolean, signal: AbortSignal): Promise<void>;
}

const CHANGES_THE_DOCUMENT = new Set(["write_section", "revise", "submit"]);
export const changesTheDocument = (tool: string): boolean => CHANGES_THE_DOCUMENT.has(tool);

/** A call at the place where it is made. */
function placeOf(state: State, invocation: Ulid): { sessions: SessionsState; record: SessionRecord; step: Step } {
  const sessions = state.of(sessionsState);
  const record = sessions.sessions.get(sessions.invocations.get(invocation)!.session)!;
  return { sessions, record, step: record.steps.at(-1)! };
}

type Schema = Parameters<typeof Strict>[0][string];
type Given<T extends Schema> = T["static"];
function tool<T extends Schema>(name: string, description: string, parameters: T, run: (given: Given<T>, call: Parameters<Tool["run"]>[0]) => Promise<(tx: Transaction) => Outcome>): LoopTool {
  return { spec: { name, description, parameters: parameters as unknown as Record<string, unknown> }, run: (call) => run(call.arguments as Given<T>, call) };
}

const Limited = (most: number, description?: string) => Type.String({ minLength: 1, maxLength: most, ...(description && { description }) });
const Claim = Type.String({ pattern: "^c:[0-9a-hjkmnp-tv-z]{5}$", description: "Handle of the claim" });

export function ownTools(ports: OwnToolPorts, { registries, linesPerSection, received }: OwnToolSettings): LoopTool[] {
  return [
    tool("propose_plan", "Propose the question, the scope of the search and the sections. Work waits until a person has confirmed the plan or asked for changes.", Strict({
      question: Limited(4_000),
      scope: Strict({
        registries: Type.Array(RegistryName, { description: `Of: ${registries.join(", ")}` }), year_from: Type.Optional(Type.Integer({ minimum: 1_000, maximum: 9_999 })), year_to: Type.Optional(Type.Integer({ minimum: 1_000, maximum: 9_999 })),
        include: Type.Array(Limited(500)), exclude: Type.Array(Limited(500)),
      }),
      outline: Type.Array(Strict({ section: Slug, title: Limited(300) }), { minItems: 1, maxItems: 50 }),
    }), async ({ question, scope: { year_from, year_to, ...scope }, outline }, { invocation }) => {
      const unknown = scope.registries.filter((name) => !registries.includes(name));
      if (unknown.length > 0) throw new ToolDenied("invalid_arguments", `Not a registry of this project: ${unknown.join(", ")}. There are: ${registries.join(", ")}.`);
      if (new Set(outline.map(({ section }) => section)).size < outline.length) throw new ToolDenied("invalid_arguments", "Two sections of the outline have the same name.");
      return (tx) => proposed(tx, invocation, { question, scope: { ...scope, ...(year_from !== undefined && { yearFrom: year_from }), ...(year_to !== undefined && { yearTo: year_to }) }, outline });
    }),

    tool("write_section", "Write a section of the document in the claim notation. All lines are recorded or none.", Strict({
      section: Slug, title: Limited(300), body: Limited(200_000, "One claim per line"), mode: Type.Optional(OneOf("replace", "append")),
    }), async ({ section, title, body, mode = "replace" }, { invocation, session }) => (tx) => {
      const lines = body.split("\n").filter((line) => line.trim() !== "").length;
      if (lines > linesPerSection) throw new ToolDenied("limit_reached", `The section has ${lines} lines and at most ${linesPerSection} fit into one call. Write the first part and add the rest with mode "append".`);
      const { step } = placeOf(tx, invocation);
      if (mode === "replace") refuseIfUnseen(tx, step, viewOf(tx.kernel, session), ({ section: place }) => place === section);
      return written(() => writeSection(tx.kernel, { session, actor: step.answer!.author, section, title, body, mode }), `Section ${section}`);
    }),

    tool("revise", "Replace the line of one claim, or retract the claim.", Strict({
      claim: Claim, action: OneOf("replace", "retract"), body: Type.Optional(Limited(5_000, "The new line, for replace")),
    }), async ({ claim, action, body }, { invocation, session }) => (tx) => {
      const { step } = placeOf(tx, invocation);
      refuseIfUnseen(tx, step, viewOf(tx.kernel, session), ({ handle }) => handle === claim);
      const actor = step.answer!.author;
      if (action === "replace") {
        if (body === undefined) throw new ToolDenied("invalid_arguments", "To replace a claim, give its new line as body.");
        return written(() => reviseClaim(tx.kernel, { session, actor, claim: claim as Handle, body }), claim);
      }
      const { stale } = commanded(() => retractClaim(tx.kernel, { session, actor, claim: claim as Handle }));
      return { content: [`${claim} is retracted.`, ...staleText(stale)].join("\n"), output: { retracted: claim, stale } };
    }),

    tool("submit", "Hand the document over when every claim is settled. Waits for the support checks.", Strict({ note: Type.Optional(Limited(4_000, "For the person")) }), async ({ note }, { invocation, session, signal }) => {
      // A message that steers would only be ignored by a submission, so it ends the wait as well.
      await ports.untilChecked(session, (state) => {
        const { sessions, record } = placeOf(state, invocation);
        const view = new DocumentView(state.of(documentState), session, () => undefined);
        // The checker judges the active branch only.
        return steers(record, received) || !hasChecker(record) || activeHead(sessions, record.document)?.id !== session || uncheckedClaims(view) === 0;
      }, signal);
      return (tx) => {
        const { sessions, record } = placeOf(tx, invocation);
        const view = viewOf(tx.kernel, session);
        if (activeHead(sessions, record.document)?.id !== session) throw new ToolDenied("not_allowed", "Another branch is the document now. Only the active branch can be submitted, and only a person chooses it.");
        if (steers(record, received)) throw new ToolDenied("input_pending", "The person has sent a message that you have not read yet. It comes next.");
        const claims = knownClaims(view, hasChecker(record));
        if (claims.length === 0) throw new ToolDenied("claims_unresolved", "The document has no claims yet.");
        const open = claims.filter((claim) => claim.open !== undefined || isUnchecked(claim));
        if (open.length > 0) throw new ToolDenied("claims_unresolved", ["These claims are not settled. Revise or retract each, or escalate it:", ...open.map(({ handle, open }) => `- ${handle}: ${open ?? "not checked yet"}`)].join("\n"));
        const { blobs } = tx.kernel;
        tx.append({ type: "document.submitted", actor: KERNEL_ACTOR, session, data: { document: record.document, branch: session, ir: blobs.putJson(documentIr(view), { class: "public" }), ...(note !== undefined && { note: blobs.put(note, { class: "chat" }) }) } });
        return { content: "The document is submitted. A person reviews it now. It can be changed again when they ask for it.", output: { submitted: true }, rest: "document_submitted" };
      };
    }),

    tool("escalate", "Ask a person when the task cannot be done, a source is out of reach or a decision is theirs. Work waits for the answer.", Strict({
      kind: OneOf("infeasible", "no_access", "decision", "question"), message: Limited(8_000), claim: Type.Optional(Claim), options: Type.Optional(Type.Array(Limited(1_000), { maxItems: 10 })),
    }), async ({ kind, message, claim, options = [] }, { invocation, session }) => (tx) => {
      const { step } = placeOf(tx, invocation);
      const actor = step.answer!.author;
      const escalation = claim === undefined ? raise(tx, session, actor, kind, message, options) : commanded(() => escalateClaim(tx.kernel, { session, actor, claim: claim as Handle, kind, message, options })).escalation;
      return {
        content: "The person was asked. Their answer comes as a message.", output: { escalation }, rest: "awaiting_human",
        then: [{ type: "session.paused", actor: KERNEL_ACTOR, session, data: { reason: "escalation", escalation } }],
      };
    }),
  ];
}

function proposed(tx: Transaction, invocation: Ulid, content: Pick<PlanData, "question" | "scope" | "outline">): Outcome {
  const { sessions, record, step } = placeOf(tx, invocation);
  const plan = newUlid(tx.kernel.runtime);
  const session = record.id;
  // The person waived the question for the first plan of exactly this session (RUN-29).
  const isWaived = record.started?.autoConfirmPlan === true && ![...sessions.plans.values()].some((other) => other.session === session);
  tx.append({ type: "plan.recorded", actor: step.answer!.author, session, data: { plan, document: record.document, version: nextVersion(tx, record), ...content } });
  if (!isWaived) {
    return {
      content: "The plan is recorded and waits for a person. They confirm it, change it or tell you what they want instead.", output: { plan }, rest: "awaiting_human",
      then: [{ type: "session.paused", actor: KERNEL_ACTOR, session, data: { reason: "plan_confirmation" } }],
    };
  }
  tx.append({ type: "plan.confirmed", actor: KERNEL_ACTOR, session, data: { plan, auto: true } });
  return { content: "The plan is recorded and confirmed.", output: { plan }, rest: "plan_changed", then: afterConfirmation(tx, record, { plan, ...content }, false) };
}

function raise(tx: Transaction, session: Ulid, actor: NonNullable<Step["answer"]>["author"], kind: EventData<"escalation.raised">["kind"], message: string, options: readonly string[]): Ulid {
  const escalation = newUlid(tx.kernel.runtime);
  const chat = (text: string) => tx.kernel.blobs.put(text, { class: "chat" });
  tx.append({ type: "escalation.raised", actor, session, data: { escalation, kind, message: chat(message), options: options.map(chat) } });
  return escalation;
}

const steers = (record: SessionRecord, received: number): boolean => waitingOf(record, received).some(({ origin, mode }) => origin === "user" && mode === "steer");
const isUnchecked = ({ isPending, state }: KnownClaim): boolean => isPending && state === "active";

/**
 * What a person has changed or decided after the model was asked, it cannot have known, so it may not write over that. This
 * answer tells it, and then it may (RUN-08). It does not say what was decided: that could follow from a verdict.
 */
function refuseIfUnseen(tx: Transaction, { asked }: Step, view: DocumentView, isAffected: (claim: ClaimRecord) => boolean): void {
  const { edits, decided } = tx.of(sessionsState);
  const changed = [...edits, ...decided].filter((act) => act.seq > asked && view.has(act)).flatMap(({ claim }) => view.claims.get(claim.claim) ?? []).filter(isAffected);
  if (changed.length === 0) return;
  throw new ToolDenied("claim_changed", ["A person has changed this, or decided about it, after you were asked. Nothing was written. Present text:", ...new Set(changed.map((claim) => presentText(view, claim)))].join("\n"));
}
export const presentText = (view: DocumentView, claim: ClaimRecord): string => `- ${claim.handle}: ${isTakenOut(view, claim) ? "taken out by the person" : claim.current.content.cm}`;

const REFUSALS = { no_plan: "plan_not_confirmed", unknown_claim: "unknown_handle", retracted: "not_allowed", wrong_place: "not_allowed", not_exhausted: "not_allowed" } as const;
function commanded<T>(command: () => T): T {
  try {
    return command();
  } catch (error) {
    if (error instanceof ClaimCommandError) throw new ToolDenied(REFUSALS[error.code], `${error.message}. Nothing was recorded.`);
    throw error;
  }
}

const staleText = (stale: readonly Handle[]): string[] => (stale.length > 0 ? [`These inferences rest on a claim that is gone now and have to be written again: ${stale.join(", ")}`] : []);

/** The report of the kernel, line by line and complete. Accepted lines may have problems, too: such a claim exists and is rejected until it is revised. */
function written(command: () => WriteReport, what: string): Outcome {
  const report = commanded(command);
  const lines = report.lines.flatMap(({ line, handle, accepted, problems }) => [
    `${line === 0 ? "title" : `line ${line}`}${handle ? ` ${handle}` : ""}: ${problems.length === 0 ? "ok" : accepted ? "recorded, but not accepted as it is" : "refused"}`,
    ...problems.map(({ code, verdict, reason, detail }) => `  ${code} ${verdict} ${reason}${detail ? `: ${detail}` : ""}`),
  ]);
  return {
    content: [report.recorded ? `${what} is recorded.` : `${what} was refused as a whole, and nothing was recorded. Correct the lines and send it again.`, ...lines, ...staleText(report.stale)].join("\n"),
    output: report,
  };
}
