// SPDX-License-Identifier: AGPL-3.0-only

import { sha256 } from "@keraia/kernel/core";
import { Handle, type SourceId, Strict, Type, type Ulid } from "@keraia/schema";
import { Refusal } from "../../refusal.ts";
import type { Finish, Tool } from "../../ports.ts";
import { type Selection, selectPassages } from "./cards.ts";
import { type Desk, extractorOf, questionOf, sourceTarget } from "./desk.ts";
import { DATA_NOTE, checkLine, named, passage, quoted, readLine } from "./present.ts";
import { type ReadableCopy, obtainText, recordOf } from "./reading.ts";
import { cslOfId, describe, isOutdated, recordedCsl, register, renew } from "./register.ts";
import { checkOf, issueHandles, sourceOf, sourcesState, textCheck, viewOf } from "./state.ts";

/** Characters of passages in one result: about eight thousand tokens with the lines around them. */
export const PAGE_CHARS = 26_000;

const ARGUMENTS = Strict({
  source: Type.Unsafe<Handle>({ ...Handle, description: "An s: handle from a search, a page or the user." }),
  page: Type.Optional(Type.Integer({ minimum: 1, description: "Read the passages one after the other instead of a selection. The first page is 1." })),
});

/** The passages of a copy, in order. */
export async function textsOf(desk: Desk, copy: ReadableCopy): Promise<string[]> {
  const ref = desk.ports.journal.read((state) => state.of(sourcesState).texts.get(copy.facts.content.sha256)!.text);
  const chars = [...new TextDecoder().decode(await desk.ports.blobs.read(ref))];
  return copy.fragments.map(({ start, end }) => chars.slice(start, end).join(""));
}

/** Where each page begins. It follows from the text alone, so a page is the same page tomorrow. */
export function pagesOf(texts: readonly string[], most = PAGE_CHARS): number[] {
  const starts = [0];
  let size = 0;
  for (const [i, text] of texts.entries()) {
    if (size > 0 && size + text.length > most) { starts.push(i); size = 0; }
    size += text.length;
  }
  return starts;
}

/** The work is a source from here on, or the finish says why it is not. */
export async function resolveWork(desk: Desk, handle: Handle, id: SourceId, signal: AbortSignal): Promise<{ id: SourceId; merged: readonly SourceId[] } | { finish: Finish }> {
  const { ports, registries, hints } = desk;
  const { known, traces } = ports.journal.read((state) => {
    const sources = state.of(sourcesState);
    const found = sourceOf(sources, id);
    // A file of the person is not asked about here: that is what the import asks for (its consent).
    const settled = found && (found.id.startsWith("file:") || !(["D-ID", "D-RETRACT"] as const).some((code) => isOutdated(checkOf(sources, found.id, code), ports.clock.now())));
    return { known: found && { id: found.id, settled }, traces: [...sources.traces.values()].reverse() };
  });
  if (known?.settled) return { id: known.id, merged: [] };
  const csl = cslOfId(known?.id ?? id) ?? await recordedCsl(ports.blobs, traces, id) ?? hints.get(id)?.csl;
  if (!csl) {
    if (known) return { id: known.id, merged: [] };
    const content = `${handle} is known only by the name ${named(id)}, and no search that is on record describes it. Search for the work again and read the handle you get then.`;
    return { finish: () => ({ content, output: { status: "unknown", id } }) };
  }
  const description = await describe(ports, registries, { id, csl }, "registry", signal);
  if ("known" in description) {
    const { value } = await ports.journal.record((tx) => register(tx, description.known));
    if (!value.isNew) await renew(ports, registries, value.id, signal);
    return value;
  }
  const { unknown: reason, silent } = description;
  if (known) {
    // Silence says nothing about its identity.
    await renew(ports, registries, known.id, signal, !silent);
    return { id: known.id, merged: [] };
  }
  const content = silent
    ? `Nobody knows yet which work ${handle} (${named(id)}) is: not all registries answered (${reason}). This says nothing about the work. Try again later.`
    : `The registries do not confirm that ${handle} (${named(id)}) is a work: ${reason}. It cannot be read or cited.`;
  return { finish: () => ({ content, output: { status: silent ? "undetermined" : "not_found", id, reason } }) };
}

export const readTool = (desk: Desk): Tool => ({
  spec: {
    name: "read",
    description: "Reads a scientific work: finds its best open text, checks which work it is and whether it was retracted, and shows the passages that bear on the question of the plan. Each passage has an e: handle that a claim can cite. With `page` it shows the passages one after the other. For a web page use web_read.",
    parameters: ARGUMENTS,
  },
  async run({ invocation, session, arguments: given, signal }) {
    const { ports, settings, registries, hints } = desk;
    const { source: handle, page } = given as typeof ARGUMENTS.static;
    const phase = (now: "searching" | "fetching" | "extracting" | "reading") => { ports.live.progress({ session, invocation, phase: now }); };
    const target = ports.journal.read((state) => sourceTarget(state, session, handle));
    if (target.kind === "web") return wrongTool(handle, "a web page", "web_read");

    phase("searching");
    const work = await resolveWork(desk, handle, target.id, signal);
    if ("finish" in work) return work.finish;
    const { source, copy } = await obtainText(ports, registries, settings, work.id, { signal, phase, openAccessPdf: hints.get(target.id)?.openAccessPdf });
    phase("reading");
    return showText(desk, { handle, session, asked: target.id, source, copy, page, signal });
  },
});

export const wrongTool = (handle: Handle, what: string, tool: string): Finish => () => ({ content: `${handle} is ${what}. Use ${tool}(${handle}).`, output: { status: "other_tool", tool } });

interface Shown { handle: Handle; session: Ulid; asked: SourceId; source: SourceId; copy: ReadableCopy; page: number | undefined; signal: AbortSignal; /** Lines below the head, for a page of the web. */ more?: (tx: Parameters<Finish>[0]) => { content: string; output: Record<string, unknown> } }

/** The half of `read` and `web_read` that they have in common: which passages, and how they look. */
export async function showText(desk: Desk, { handle, session, asked, source, copy, page, signal, more }: Shown): Promise<Finish> {
  const { ports } = desk;
  const texts = await textsOf(desk, copy);
  const starts = pagesOf(texts);
  const { facts, question, extractor } = ports.journal.read((state) => ({ facts: state.of(sourcesState).sources.get(source)!.facts, question: questionOf(state, viewOf(state, session)), extractor: extractorOf(state, session) }));
  const selection = page === undefined ? await select(desk, extractor, question, copy, texts, signal) : null;
  const record = recordOf(source, await ports.blobs.read(facts.csl));

  let shown: { index: number; gist?: string }[];
  const advice: string[] = [];
  const unseen = selection && selection.seen < texts.length ? `; the last ${texts.length - selection.seen} were not looked at` : "";
  if (selection && selection.cards.length > 0) {
    let size = 0;
    const fitting = selection.cards.filter(({ index }) => (size += texts[index]!.length) <= PAGE_CHARS || size === texts[index]!.length);
    shown = fitting.toSorted((a, b) => a.index - b.index);
    advice.push(`${shown.length} of ${texts.length} passages, chosen for the question of the plan${unseen}. read(${handle}, page) shows all of them in order: ${starts.length} page${starts.length === 1 ? "" : "s"}.`);
  } else {
    const number = page ?? 1;
    if (selection) advice.push(`No passage seemed to bear on the question of the plan${unseen}.`);
    const from = starts[number - 1];
    shown = from === undefined ? [] : texts.slice(from, starts[number]).map((_, i) => ({ index: from + i }));
    advice.push(from === undefined ? `There is no page ${number}: this text has ${starts.length}.` : `Page ${number} of ${starts.length}, passages ${from + 1} to ${from + shown.length} of ${texts.length}.`);
  }

  return (tx) => {
    const sources = tx.of(sourcesState);
    const now = sourceOf(sources, source)!.id;
    const checks = [
      ...(["D-ID", "D-RETRACT", "D-VERSION"] as const).map((code) => checkOf(sources, now, code)), textCheck(sources, copy, "D-SNAPSHOT-ID"), textCheck(sources, copy, "D-WEB-ID"),
    ].filter((check) => check !== undefined);
    const { content: extra = "", output: rest = {} } = more?.(tx) ?? {};
    const handles = issueHandles(tx, session, shown.map(({ index }) => ({ kind: "fragment", fragment: copy.fragments[index]!.id, snapshot: copy.facts.content.sha256 })));
    const { authors: [first, ...others], year, venue, title } = record;
    const hidden = sources.texts.get(copy.facts.content.sha256)?.hidden;
    const head = [
      `${handle} ${quoted(title)}${first === undefined ? "" : ` · by ${quoted(others.length > 0 ? `${first} et al.` : first, 120)}`}${year === undefined ? "" : ` · ${year}`}${venue === undefined ? "" : ` · in ${quoted(venue, 120)}`} · ${named(now)}`,
      ...(now === asked || !sources.sources.has(asked) ? [] : [`The source was registered as ${named(asked)}. It is the same work as ${named(now)} and is cited as that.`]),
      readLine(copy), ...(checks.length > 0 ? [checkLine(checks)] : []),
      ...(hidden && hidden.elements > 0 ? [`WARNING: ${hidden.elements} elements that a reader of the page cannot see were left out (${hidden.chars} characters).`] : []),
      ...(facts.versions && facts.versions.preprints.length > 0 && !facts.versions.preprints.includes(now) ? [`preprints: ${facts.versions.preprints.map(named).join(", ")}`] : []),
    ];
    const passages = shown.map(({ index, gist }, i) => passage({ handle: handles[i]!, record: copy.fragments[index]!, text: texts[index]!, ...(gist !== undefined && { gist }) }));
    return {
      content: [...head, ...advice, DATA_NOTE, "", ...passages, ...(extra === "" ? [] : ["", extra])].join("\n"),
      output: { status: "read", source: now, snapshot: copy.facts.content.sha256, access: copy.facts.access, pages: starts.length, ...(page !== undefined && { page }), fragments: shown.map(({ index }, i) => ({ handle: handles[i]!, fragment: copy.fragments[index]!.id })), ...rest },
      sources: [...new Set([copy.source, now])],
    };
  };
}

async function select({ ports, selections }: Desk, extractor: string, question: string | undefined, copy: ReadableCopy, texts: readonly string[], signal: AbortSignal): Promise<Selection | null> {
  // A short text is shown whole: choosing from it costs more than reading it.
  if (extractor === "none" || question === undefined || pagesOf(texts).length === 1) return null;
  const key = [copy.fragments[0]!.id, extractor, sha256(question)].join(" ");
  const known = selections.get(key);
  if (known) return known;
  try {
    const selection = await selectPassages(ports, extractor, question, copy, copy.source, texts, signal);
    if (selection) selections.set(key, selection);
    return selection;
  } catch (error) {
    if (error instanceof Refusal && error.code === "not_configured") return null;
    throw error;
  }
}

