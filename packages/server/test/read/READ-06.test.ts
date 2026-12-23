// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { REPLACED, STATUS_GLYPHS, STATUS_WORDS } from "../../src/text.ts";
import { type Field, answerSchema, fieldsOf } from "./fields.ts";
import { CANARY, hostileProject } from "./hostile.ts";
import { Desk, serve } from "./support.ts";

const project = hostileProject();
const answers = serve(project.desk).then(async (server) => {
  const found: { operation: string; body: any; fields: Field[] }[] = [];
  for (const [operation, params] of project.calls) {
    const body = (await server.client.call(operation as never, { params } as never)).ok() as any;
    found.push({ operation, body, fields: [...fieldsOf(answerSchema(operation), body)] });
  }
  return { found, server };
});

const points = [...REPLACED, ...STATUS_GLYPHS].map((range) => range.split("..").map((point) => parseInt(point.slice(2), 16)));
const forbidden = (text: string): string[] => [...text].filter((char) => points.some(([first, last = first]) => char.codePointAt(0)! >= first! && char.codePointAt(0)! <= last!));
const forged = new RegExp(`(${STATUS_WORDS.join("|")})\\s*\\[[DMH]\\]`, "i");
const MARKS = new Set(["kernel_mark", "status"]);

test("READ-05 every foreign text lies in a field whose annotation names its author", async () => {
  const { found } = await answers;
  const seen = new Set<string>();
  const wrong = new Set<string>();
  const gaps = new Set<string>();
  for (const { operation, fields } of found) {
    for (const { path, value, text, origin, style } of fields) {
      for (const [, author] of value.matchAll(CANARY)) {
        seen.add(author!);
        const place = `${operation}${path.replace(/\/\d+/g, "/*")}`;
        if (origin === undefined) gaps.add(place);
        else if (text === undefined) wrong.add(`${place}: text of ${author} in a field without a kind of text`);
        else if (origin !== author && origin !== "mixed") wrong.add(`${place}: text of ${author}, and the contract says ${origin}`);
        if (style !== undefined && MARKS.has(style)) wrong.add(`${place}: text of ${author} as a mark of the kernel`);
      }
    }
  }
  assert.deepEqual([...seen].sort(), ["human", "model", "registry", "source"]);
  assert.deepEqual([...wrong].sort(), []);
  assert.deepEqual([...gaps].sort(), []);
});

test("READ-06 no display text of any route has a character that hides, turns or forges", async () => {
  const { found } = await answers;
  const wrong = new Set<string>();
  let checked = 0;
  for (const { operation, fields } of found) {
    for (const { path, value, text, style } of fields) {
      const place = `${operation}${path.replace(/\/\d+/g, "/*")}`;
      if (text === "verbatim" || (style !== undefined && MARKS.has(style))) continue;
      checked++;
      if (forbidden(value).length > 0) wrong.add(`${place}: ${JSON.stringify(forbidden(value).join(""))}`);
      if (forged.test(value)) wrong.add(`${place}: a mark of a label`);
    }
  }
  assert.ok(checked > 500, `${checked} strings`);
  assert.deepEqual([...wrong], []);
});

test("READ-06 the marks of the kernel are those of the oracle, one for each claim, and nothing else has their style", async () => {
  const { found, server } = await answers;
  const words = { verified: "verified", rejected: "rejected", unverified: "unverified", accepted_unverified: "accepted unverified", authorial: "authorial", pending: "pending" };
  let marks = 0;
  for (const { operation, body } of found) {
    const visit = (value: any): void => {
      if (typeof value !== "object" || value === null) return;
      if (Array.isArray(value.segments) && value.claim !== undefined && value.slot !== "heading") {
        const status = value.segments.filter(({ style }: any) => MARKS.has(style)).map(({ text }: any) => text);
        const { label, by } = server.oracle(body.cursor).get(value.claim)!;
        // A title has no mark, and its label is in the fields.
        if (status.length > 0) assert.deepEqual(status, [`${words[label!]}${by && label !== "pending" ? ` [${by}]` : ""}`], `${operation} ${value.handle}`);
        marks += status.length;
      }
      for (const inner of Object.values(value)) visit(inner);
    };
    visit(body);
  }
  assert.ok(marks > 10, `${marks} marks`);
});

test("READ-06 a passage that turns or hides characters is shown unchanged and says so by its flag, but soft hyphens and invisible operators are no reason", async () => {
  const { found } = await answers;
  const passages = found.filter(({ operation }) => operation === "getFragment").map(({ body }) => body);
  assert.ok(passages.some(({ text }) => text.includes("\u202e") && text.includes("\u200b")), "the exact characters are there");
  for (const { text, flags } of passages) assert.equal(flags.includes("hidden_text"), true, text);

  const desk = new Desk();
  const [formula] = desk.paper({ text: "The loss is f\u2061(x) for every co\u00adoperative x in the test set of this paper.", id: "doi:10.1000/formula" });
  const [turned] = desk.paper({ text: "The rate is 31\u202e%13\u202c in the second test set of the same paper." });
  // The words of a claim may be harmless: the person compares them with the passage, and that is not what it seems.
  const [one, other] = [desk.line(`The rate in the second test set is given [[${turned}]].`), desk.line(`The loss is computed for every x in the test set [[${formula}]].`)];
  const plain = await serve(desk);
  const flagsOf = async (handle: typeof formula) => {
    const { target } = desk.view.state.handles.get(handle!)!;
    return (await plain.client.call("getFragment", { params: { fragment: (target as { fragment: string }).fragment } })).ok().flags;
  };
  assert.deepEqual(await flagsOf(formula), []);
  assert.deepEqual(await flagsOf(turned), ["hidden_text"]);
  const claimed = async ({ claim }: typeof one) => (await plain.client.call("getClaim", { params: { claim: claim!.claim } })).ok().flags;
  assert.deepEqual([await claimed(one), await claimed(other)], [["hidden_text"], []]);
});
