// SPDX-License-Identifier: AGPL-3.0-only

// Strict reader for the XML subset registries send (arXiv Atom, OAI-PMH, JATS fragments).
// `verify` derives retraction and version statuses from these responses, so the reader is part
// of the trusted base: what it does not understand is an error and never a guess.
// Names keep their prefixes; namespaces are not resolved.

export interface XmlElement {
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  /** Adjacent text, references and CDATA form one string; comments and instructions are dropped. */
  readonly children: readonly XmlNode[];
}
export type XmlNode = XmlElement | string;

export interface XmlLimits {
  maxBytes: number;
  maxDepth: number;
}
const DEFAULT_LIMITS: XmlLimits = { maxBytes: 20_000_000, maxDepth: 100 };

export class XmlError extends Error {
  constructor(problem: string, offset?: number) {
    super(offset === undefined ? `XML: ${problem}` : `XML: ${problem} at character ${offset}`);
    this.name = "XmlError";
  }
}

const START = ":A-Z_a-z\\u{C0}-\\u{D6}\\u{D8}-\\u{F6}\\u{F8}-\\u{2FF}\\u{370}-\\u{37D}\\u{37F}-\\u{1FFF}\\u{200C}\\u{200D}\\u{2070}-\\u{218F}\\u{2C00}-\\u{2FEF}\\u{3001}-\\u{D7FF}\\u{F900}-\\u{FDCF}\\u{FDF0}-\\u{FFFD}\\u{10000}-\\u{EFFFF}";
const NAME = `[${START}][${START}\\-.0-9\\u{B7}\\u{300}-\\u{36F}\\u{203F}\\u{2040}]*`;
const OPEN_TAG = new RegExp(`<(${NAME})`, "uy");
const ATTRIBUTE = new RegExp(`[ \\t\\n]+(${NAME})[ \\t\\n]*=[ \\t\\n]*(?:"([^"<]*)"|'([^'<]*)')`, "uy");
const TAG_END = /[ \t\n]*(\/?)>/uy;
const CLOSE_TAG = new RegExp(`</(${NAME})[ \\t\\n]*>`, "uy");
const INSTRUCTION = new RegExp(`<\\?(${NAME})`, "uy");
const DECLARATION = /^<\?xml[ \t\n]+version[ \t\n]*=[ \t\n]*(["'])1\.0\1(?:[ \t\n]+encoding[ \t\n]*=[ \t\n]*(["'])([A-Za-z0-9._-]+)\2)?(?:[ \t\n]+standalone[ \t\n]*=[ \t\n]*(["'])(?:yes|no)\4)?[ \t\n]*\?>/;
const FORBIDDEN = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/u;
const ENTITIES = new Map([["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"]]);

interface OpenElement extends XmlElement {
  readonly children: XmlNode[];
}

export function parseXml(input: Uint8Array | string, limits: Partial<XmlLimits> = {}): XmlElement {
  const { maxBytes, maxDepth } = { ...DEFAULT_LIMITS, ...limits };
  if (input.length > maxBytes) throw new XmlError(`larger than ${maxBytes} bytes`);
  const text = decode(input).replace(/\r\n?/g, "\n");
  const forbidden = FORBIDDEN.exec(text);
  if (forbidden) throw new XmlError("forbidden character", forbidden.index);

  let position = 0;
  const fail = (problem: string): never => { throw new XmlError(problem, position); };
  const match = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = position;
    const found = pattern.exec(text);
    if (found) position = pattern.lastIndex;
    return found;
  };
  /** Content between the current position plus `skip` and the next `end`; moves behind it. */
  const until = (end: string, skip: number): string => {
    const at = text.indexOf(end, position + skip);
    if (at < 0) fail(`missing ${end}`);
    const content = text.slice(position + skip, at);
    position = at + end.length;
    return content;
  };

  const declaration = DECLARATION.exec(text);
  if (declaration) {
    if ((declaration[3] ?? "utf-8").toLowerCase() !== "utf-8") fail(`encoding ${declaration[3]} is not supported`);
    position = declaration[0].length;
  }

  let root: OpenElement | undefined;
  const stack: OpenElement[] = [];
  const addText = (content: string) => {
    const children = stack.at(-1)?.children ?? fail("text outside the root element");
    if (content === "") return;
    if (typeof children.at(-1) === "string") children[children.length - 1] += content;
    else children.push(content);
  };

  while (position < text.length) {
    if (text[position] !== "<") {
      const next = text.indexOf("<", position);
      const raw = text.slice(position, next < 0 ? text.length : next);
      if (stack.length > 0) {
        if (raw.includes("]]>")) fail("]]> in text");
        addText(resolveReferences(raw, position));
      } else if (/[^ \t\n]/.test(raw)) {
        fail("text outside the root element");
      }
      position += raw.length;
    } else if (text.startsWith("<!--", position)) {
      if (until("-->", 4).includes("--")) fail("-- inside a comment");
    } else if (text.startsWith("<![CDATA[", position)) {
      addText(until("]]>", 9));
    } else if (text.startsWith("<!", position)) {
      fail("document type declarations are not allowed");
    } else if (text.startsWith("<?", position)) {
      const target = match(INSTRUCTION)?.[1] ?? fail("malformed instruction");
      if (target.toLowerCase() === "xml") fail("unsupported or misplaced XML declaration");
      until("?>", 0);
    } else if (text.startsWith("</", position)) {
      const name = match(CLOSE_TAG)?.[1] ?? fail("malformed end tag");
      if (stack.pop()?.name !== name) fail(`unexpected </${name}>`);
    } else {
      const name = match(OPEN_TAG)?.[1] ?? fail("malformed tag");
      const attributes = new Map<string, string>();
      for (let found = match(ATTRIBUTE); found; found = match(ATTRIBUTE)) {
        const [, key, double, single] = found;
        if (attributes.has(key!)) fail(`repeated attribute ${key}`);
        attributes.set(key!, resolveReferences((double ?? single)!.replace(/[\t\n]/g, " "), position));
      }
      const end = match(TAG_END) ?? fail(`malformed tag <${name}>`);
      const element: OpenElement = { name, attributes, children: [] };
      const parent = stack.at(-1);
      if (parent) parent.children.push(element);
      else if (root) fail("second root element");
      else root = element;
      if (end[1] === "") {
        if (stack.push(element) > maxDepth) fail(`nested deeper than ${maxDepth} levels`);
      }
    }
  }
  if (stack.length > 0) fail(`<${stack.at(-1)!.name}> is not closed`);
  return root ?? fail("no root element");
}

function decode(input: Uint8Array | string): string {
  if (typeof input === "string") {
    if (!input.isWellFormed()) throw new XmlError("lone surrogate");
    return input;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(input);
  } catch {
    throw new XmlError("not valid UTF-8");
  }
}

function resolveReferences(raw: string, position: number): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(/&([^;&]*)(;?)/g, (whole, body: string, end: string) => {
    const [, hex, decimal] = /^#(?:x([0-9A-Fa-f]{1,6})|([0-9]{1,7}))$/.exec(body) ?? [];
    const code = hex ? Number.parseInt(hex, 16) : decimal ? Number.parseInt(decimal, 10) : undefined;
    const value = code === undefined ? ENTITIES.get(body) : code <= 0x10ffff ? String.fromCodePoint(code) : undefined;
    if (end === "" || value === undefined || FORBIDDEN.test(value)) throw new XmlError(`invalid reference ${whole.slice(0, 20)}`, position);
    return value;
  });
}

export function xmlChildren(element: XmlElement, name?: string): XmlElement[] {
  return element.children.filter((child): child is XmlElement => typeof child !== "string" && (name === undefined || child.name === name));
}

/** All text below an element, in document order. */
export function xmlText(element: XmlElement): string {
  return element.children.map((child) => (typeof child === "string" ? child : xmlText(child))).join("");
}
