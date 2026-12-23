// SPDX-License-Identifier: AGPL-3.0-only

// The messages of the next request, read from the ledger for every step. Within an epoch they only grow at the end, so a
// provider can cache them and never sees a turn of its own changed. Notes of the kernel stand where the ledger puts them.

import type { Message } from "@keraia/providers";
import type { BlobRef, SourceId } from "@keraia/schema";
import { type NativeCall, nativeTurn } from "./native.ts";
import { type Input, type SessionRecord, type Step, isHeard, roleOf } from "./state.ts";

export const NOTES = {
  interrupted: "Your last answer was interrupted before it had ended. Nothing of it was kept and none of its calls ran.",
  cut: "Your answer reached the limit of its length and was cut off. Go on in smaller parts.",
  last: "This is the last step before a person has to look at the work. You cannot call tools now. Say briefly where the work stands and what is left to do.",
  answer: "This is your last step for this question. You cannot call tools now. Answer with what you have, and say what you did not get to.",
} as const;

/** What a call is told that ended without a text of its own. */
const ENDINGS: Readonly<Record<string, string>> = {
  aborted: "The person stopped this call. It has no result.",
  interrupted: "This call did not run to its end, because the work was interrupted. Nothing says how far it came. Call it again if you still need it.",
  truncated: "Your answer was cut off, so none of its calls ran. Send fewer or shorter calls.",
  refused: "The call did not run.",
  awaiting_human: "This call did not run: an earlier call of the same answer waits for a person.",
  document_submitted: "This call did not run: the document was submitted. It can be changed when the person asks for it.",
  plan_changed: "This call did not run: another plan was confirmed after you wrote it.",
  limit_reached: "This call did not run: the limit was reached and a person has to look at the work.",
  query_rejected: "The person does not want this query to be sent. Do not send it in other words.",
  invalid_arguments: "The arguments are not valid JSON. Nothing ran.",
  timeout: "The call ran out of time and was ended.",
  exception: "The tool failed for a reason of its own. Nothing says how far it came.",
};
export const endingText = (reason: string | undefined): string => ENDINGS[reason ?? ""] ?? `The call has no result (${reason ?? "unknown"}).`;

type Part =
  | { readonly kind: "text"; readonly blob: BlobRef; readonly input?: Input }
  | { readonly kind: "note"; readonly text: string }
  | { readonly kind: "step"; readonly step: Pick<Step, "provider" | "text" | "invocations"> & { raw: BlobRef } };

/** Copies what it needs, because the state is valid only while it is read. `next` are the messages this request is the first to bring. `wasLast` says of an earlier step whether no tool was allowed in it. */
export function partsOf(record: SessionRecord, next: readonly Input[], isLast: boolean, wasLast: (step: Step) => boolean): Part[] {
  const last = NOTES[roleOf(record) === "colleague" ? "answer" : "last"];
  const parts: Part[] = record.epoch.digest ? [{ kind: "text", blob: record.epoch.digest }] : [];
  const note = (text: string) => {
    const last = parts.at(-1);
    if (last?.kind !== "note" || last.text !== text) parts.push({ kind: "note", text });
  };
  const bring = (inputs: readonly Input[]) => parts.push(...inputs.map((input): Part => ({ kind: "text", blob: input.text, input: { ...input } })));
  for (const step of record.steps.filter(({ asked }) => asked > record.epoch.seq)) {
    const { answer, failure, provider, text, invocations } = step;
    if (answer) {
      bring(step.inputs);
      if (wasLast(step)) note(last);
      if (isHeard(step)) {
        parts.push({ kind: "step", step: { provider, raw: answer.raw, ...(text && { text }), invocations: invocations.map((invocation) => ({ ...invocation })) } });
        if (answer.stop === "length") note(NOTES.cut);
        continue;
      }
    }
    if (answer || failure?.error === "aborted") note(NOTES.interrupted);
  }
  bring(next);
  if (isLast) note(last);
  return parts;
}

/** Every source of which these parts hold text. */
export function sourcesOf(parts: readonly Part[]): SourceId[] {
  const blobs = parts.flatMap((part) => (part.kind === "text" ? [part.blob] : part.kind === "step" ? [part.step.raw, ...part.step.invocations.flatMap(({ end, arguments: given }) => [given, ...(end?.content ? [end.content] : [])])] : []));
  return [...new Set(blobs.flatMap((blob) => ("sources" in blob ? blob.sources : [])))].sort();
}

/** Words of the kernel, and said to be that: a client of a vendor could hand them over as those of the person. */
const ofKernel = (origin: string, text: string): Message => ({ role: "user", text: `<kernel_message about="${origin}">\n${text}\n</kernel_message>`, aside: true });

export async function messagesOf(parts: readonly Part[], load: (blob: BlobRef) => Promise<string>): Promise<Message[]> {
  const messages: Message[] = [];
  for (const part of parts) {
    if (part.kind === "note") messages.push(ofKernel("note", part.text));
    else if (part.kind === "text") {
      const text = await load(part.blob);
      const { origin, links = [] } = part.input ?? {};
      const handles = links.map(({ handle, url }) => `${handle} ${url}`);
      messages.push(origin === undefined || origin === "user" || origin === "escalation_answer" ? { role: "user", text } : ofKernel(origin === "agent" ? "question" : origin, text));
      if (handles.length > 0) messages.push(ofKernel("addresses", `The person agrees that these are read:\n${handles.join("\n")}`));
    } else {
      const { provider, raw, text, invocations } = part.step;
      const calls: (NativeCall & { name: string })[] = [];
      for (const { toolCallId: id, tool: name, arguments: given } of invocations) calls.push({ id, name, arguments: JSON.parse(await load(given)) as unknown });
      const native = nativeTurn(provider, await load(raw), calls);
      messages.push({ role: "assistant", text: text ? await load(text) : "", ...(calls.length > 0 && { toolCalls: calls }), ...(native && { native }) });
      if (invocations.length === 0) continue;
      const results = [];
      for (const { toolCallId: id, end } of invocations) results.push({ id, text: end?.content ? await load(end.content) : endingText(end?.reason), ...(end?.how !== "completed" && { isError: true }) });
      messages.push({ role: "tool", results });
    }
  }
  return messages;
}
