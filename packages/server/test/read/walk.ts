// SPDX-License-Identifier: AGPL-3.0-only

// Random histories of one document: sources that are registered, retracted and merged, claims of every kind that are
// written, revised and taken back, verdicts, decisions, sessions, branches, other glossaries and policies. The same seed
// gives the same history. Whatever a test wants to hold in every state, it asks after each step.

import { hashJson } from "@keraia/kernel/core";
import { type ClaimRecord, ClaimCommandError, recheckClaims } from "@keraia/kernel/document";
import type { Actor, CheckReason, Handle, LedgerEvent, Sha256, SourceId, Ulid } from "@keraia/schema";
import { type DeskOptions, auditor } from "../../../kernel/test/document/support/desk.ts";
import { KERNEL, PERSON } from "./events.ts";
import { ANCHOR, Desk, MODEL } from "./support.ts";

type SourceCode = "D-ID" | "D-SNAPSHOT-ID" | "D-RETRACT" | "D-WEB-ID" | "D-VERSION";
type Outcome = CheckReason | "pass" | "reinstated";

const TEXTS = [
  "The dense retriever outperforms a strong Lucene-BM25 system largely by 9%-19% absolute in terms of top-20 passage retrieval accuracy.",
  "Long answers hold more unsupported statements than short ones, and the effect is larger for GPT-4 than for the smaller models we tried.",
  "Nothing in this passage says anything about costs, but it does say that retrieval helps in 7 of 8 settings that were examined.",
];
const WORKS: readonly SourceId[] = ["doi:10.1000/a", "doi:10.1000/b", "arxiv:2001.00001", "doi:10.1000/c"];
const PAGE: SourceId = "url:https://example.org/p";
const OUTCOMES: Readonly<Record<SourceCode, readonly Outcome[]>> = {
  "D-ID": ["not_found", "ambiguous_match", "pass", "pass", "pass"], "D-SNAPSHOT-ID": ["other_work", "title_not_in_text", "pass", "pass", "pass"], "D-WEB-ID": ["no_tls", "pass", "pass"],
  "D-RETRACT": ["retracted", "withdrawn", "registries_disagree", "pass", "reinstated", "pass"], "D-VERSION": ["newer_version"],
};
const LIFTED: readonly (readonly ["D-ID" | "D-RETRACT", CheckReason])[] = [["D-ID", "not_found"], ["D-ID", "ambiguous_match"], ["D-RETRACT", "retracted"], ["D-RETRACT", "withdrawn"], ["D-RETRACT", "registries_disagree"]];

export interface Dice {
  /** From 0 up to and without 1. */
  roll(): number;
  pick<T>(from: readonly T[]): T;
  chance(p: number): boolean;
}
export function dice(seed: number): Dice {
  let state = Math.imul(seed, 0x9e3779b9);
  const roll = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return { roll, pick: (from) => from[Math.floor(roll() * from.length)]!, chance: (p) => roll() < p };
}

/** Runs one history. `visit` is called after every step that recorded something, with what was done so far. */
export function walk(seed: number, steps: number, visit: (desk: Desk, done: readonly string[], dice: Dice) => void): void {
  const random = dice(seed);
  const desk = new Desk(deskOf(seed, random));
  for (const done of stroll(desk, steps, random)) visit(desk, done, random);
  desk.project.close();
}

/** How the project of a history begins. Asks the dice first. */
export const deskOf = (seed: number, { chance }: Dice): DeskOptions => ({ auditor: chance(0.9), seed, policy: { support: { allow_abstract_support: chance(0.4) } } });

/** The same for whoever has to wait between two steps, or brings a desk of its own. Stops after every step that recorded something. */
export function* stroll(desk: Desk, steps: number, random: Dice): Generator<readonly string[], void> {
  const { roll, pick, chance } = random;
  const done: string[] = [];
  const fragments: Handle[] = [];
  const copies: { source: SourceId; file: Sha256 }[] = [];
  const sessions: Ulid[] = [desk.session];
  const searches: Handle[] = [];
  const policies: Sha256[] = [desk.project.policyHash];
  /** In half of the histories the sources are in order, or few claims would ever get as far as a verdict. */
  const isOrderly = chance(0.5);
  let isAuditing = false;
  let isMerged = false;

  const live = (): (ClaimRecord & { handle: Handle })[] => [...desk.view.claims.values()].filter((claim): claim is ClaimRecord & { handle: Handle } => claim.state !== "retracted" && claim.handle !== undefined);
  const some = (keep: (claim: ClaimRecord) => boolean = () => true) => pick(live().filter(keep)) as (ClaimRecord & { handle: Handle }) | undefined;
  const hasEvidence = ({ current }: ClaimRecord): boolean => current.content.evidence.length > 0;

  function paper(): void {
    const isPage = chance(0.15);
    const source = isPage ? PAGE : pick(WORKS);
    const origin = isPage ? "web" : pick(["oa:acl", "oa:acl", "registry:abstract", "registry:metadata", "library:folder"]);
    const checks: Record<string, Outcome | null> = {};
    for (const code of isPage ? (["D-WEB-ID"] as const) : (["D-ID", "D-SNAPSHOT-ID", "D-RETRACT"] as const)) {
      const luck = isOrderly ? 1 : roll();
      if (luck < 0.12) checks[code] = null;
      else if (luck < 0.25) checks[code] = pick(OUTCOMES[code].filter((outcome) => outcome !== "reinstated"));
    }
    const text = pick(TEXTS);
    done.push(`paper ${source} ${origin} ${JSON.stringify(checks)}`);
    fragments.push(...desk.paper({ id: source, text, origin, section: "results", checks, hidden: chance(0.1), ...(chance(0.3) && { file: `same file ${text}` }) } as Parameters<Desk["paper"]>[0]));
    copies.push({ source, file: (desk.ledger.events.findLast(({ type }) => type === "snapshot.stored") as LedgerEvent<"snapshot.stored">).data.content.sha256 });
  }

  function line(): string {
    const [at, others] = [pick(fragments), live().map(({ handle }) => handle)];
    return pick([
      `It is better [[${at}]].`, `It is better [[${at}]].`, `The answers get longer [[${at}]] [[${pick(fragments)}]].`, `It gains 77% [[${at}]].`, `The gain is 9 [[${at}]].`, `For GPT-4 this holds [[${at}]].`,
      `{q} [[${at} "${ANCHOR}"]]`, `{q} [[${at} "invented words that are nowhere"]]`, `{n ${pick(searches)}} retrieval for chemistry exams`,
      "We think that this matters.", "We looked at 12 systems.", "We looked at GPT-4 only.",
      ...(others.length > 0 ? [`{i ${pick(others)}} So it is worth a try.`, `{i ${pick(others)}} So it is worth a try.`] : []),
    ]);
  }

  const verdict = () => pick(["pass", "pass", "pass", "fail", "inconclusive"] as const);
  const OPERATIONS: readonly (readonly [weight: number, run: () => void])[] = [
    [2, paper],
    [6, () => {
      const [body, section, mode] = [Array.from({ length: 1 + Math.floor(roll() * 3) }, line).join("\n"), pick(["results", "limits", "extra"]), pick(["append", "append", "append", "replace"] as const)];
      done.push(`${mode} ${section}: ${body}`);
      desk.write(body, { section, mode, title: pick(["Results", "Other"]), actor: chance(0.1) ? PERSON : MODEL });
    }],
    [3, () => { const claim = some(); if (claim) { const body = claim.slot === "heading" ? "New title" : line(); done.push(`revise ${claim.handle}: ${body}`); desk.revise(claim.handle, body); } }],
    [1, () => { const claim = some(({ slot }) => slot === "body"); if (claim) { done.push(`retract ${claim.handle}`); desk.retract(claim.handle, chance(0.5) ? MODEL : PERSON); } }],
    [8, () => {
      const claim = some();
      if (!claim || (desk.view.auditor.method === "none" && chance(0.8))) return;
      const [given, model] = [verdict(), pick(["judge-1", "judge-1", "judge-1", "judge-2"])];
      const isTechnical = given !== "pass" && chance(0.4);
      const method = chance(0.2) ? { prompt: `sha256:${"a".repeat(64)}` as const } : undefined;
      const actor: Actor = chance(0.05) ? { kind: "model", role: "checker", provider: "faux", model, family: "x" } : chance(0.05) ? { kind: "tool", name: "minicheck", version: "1" } : auditor(model);
      done.push(`audit ${claim.handle} ${given} by ${actor.kind} ${model}${isTechnical ? ", technical" : ""}${method ? ", other prompt" : ""}`);
      desk.verdict(claim.handle, "M-SUPPORT-AUDIT", isTechnical ? "inconclusive" : given, actor, { ...(isTechnical && { reason: pick(["timeout", "provider_error", "offline"] as const) }), ...(method && { method }) });
    }],
    [1, () => { const claim = some(); if (claim) { const given = verdict(); done.push(`checker ${claim.handle} ${given}`); desk.verdict(claim.handle, "M-SUPPORT-CHECK", given); } }],
    [1, () => {
      if (desk.view.auditor.method === "none") return;
      done.push(isAuditing ? "end of the audit" : "audit");
      if (isAuditing) desk.endAudit(pick(["completed", "aborted"] as const)); else desk.startAudit();
      isAuditing = !isAuditing;
    }],
    [7, () => {
      const claim = some();
      if (!claim) return;
      const [decision, who] = [pick(["sign", "sign", "sign", "reject", "accept_unverified", "accept_unverified", "request_revision"] as const), chance(0.05) ? KERNEL : PERSON];
      done.push(`${decision} ${claim.handle} by ${who.kind}`);
      desk.decide(claim.handle, decision, who);
    }],
    [3, () => {
      const verdicts = desk.ledger.events.filter((event): event is LedgerEvent<"check.recorded"> => event.type === "check.recorded" && event.data.code === "M-SUPPORT-AUDIT");
      const against = verdicts.length > 0 ? pick(verdicts.slice(-6)).data : undefined;
      const claim = against && some(({ id }) => "claim" in against.target && id === against.target.claim);
      if (claim) { done.push(`sign ${claim.handle} against ${against.check}`); desk.signAgainst(claim.handle, against.check); }
    }],
    [3, () => { const claim = some(hasEvidence); if (claim) { const [[code, reason], { source }] = [pick(LIFTED), pick(copies)]; done.push(`override ${claim.handle} ${code} ${reason} of ${source}`); desk.override(claim.handle, code, source, reason); } }],
    [isOrderly ? 1 : 5, () => {
      const { source, file } = pick(copies);
      const code: SourceCode = source === PAGE ? "D-WEB-ID" : pick(["D-ID", "D-SNAPSHOT-ID", "D-RETRACT", "D-RETRACT", "D-VERSION"] as const);
      const outcome = pick(OUTCOMES[code]);
      done.push(`${code} of ${source}: ${outcome}`);
      desk.checkSource(source, code, outcome, code === "D-SNAPSHOT-ID" || code === "D-WEB-ID" || chance(0.5) ? file : undefined);
    }],
    [2, () => { const [isNew, who] = [chance(0.6), chance(0.85) ? PERSON : KERNEL]; done.push(`glossary ${isNew ? "+" : "-"} GPT-4 by ${who.kind}`); desk.record({ type: "glossary.updated", actor: who, data: { added: isNew ? ["GPT-4"] : [], removed: isNew ? [] : ["GPT-4"] } }); }],
    [3, () => { done.push("recheck"); recheckClaims(desk, { session: desk.session }); }],
    [1, () => {
      const [judge, prompt, policy] = [pick(["judge-1", "judge-1", "judge-2", null]), pick([undefined, undefined, "prompt A"]), pick(policies)];
      if (isAuditing) desk.endAudit("aborted");
      isAuditing = false;
      done.push(`next session: ${judge}, ${prompt}, policy ${policies.indexOf(policy)}`);
      desk.continue(judge, prompt, policy);
      sessions.push(desk.session);
    }],
    [0.6, () => {
      if (policies.length > 1) return;
      const { policy: present } = (desk.ledger.events.find(({ type }) => type === "policy.recorded") as LedgerEvent<"policy.recorded">).data;
      const policy = { ...present, support: { ...present.support, allow_abstract_support: !present.support.allow_abstract_support } };
      policies.push(hashJson(policy));
      done.push("another policy");
      desk.record({ type: "policy.recorded", actor: KERNEL, data: { policy, hash: policies[1]! } });
    }],
    [0.7, () => { if (!isAuditing) { done.push("branch"); sessions.push(desk.branch()); } }],
    [1.5, () => { if (!isAuditing) { desk.session = pick(sessions); done.push(`in session ${sessions.indexOf(desk.session)}`); } }],
    [0.6, () => {
      const [from, into] = [pick(copies).source, pick(copies).source];
      if (isMerged || from === into || from === PAGE || into === PAGE) return;
      isMerged = true;
      done.push(`merge ${from} into ${into}`);
      desk.record({ type: "source.merged", actor: KERNEL, session: desk.session, data: { from, into, reason: "duplicate", responses: [] } });
    }],
    [0.6, () => { const claim = some(); if (claim) { done.push(`escalate ${claim.handle}`); desk.record({ type: "claim.escalated", actor: MODEL, session: desk.session, data: { claim: claim.id, version: claim.current.version, escalation: desk.id() } }); } }],
  ];

  paper();
  searches.push(desk.search("retrieval for chemistry"));
  const total = OPERATIONS.reduce((sum, [weight]) => sum + weight, 0);
  for (let step = 0; step < steps; step++) {
    const before = desk.ledger.head.seq;
    let luck = roll() * total;
    try {
      OPERATIONS.find(([weight]) => (luck -= weight) < 0)![1]();
    } catch (error) {
      // The kernel refuses some of what luck proposes, for example a revision of a parked claim.
      if (!(error instanceof ClaimCommandError)) throw error;
    }
    if (desk.ledger.head.seq !== before) yield done;
  }
}
