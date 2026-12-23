// SPDX-License-Identifier: AGPL-3.0-only

import type { CslItem } from "@keraia/kernel/registry";
import { lineCounter } from "./bibtex.ts";
import { cutArgument } from "./latex.ts";
import { readReference } from "./reference.ts";

export interface TexFile {
  /** Every key that is cited, once per place. */
  citations: { key: string; line: number }[];
  /** Entries of a `thebibliography` environment. */
  entries: { key: string; line: number; csl: CslItem }[];
  /** Files named by `\bibliography` and `\addbibresource`, with the extension. */
  bibliographies: string[];
  /** Files named by `\input` and `\include`: the caller decides whether to read them. */
  inputs: string[];
}

/** Every command with `cite` in its name, except the ones that cite nothing. Bounds keep an argument that never ends from being read again for every command. */
const CITE = /\\(?!(?:(?:set)?citestyle|citetext|citename(?:font)?|citeauthoryear|citenumfont|bibcite|bstctlcite|Declare[A-Za-z]*|At[A-Za-z]*)(?![A-Za-z]))(?=[A-Za-z]*[cC]ite)[A-Za-z]+(?![A-Za-z])\*?((?:\s*(?:\[[^\]]{0,1000}\]|\([^()]{0,1000}\)))*(?:\s*\{[^{}]*\}(?:\s*\[[^\]]{0,1000}\])*)+)/g;
/** Chemists' lists have another name. */
const LIST = /\\begin\{(?:mcite)?thebibliography\}[\s\S]*?(?:\\end\{(?:mcite)?thebibliography\}|$)/g;

export function parseTex(source: string): TexFile {
  const text = withoutComments(source.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n"));
  const lineAt = lineCounter(text);
  const files = (command: RegExp, extension: string) => [...text.matchAll(command)].flatMap(([, names]) => names!.split(",")).map((name) => name.trim()).filter((name) => name !== "" && !/[\\#]/.test(name)).map((name) => (/\.[a-z]+$/i.test(name) ? name : `${name}${extension}`));

  // The labels of a list are full of commands that look like citations.
  const citations = [...text.replace(LIST, blank).matchAll(CITE)].flatMap((found) => {
    // Only the "multicite" commands take more than one group; behind the others the text goes on.
    const groups = [...found[1]!.matchAll(/\{([^{}]*)\}/g)].slice(0, /cites\*?\s*[[({]/i.test(found[0]) ? undefined : 1);
    return groups.flatMap(([, keys]) => keys!.split(",")).map((key) => key.trim()).filter((key) => /^[^\s#\\*]+$/.test(key)).map((key) => ({ key, line: lineAt(found.index) }));
  });
  return {
    citations, entries: readReferenceLists(text),
    bibliographies: files(/\\(?:bibliography|addbibresource)\s*(?:\[[^\]]{0,1000}\])?\s*\{([^{}]*)\}/g, ".bib"), inputs: files(/\\(?:input|include|subfile)\s*\{([^{}]*)\}/g, ".tex"),
  };
}

const blank = (part: string): string => part.replace(/[^\n]/g, " ");

/** Blanks out what TeX does not read, and keeps the line breaks so that line numbers stay right. */
function withoutComments(text: string): string {
  return withoutVerbatim(text)
    .replace(/\\(?:verb|lstinline)\*?([^A-Za-z\s{*])[^\n]*?\1/g, blank)
    .replace(/(?<!\\)((?:\\\\)*)%[^\n]*/g, (comment, before: string) => before + blank(comment.slice(before.length)));
}

function withoutVerbatim(text: string): string {
  let [result, at] = ["", 0];
  const unclosed = new Set<string>();
  for (const { 0: { length }, 1: name, index } of text.matchAll(/\\begin\{(verbatim\*?|lstlisting|minted|comment|filecontents\*?)\}/g)) {
    if (index < at || unclosed.has(name!)) continue;
    const end = text.indexOf(`\\end{${name}}`, index + length);
    if (end < 0) { unclosed.add(name!); continue; }
    result += text.slice(at, index) + blank(text.slice(index, end));
    at = end;
  }
  return result + text.slice(at);
}

function readReferenceLists(text: string): TexFile["entries"] {
  const lineAt = lineCounter(text);
  return [...text.matchAll(LIST)].flatMap((list) => {
    const items = [...list[0].matchAll(/\\(bibitem|harvarditem)(?![A-Za-z])/g)];
    let previous: CslItem | undefined;
    return items.flatMap((item, i) => {
      const end = items[i + 1]?.index ?? list[0].search(/\\end\{\w*thebibliography\}|$/);
      let [, rest] = cutArgument(list[0].slice(item.index + item[0].length, end), "[");
      // `\harvarditem[short]{long}{year}{key}`
      if (item[1] === "harvarditem") for (let skipped = 0; skipped < 2; skipped++) [, rest] = cutArgument(rest, "{");
      const [key, reference] = cutArgument(rest, "{");
      if (key === undefined) return [];
      previous = readReference(reference, previous);
      return [{ key: key.trim(), line: lineAt(list.index + item.index), csl: previous }];
    });
  });
}
