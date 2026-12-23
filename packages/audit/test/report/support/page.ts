// SPDX-License-Identifier: AGPL-3.0-only

// A reader of `report.html` that knows less HTML than a browser and forgives nothing: whatever a browser would have to
// repair or guess is an error here. So what the tests see is what every browser builds.

export interface Element { readonly tag: string; readonly attributes: ReadonlyMap<string, string>; readonly parent: Element | null; readonly children: (Element | string)[] }

const EMPTY = new Set(["meta", "br", "link", "hr"]);
const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: "\"", "#39": "'" };
/** What a browser closes by itself if one of these begins inside of a paragraph. */
const BLOCKS = new Set("address article aside blockquote details div dl fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr main nav ol p pre section table ul".split(" "));

function unescape(text: string): string {
  return text.replaceAll(/&([^;&\s]*;?)/g, (_, name: string) => {
    const found = name.endsWith(";") ? ENTITIES[name.slice(0, -1)] : undefined;
    if (found === undefined) throw new Error(`a bare & or an unknown entity: &${name}`);
    return found;
  });
}

export function parsePage(source: string): Element {
  const root: Element = { tag: "", attributes: new Map(), parent: null, children: [] };
  let [open, rest] = [root, source];
  if (!rest.startsWith("<!doctype html>\n")) throw new Error("no doctype");
  rest = rest.slice("<!doctype html>\n".length);
  while (rest !== "") {
    const text = /^[^<]+/.exec(rest)?.[0];
    if (text !== undefined) {
      if (text.includes(">")) throw new Error(`a bare > in ${JSON.stringify(text.slice(0, 80))}`);
      open.children.push(unescape(text));
      rest = rest.slice(text.length);
      continue;
    }
    const tag = /^<(\/?)([a-z][a-z0-9]*)((?: [a-z][a-z-]*(?:="[^"<>]*")?)*)>/.exec(rest);
    if (!tag) throw new Error(`no tag: ${JSON.stringify(rest.slice(0, 80))}`);
    const [whole, closes, name, given] = tag as unknown as [string, string, string, string];
    rest = rest.slice(whole.length);
    if (closes) {
      if (open.tag !== name || given !== "" || !open.parent) throw new Error(`</${name}> closes <${open.tag}>`);
      open = open.parent;
      continue;
    }
    for (let at: Element | null = open; at; at = at.parent) if (at.tag === "p" && BLOCKS.has(name)) throw new Error(`<${name}> inside of <p>`);
    const attributes = new Map<string, string>();
    for (const [, key, value = ""] of given.matchAll(/ ([a-z-]+)(?:="([^"]*)")?/g)) {
      if (attributes.has(key!)) throw new Error(`${key} twice`);
      attributes.set(key!, unescape(value));
    }
    const element: Element = { tag: name, attributes, parent: open, children: [] };
    open.children.push(element);
    if (EMPTY.has(name)) continue;
    if (name === "style") {
      const end = rest.indexOf("</style>");
      element.children.push(rest.slice(0, end));
      rest = rest.slice(end + "</style>".length);
    } else open = element;
  }
  if (open !== root) throw new Error(`<${open.tag}> stays open`);
  return root;
}

export function* descendants(element: Element): Generator<Element> {
  for (const child of element.children) if (typeof child !== "string") {
    yield child;
    yield* descendants(child);
  }
}
/** Pieces of text with the element that holds them. */
export function* texts(element: Element): Generator<{ text: string; in: Element }> {
  for (const child of element.children) {
    if (typeof child === "string") yield { text: child, in: element };
    else if (child.tag !== "style") yield* texts(child);
  }
}
export const textOf = (element: Element): string => [...texts(element)].map(({ text }) => text).join("");
export const hasClass = (element: Element, name: string): boolean => (element.attributes.get("class") ?? "").split(" ").includes(name);
export const isInside = (element: Element | null, name: string): boolean => { for (let at = element; at; at = at.parent) if (hasClass(at, name)) return true; return false; };
export const byClass = (root: Element, name: string): Element[] => [...descendants(root)].filter((element) => hasClass(element, name));
export const byTag = (root: Element, tag: string): Element[] => [...descendants(root)].filter((element) => element.tag === tag);
export const byId = (root: Element, id: string): Element => {
  const found = [...descendants(root)].find((element) => element.attributes.get("id") === id);
  if (!found) throw new Error(`nothing has the ID ${id}`);
  return found;
};
/** On one line, with a space where a reader sees another cell. */
export const plain = (element: Element): string => {
  const read = ({ children }: Element): string => children.map((child) => (typeof child === "string" ? child : child.tag === "style" ? "" : /^(?:t[dh]|d[dt])$/.test(child.tag) ? ` ${read(child)} ` : read(child))).join("");
  return read(element).replaceAll(/\s+/g, " ").trim();
};
