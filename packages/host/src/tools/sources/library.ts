// SPDX-License-Identifier: AGPL-3.0-only

// One file of the person's library: into the ledger, then into passages, and, if the person has agreed to what that
// sends, on to the work it is. Each step is on record before the next one begins, so an import that is cut off is
// repeated without doing anything twice (SRC-08).

import { KERNEL_ACTOR, jcs, newUlid } from "@keraia/kernel/core";
import { type Answers, type CheckDraft, type CslItem, IDENTITY_ALGORITHM, RETRACTION_ALGORITHM, claimedWork, deriveRetraction, draftCheck, sourceIdOf } from "@keraia/kernel/registry";
import type { AlgorithmId, CheckReason, ExtractionFailure, Sha256, SourceId, Verdict } from "@keraia/schema";
import { type LibraryItem, settle, withText } from "@keraia/sources";
import type { HostPorts, State, Transaction } from "../../ports.ts";
import { type Registries, unlessAborted } from "./registries.ts";
import { describe, isTechnical, recordChecks, register, renew } from "./register.ts";
import { checkOf, isReadable, ofProject, sourceOf, sourcesState } from "./state.ts";
import { type TextLimits, type TextPorts, checkWork, compareText, fileText, openText } from "./texts.ts";

const ORIGIN: AlgorithmId = "D-ORIGIN@1";
export const fileId = (hash: Sha256): SourceId => `file:${hash}`;

/** What the ledger has of a file, by its content alone: its name and place may have changed. */
export function knownFile(state: State, hash: Sha256): { source: SourceId; isReadable: boolean; /** Whether the registries have said which work it is, or that they do not know it. */ isIdentified: boolean } | undefined {
  const sources = state.of(sourcesState);
  const copy = sources.filed.get(hash);
  const living = copy && sourceOf(sources, copy.source);
  if (!living) return undefined;
  return { source: living.id, isReadable: isReadable(sources, copy), isIdentified: !living.id.startsWith("file:") || !isTechnical(checkOf(sources, living.id, "D-ID")) };
}

/** Whether a file with this content was turned away for its origin the last time. */
export function isTurnedAway(state: State, hash: Sha256): boolean {
  const verdict = state.of(sourcesState).origins.get(hash);
  return verdict !== undefined && verdict !== "pass";
}

export type Finding = { verdict: Verdict; reason?: CheckReason };

/** D-ORIGIN for the file that was offered. Said once: a file that is offered again and gets the same answer adds nothing. */
export function recordOrigin(tx: Transaction, file: Sha256, { verdict, reason }: Finding): void {
  if (tx.of(sourcesState).origins.get(file) === verdict) return;
  const facts = { check: newUlid(tx.kernel.runtime), target: { file }, code: "D-ORIGIN" as const, algorithm: ORIGIN, inputs: [], responses: [], flags: [] };
  tx.append(ofProject({ type: "check.recorded", actor: KERNEL_ACTOR, data: verdict === "pass" ? { ...facts, verdict } : { ...facts, verdict, reason: reason ?? "cannot_determine" } }));
}

/**
 * Takes the bytes in as a source of its own, known by its hash. What an entry of the person says about it is on record as
 * that: nobody has been asked, so it is neither identified nor checked for retractions.
 */
export async function takeFile(ports: TextPorts & Pick<HostPorts, "clock">, { item, bytes }: { item: LibraryItem; bytes: Uint8Array }, origin: (tx: Transaction) => void): Promise<void> {
  const id = fileId(item.sha256);
  const { title = nameOf(item) } = item.csl;
  const csl = await ports.blobs.store(jcs({ ...item.csl, title }), { class: "public" });
  await ports.journal.record((tx) => {
    const { filed, sources } = tx.of(sourcesState);
    if (filed.has(item.sha256) || sources.has(id)) return;
    origin(tx);
    tx.append(ofProject({ type: "source.registered", actor: KERNEL_ACTOR, data: { source: id, aliases: [], csl, cslOrigin: "user-provided", via: "library", responses: [] } }));
    const unasked = { verdict: "inconclusive", reason: "offline", flags: [], evidence: [], open: [] } as const;
    recordChecks(tx, id, [draftCheck("D-ID", IDENTITY_ALGORITHM, { ...unasked, flags: [], evidence: [], open: [] }), draftCheck("D-RETRACT", RETRACTION_ALGORITHM, { ...unasked, flags: [], evidence: [], open: [] })]);
  });
  await fileText(ports, id, {
    bytes, attempts: [],
    facts: {
      readAs: id, readVersion: "unknown", origin: item.origin, fetchedAt: new Date(ports.clock.now()).toISOString(), contentType: "application/pdf", bytes: bytes.length,
      access: "full_text", license: { spdx: null, via: "user" }, redistributable: false,
    },
  });
}

/** Passages of a file that is on record. A person has asked, so what failed before is tried again. */
export async function openFile(ports: TextPorts, limits: TextLimits, source: SourceId, item: Pick<LibraryItem, "sha256" | "path">, signal: AbortSignal): Promise<ExtractionFailure | "other_work" | undefined> {
  const problem = await openText(ports, limits, { source, content: item.sha256 }, { signal, background: true, again: true });
  if (problem !== "other_work" || source !== fileId(item.sha256)) return problem;
  // The entry next to the file describes another work. The file is still what it is: it goes by its own name now.
  const csl = await ports.blobs.store(jcs({ type: "document", title: nameOf(item) }), { class: "public" });
  await ports.journal.record((tx) => {
    const { sources, texts } = tx.of(sourcesState);
    const facts = { ...sources.get(source)!.facts, csl };
    tx.append(ofProject({ type: "source.registered", actor: KERNEL_ACTOR, data: facts }));
    checkWork(tx, facts, source, item.sha256, texts.get(item.sha256)!);
  });
  return undefined;
}
const nameOf = ({ path }: Pick<LibraryItem, "path">): string => path.split("/").at(-1)!;

/** What is known about a file, with a guess from its first page if nothing else is. */
export async function withGuess(ports: Pick<TextPorts, "journal" | "blobs">, item: LibraryItem): Promise<LibraryItem> {
  if (item.from !== "nothing") return item;
  const text = ports.journal.read((state) => state.of(sourcesState).texts.get(item.sha256));
  if (!text) return item;
  const { pages } = JSON.parse(new TextDecoder().decode(await ports.blobs.read(text.structure))) as { pages: [number, number][] };
  const chars = [...new TextDecoder().decode(await ports.blobs.read(text.text))];
  return withText(item, chars.slice(0, pages[0]?.[1] ?? 5_000).join(""));
}

/** Asks the registries which work the file is. This sends what `disclosures` lists, so ask the person first. */
export async function identifyFile(ports: TextPorts & Pick<HostPorts, "clock">, registries: Registries, item: LibraryItem, signal: AbortSignal): Promise<void> {
  const id = fileId(item.sha256);
  const description = await describe(ports, registries, { id, csl: item.csl satisfies CslItem }, "library", signal);
  if ("unknown" in description && description.silent) return;
  // An entry with a wrong year may still name the work in the file. If that was retracted, the person hears of it.
  const named = "unknown" in description ? await unlessAborted(signal, settle(registries.client(), claimedWork(item.csl).dois.map((doi) => (answers: Answers) => deriveRetraction(sourceIdOf(doi), [], answers)))) : [];
  const { value: work } = await ports.journal.record((tx) => {
    const state = tx.of(sourcesState);
    // Somebody else may have identified it in the meantime.
    if (sourceOf(state, id)?.id !== id) return;
    // What the registries say is about the entry or the guess, and not about the file: that stays what it is, a file nobody knows.
    const stays = ([identity, retraction]: readonly CheckDraft[], reason: CheckReason) => {
      const flags = [...new Set([...retraction!.flags, ...(retraction!.verdict === "fail" ? ["other_version_retracted" as const] : [])])];
      recordChecks(tx, id, [{ ...identity!, verdict: "inconclusive", reason }, { ...retraction!, verdict: "inconclusive", reason: "no_identifier", flags }]);
    };
    if ("unknown" in description) {
      const [identity, retraction] = description.checks;
      const worst = named.find(({ verdict }) => verdict === "fail") ?? named.find(({ flags }) => flags.length > 0);
      stays([identity!, worst ? draftCheck("D-RETRACT", RETRACTION_ALGORITHM, worst) : retraction!], description.unknown);
      return;
    }
    const texts = state.texts.get(item.sha256);
    const fit = texts && compareText(tx, description.known.facts, texts).verdict;
    // An entry of the person may be wrong and a guess even more so: a file must not become a work whose title it does not have.
    if (fit === "fail" || (item.from === "text" && fit !== "pass")) {
      stays(description.known.checks, "ambiguous_match");
      return;
    }
    const registered = register(tx, description.known);
    if (texts) checkWork(tx, registered.facts, registered.id, item.sha256, texts);
    return registered;
  });
  if (work && !work.isNew) await renew(ports, registries, work.id, signal);
}
