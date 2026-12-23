// SPDX-License-Identifier: AGPL-3.0-only

// Changes single lines of keraia.toml and leaves every other byte alone. It knows as much of TOML as it takes to say
// where a statement begins and ends; what a file means is said by the parser alone, before and after (file.ts).

/** One statement: a header of a table, or a key with its value. Blank lines and comments between them are none. */
interface Statement {
  readonly kind: "table" | "list" | "value";
  /** The whole path, with that of the table above it. */
  readonly path: readonly string[];
  /** Of the line on which it begins, and behind the line on which it ends, with its line end. */
  readonly from: number;
  readonly to: number;
  /** The value alone. */
  readonly value: readonly [from: number, to: number];
  /** The value is a table in braces, which nobody outside of it can add to. */
  readonly isClosed: boolean;
}

/** The text is no TOML at this place, or none that is understood here. */
export class NotToml extends Error {
  override readonly name = "NotToml";
  readonly at: number;

  constructor(at: number) {
    super("the text is not understood");
    this.at = at;
  }
}

const SPACES = /[ \t]*/y;
const SPACES_AND_LINES = /(?:[ \t\r\n]|#[^\n]*)*/y;
const BARE_KEY = /[A-Za-z0-9_-]+/y;
const BARE_VALUE = /[^\s,\]}#"'][^\s,\]}#]*(?: \d{2}:[\d:.]+(?:Z|[+-]\d{2}:\d{2})?)?/y;
const STRINGS: readonly RegExp[] = [/"""(?:[^\\]|\\[\s\S])*?"{3,5}/y, /'''[\s\S]*?'{3,5}/y, /"(?:[^"\\\n]|\\.)*"/y, /'[^'\n]*'/y];
const LINE_END = /[ \t]*(?:#[^\n]*)?(?:\r?\n|$)/y;

/** Every statement of a file, in order. */
export function statements(text: string): Statement[] {
  let at = text.startsWith("\ufeff") ? 1 : 0;
  const take = (pattern: RegExp): string | undefined => {
    pattern.lastIndex = at;
    const found = pattern.exec(text)?.[0];
    if (found !== undefined) at += found.length;
    return found;
  };
  const expect = (word: string): void => {
    if (!text.startsWith(word, at)) throw new NotToml(at);
    at += word.length;
  };
  const string = (): string | undefined => STRINGS.reduce<string | undefined>((found, pattern) => found ?? take(pattern), undefined);
  const key = (): string[] => {
    const path: string[] = [];
    do {
      take(SPACES);
      const start = at;
      const quoted = text[at] === '"' || text[at] === "'" ? string() : undefined;
      const name = quoted === undefined ? take(BARE_KEY) : quoted.startsWith("'") ? quoted.slice(1, -1) : unquoted(quoted);
      if (name === undefined) throw new NotToml(start);
      path.push(name);
      take(SPACES);
    } while (text[at] === "." && ++at);
    return path;
  };
  const value = (): void => {
    const [open] = text[at] ?? "";
    if (open === "[") {
      at++;
      for (take(SPACES_AND_LINES); text[at] !== "]"; take(SPACES_AND_LINES)) {
        value();
        take(SPACES_AND_LINES);
        if (text[at] !== "]") expect(",");
      }
      at++;
    } else if (open === "{") {
      at++;
      for (take(SPACES_AND_LINES); text[at] !== "}"; take(SPACES_AND_LINES)) {
        key();
        expect("=");
        take(SPACES);
        value();
        take(SPACES_AND_LINES);
        if (text[at] !== "}") expect(",");
      }
      at++;
    } else if (string() === undefined && take(BARE_VALUE) === undefined) throw new NotToml(at);
  };

  const found: Statement[] = [];
  let table: readonly string[] = [];
  for (take(SPACES_AND_LINES); at < text.length; take(SPACES_AND_LINES)) {
    const from = text.lastIndexOf("\n", at - 1) + 1;
    if (text[at] === "[") {
      const kind = text[at + 1] === "[" ? "list" : "table";
      at += kind === "list" ? 2 : 1;
      table = key();
      expect(kind === "list" ? "]]" : "]");
      const end = at;
      if (take(LINE_END) === undefined) throw new NotToml(at);
      found.push({ kind, path: table, from, to: at, value: [end, end], isClosed: false });
    } else {
      const path = [...table, ...key()];
      expect("=");
      take(SPACES);
      const start = at;
      value();
      const end = at;
      if (take(LINE_END) === undefined) throw new NotToml(at);
      found.push({ kind: "value", path, from, to: at, value: [start, end], isClosed: text[start] === "{" });
    }
  }
  return found;
}

function unquoted(quoted: string): string {
  try {
    return (Bun.TOML.parse(`x = ${quoted}`) as { x: string }).x;
  } catch {
    return quoted;
  }
}

/** JSON strings are strings of TOML, except that DEL may not stand in one. */
export const quote = (text: string): string => JSON.stringify(text).replaceAll("\u007f", "\\u007f");

/** A value as one line of TOML. */
export function literal(value: unknown): string {
  if (typeof value === "string") return quote(value);
  if (Array.isArray(value)) return `[${value.map(literal).join(", ")}]`;
  if (typeof value === "object" && value !== null) return `{ ${Object.entries(value).map(([key, inner]) => `${/^[A-Za-z0-9_-]+$/.test(key) ? key : quote(key)} = ${literal(inner)}`).join(", ")} }`;
  return String(value);
}

/** What to write: roles that get another value, and whole new entries of `[models]`. */
export interface Edit {
  readonly roles: Readonly<Record<string, string>>;
  readonly models: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

const startsWith = (path: readonly string[], start: readonly string[]): boolean => start.every((name, at) => path[at] === name);

/**
 * The text with the edit, or `undefined` where a person has to do it: a table in braces cannot get another line. Whoever
 * calls it parses the result and compares.
 */
export function edited(text: string, { roles, models }: Edit): string | undefined {
  let all: Statement[];
  try {
    all = statements(text);
  } catch (error) {
    if (error instanceof NotToml) return undefined;
    throw error;
  }
  const lineEnd = /\r\n/.test(text) && !/[^\r]\n/.test(text) ? "\r\n" : "\n";
  const lines = (...of: string[]): string => of.map((line) => `${line}${lineEnd}`).join("");
  const pieces: { from: number; to: number; put: string }[] = [];
  const insert = (at: number, put: string): void => {
    // The last line of a file may have no line end.
    const isOpen = at === text.length && text !== "" && !text.endsWith("\n");
    pieces.push({ from: at, to: at, put: isOpen ? `${lineEnd}${put}` : put });
  };
  if (all.some(({ kind, path, isClosed }) => (isClosed || kind === "list") && path.length === 1 && (path[0] === "roles" || path[0] === "models"))) return undefined;

  const added: string[] = [];
  for (const [role, name] of Object.entries(roles)) {
    const there = all.filter(({ kind, path }) => kind === "value" && path.length === 2 && startsWith(path, ["roles", role]));
    if (there.length > 1) return undefined;
    const [statement] = there;
    if (statement) pieces.push({ from: statement.value[0], to: statement.value[1], put: quote(name) });
    else added.push(`${role} = ${quote(name)}`);
  }
  const entries = Object.entries(models).map(([name, entry]) => [`[models.${name}]`, ...Object.entries(entry).map(([key, value]) => `${key} = ${literal(value)}`)]);

  const headers = all.filter(({ kind, path }) => kind === "table" && path.length === 1 && path[0] === "roles");
  if (headers.length > 1) return undefined;
  const [header] = headers;
  const ofRoles = all.filter(({ kind, path }) => kind === "value" && path.length === 2 && path[0] === "roles");
  if (added.length > 0 && header) insert((ofRoles.at(-1) ?? header).to, lines(...added));
  // `roles.auditor = "x"` outside of a table: more of the same, in the same place.
  else if (added.length > 0 && ofRoles.length > 0) insert(ofRoles.at(-1)!.to, lines(...added.map((line) => `roles.${line}`)));

  if (entries.length > 0) {
    const last = all.findLastIndex(({ path }) => path[0] === "models");
    // Behind the last entry there is, or else before the roles, or else at the end. Never into a table: what follows has to be a header or nothing.
    const next = last === -1 ? undefined : all.findIndex(({ kind }, at) => at > last && kind !== "value");
    const isLoose = last !== -1 && all[last]!.kind === "value" && next !== last + 1 && last !== all.length - 1;
    const written = entries.map((entry) => lines(...entry));
    if (last !== -1 && !isLoose) insert(all[last]!.to, written.map((entry) => `${lineEnd}${entry}`).join(""));
    else if (header) insert(startOf(text, header.from), written.map((entry) => `${entry}${lineEnd}`).join(""));
    else insert(text.length, written.map((entry, at) => (at === 0 && text === "" ? entry : `${lineEnd}${entry}`)).join(""));
  }
  if (added.length > 0 && !header && ofRoles.length === 0) insert(text.length, `${text === "" && entries.length === 0 ? "" : lineEnd}${lines("[roles]", ...added)}`);

  // From the end to the beginning, so that no piece moves another one. Of two at one place the first stays first.
  return pieces.map((piece, order) => ({ ...piece, order })).sort((a, b) => b.from - a.from || b.order - a.order).reduce((result, { from, to, put }) => `${result.slice(0, from)}${put}${result.slice(to)}`, text);
}

/** Comments directly above a header belong to it. */
function startOf(text: string, header: number): number {
  let start = header;
  while (start > 0) {
    const above = text.lastIndexOf("\n", start - 2) + 1;
    if (!/^[ \t]*#/.test(text.slice(above, start))) break;
    start = above;
  }
  return start;
}

/** Line and column of a place, as an editor counts them. */
export function placeOf(text: string, at: number): string {
  const before = text.slice(0, at).split("\n");
  return `line ${before.length}, column ${[...before.at(-1)!].length + 1}`;
}

/** Where a text stops being TOML, or `undefined` if nobody can tell. `isToml` is the parser. */
export function brokenAt(text: string, isToml: (text: string) => boolean): number | undefined {
  let ends: number[];
  try {
    ends = [0, ...statements(text).map(({ to }) => to)];
  } catch (error) {
    if (!(error instanceof NotToml)) throw error;
    return error.at;
  }
  // Every beginning of a good text that ends with a statement is good.
  let [good, bad] = [0, ends.length];
  while (bad - good > 1) {
    const middle = (good + bad) >> 1;
    if (isToml(text.slice(0, ends[middle]))) good = middle;
    else bad = middle;
  }
  return bad === ends.length ? undefined : statements(text)[bad - 1]!.from;
}
