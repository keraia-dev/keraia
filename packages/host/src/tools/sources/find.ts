// SPDX-License-Identifier: AGPL-3.0-only

import { Handle, Strict, Type } from "@keraia/schema";
import { type Tool, ToolDenied, ToolFailed } from "../../ports.ts";
import { type Desk, sourceTarget } from "./desk.ts";
import { type Found, matchOf } from "./passages.ts";
import { DATA_NOTE, passage } from "./present.ts";
import { type Copy, copiesOf, isReadable, issueHandles, sourceOf, sourcesState } from "./state.ts";

const ARGUMENTS = Strict({
  query: Type.String({ minLength: 1, maxLength: 200, description: "Words to look for." }),
  sources: Type.Optional(Type.Array(Handle, { minItems: 1, maxItems: 20, description: "Look only in these sources (s: handles). They have to be read already." })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "Passages to show, 8 by default." })),
});
/** How long a call waits for the index. The rest of it is made in the background meanwhile. */
const PATIENCE_MS = 20_000;

export const findTool = (desk: Desk): Tool => ({
  spec: {
    name: "find",
    description: "Finds passages by their words in the texts that were read already, and shows them with their e: handles. It never fetches anything: use search and read for new works.",
    parameters: ARGUMENTS,
  },
  async run({ session, arguments: given, signal }) {
    const { ports, index } = desk;
    const { query, sources: handles, limit = 8 } = given as typeof ARGUMENTS.static;
    const match = matchOf(query);
    if (match === undefined) throw new ToolDenied("invalid_arguments", "The query has no word to look for.");

    let found: Found[];
    let where: string;
    if (handles) {
      const { copies, unread } = ports.journal.read((state) => {
        const known = state.of(sourcesState);
        const asked = handles.map((handle) => ({ handle, source: sourceOf(known, sourceTarget(state, session, handle).id) }));
        const readable = (id: Copy["source"]) => copiesOf(known, id).filter((copy) => isReadable(known, copy));
        return {
          copies: [...new Set(asked.flatMap(({ source }) => (source ? readable(source.id) : [])))],
          unread: asked.filter(({ source }) => !source || readable(source.id).length === 0).map(({ handle }) => handle),
        };
      });
      found = await index.findIn(copies, match, limit);
      where = `in ${copies.reduce((sum, { fragments }) => sum + fragments!.length, 0)} passages of the sources you named${unread.length > 0 ? `. NOT searched, because nobody has read them yet: ${unread.join(", ")}` : ""}`;
    } else {
      const missing = await index.ready(PATIENCE_MS, signal);
      if (signal.aborted) throw signal.reason as Error;
      if (missing) throw new ToolFailed("timeout", `The index of what was read is still being made: ${missing.done} of ${missing.total} passages are in it. Nothing was searched, so this does not mean that there are no matches. Name the sources to look in, or try again later.`);
      found = await index.find(match, limit);
      const { done, lost } = index.progress();
      where = `in all ${done} passages that were read in this project${lost > 0 ? `. NOT searched, because their text is missing: ${lost} more` : ""}`;
    }

    return (tx) => {
      const known = tx.of(sourcesState);
      const sources = found.map(({ copy }) => sourceOf(known, copy.source)!.id);
      const names = issueHandles(tx, session, sources.map((id) => known.sources.get(id)!.facts.via === "web" ? { kind: "web", id, url: id.slice(4), via: "page_link" } : { kind: "work", id }));
      const passages = issueHandles(tx, session, found.map(({ copy, record }) => ({ kind: "fragment", fragment: record.id, snapshot: copy.facts.content.sha256 })));
      return {
        content: [
          found.length === 0 ? `No passage has any of these words, ${where}.` : `${found.length} passages, the best match first, ${where}.`,
          ...(found.length === 0 ? [] : [DATA_NOTE, ""]), ...found.map(({ record, text }, i) => passage({ handle: passages[i]!, record, text, source: { handle: names[i]!, id: sources[i]! } })),
        ].join("\n"),
        output: { hits: found.map(({ record }, i) => ({ handle: passages[i]!, fragment: record.id, source: sources[i]! })) },
        sources: [...new Set(found.flatMap(({ copy }, i) => [copy.source, sources[i]!]))],
      };
    };
  },
});
