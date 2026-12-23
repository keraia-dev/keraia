// SPDX-License-Identifier: AGPL-3.0-only

// A reader for the .bib files people really have. It is not part of the trusted base: it only
// proposes entries, which are then checked. So it recovers where it can, and says where it could not.

export interface BibEntry {
  /** Lower case, without the `@`. */
  type: string;
  /** As written; empty if the entry has none. */
  key: string;
  /** Names in lower case, values with their TeX markup. */
  fields: Map<string, string>;
  line: number;
}

export interface BibProblem {
  line: number;
  code: "malformed" | "unclosed" | "undefined_macro" | "too_long";
  detail: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** Macros that double themselves would otherwise fill the memory. */
const MAX_VALUE = 100_000;
/** What BibTeX takes for one name. It knows only these blanks, and a type it does not know is printed, too. */
const NAME = String.raw`[^ \t\n"#%'(),={}]+`;
const ENTRY = new RegExp(String.raw`@[ \t\n]*(${NAME})[ \t\n]*([{(]?)`, "g");
const ENTRY_LINE = new RegExp(String.raw`\n[ \t]*@[ \t\n]*${NAME}[ \t\n]*[{(]`, "g");
/** Entries that steer a style (`@IEEEtranBSTCTL`, `@control`) or hold fields for others. With a title they are references that have to be checked. */
const NO_REFERENCE = new Set(["ieeetranbstctl", "control", "xdata", "set"]);
const FIELD = new RegExp(NAME, "y");
/** `@article{title = …}` has no key. */
const NO_KEY = new RegExp(String.raw`${NAME}\s*=\s*[{"\d]`, "y");
/** After a brace too many the entry ends early, and the rest of its fields stands in the open. */
const LEFTOVER = new RegExp(String.raw`[\s}]*,\s*${NAME}\s*=`, "y");

class Damage extends Error {
  readonly code: BibProblem["code"];
  constructor(code: BibProblem["code"], detail: string) {
    super(detail);
    this.code = code;
  }
}

/** BibTeX knows the English months. */
export const standardMacros = (): Map<string, string> => new Map(MONTHS.map((month) => [month.slice(0, 3).toLowerCase(), month]));

/** `macros` takes up the ones defined here, so that they hold in the next file, too. */
export function parseBibtex(source: string, macros = standardMacros()): { entries: BibEntry[]; problems: BibProblem[] } {
  const text = source.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  const entries: BibEntry[] = [];
  const problems: BibProblem[] = [];
  const lineAt = lineCounter(text);
  const nextEntry = (from: number): number => {
    ENTRY_LINE.lastIndex = from;
    return ENTRY_LINE.exec(text)?.index ?? text.length;
  };
  /** After one entry that never closes, every other one ends at the latest where the next begins. */
  let isBroken = false;
  ENTRY.lastIndex = 0;
  for (let found = ENTRY.exec(text); found; found = ENTRY.exec(text)) {
    const [type, line] = [found[1]!.toLowerCase(), lineAt(found.index)];
    // Of a comment BibTeX skips only the word, and reads the entries in it.
    if (found[2] === "" || type === "comment") continue;
    const reader = new EntryReader(text, ENTRY.lastIndex, isBroken ? nextEntry(found.index + 1) : text.length, found[2] === "(" ? ")" : "}", macros);
    const isEntry = type !== "preamble" && type !== "string";
    const key = isEntry ? reader.key() : "";
    let damage: Damage | undefined;
    try {
      if (type === "preamble") reader.skip();
      else reader.read();
    } catch (error) {
      if (!(error instanceof Damage)) throw error;
      damage = error;
    }
    // Of a damaged entry BibTeX prints what it had read, and goes on where it found the damage.
    const { fields, notices, at } = reader;
    if (type === "string") for (const [name, value] of fields) macros.set(name, value);
    if (isEntry && (fields.size > 0 || !damage) && (!NO_REFERENCE.has(type) || /\p{L}/u.test(fields.get("title") ?? ""))) entries.push({ type, key, fields, line });
    LEFTOVER.lastIndex = at;
    if (damage) problems.push({ line, code: damage.code, detail: damage.message });
    else if (LEFTOVER.test(text)) problems.push({ line, code: "malformed", detail: "fields behind the end of the entry" });
    isBroken ||= damage?.code === "unclosed";
    // Behind an open brace, the next line that begins an entry is the first place that can be trusted again.
    ENTRY.lastIndex = damage?.code === "unclosed" ? nextEntry(found.index + 1) : at;
    problems.push(...notices.map((notice) => ({ line, ...notice })));
  }
  inherit(entries);
  return { entries, problems };
}

/** The line of an offset. Offsets have to be asked in their order. */
export function lineCounter(text: string): (offset: number) => number {
  let [at, line] = [0, 1];
  return (offset) => {
    for (; at < offset; at++) if (text[at] === "\n") line++;
    return line;
  };
}

/** Pandoc takes `\{` and `\}` for escaped and does not count them, BibTeX and biber do. In pairs that makes no difference. */
const hasLoneEscapes = (value: string): boolean => [...value.matchAll(/\\([^])/g)].reduce((depth, [, char]) => depth + (char === "{" ? 1 : char === "}" ? -1 : 0), 0) !== 0;

class EntryReader {
  readonly notices: Omit<BibProblem, "line">[] = [];
  readonly fields = new Map<string, string>();
  at: number;
  readonly #text: string;
  readonly #end: number;
  readonly #close: string;
  readonly #macros: ReadonlyMap<string, string>;

  constructor(text: string, at: number, end: number, close: string, macros: ReadonlyMap<string, string>) {
    this.#text = text;
    this.at = at;
    this.#end = end;
    this.#close = close;
    this.#macros = macros;
  }

  key(): string {
    this.#space();
    const start = NO_KEY.lastIndex = this.at;
    if (NO_KEY.test(this.#text)) return "";
    // In an entry between parentheses a key can have braces and parentheses.
    while (this.at < this.#end && !/[, \t\n]/.test(this.#text[this.at]!) && !(this.#close === "}" && this.#text[this.at] === "}")) this.at++;
    return this.#text.slice(start, this.at);
  }

  /** Reads the fields, up to the end of the entry or to the damage. */
  read(): void {
    for (;;) {
      this.#space();
      while (this.#text[this.at] === ",") { this.at++; this.#space(); }
      if (this.at >= this.#end) throw new Damage("unclosed", "the entry does not end");
      if (this.#text[this.at] === this.#close) { this.at++; return; }
      const start = FIELD.lastIndex = this.at;
      const name = FIELD.exec(this.#text)?.[0].toLowerCase();
      if (name === undefined) throw new Damage("malformed", `a field was expected at "${this.#text.slice(this.at, this.at + 20)}"`);
      this.at += name.length;
      this.#space();
      // It may be the next entry, if a brace is missing.
      if (this.#text[this.at] !== "=") { this.at = start; throw new Damage("malformed", `"=" was expected after ${name}`); }
      this.at++;
      const value = this.#value().replace(/\s+/g, " ").trim();
      if (hasLoneEscapes(value)) this.notices.push({ code: "malformed", detail: `an escaped brace without its partner in ${name}: programs differ in where the field ends` });
      if (this.fields.has(name) && this.fields.get(name) !== value) this.notices.push({ code: "malformed", detail: `${name} is given twice: programs differ in which one they print` });
      if (!this.fields.has(name)) this.fields.set(name, value);
    }
  }

  /** Moves behind the closing delimiter. */
  skip(): void {
    for (let depth = 1; depth > 0; this.at++) {
      if (this.at >= this.#end) throw new Damage("unclosed", "the entry does not end");
      const char = this.#text[this.at];
      if (char === "{" || (char === "(" && this.#close === ")")) depth++;
      if (char === "}" || (char === ")" && this.#close === ")")) depth--;
    }
  }

  #value(): string {
    let value = "";
    for (;;) {
      this.#space();
      const char = this.#text[this.at];
      if (char === "{") value += this.#braced();
      else if (char === '"') value += this.#quoted();
      else {
        FIELD.lastIndex = this.at;
        const word = FIELD.exec(this.#text)?.[0];
        if (word === undefined) throw new Damage("malformed", "a value was expected");
        this.at += word.length;
        const macro = this.#macros.get(word.toLowerCase());
        if (macro === undefined && !/^\d+$/.test(word)) this.notices.push({ code: "undefined_macro", detail: word });
        value += macro ?? word;
      }
      if (value.length > MAX_VALUE) throw new Damage("too_long", `a value longer than ${MAX_VALUE} characters`);
      this.#space();
      if (this.#text[this.at] !== "#") return value;
      this.at++;
    }
  }

  #braced(): string {
    const start = ++this.at;
    for (let depth = 1; this.at < this.#end; this.at++) {
      const char = this.#text[this.at];
      if (char === "{") depth++;
      else if (char === "}" && --depth === 0) return this.#text.slice(start, this.at++);
    }
    throw new Damage("unclosed", "a brace is not closed");
  }

  #quoted(): string {
    const start = ++this.at;
    for (let depth = 0; this.at < this.#end; this.at++) {
      const char = this.#text[this.at];
      if (char === "{") depth++;
      else if (char === "}") depth--;
      else if (char === '"' && depth <= 0) return this.#text.slice(start, this.at++);
    }
    throw new Damage("unclosed", "a quotation mark is not closed");
  }

  /** White space, and fields that someone commented out with `%`. */
  #space(): void {
    for (;;) {
      while (/\s/.test(this.#text[this.at] ?? "")) this.at++;
      if (this.#text[this.at] !== "%") return;
      const end = this.#text.indexOf("\n", this.at);
      this.at = end < 0 ? this.#text.length : end;
    }
  }
}

/**
 * Fields an entry takes from the volume named in `crossref`, which may stand in another file. BibTeX
 * hands them on under their own names, biber the title as that of the book.
 */
export function inherit(entries: BibEntry[]): void {
  const byKey = new Map(entries.map((entry) => [entry.key.toLowerCase(), entry]));
  for (const entry of entries) {
    const parent = byKey.get((entry.fields.get("crossref") ?? "").toLowerCase());
    if (!parent || parent === entry) continue;
    for (const [name, value] of parent.fields) {
      if (["crossref", "doi", "url"].includes(name)) continue;
      for (const inherited of name === "title" ? ["title", "booktitle"] : [name]) if (!entry.fields.has(inherited)) entry.fields.set(inherited, value);
    }
  }
}
