// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type XmlElement, XmlError, type XmlNode, parseXml, xmlChildren, xmlText } from "../../src/core/index.ts";
import { type Random, forAll } from "../support/random.ts";

const ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv='http://arxiv.org/schemas/atom'>
  <!-- a comment -->
  <entry>
    <id>http://arxiv.org/abs/2004.04906v3</id>
    <title>Dense Retrieval &amp; &lt;Questions&gt;
  for Open Domains</title>
    <author><name>A. Author</name></author>
    <arxiv:comment>This paper has been <![CDATA[<withdrawn>]]> &#x2014; see v2</arxiv:comment>
    <link href="http://arxiv.org/pdf/2004.04906v3?a=1&amp;b=2" rel="related"/>
  </entry>
</feed>
`;

describe("xml reader", () => {
  test("reads what arXiv sends", () => {
    const feed = parseXml(new TextEncoder().encode(ATOM));
    assert.equal(feed.name, "feed");
    assert.equal(feed.attributes.get("xmlns"), "http://www.w3.org/2005/Atom");
    const [entry] = xmlChildren(feed, "entry");
    assert.equal(xmlText(xmlChildren(entry!, "title")[0]!), "Dense Retrieval & <Questions>\n  for Open Domains");
    assert.equal(xmlText(xmlChildren(entry!, "arxiv:comment")[0]!), "This paper has been <withdrawn> — see v2");
    assert.equal(xmlChildren(entry!, "link")[0]!.attributes.get("href"), "http://arxiv.org/pdf/2004.04906v3?a=1&b=2");
    assert.deepEqual(xmlChildren(entry!).map((child) => child.name), ["id", "title", "author", "arxiv:comment", "link"]);
    assert.deepEqual(xmlChildren(feed, "missing"), []);
  });

  test("normalizes line ends and whitespace in attributes, but not written references", () => {
    const root = parseXml('<a b="x\r\ny&#10;z">1\r\n2\r3&#13;</a>');
    assert.equal(root.attributes.get("b"), "x y\nz");
    assert.equal(xmlText(root), "1\n2\n3\r");
  });

  test("text runs are joined across comments, references and CDATA", () => {
    assert.deepEqual(parseXml("<a>x&amp;<!--c--><![CDATA[y]]><?pi data?>z</a>").children, ["x&yz"]);
  });

  const refused: Record<string, string[]> = {
    "document types and custom entities": ['<!DOCTYPE a><a/>', '<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>', "<a>&nbsp;</a>", "<a>&constructor;</a>", "<a><!ELEMENT b ANY></a>"],
    "broken references": ["<a>&</a>", "<a>& b</a>", "<a>&amp</a>", "<a>&#0;</a>", "<a>&#xD800;</a>", "<a>&#x110000;</a>", "<a>&#1;</a>", "<a>&#;</a>", "<a>&#x;</a>", "<a>&#99999999999999999999;</a>", '<a b="&"/>'],
    "broken structure": ["", "  ", "text", "<a>", "</a>", "<a></b>", "<a/><b/>", "<a/>x", "x<a/>", "<a><b></a></b>", "<a", "<a b></a>", "<a b=c/>", '<a b="1"c="2"/>', '<a b="1" b="2"/>', '<a b="<"/>', "< a/>", "<1a/>", "<a>]]></a>", "<a/><![CDATA[x]]>"],
    "broken comments and instructions": ["<a><!-- x -- y --></a>", "<a><!-- x </a>", "<a><?xml version='1.0'?></a>", "<a><?pi </a>", "<a><![CDATA[x</a>"],
    "other encodings and versions": ['<?xml version="1.1"?><a/>', '<?xml version="1.0" encoding="ISO-8859-1"?><a/>', ' <?xml version="1.0"?><a/>'],
    "characters XML forbids": ["<a>\u0000</a>", "<a>\u0008</a>", "<a>\uffff</a>", "<a>\ud800</a>"],
  };
  for (const [what, inputs] of Object.entries(refused)) {
    test(`refuses ${what}`, () => {
      for (const input of inputs) assert.throws(() => parseXml(input), XmlError, JSON.stringify(input));
    });
  }

  test("refuses bytes that are not UTF-8 and accepts a BOM", () => {
    assert.throws(() => parseXml(Uint8Array.of(0x3c, 0x61, 0x3e, 0xff, 0x3c, 0x2f, 0x61, 0x3e)), XmlError);
    assert.equal(parseXml(new TextEncoder().encode("\ufeff<a/>")).name, "a");
  });

  test("enforces the limits on depth and size", () => {
    const nested = (depth: number) => "<a>".repeat(depth) + "</a>".repeat(depth);
    assert.equal(parseXml(nested(100)).name, "a");
    assert.throws(() => parseXml(nested(101)), XmlError);
    assert.throws(() => parseXml(nested(200_000)), XmlError);
    assert.throws(() => parseXml("<a>12345</a>", { maxBytes: 11 }), XmlError);
    assert.throws(() => parseXml(new TextEncoder().encode("<a>é</a>"), { maxBytes: 8 }), XmlError);
  });

  test("property: a written tree reads back the same", () => forAll(300, (random) => {
    const tree = randomElement(random, 4);
    assert.deepEqual(parseXml(write(tree)), tree);
  }));

  test("property: damaged input is refused or read, never crashes and never hangs", () => forAll(1500, (random) => {
    const chars = [...ATOM];
    for (let i = random.int(1, 4); i > 0; i--) chars.splice(random.int(0, chars.length), random.int(0, 3), random.pick(["<", ">", "&", '"', "/", "]]>", "<!--", "<?", "x", ""]));
    try {
      parseXml(chars.join(""));
    } catch (error) {
      assert.ok(error instanceof XmlError, String(error));
    }
  }));

  test("scanning stays linear on hostile input", () => {
    const size = 200_000;
    const started = performance.now();
    for (const input of [`<a>${"&amp;".repeat(size)}</a>`, `<a ${'b="'.repeat(size)}`, `<a>${"<".repeat(size)}`, `<a${" ".repeat(size)}b`, `<a>${"<b/>".repeat(size)}</a>`, `<a>${"]]".repeat(size)}</a>`]) {
      try { parseXml(input); } catch (error) { assert.ok(error instanceof XmlError); }
    }
    assert.ok(performance.now() - started < 10_000);
  });
});

function randomElement(random: Random, depth: number): XmlElement {
  const children: XmlNode[] = [];
  for (let i = random.int(0, depth ? 4 : 0); i > 0; i--) {
    if (random.next() < 0.5) children.push(randomElement(random, depth - 1));
    else if (typeof children.at(-1) !== "string") children.push(randomText(random) || "t");
  }
  return { name: random.pick(["a", "dc:title", "x-1", "_é"]), attributes: new Map(["k", "xml:lang", "z.9"].slice(random.int(0, 3)).map((key) => [key, randomText(random)])), children };
}
const randomText = (random: Random) => Array.from({ length: random.int(0, 6) }, () => random.pick(["a", "&", "<", ">", '"', "'", "\n", "\t", "\r", "é", "😀", "]]>", " "])).join("");
const escape = (text: string) => text.replace(/[&<>"'\n\t\r]/g, (char) => `&#${char.codePointAt(0)};`);
const write = (element: XmlElement): string =>
  `<${element.name}${[...element.attributes].map(([key, value]) => ` ${key}="${escape(value)}"`).join("")}>${element.children.map((child) => (typeof child === "string" ? escape(child) : write(child))).join("")}</${element.name}>`;
