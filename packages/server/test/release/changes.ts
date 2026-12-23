// SPDX-License-Identifier: AGPL-3.0-only

// Everything that can change between the judgement of the gate and the signature, one thing at a time.

import type { NewEvent, Ulid } from "@keraia/schema";
import { hashJson, newUlid } from "@keraia/kernel/core";
import { KERNEL, PERSON } from "../../../kernel/test/document/support/desk.ts";
import type { Release } from "../../src/contract/index.ts";
import { type Review, statementFor } from "../audit/support.ts";
import { checkOf } from "../review/support.ts";
import { type Room, policyText, writePolicy } from "./support.ts";

export interface Change {
  readonly name: string;
  readonly make: (room: Room, review: Review) => Promise<unknown> | void;
  readonly reason: NonNullable<Release["staleReason"]>;
  /** The hash of the document stays the same, so whoever compares only that sees nothing. */
  readonly sameHash?: true;
}

export const newId = (room: Room): Ulid => newUlid({ now: () => room.seams.clock.now(), random: room.core.random });
export const PAPER = "doi:10.1000/p0";
/** As the tools for sources record it: a work belongs to no document. */
export const ofProject = ({ session: _, ...event }: NewEvent): NewEvent => ({ ...event, doc: null }) as NewEvent;

/** The claims nobody has looked at come first: a changed decision is another matter. */
export function unread(room: Room, { claims }: Pick<Review, "claims">): Review["claims"] {
  const drawn = new Set(room.events("release.sampled").flatMap(({ data }) => data.claims.map(({ claim }) => claim)));
  return claims.toSorted((a, b) => Number(drawn.has(a.id)) - Number(drawn.has(b.id)));
}

/** The document goes on in another branch, which the person has chosen. */
export function chooseBranch(room: Room): void {
  const before = room.events("session.started").at(-1)!;
  const session = newId(room);
  const { continues: _, ...data } = before.data;
  room.act(
    { type: "session.branched", actor: PERSON, session, data: { document: before.data.document, parent: before.session!, from: room.last.seq } },
    { type: "session.started", actor: KERNEL, session, data },
    { type: "document.branch_selected", actor: PERSON, session, data: { document: before.data.document, branch: session } },
  );
}

/** Other settings for new sessions. */
export async function nameAuditor(room: Room, auditor: string): Promise<void> {
  const { config } = room.events("config.recorded").at(-1)!.data;
  const next = { ...config, roles: { ...config.roles, auditor } };
  await room.record({ type: "config.recorded", actor: KERNEL, data: { config: next, hash: hashJson(next) } });
}

export const CHANGES: readonly Change[] = [
  { name: "a claim is added", reason: "document_changed", make: (room, { evidence }) => room.write([`${statementFor(1)} [[${evidence[1]!}]].`]) },
  { name: "a claim is revised", reason: "document_changed", make: (room, { claims, evidence }) => room.revise(claims[0]!, `${statementFor(0)}, it is said [[${evidence[0]!}]].`) },
  { name: "a claim is retracted", reason: "document_changed", make: (room, { claims }) => room.retract(claims[0]!) },
  { name: "the document goes on in a new session", reason: "document_changed", make: (room) => room.begin({}) },
  { name: "a person rejects a claim", reason: "decision_changed", sameHash: true, make: (room, { claims }) => room.decide(claims[0]!.id, "reject") },
  { name: "policy.toml is edited", reason: "policy_changed", sameHash: true, make: (_, { root }) => { writePolicy(root, policyText({ human: { sample_size: 29 } })); } },
  { name: "policy.toml is cut off", reason: "policy_changed", sameHash: true, make: (_, { root }) => { writePolicy(root, policyText().slice(0, 100)); } },
  { name: "a term is added to the glossary", reason: "glossary_changed", sameHash: true, make: async (room) => { (await room.client.call("changeGlossary", { body: { add: ["GPT-4"] } })).ok(); } },
  { name: "the settings name another auditor", reason: "auditor_changed", sameHash: true, make: (room) => nameAuditor(room, "none") },
  { name: "another branch is chosen", reason: "branch_changed", make: (room) => { chooseBranch(room); } },
  { name: "another document finds a retraction", reason: "check_changed", sameHash: true, make: (room) => room.record(ofProject(checkOf(PAPER, "D-RETRACT", "retracted", newId(room), ""))) },
  { name: "another document finds a doubt about the identity", reason: "check_changed", sameHash: true, make: (room) => room.record(ofProject(checkOf(PAPER, "D-ID", "no_independent_record", newId(room), ""))) },
];

