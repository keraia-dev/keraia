// SPDX-License-Identifier: AGPL-3.0-only

import type { SourceId } from "@keraia/schema";

const LONGEST = 2_048;
const PRINTABLE = /^[\x21-\x7e]+$/;

/**
 * An address that a client may show and open, as the parser of the system writes it, with its host beside it. Undefined for
 * everything that could lie about where it leads: another scheme, a name before the host, a character nobody sees.
 */
export function webAddress(text: string | undefined): { url: string; host: string } | undefined {
  // The parser drops tabs and line feeds without a word. An address that has them was not meant to be read.
  if (text === undefined || text.length > LONGEST || /[\x00-\x20\x7f-\x9f]/.test(text) || !URL.canParse(text)) return undefined;
  const { protocol, username, password, hostname, href } = new URL(text);
  if ((protocol !== "http:" && protocol !== "https:") || username !== "" || password !== "" || hostname === "" || !PRINTABLE.test(href) || href.length > LONGEST) return undefined;
  return { url: href, host: hostname };
}

const PAGES: readonly [prefix: string, page: (id: string) => string][] = [
  ["doi:", (id) => `https://doi.org/${encodeURI(id).replaceAll("#", "%23").replaceAll("?", "%3F")}`],
  ["arxiv:", (id) => `https://arxiv.org/abs/${id}`],
  ["openalex:", (id) => `https://openalex.org/${id}`],
  ["acl:", (id) => `https://aclanthology.org/${id}`],
  ["s2:", (id) => `https://www.semanticscholar.org/paper/${id}`],
  ["dblp:", (id) => `https://dblp.org/rec/${encodeURI(id).replaceAll("#", "%23").replaceAll("?", "%3F")}`],
  ["url:", (id) => id],
];

/** Where a person can look at a work, made from its ID and never from a record. */
export function pageOfSource(source: SourceId): { url: string; host: string } | undefined {
  const [prefix, page] = PAGES.find(([prefix]) => source.startsWith(prefix)) ?? [];
  return prefix === undefined || !page ? undefined : webAddress(page(source.slice(prefix.length)));
}
