// SPDX-License-Identifier: AGPL-3.0-only

// The best text of a source that can be had: one that is there already, or the next one of the open access chain.

import { cslItem, nameOf } from "@keraia/kernel/registry";
import type { AccessLevel, SourceId } from "@keraia/schema";
import { readingChain } from "@keraia/sources";
import { type Registries, unlessAborted } from "./registries.ts";
import { type Copy, type ReadableCopy, copiesOf, isReadable, sourceOf, sourcesState } from "./state.ts";
import { type ExtractionOptions, type TextLimits, type TextPorts, fileText, openText } from "./texts.ts";

export interface ReadingSettings extends TextLimits {
  /** SPDX identifiers of the policy whose texts may be passed on. */
  readonly redistributable: readonly string[];
}
export type { ReadableCopy } from "./state.ts";

const RANK: readonly AccessLevel[] = ["metadata", "abstract", "full_text"];
/** Nobody answered where a better text may be, so it is worth asking again. */
const maybeMore = ({ facts }: Copy): boolean => facts.access !== "full_text" && facts.degraded === "unreachable";

/** The best copy that can be read: the most complete one, and of equals the last. */
export const bestCopy = (copies: readonly Copy[], isGood: (copy: Copy) => copy is ReadableCopy): ReadableCopy | undefined =>
  copies.filter(isGood).reduce<ReadableCopy | undefined>((best, copy) => (best && RANK.indexOf(best.facts.access) > RANK.indexOf(copy.facts.access) ? best : copy), undefined);

/** `phase` tells who waits what is being done. */
export async function obtainText(ports: TextPorts, registries: Registries, settings: ReadingSettings, source: SourceId, options: ExtractionOptions & { phase(phase: "fetching" | "extracting"): void; openAccessPdf?: string | undefined }): Promise<{ source: SourceId; copy: ReadableCopy }> {
  const { signal, phase } = options;
  const look = () => ports.journal.read((state) => {
    const sources = state.of(sourcesState);
    const found = sourceOf(sources, source)!;
    const copies = copiesOf(sources, found.id);
    return { id: found.id, facts: found.source.facts, copies: copies.map((copy) => ({ ...copy })), best: bestCopy(copies, (copy): copy is ReadableCopy => isReadable(sources, copy)) };
  });

  let first = look();
  if (first.best) {
    // Does something only if this text was read without a sandbox and there is one now.
    await openText(ports, settings, { source: first.id, content: first.best.facts.content.sha256 }, options);
    first = look();
  }
  if (first.best?.facts.access === "full_text") return found(first);
  // Bytes are there and no text of them: a read was cut off, there was no worker, or a new version of it may do better.
  for (const copy of first.copies.filter(({ fragments, facts }) => fragments === undefined && facts.access === "full_text")) {
    phase("extracting");
    if (await openText(ports, settings, { source: first.id, content: copy.facts.content.sha256 }, options) === undefined) return found(look());
  }
  if (first.best && !maybeMore(first.best)) return found(first);

  phase("fetching");
  const chain = readingChain(registries.client(), {
    id: first.id, ids: [first.id, ...first.facts.aliases], redistributable: settings.redistributable, record: recordOf(first.id, await ports.blobs.read(first.facts.csl)),
    ...(options.openAccessPdf !== undefined && { openAccessPdf: options.openAccessPdf }),
  });
  for (;;) {
    const next = await unlessAborted(signal, chain.next());
    if (next.done) break;
    const text = next.value;
    const place = await fileText(ports, first.id, text);
    if (text.facts.access === "full_text") phase("extracting");
    if (await openText(ports, settings, place, options) === undefined) break;
    phase("fetching");
  }
  return found(look());
}

/** The chain ends with the metadata, which are their own text, so there is always one. */
function found({ id, best }: { id: SourceId; best: ReadableCopy | undefined }): { source: SourceId; copy: ReadableCopy } {
  if (!best) throw new Error("a source is left without any text");
  return { source: id, copy: { ...best } };
}

/** What the text of the metadata says. A record without a title is known by its ID. */
export function recordOf(id: SourceId, csl: Uint8Array): { title: string; authors: string[]; venue?: string; year?: number } {
  const { title = id, author = [], "container-title": venue, issued } = cslItem(JSON.parse(new TextDecoder().decode(csl)));
  const year = issued?.["date-parts"][0]?.[0];
  return { title, authors: author.map(nameOf), ...(venue !== undefined && { venue }), ...(year !== undefined && { year }) };
}
