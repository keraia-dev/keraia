// SPDX-License-Identifier: AGPL-3.0-only

// The only way text gets into the report. Whatever a template is given is escaped, and only this folder makes `Html`.
// Words of a model, a source or a person go through `foreign`: they stand in an element of their own, `bdi.u`, where a
// reader sees that Keraia did not write them, and what a reader could not see in them is spelled out.

export class Html {
  readonly text: string;
  constructor(text: string) { this.text = text; }
}
export type Part = Html | string | number | false | undefined | readonly Part[];

const ENTITIES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" };
const escape = (text: string): string => text.replace(/[&<>"']/g, (c) => ENTITIES[c]!);

const put = (part: Part): string => (part instanceof Html ? part.text : Array.isArray(part) ? part.map(put).join("") : part === false || part === undefined ? "" : escape(String(part)));

export const html = (strings: TemplateStringsArray, ...parts: Part[]): Html => new Html(strings.reduce((out, text, i) => `${out}${put(parts[i - 1])}${text}`));

export const join = (parts: readonly Part[], between: Part = " "): Part[] => parts.filter((part) => part !== false && part !== undefined).flatMap((part, i) => (i === 0 ? [part] : [between, part]));

/**
 * What nobody sees, what turns the direction of a line, what only a private font draws, and marks beyond the fourth on
 * one letter, which pile up over the lines around. Every class but M is fixed for all versions of Unicode.
 */
const HIDDEN = /(?<=\p{M}{4})\p{M}|[\p{Cc}--[\t\n]]|[\p{Cs}\p{Co}\p{Default_Ignorable_Code_Point}\p{Noncharacter_Code_Point}\u2028\u2029\u2800\ufff9-\ufffc]/gv;

/** Text as text, without an element around it. Only for the inside of a `u` element. */
export const shown = (text: string): Html => new Html(escape(text).replace(HIDDEN, (c) => `<span class="x">U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}</span>`));

const LONGEST = 400;
const cut = (text: string, limit: number): { start: string; left: number } => {
  if (text.length <= limit) return { start: text, left: 0 };
  const chars = [...text];
  return { start: chars.slice(0, limit).join(""), left: Math.max(0, chars.length - limit) };
};

/** Words that Keraia did not write, inside a line of its own. */
export function foreign(text: string, limit = LONGEST): Html {
  const { start, left } = cut(text, limit);
  return html`<bdi class="u">${shown(start)}</bdi>${left > 0 && ` \u2026 (${left} more characters)`}`;
}

/** Plain ASCII, no name or password before the host, nothing that ends an attribute. Everything else stays text. */
const ADDRESS = /^https?:\/\/(?:[a-z0-9-]+\.)+[a-z0-9-]+(?::\d{1,5})?(?:[/?#][!#-;=?-~]*)?$/i;

/** A link that leaves the file shows where it leads. */
export function link(address: string, text: string = address): Html {
  return ADDRESS.test(address) ? html`<a href="${address}" rel="noreferrer noopener">${foreign(text)}</a>` : foreign(text);
}
