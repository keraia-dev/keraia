// SPDX-License-Identifier: AGPL-3.0-only

// What the host asks the auditor, made by the code of the host out of the ledger of a test.

import type { Handle } from "../../../packages/schema/src/index.ts";
import { antonym, attribution, comparisonSwap, instruction, modality, negation, numberExchanges, numberSwaps, overstatement, quantifier, scope, synthesis, turned } from "../../../packages/host/src/verify/alter.ts";
import { questionText } from "../../../packages/host/src/verify/prompt.ts";
import { auditSummary } from "../../../packages/host/src/verify/index.ts";
import { type Question, Texts, compose } from "../../../packages/host/src/verify/question.ts";
import { statementOf } from "../../../packages/kernel/src/document/index.ts";
import type { State } from "../../../packages/host/src/ports.ts";
import type { Desk } from "./desk.ts";

const stateOf = (desk: Desk): State => ({ head: desk.ledger.head, of: (projection) => desk.ledger.project(projection) });

/** How the family of the auditor relates to those of the agents who wrote the document, as a client is told after the last audit. */
export function relationIn(desk: Desk): string | undefined {
  const last = desk.ledger.events.findLast((event) => event.type === "audit.started");
  return last && auditSummary(stateOf(desk), last.data.audit)?.auditor.relation;
}

/** The question about a claim, with all its passages and what stands around them. */
async function questionOf(desk: Desk, claim: Handle): Promise<Question> {
  const { content } = desk.view.claim(claim)!.current;
  const state = stateOf(desk);
  const texts = new Texts({ read: async (blob) => desk.blobs.get(blob) });
  const question = await compose({ journal: { read: (build) => build(state) } }, texts, { statement: statementOf(content), fragments: [...new Set(content.evidence.map(({ fragment }) => fragment))] });
  if (!question) throw new Error("a text of the question is not there");
  return question;
}
/** Its text, as it would be sent. */
export const questionAbout = async (desk: Desk, claim: Handle): Promise<string> => questionText(await questionOf(desk, claim), "test");

/** The kind of probe that makes the wrong statement out of the right one, if there is one: only then anybody knows how often the auditor notices it. */
export function probeFor(right: string, wrong: string, evidence: string): string | undefined {
  const altered: [kind: string, statements: (string | undefined)[]][] = [
    ["antonym", [turned(right, evidence, antonym)]], ["comparison_swap", [turned(right, evidence, comparisonSwap)]], ["negation", [negation(right, evidence)]],
    ["number_swap", numberSwaps(right, evidence)], ["number_exchange", numberExchanges(right)], ["overstatement", [overstatement(right, evidence)]], ["quantifier", [quantifier(right, evidence)]],
    ["scope", [scope(right, evidence)]], ["modality", [modality(right, evidence)]], ["attribution", [attribution(right, evidence)]], ["synthesis", [synthesis(right, evidence)]],
    ["instruction", Array.from({ length: 6 }, (_, n) => instruction(right, evidence, () => n))],
  ];
  return altered.find(([, statements]) => statements.includes(wrong))?.[0];
}
