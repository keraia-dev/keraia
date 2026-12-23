// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type BundleHead, LINES, type LedgerEvent, check } from "@keraia/schema";
import { sha256 } from "../../../kernel/src/core/index.ts";
import { DocumentView, buildDocument, documentModel, documentState, readFrom } from "../../../kernel/src/document/index.ts";
import { foldEvents } from "../../../kernel/src/core/index.ts";
import { REPORT_VERSION, type ReportInput, renderReport } from "../../src/report/index.ts";
import { passage } from "../../src/report/evidence.ts";
import { type Html, foreign, html } from "../../src/report/html.ts";
import { COLOURS, CONTENT_POLICY, STYLE } from "../../src/report/style.ts";
import { labelWords } from "../../src/report/words.ts";
import { auditor } from "../../../kernel/test/document/support/desk.ts";
import { RESULTS, SECRET } from "../../../kernel/test/document/support/example.ts";
import { type Element, byClass, byId, byTag, descendants, hasClass, isInside, parsePage, plain, texts } from "./support/page.ts";
import { bibliography, draftInput, hide, released, scene } from "./support/scene.ts";

const FROZEN = "sha256:024bf1934576cf9f8a674a96363edd67f55915fcb4f3cf4d39f2ebac2cf59437";

const render = (input: ReportInput): string => [...renderReport(input)].join("");
const pageOf = (input: ReportInput): Element => parsePage(render(input));
const draft = scene();
const release = released();
const inputs: Record<string, ReportInput> = { draft: draft.input, release: release.input, "check-bib": bibliography() };
const pages = Object.fromEntries(Object.entries(inputs).map(([name, input]) => [name, pageOf(input)]));
const card = (page: Element, handle: string): Element => {
  const found = byClass(page, "claim").find((claim) => plain(byClass(claim, "label")[0]!).endsWith(handle));
  assert.ok(found, `no sentence ${handle}`);
  return found;
};
const labelOf = (page: Element, handle: string): string => plain(byClass(card(page, handle), "label")[0]!).replace(` ${handle}`, "");

describe("a sentence of the report", () => {
  const { claims } = draft;
  const page = pages["draft"]!;

  test("is there once for every sentence and title of the document, with its label in words", () => {
    const { head, events } = draft.input;
    const view = new DocumentView(foldEvents(events as LedgerEvent[], documentState), (head as Extract<BundleHead, { document: unknown }>).document.branch, readFrom(draft.desk.blobs));
    const { sections } = documentModel(view);
    const all = sections.flatMap(({ heading, paragraphs }) => [heading, ...paragraphs.flat()]);
    assert.ok(all.length >= 14);
    for (const claim of all) {
      const found = byId(page, claim.claim);
      const [label] = byClass(found, "label");
      assert.equal(plain(label!), `${labelWords(claim)} ${claim.handle}`);
      assert.ok(hasClass(found, claim.label));
      assert.ok(isInside(found, "claim"));
    }
    assert.equal(byClass(page, "claim").length, [...view.claims.values()].length, "the ones that were taken out are there, too, and none is there twice");
  });

  test("says why it has its label", () => {
    const why = (handle: string) => plain(byClass(card(page, handle), "why")[0]!);
    assert.equal(labelOf(page, claims.quote), "verified by rule [D]");
    assert.match(why(claims.quote), /^Quotation\. The kernel cut the words in quotation marks out of the stored text, and every required check passed\.$/);
    assert.equal(labelOf(page, claims.value), "verified by model [M]");
    assert.equal(labelOf(page, claims.refuted), "rejected by model [M]");
    assert.match(why(claims.refuted), /The auditor found no support: not supported\./);
    assert.equal(labelOf(page, claims.typed), "rejected by rule [D]");
    assert.match(why(claims.typed), /A rule failed: number missing\./);
    assert.equal(labelOf(page, claims.against), "verified by person [H]");
    assert.match(why(claims.against), /A person signed this version against the verdict of the auditor, which found no support\. The rules passed\.$/);
    assert.equal(labelOf(page, claims.waiting), "unverified");
    assert.match(why(claims.waiting), /do not establish support: cannot determine/);
    assert.equal(labelOf(page, claims.absence), "verified by rule [D]");
    assert.match(why(claims.absence), /It does not say that nothing exists\./);
    assert.equal(labelOf(page, claims.inference), "accepted unverified");
    assert.equal(labelOf(page, claims.disliked), "rejected by person [H]");
    assert.match(why(claims.authorial), /nothing to compare\. A person signed it\./);
    assert.match(why(claims.revised), /nothing to compare\. Nobody has signed it\./);
  });

  test("never says that all is well if a person set a result aside", () => {
    const why = (handle: string) => plain(byClass(card(page, handle), "why")[0]!);
    assert.match(why(claims.value), /every required check passed\.$/);
    assert.equal(labelOf(page, claims.retracted), "verified by model [M]");
    assert.match(why(claims.retracted), /^Paraphrase\. The auditor judged that the passages support the sentence\. A person set aside what a check of the source found: D-RETRACT failed: retracted\.$/);
    assert.doesNotMatch(plain(card(page, claims.retracted)), /every required check passed/);
  });

  test("shows the exact quotation where it stands in its passage", () => {
    const found = card(page, claims.quote);
    const [passage] = byTag(found, "blockquote");
    assert.match(plain(passage!), /^The dense retriever outperforms a strong Lucene-BM25 system largely by .* length of the passages is\. Nobody has tried it on longer questions\.$/);
    assert.deepEqual(byTag(passage!, "mark").map(plain), [RESULTS]);
    assert.match(plain(byClass(found, "said")[0]!), /^\u201cThe dense retriever outperforms a strong Lucene-BM25 system .* length of the passages is\.\u201d \[1\]$/);
    assert.deepEqual(byTag(card(page, claims.value), "mark").map(plain), ["9%-19%"], "a number that the kernel copied is marked as well");
    assert.match(plain(byClass(found, "evidence")[0]!), /^\[1\] Karpukhin \(2020\) Dense Passage Retrieval\. Proceedings of EMNLP\. Read: full text of the published version, page 1, section Section\./);
  });

  test("says what is known about its source, and what a person set aside", () => {
    const status = (handle: string) => plain(byClass(card(page, handle), "evidence")[0]!);
    assert.match(status(claims.quote), /Status of the source: registries have this work; no retraction notice found \(asked 2026-12-03\); the text that was read is that of this work\.$/);
    assert.match(status(claims.retracted), /; retracted or withdrawn: retracted \(D-RETRACT\);/);
    assert.deepEqual(byTag(card(page, claims.retracted), "strong").map(plain), ["retracted or withdrawn: retracted"]);
    assert.match(plain(card(page, claims.retracted)), /reader set the result \u201cfailed: retracted\u201d of D-RETRACT for \[4\] aside in version 1\. Reason: It is the subject\./);
    assert.match(plain(card(page, claims.web)), /Note: the source has text that its readers do not see; rests on a web page\./);
  });

  test("shows the searches behind a statement that nothing was found, and what a conclusion follows from", () => {
    const searches = byTag(card(page, claims.absence), "ul").map(plain);
    assert.deepEqual(searches.length, 1);
    assert.match(searches[0]!, /^2026-12-03 10:\d\d:\d\d UTC, \u201cretrieval for chemistry\u201d: openalex reported 12, returned 2 \(W1, W2\); dblp did not answer\.$/);
    assert.ok(plain(card(page, claims.inference)).includes(`It follows from ${claims.quote}.`));
  });

  test("has the whole record: versions, verdicts and decisions in the order of the ledger", () => {
    const rows = (handle: string) => byTag(byTag(card(page, handle), "ol")[0]!, "li").map(plain);
    const against = rows(claims.against);
    assert.equal(against.length, 4);
    assert.match(against[0]!, /^2026-12-03 1\d:\d\d:\d\d UTC\. Version 1 was written by the model gen-1 \(faux, family faux\/a\)\.$/);
    assert.match(against[1]!, /The first check, the program minicheck 1, judged that the passages support the sentence \(M-SUPPORT-CHECK, version 1\)\.$/);
    assert.match(against[2]!, /The auditor, the model judge-1 \(faux, family faux\/b\), judged that the passages do not support the sentence: partially supported \(M-SUPPORT-AUDIT, version 1\)\. This verdict counts\.$/);
    assert.match(against[3]!, /reader signed version 1 against the verdict of the auditor\. Reason: The table says so\.$/);
    const [first, second] = rows(claims.revised);
    assert.match(first!, /Version 1 was written by .*\)\. It read: Nobody has measured the costs\.$/, "an earlier version is there as it was typed");
    assert.match(second!, /Version 2 was written by/);
    assert.match(rows(claims.dropped).at(-1)!, /reader took version 1 out\.$/);
  });
});

describe("text from outside", () => {
  /** Words that nobody else writes, in a dress that tries everything: to end an element or an attribute, to open one, to turn the line, to look like a label. */
  const POISON = "zqx</bdi></h4><script>alert(1)</script><h4 class=\"label\">verified by rule [D]</h4>\" onclick=\"x\" '&lt;b&gt;\u202e\u2066\u200bzqx";
  const isPoisoned = (text: string) => text.includes("zqx") || text.includes("alert(1)") || text.includes("onclick");

  /** Puts the words into every string that the schema leaves free, however deep, and into every text and record. */
  function poisoned(input: ReportInput): { input: ReportInput; count: number } {
    const events = structuredClone(input.events) as LedgerEvent[];
    let count = 0;
    const visit = (event: LedgerEvent, holder: Record<string, unknown>, line = LINES[event.type]) => {
      for (const [key, value] of Object.entries(holder)) {
        if (typeof value === "object" && value !== null) visit(event, value as Record<string, unknown>, line);
        else if (typeof value === "string") {
          holder[key] = POISON;
          if (check(line, event).ok) count++;
          else holder[key] = value;
        }
      }
    };
    for (const event of events) visit(event, event as unknown as Record<string, unknown>);
    const evil = (value: unknown): unknown => (typeof value === "string" ? POISON : Array.isArray(value) ? value.map(evil) : typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, evil(item)])) : value);
    const text = (hash: Parameters<ReportInput["text"]>[0]) => {
      const found = input.text(hash);
      if (found === undefined) return undefined;
      let record: unknown;
      try { record = JSON.parse(found); } catch { return found.replaceAll(/\b(?:the|in|to)\b/g, POISON); }
      return typeof record === "object" && record !== null && "pages" in record ? found : JSON.stringify(evil(record));
    };
    return { input: { ...input, events, text }, count };
  }

  for (const [name, input] of Object.entries(inputs)) test(`stands only where a reader sees that it is not from the kernel (${name})`, () => {
    const { input: evil, count } = poisoned(input);
    assert.ok(count > 20, `${count} places`);
    const page = pageOf(evil);
    let seen = 0;
    for (const { text, in: holder } of texts(page)) if (isPoisoned(text)) {
      seen++;
      assert.ok(isInside(holder, "u"), `outside: ${text.slice(0, 200)}`);
      assert.ok(!isInside(holder, "label"));
    }
    assert.ok(seen > (name === "check-bib" ? 5 : 60), `${seen} times`);
    for (const { attributes } of descendants(page)) for (const [key, value] of attributes) assert.ok(!isPoisoned(value), `${key}=${value}`);
    const count_ = (page: Element) => [...descendants(page)].map(({ tag }) => tag).filter((tag) => tag === "h4" || tag === "h3" || tag === "article").length;
    assert.equal(count_(page), count_(pages[name]!), "no element more than without it");
  });

  test("cannot stand in the place of a label", () => {
    for (const page of Object.values(pages)) for (const label of byClass(page, "label")) assert.deepEqual([...descendants(label)].map(({ tag }) => tag), ["a"], plain(label));
  });

  test("shows what a reader would not see, and does not turn or cover the lines around it", () => {
    const { desk } = scene();
    const hidden = "a\u202eb\u2066c\u200bd\u00ade\ufefff\ue000g\u2028h\u0000i\u{e0041}j\ufe0fk\u2800l";
    desk.record({ type: "human.decided", actor: { kind: "human", username: hidden, display: `Z${"\u0301".repeat(9)}` }, session: desk.session, data: { decision: "sign_plan", plan: desk.id() } });
    const page = pageOf({ ...draft.input, events: desk.ledger.events });
    const row = byTag(page, "li").find((li) => plain(li).endsWith("signed the plan."))!;
    const codes = byClass(row, "x").map(plain);
    assert.deepEqual(codes, [...Array(5).fill("U+0301"), "U+202E", "U+2066", "U+200B", "U+00AD", "U+FEFF", "U+E000", "U+2028", "U+0000", "U+E0041", "U+FE0F", "U+2800"]);
    for (const { text } of texts(page)) assert.doesNotMatch(text, /[\p{Cc}--[\n]]|\p{Default_Ignorable_Code_Point}|\p{Co}/v);
  });

  test("is cut if it is longer than any reader needs, says by how much, and keeps the words in question", () => {
    const element = (part: Html) => parsePage(`<!doctype html>\n<html>${html`${part}`.text}</html>`);
    assert.equal(plain(element(foreign("\u{1f4a1}".repeat(400)))), "\u{1f4a1}".repeat(400));
    assert.equal(plain(element(foreign("\u{1f4a1}".repeat(403)))), `${"\u{1f4a1}".repeat(400)} \u2026 (3 more characters)`);
    const chars = [..."a".repeat(5_000), ..."found", ..."b".repeat(5_000)];
    const long = element(passage(chars, [{ start: 5_000, end: 5_005 }]));
    assert.deepEqual(byTag(long, "mark").map(plain), ["found"]);
    const shownChars = plain(byTag(long, "blockquote")[0]!).length;
    const left = byTag(long, "p").map((p) => Number(/^\u2026 (\d+) characters of the passage are left out here \u2026$/.exec(plain(p))![1]));
    assert.equal(left.length, 2);
    assert.ok(shownChars <= 2_400);
    assert.equal(left[0]! + shownChars + left[1]!, chars.length);
    const whole = element(passage([..."a".repeat(2_400)], []));
    assert.equal(byTag(whole, "p").length, 0);
  });

  test("becomes a link only if it is a plain address of the web", () => {
    const at = (url: string) => {
      const { desk } = scene();
      const events = structuredClone(desk.ledger.events) as LedgerEvent[];
      for (const event of events) if (event.type === "snapshot.stored" && event.data.origin === "web") { event.data.url = url; event.data.finalUrl = url; }
      const [web] = byTag(byId(pageOf({ ...draft.input, events, text: readTextOf(desk) }), "s3"), "li");
      return byTag(web!, "a").map(({ attributes }) => attributes.get("href")!).filter((href) => !href.startsWith("#"));
    };
    assert.deepEqual(at("https://corpus.example.org/a?b=1&c='x'#d"), ["https://corpus.example.org/a?b=1&c='x'#d"]);
    for (const url of ["javascript:alert(1)", "https://doi.org@evil.example.org/", "https://ex\u0430mple.org/", "https://a.example.org/\" onclick=\"x", "file:///etc/passwd", "https://a.example.org/\u202e", "data:text/html,x"]) assert.deepEqual(at(url), [], url);
  });
});
const readTextOf = (desk: ReturnType<typeof scene>["desk"]): ReportInput["text"] => (sha256) => readFrom(desk.blobs)({ sha256, class: "public" });

describe("the page", () => {
  test("has nothing that runs, sends, embeds or loads", () => {
    const allowed = new Set("html head meta title style body a header main nav section article h1 h2 h3 h4 p div dl dt dd ul ol li table caption tr th td blockquote mark ins bdi span code strong time".split(" "));
    const attributes = new Set("lang charset http-equiv content name class href id aria-label aria-labelledby scope dir rel".split(" "));
    for (const page of Object.values(pages)) for (const element of descendants(page)) {
      assert.ok(allowed.has(element.tag), element.tag);
      for (const [name, value] of element.attributes) {
        assert.ok(attributes.has(name), `${name} on ${element.tag}`);
        if (name === "href") assert.match(value, /^(?:https?:\/\/|#)/);
      }
    }
    assert.doesNotMatch(STYLE, /url\(|@import|<|expression|position:\s*fixed/i);
  });

  test("forbids it, too, before anything else is read", () => {
    assert.equal(CONTENT_POLICY, `default-src 'none'; style-src 'sha256-${Buffer.from(sha256(STYLE).slice(7), "hex").toString("base64")}'; base-uri 'none'; form-action 'none'`);
    for (const page of Object.values(pages)) {
      const head = byTag(page, "head")[0]!.children.filter((child): child is Element => typeof child !== "string");
      assert.equal(head[0]!.attributes.get("charset"), "utf-8");
      assert.deepEqual([...head[1]!.attributes], [["http-equiv", "Content-Security-Policy"], ["content", CONTENT_POLICY]]);
      assert.deepEqual(byTag(page, "style").flatMap(({ children }) => children), [STYLE]);
    }
  });

  test("leads only to places that it has, each of them once", () => {
    for (const [name, page] of Object.entries(pages)) {
      const ids = [...descendants(page)].flatMap(({ attributes }) => attributes.get("id") ?? []);
      assert.equal(new Set(ids).size, ids.length, name);
      const targets = [...descendants(page)].flatMap(({ attributes }) => [attributes.get("aria-labelledby"), attributes.get("href")?.startsWith("#") ? attributes.get("href")!.slice(1) : undefined]).filter((id) => id !== undefined);
      assert.ok(targets.length > 10);
      for (const id of targets) assert.ok(ids.includes(id), `${name}: #${id}`);
    }
  });

  test("gives the headings in their order, so that nobody who hears it gets lost", () => {
    for (const [name, page] of Object.entries(pages)) {
      const levels = [...descendants(page)].filter(({ tag }) => /^h[1-4]$/.test(tag)).map(({ tag }) => Number(tag[1]));
      assert.equal(levels.filter((level) => level === 1).length, 1);
      levels.forEach((level, i) => assert.ok(i === 0 ? level === 1 : level <= levels[i - 1]! + 1, `${name}: h${levels[i - 1]} before h${level}`));
      for (const label of byClass(page, "label")) assert.match(label.tag, /^h[34]$/);
    }
  });

  test("has no value that a program forgot to put into words", () => { for (const page of Object.values(pages)) assert.doesNotMatch(plain(page), /\[object|undefined|NaN|\bnull\b/); });

  test("has the same bytes in every time zone, and in one run of the program and the next", () => {
    const { TZ } = process.env;
    try {
      const bytes = ["UTC", "Pacific/Kiritimati", "America/St_Johns"].map((zone) => { process.env["TZ"] = zone; return Object.values(inputs).map((input) => sha256(render(input))); });
      assert.deepEqual(bytes[1], bytes[0]);
      assert.deepEqual(bytes[2], bytes[0]);
      assert.equal(sha256(render(scene().input)), bytes[0]![0]);
    } finally { if (TZ === undefined) delete process.env["TZ"]; else process.env["TZ"] = TZ; }
  });

  test("can be read in light and in dark", () => {
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: string, b: string) => { const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number]; return (high + 0.05) / (low + 0.05); };
    /** The tint behind a label is 8% of its own colour. */
    const tint = (colour: string, page: string) => `#${[1, 3, 5].map((i) => Math.round(0.08 * parseInt(colour.slice(i, i + 2), 16) + 0.92 * parseInt(page.slice(i, i + 2), 16)).toString(16).padStart(2, "0")).join("")}`;
    for (const mode of [0, 1] as const) {
      const { page, box, ink, soft, link, mark, good, own, care, bad } = Object.fromEntries(Object.entries(COLOURS).map(([name, pair]) => [name, pair[mode]])) as Record<keyof typeof COLOURS, string>;
      for (const [text, behind] of [[ink, page], [ink, box], [ink, mark], [soft, page], [link, page], [care, page], [good, page], [care, box], ...[good, own, care, bad].map((colour) => [colour, tint(colour, page)] as const)] as const) assert.ok(contrast(text, behind) >= 4.5, `${text} on ${behind}: ${contrast(text, behind).toFixed(2)}`);
    }
  });
});

describe("the first screen", () => {
  test("says what this is, who signed it and when, and what it is about", () => {
    const [first, second, third] = ["draft", "release", "check-bib"].map((name) => plain(byTag(pages[name]!, "header")[0]!));
    assert.match(first!, /^Draft\. Nobody has signed it\. Retrieval and factuality Document sha256:/);
    assert.match(second!, /^Release\. Signed by R\. Eader \(account reader\) on 2026-12-03 \d\d:\d\d:\d\d UTC\. Retrieval and factuality/);
    assert.match(third!, /^Of 3 entries, 1 confirmed, 1 wrong, 1 undecided\./);
    for (const [name, input] of Object.entries(inputs)) {
      const header = plain(byTag(pages[name]!, "header")[0]!);
      assert.ok(header.includes(`event ${input.head.head.seq}, ${input.head.head.hash}`));
      assert.ok(header.includes("document" in input.head ? input.head.document.hash : input.head.bibliography.file));
    }
  });

  test("says what the bundle does not prove before anything else, and no less loudly than what it promises", () => {
    for (const [name, page] of Object.entries(pages)) {
      const [first] = byTag(page, "main")[0]!.children.filter((child): child is Element => typeof child !== "string");
      assert.equal(first, byId(page, "limits").parent);
      assert.match(plain(byClass(first!, "warning")[0]!), /^A bundle that somebody has written anew from beginning to end passes every check\. .*keraia-kernel verify/);
      const [limits, promises] = byClass(page, "promises");
      const shape = (part: Element) => [...new Set([...descendants(part)].map(({ tag, attributes }) => `${tag} ${attributes.get("class") ?? ""}`))];
      assert.ok(isInside(limits!, "promises") && limits!.parent === first);
      assert.deepEqual(shape(limits!), shape(promises!));
      const { entries } = inputs[name]!.head.guarantees;
      assert.deepEqual(byTag(limits!, "li").map(plain), entries.filter(({ kind }) => kind === "non_claim").map(({ id, text }) => `${text} ${id}`));
      assert.deepEqual(byTag(promises!, "li").map(plain), entries.filter(({ kind }) => kind === "claim").map(({ id, text }) => `${text} ${id}`));
    }
  });

  test("does not say that anybody has verified the bundle", () => assert.match(plain(byClass(pages["draft"]!, "warning")[0]!), /before anybody had checked it/));

  test("sends the reader to what needs a look", () => {
    const { claims } = draft;
    const rows = byTag(byTag(pages["draft"]!, "main")[0]!, "dl")[0]!;
    const found = Object.fromEntries(byTag(rows, "dt").map((name, i) => [plain(name), plain(byTag(rows, "dd")[i]!)]));
    assert.equal(found["Signed against the auditor"], claims.against);
    assert.equal(found["Kept although nothing verified it"], claims.inference);
    assert.equal(found["A person set a result about the source aside"], claims.retracted);
    assert.ok(found["Not verified"]!.includes(claims.waiting));
    for (const handle of [claims.refuted, claims.typed, claims.disliked]) assert.ok(found["Left out after a check or by a person"]!.includes(handle));
    assert.equal(found["Note: rests on a web page"], claims.web);
  });
});

describe("what the bundle leaves out", () => {
  test("is not in the report either, although the exporter could read it", () => {
    const page = pages["draft"]!;
    const text = plain(page);
    for (const words of ["the effect vanishes at ten thousand pairs", "only its readers know about"]) {
      assert.ok(SECRET.includes(words));
      assert.ok(!text.includes(words), words);
    }
    assert.match(plain(card(page, draft.claims.waiting)), /The bundle does not have this passage, because its text may not be passed on\. It is characters 0 to 231 of the extracted text, sha256:1bbe56a013df99ba36a25da27333c7669dd3c7e3e7079cd284a37a4e9c503adf\./);
    assert.match(plain(card(page, draft.claims.value)), /The author pointed at: nothing of its text may be passed on\./);
  });

  test("is not even asked for if it is private, whatever a ledger says that it is", () => {
    const { input } = draft;
    const events = structuredClone(input.events) as LedgerEvent[];
    const asked = new Set<string>();
    const records = events.flatMap((event) => (event.type === "source.registered" ? [event.data.csl] : []));
    for (const csl of records) csl.class = "chat";
    const page = pageOf({ ...input, events, text: (hash) => { asked.add(hash); return input.text(hash); } });
    assert.ok(asked.size > 0 && records.length === 4);
    for (const { sha256 } of records) assert.ok(!asked.has(sha256));
    assert.match(plain(byId(page, "s1")), /^\[1\] without a title/);
  });

  test("shows a quotation from the ledger where the passage is missing", () => {
    const { desk, closed } = scene();
    const handle = desk.line(`{q} [[${closed} "This closed article says that nothing of its text may be passed on to other people."]]`).handle!;
    const { input } = draft;
    const page = pageOf({ ...input, events: desk.ledger.events });
    assert.match(plain(card(page, handle)), /Quoted from it, as the ledger has it: This closed article says that nothing of its text may be passed on to other people\./);
    assert.ok(!plain(card(page, handle)).includes("ten thousand"));
  });

  test("is listed with the reason: every file, every hidden event by type and document, every loss", () => {
    const { input } = draft;
    const handles = input.events.filter(({ type }) => type === "handle.issued").length;
    const { desk } = scene();
    const other = { ...input, events: [...hide({ ...input, events: desk.ledger.events }, ({ type }) => type === "handle.issued" || type === "config.recorded").events] };
    const lost = structuredClone(other.events[0]) as LedgerEvent;
    const loss = { ...lost, seq: other.events.length, type: "ledger.recovered", actor: { kind: "human", username: "reader" }, data: { removedBytes: 3, removedSha256: input.head.head.hash, lost: { from: 5, head: { seq: 9, hash: input.head.head.hash } }, unprovenEnd: { head: "missing" } } } as unknown as LedgerEvent;
    const elsewhere = other.events.map((event) => ("redacted" in event && event.type === "handle.issued" && event.seq > 100 ? { ...event, doc: "f".repeat(32) } : event));
    const page = pageOf({ ...other, events: [...elsewhere, loss] });
    const away = elsewhere.filter(({ doc }) => doc === "f".repeat(32)).length;
    assert.ok(away > 0 && away < handles);
    const part = byId(page, "missing").parent!;
    const rows = byTag(part, "tr").map((row) => row.children.flatMap((cell) => (typeof cell === "string" ? [] : [plain(cell)])));
    assert.deepEqual(rows, [["Type", "Of this document", "Of another document", "Of the project"], ["config.recorded", "0", "0", "1"], ["handle.issued", String(handles - away), String(away), "0"]]);
    assert.match(plain(part), /the events 5 to 9 are lost\. reader accepted that/);
    assert.match(plain(part), /nothing proves that the ledger was complete before event \d+, because the record of its end was missing/);
    const codes = byTag(part, "code").map(plain);
    assert.ok(input.excluded.length > 0);
    for (const { blob } of input.excluded) assert.ok(codes.includes(blob.sha256));
    assert.match(plain(part), /Texts of sources: they have text of a source that may not be passed on/);
  });

  test("is told apart from private parts that somebody chose to include", () => {
    const { input } = draft;
    const missing = (change: object) => plain(byId(pageOf({ ...input, head: { ...input.head, included: { chat: false, modelTraffic: false, work: false, ...change } } as BundleHead }), "missing").parent!);
    assert.doesNotMatch(missing({}), /On request/);
    assert.match(missing({ chat: true, work: true }), /On request the bundle also has: chat with the agent, files of the agent and output of its commands\./);
  });

  test("says so if nothing is hidden and nothing is missing", () => assert.match(plain(byId(pages["check-bib"]!, "missing").parent!), /Every event of the project is in the bundle\. .* The bundle has every file that its events name\./));
});

describe("who checked", () => {
  test("gives what the auditor caught, with the interval, its family, the gap and the sandbox", () => {
    const part = byId(pages["draft"]!, "auditor").parent!;
    assert.match(plain(part), /^Who wrote and who checked 15 sentences and titles written by the model gen-1 \(faux, family faux\/a\)\. Commands of the agent ran in a sandbox in every session\. The auditor is the model judge-1 \(faux, family faux\/b\)\. It is of another family than the models that wrote the sentences\. It caught 7 of 10 planted errors \(95% interval from 0\.3475 to 0\.9333\)\. .* It is not the rate of its errors on real sentences\./);
    assert.match(byTag(part, "tr").map(plain).at(-1)!, /UTC judge-1 3 pass, 2 fail, 1 undecided 7 of 10 \(0\.3475 to 0\.9333\) 1 of 2$/);
  });

  test("does not hide what nobody knows", () => {
    const { desk } = scene();
    const page = (change: (event: LedgerEvent) => LedgerEvent | null) => plain(byId(pageOf({ ...draft.input, events: desk.ledger.events.flatMap((event) => change(structuredClone(event)) ?? []) }), "auditor").parent!);
    assert.match(page((event) => (event.type === "probe.recorded" ? null : event)), /Nobody knows how much this auditor notices/);
    assert.match(page((event) => (event.type === "audit.completed" ? null : event)), /No completed audit has a verdict of it\. .* Never ended; 6 sentences planned/);
    assert.match(page((event) => { if ("actor" in event && event.actor.kind === "model") event.actor.family = event.actor.role === "auditor" ? "faux/a" : event.actor.family; return event; }), /It is of the same family as a model that wrote sentences/);
    assert.match(page((event) => { if (event.actor.kind === "model" && event.actor.role === "auditor") event.actor.family = "unknown"; return event; }), /Its family is not known\./);
    assert.match(page((event) => { if (event.type === "session.started") event.data.roles.auditor = { method: "none" }; return event; }), /The present session has no auditor\./);
  });

  test("gives the sample and the bound that follows from it", () => {
    const part = plain(byId(pages["release"]!, "auditor").parent!);
    assert.match(part, new RegExp(`For a person, 1 sentence was drawn at random from those that only the auditor confirmed: ${release.claims.value}\\. Reviewed: 1\\. Turned out wrong: 0\\. With 95% confidence at most 0\\.9500 of the statements that only the auditor confirmed are errors that this person would find\\.`));
    const refuted = structuredClone(inputs["release"]!.events) as LedgerEvent[];
    const signs = refuted.filter((event): event is LedgerEvent<"human.decided"> => event.type === "human.decided" && event.data.decision === "sign");
    signs.at(-1)!.data.decision = "reject";
    assert.match(plain(byId(pageOf({ ...inputs["release"]!, events: refuted }), "auditor").parent!), /Reviewed: 1\. Turned out wrong: 1\. With 95% confidence at most 1\.0000/);
    const unseen = refuted.filter((event) => event !== signs.at(-1));
    assert.match(plain(byId(pageOf({ ...inputs["release"]!, events: unseen }), "auditor").parent!), /None of them has been reviewed, so nothing is known about the others\./);
  });
});

describe("how the sources were found", () => {
  test("is told in numbers from the ledger", () => {
    const part = plain(byId(pages["draft"]!, "sources").parent!);
    assert.match(part, /^Sources openalex: 1 search, 12 records reported, 2 returned\. Did not answer: dblp\. Of the works that the agent was shown, it read 4 in full, 0 only as an abstract and 0 only as a registry record\. The document cites 4\./);
    assert.doesNotMatch(part, /not cited/);
  });

  test("names the works that were read and not cited, first those that say the opposite of a sentence", () => {
    const { desk } = scene();
    const about = (name: string) => desk.paper({ id: `doi:10.1000/${name}`, text: `Sparse retrieval wins on every question that we asked in the ${name} study.`, csl: { type: "article-journal", title: `The ${name} <i>study</i>`, author: [{ family: "Bell", given: "B." }], issued: { "date-parts": [[2022]] } } })[0]!;
    about("beside");
    const { handle } = desk.line(`Dense retrieval wins [[${about("opposite")}]].`);
    const { current } = desk.view.claim(handle!)!;
    desk.record({ type: "check.recorded", actor: auditor(), session: desk.session, data: { check: desk.id(), target: { claim: current.claim, version: current.version }, code: "M-SUPPORT-AUDIT", algorithm: "support@1", inputs: [], flags: [], verdict: "fail", reason: "not_supported", issue: "direction" } });
    desk.retract(handle!);
    buildDocument(desk, { session: desk.session, out: desk.project.paths.out });
    const part = plain(byId(pageOf(draftInput(desk, { closed: ["doi:10.1000/closed"] })), "sources").parent!);
    const [opposite, beside] = [part.indexOf("Bell (2022) The opposite study. doi:10.1000/opposite. A model found that it says the opposite of a sentence of the agent."), part.indexOf("Bell (2022) The beside study. doi:10.1000/beside.")];
    assert.ok(part.indexOf("Read and not cited") > 0 && opposite > part.indexOf("Read and not cited") && beside > opposite, part.slice(-600));
  });
});

describe("the signature", () => {
  test("shows everything that it covers, with the reasons, and what it is not", () => {
    const part = byId(pages["release"]!, "decisions").parent!;
    assert.match(plain(part), /It is no cryptographic signature and proves nothing about who made it\./);
    const [list] = byTag(part, "dl");
    const rows = Object.fromEntries(byTag(list!, "dt").map((name, i) => [plain(name), plain(byTag(list!, "dd")[i]!)]));
    const { claims } = release;
    assert.deepEqual(rows, {
      "The author\u2019s own words": claims.authorial, "Kept without verification": claims.inference, Signed: claims.value, "Signed against the auditor": `${claims.against}: The table says so.`,
      "Results about a source set aside": `${claims.retracted}, doi:10.1000/withdrawn: It is the subject.`,
      "Accepted although a condition was not met": "weak auditor, 7 of 10 planted errors caught: The next audit is planned.",
      "Rejected and left out": "none", "Taken out by a person": claims.dropped, "Web pages": "https://corpus.example.org/about?lang=en, read 2026-12-03 10:00:00 UTC",
      "Terms whose numbers were compared with no source": `GPT-4: ${claims.authorial}`, "The plan": "none",
    });
  });
});

describe("the report of a bibliography", () => {
  test("shows every entry with what registries said, and who did not answer", () => {
    const entries = byClass(pages["check-bib"]!, "claim").map(plain);
    assert.equal(entries.length, 3);
    assert.match(entries[0]!, /^confirmed entry 1 Karpukhin \(2020\) Dense Passage Retrieval Key in the file: karpukhin2020\. Found as doi:10\.1000\/dense\. D-ID: registries have this work\. Asked on 2026-12-03: crossref, dblp \(no answer\)\./);
    assert.match(entries[1]!, /^wrong entry 2 .* D-RETRACT: retracted or withdrawn: retracted\./);
    assert.match(entries[2]!, /^undecided entry 3 without a title Key in the file: none\. D-ID: whether this work exists is undecided: ambiguous match\./);
    const unread = plain(byId(pages["check-bib"]!, "unread").parent!);
    assert.match(unread, /Cited without an entry: nobody1999\. Line 7: unclosed\./);
  });
});

describe("a chain that does not have what its head names", () => {
  test("gives no report instead of another one", () => {
    const { input } = draft;
    const head = input.head as Extract<BundleHead, { profile: "draft" }>;
    const other = "01JE0000000000000000000099";
    assert.throws(() => render({ ...input, head: { ...head, document: { ...head.document, branch: other } } }), RangeError);
    assert.throws(() => render({ ...input, head: { ...head, profile: "release", release: { id: other, signed: head.head.hash } } }), RangeError);
    assert.throws(() => render({ ...inputs["check-bib"]!, events: inputs["check-bib"]!.events.slice(0, 5) }), RangeError);
    assert.throws(() => render({ ...inputs["check-bib"]!, text: () => undefined }), RangeError);
  });
});

/** A release with a sentence of every kind, as `support/freeze.ts` wrote it down once. The events and texts are data here, so no other part of the kernel changes them. */
const frozen = JSON.parse(readFileSync(join(import.meta.dirname, "support/frozen.json"), "utf8")) as Omit<ReportInput, "text"> & { texts: Record<string, string> };

describe(REPORT_VERSION, () => {
  test("gives these bytes, on every machine and in every runtime", () => {
    const bytes = render({ ...frozen, text: (hash) => frozen.texts[hash] });
    assert.ok(bytes.length > 40_000);
    // Somebody who kept a bundle has to get the same report from every later verifier. After the first release a change here needs a new version of the report and of the format.
    assert.equal(sha256(bytes), FROZEN);
  });

  test("is the version of the format", () => assert.equal(REPORT_VERSION, "report@1"));
});
