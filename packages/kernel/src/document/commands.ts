// SPDX-License-Identifier: AGPL-3.0-only

// The only way a claim enters the ledger (spec 6.4, 9.1, 9.4). A command is checked completely and then recorded in
// one append, or it is refused and leaves no trace: a section is never half written.

import type { Actor, ClaimRef, EventData, Handle, NewEvent, Slug, Ulid } from "@keraia/schema";
import { type BlobStore, type CommandId, type HandleIssuer, KERNEL_ACTOR, type Ledger, type Runtime, newUlid, systemRuntime } from "../core/index.ts";
import { type CheckResult, attemptsOn, checkAlgorithm, checkClaim } from "./checks.ts";
import { type BodyLine, parseBody } from "./cm.ts";
import { type Problem, deriveClaim } from "./derive.ts";
import { type ClaimRecord, type ClaimVersion, documentState, hasEvidence } from "./state.ts";
import { DocumentView, readFrom } from "./view.ts";

/** What the commands need of an open project. */
export interface Kernel {
  readonly ledger: Ledger;
  readonly blobs: BlobStore;
  readonly handles: HandleIssuer;
  readonly runtime?: Runtime;
}

export class ClaimCommandError extends Error {
  readonly code: "no_plan" | "unknown_claim" | "retracted" | "wrong_place" | "not_exhausted";

  constructor(code: ClaimCommandError["code"], message: string) {
    super(message);
    this.name = "ClaimCommandError";
    this.code = code;
  }
}

/** The view of a session at the head of the ledger. */
export const viewOf = ({ ledger, blobs }: Pick<Kernel, "ledger" | "blobs">, session: Ulid): DocumentView => new DocumentView(ledger.project(documentState), session, readFrom(blobs));

export interface LineReport {
  /** Line of the body, from 1; 0 is the title of the section. */
  line: number;
  /** Whether the line became a claim. A claim with failed checks exists, is labelled `rejected` and has to be revised or retracted. */
  accepted: boolean;
  claim?: ClaimRef;
  handle?: Handle;
  /** Everything that did not pass, explained in full: nobody can talk a deterministic check round. */
  problems: Problem[];
}

export interface WriteReport {
  /** False if any line was refused. Then nothing was recorded, and the document is as it was. */
  recorded: boolean;
  lines: LineReport[];
  /** Inferences that rest on a claim this command replaced; they count as rejected until they are written again. */
  stale: Handle[];
}

/** A line that fails one of these never becomes a claim, like one that cannot be derived at all: the ledger holds no text beyond the quotation limits. */
const REFUSED_CODES = new Set<string>(["D-MOVE", "D-QUOTE-LEN"]);

interface Common {
  session: Ulid;
  /** The model or the person who wrote the text. */
  actor: Actor;
  command?: CommandId;
}

interface Draft { report: LineReport; version: ClaimVersion | null; results: CheckResult[] }

/** Collects drafts against one view. Later drafts see the earlier ones, because the quotation limit covers the whole document. */
class Drafting {
  readonly view: DocumentView;
  readonly #kernel: Kernel;
  readonly #actor: Actor;
  /** Every draft gets a position after the head, in the order in which it will be recorded. */
  #seq: number;

  constructor(kernel: Kernel, { session, actor }: Common) {
    this.#kernel = kernel;
    this.#actor = actor;
    this.view = viewOf(kernel, session);
    this.#seq = kernel.ledger.head.seq + 1;
    if (!this.view.planConfirmed) throw new ClaimCommandError("no_plan", "the document has no confirmed plan");
  }

  get runtime(): Runtime { return this.#kernel.runtime ?? systemRuntime; }

  retract(claims: readonly ClaimRecord[]): void {
    const seq = this.#seq++;
    for (const claim of claims) this.view.retractDraft(claim, seq);
  }

  draft(line: number, cm: string, slot: "heading" | "body", known?: ClaimRecord): Draft {
    const seq = this.#seq++;
    const claim: ClaimRef = known ? { claim: known.id, version: known.current.version + 1 } : { claim: newUlid(this.runtime), version: 1 };
    const refused = (problems: Problem[]): Draft => ({ report: { line, accepted: false, problems }, version: null, results: [] });
    const { content, refusals, anchors } = deriveClaim(this.view, cm, seq, slot, () => newUlid(this.runtime));
    // Without its text, nobody can say what a quotation would contain.
    const unread = [...anchors.values()].filter(({ reason }) => reason === "text_unavailable");
    if (!content || unread.length > 0) return refused([...refusals, ...unread]);
    const postAudit = known ? this.view.decisionsOn(known.current).some(({ data }) => data.decision === "request_revision") : false;
    const version: ClaimVersion = { ...claim, seq, hash: this.#kernel.ledger.head.hash, author: this.#actor, postAudit, slot, content };
    const results = checkClaim(this.view, version);
    const problems = results.flatMap(({ code, verdict, reason, detail }): Problem[] => (verdict !== "pass" && reason ? [{ code, verdict, reason, ...(detail && { detail }) }] : []));
    const fatal = problems.filter(({ code }) => REFUSED_CODES.has(code));
    if (fatal.length > 0) return refused(fatal);
    if (!known) this.view.addDraft(version);
    return { report: { line, accepted: true, claim, ...(known?.handle && { handle: known.handle }), problems }, version, results };
  }

  checks({ version, results }: Draft): NewEvent[] {
    return results.map((result): NewEvent => checkEvent(this.view.session, version!, result, this.runtime));
  }
}

export function checkEvent(session: Ulid, { claim, version }: ClaimRef, { code, verdict, reason, flags, inputs, runs, numbers }: CheckResult, runtime: Runtime): NewEvent<"check.recorded"> {
  const common = { check: newUlid(runtime), target: { claim, version }, code, algorithm: checkAlgorithm(code), inputs, flags, ...(runs && { runs }), ...(numbers && { numbers }) };
  return { type: "check.recorded", actor: KERNEL_ACTOR, session, data: verdict === "pass" ? { ...common, verdict } : { ...common, verdict, reason: reason! } };
}

/** Inferences whose premise changes with these claims, and which are not among them. */
function dependents(view: DocumentView, changed: ReadonlySet<Ulid>): Handle[] {
  const stale = new Set(changed);
  const handles: Handle[] = [];
  for (const claim of view.claims.values()) {
    if (claim.state === "retracted" || stale.has(claim.id) || !claim.current.content.premises?.some((premise) => stale.has(premise))) continue;
    stale.add(claim.id);
    if (claim.handle) handles.push(claim.handle);
  }
  return handles;
}

export interface WriteSection extends Common { section: Slug; title: string; body: string; mode: "replace" | "append" }

/** Writes a section. Every line has to be acceptable, otherwise nothing is recorded and the report says why. */
export function writeSection(kernel: Kernel, input: WriteSection): WriteReport {
  const drafting = new Drafting(kernel, input);
  const { view } = drafting;
  const present = [...view.claims.values()].filter((claim) => claim.section === input.section && claim.state !== "retracted");
  const heading = present.find(({ slot }) => slot === "heading");
  const sameHeading = heading !== undefined && heading.current.content.cm === input.title;
  const replaced = input.mode === "replace" ? present.filter((claim) => claim.slot === "body" || !sameHeading) : heading && !sameHeading ? [heading] : [];
  const lastParagraph = input.mode === "append" ? Math.max(-1, ...present.filter(({ slot }) => slot === "body").map(({ paragraph }) => paragraph)) : -1;
  drafting.retract(replaced);

  const lines: BodyLine[] = parseBody(input.body);
  const drafts: { draft: Draft; place: Pick<EventData<"claim.asserted">, "slot" | "paragraph" | "ord"> }[] = [];
  if (!sameHeading) drafts.push({ draft: drafting.draft(0, input.title, "heading"), place: { slot: "heading", paragraph: 0, ord: 0 } });
  for (const { text, paragraph, ord, number } of lines) drafts.push({ draft: drafting.draft(number, text, "body"), place: { slot: "body", paragraph: lastParagraph + 1 + paragraph, ord } });

  const reports = drafts.map(({ draft }) => draft.report);
  if (reports.some(({ accepted }) => !accepted)) return { recorded: false, lines: reports, stale: [] };

  const events: NewEvent[] = replaced.map((claim): NewEvent => ({ type: "claim.retracted", actor: input.actor, session: input.session, data: { claim: claim.id, version: claim.current.version, reason: "section_replaced" } }));
  const continued = new Set<Ulid>();
  for (const { draft, place } of drafts) {
    const { claim, version, content } = draft.version!;
    const handle = kernel.handles.next("c");
    draft.report.handle = handle;
    const former = replaced.find((old) => !continued.has(old.id) && (place.slot === "heading" ? old.slot === "heading" : hasEvidence(old.current.content.kind) && old.current.content.line === content.line));
    if (former) continued.add(former.id);
    events.push(
      { type: "handle.issued", actor: KERNEL_ACTOR, session: input.session, data: { handle, document: view.document, target: { kind: "claim", claim } } },
      { type: "claim.asserted", actor: input.actor, session: input.session, data: { claim, version: version as 1, ...(former && { supersedes: former.id }), document: view.document, section: input.section, ...place, ...content } },
      ...drafting.checks(draft),
    );
  }
  const stale = dependents(view, new Set(replaced.map(({ id }) => id)));
  kernel.ledger.append(events, input.command);
  return { recorded: true, lines: reports, stale };
}

export interface ReviseClaim extends Common { claim: Handle | Ulid; body: string }

/** Replaces the content of a claim by a new version in the same place. */
export function reviseClaim(kernel: Kernel, input: ReviseClaim): WriteReport {
  const drafting = new Drafting(kernel, input);
  const known = findClaim(drafting.view, input.claim);
  const draft = drafting.draft(known.slot === "heading" ? 0 : 1, input.body, known.slot, known);
  if (!draft.version) return { recorded: false, lines: [draft.report], stale: [] };
  const { claim, version, content, postAudit } = draft.version;
  const stale = dependents(drafting.view, new Set([claim]));
  kernel.ledger.append([{ type: "claim.revised", actor: input.actor, session: input.session, data: { claim, version, ...content, postAudit } }, ...drafting.checks(draft)], input.command);
  return { recorded: true, lines: [draft.report], stale };
}

function findClaim(view: DocumentView, ref: Handle | Ulid): ClaimRecord {
  const claim = view.claim(ref);
  if (!claim) throw new ClaimCommandError("unknown_claim", `${ref} is not a claim of this document`);
  if (claim.state === "retracted") throw new ClaimCommandError("retracted", `${ref} was retracted; write it again instead`);
  return claim;
}

export interface RetractClaim extends Common { claim: Handle | Ulid }

/** Takes a claim out of the document. A section title can only be replaced, because a section has one. */
export function retractClaim(kernel: Kernel, input: RetractClaim): { claim: ClaimRef; stale: Handle[] } {
  const view = viewOf(kernel, input.session);
  const { id, current, slot } = findClaim(view, input.claim);
  if (slot === "heading") throw new ClaimCommandError("wrong_place", "a section title cannot be retracted; write the section with another title");
  const claim: ClaimRef = { claim: id, version: current.version };
  const stale = dependents(view, new Set([id]));
  kernel.ledger.append([{ type: "claim.retracted", actor: input.actor, session: input.session, data: { ...claim, reason: input.actor.kind === "human" ? "human" : "revised_away" } }], input.command);
  return { claim, stale };
}

/**
 * Hands a claim to a person after its line of versions has used up its attempts (spec 9.4).
 * Only the count in the ledger decides, so neither the model nor the host can park a claim to get rid of it.
 */
export function parkClaim(kernel: Kernel, input: Omit<RetractClaim, "actor">): ClaimRef {
  const view = viewOf(kernel, input.session);
  const { id, current, state } = findClaim(view, input.claim);
  const { total } = attemptsOn(view, current.content.evidence.map(({ fragment }) => fragment));
  const claim: ClaimRef = { claim: id, version: current.version };
  if (state === "parked") return claim;
  if (current.content.kind !== "paraphrase" || total < view.policy.support.max_attempts_per_line) throw new ClaimCommandError("not_exhausted", `the line of this claim has ${total} negative verdicts, fewer than the policy requires`);
  kernel.ledger.append([{ type: "claim.parked", actor: KERNEL_ACTOR, session: input.session, data: { ...claim, attempts: total } }], input.command);
  return claim;
}

export interface EscalateClaim extends RetractClaim { kind: EventData<"escalation.raised">["kind"]; message: string; options?: readonly string[] }

/** Asks a person about a claim. It counts as settled until the answer comes. */
export function escalateClaim(kernel: Kernel, input: EscalateClaim): { claim: ClaimRef; escalation: Ulid } {
  const view = viewOf(kernel, input.session);
  const { id, current } = findClaim(view, input.claim);
  const claim: ClaimRef = { claim: id, version: current.version };
  const escalation = newUlid(kernel.runtime ?? systemRuntime);
  const chat = (text: string) => kernel.blobs.put(text, { class: "chat" });
  kernel.ledger.append([
    { type: "escalation.raised", actor: input.actor, session: input.session, data: { escalation, kind: input.kind, message: chat(input.message), options: (input.options ?? []).map(chat), claim } },
    { type: "claim.escalated", actor: KERNEL_ACTOR, session: input.session, data: { ...claim, escalation } },
  ], input.command);
  return { claim, escalation };
}

/**
 * Runs the checks of all current claims again and records only results that differ from the last ones, for example
 * after a person extended the glossary. Returns the claims whose results changed. `only` names some of them, for a
 * caller that spreads a long document over several commands.
 */
export function recheckClaims(kernel: Kernel, { session, command, only }: Omit<Common, "actor"> & { only?: ReadonlySet<Ulid> }): ClaimRef[] {
  const view = viewOf(kernel, session);
  const events: NewEvent[] = [];
  const changed: ClaimRef[] = [];
  for (const { id, current, state } of view.claims.values()) {
    if (state === "retracted" || (only && !only.has(id))) continue;
    const different = checkClaim(view, current).filter((result) => {
      if (result.reason === "text_unavailable") return false;
      const last = view.checksOf(current, result.code).at(-1)?.data;
      return !last || last.verdict !== result.verdict || ("reason" in last ? last.reason : undefined) !== result.reason || last.flags.join() !== result.flags.join();
    });
    if (different.length === 0) continue;
    events.push(...different.map((result) => checkEvent(session, current, result, kernel.runtime ?? systemRuntime)));
    changed.push({ claim: current.claim, version: current.version });
  }
  kernel.ledger.append(events, events.length > 0 ? command : undefined);
  return changed;
}
