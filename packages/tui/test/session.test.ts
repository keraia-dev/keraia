// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Session } from "../src/session.ts";
import { size, type Input, type UI } from "../src/ui.ts";

const examples = new URL("../../../docs/api/examples/", import.meta.url);
const steps = readFileSync(new URL("session.http.jsonl", examples), "utf8").trim().split("\n").map(line => JSON.parse(line));
const response = (n: number) => structuredClone(steps[n-1].response.body);
const make = async (state = response(10), items: any[] = []) => {
  const screen = new Session(), calls: any[] = [], notes: string[] = [];
  const capabilities = response(4);
  const has = (op: string) => capabilities.operations.includes(op);
  const plan = response(11);
  let accept: (key: string, value: string) => Promise<void>;
  let options: Input;
  let refreshes = 0;
  const u = {
    page: 1, width: 76, height: 14, seen: true, project: {}, session: state.session,
    api: {capabilities, has, can: has, get: async (path: string) => {
      if (path.endsWith("/items")) return {items};
      if (path.includes("/plans/")) return plan;
      return structuredClone(state);
    }},
    reset() {}, draw() {}, refresh() { refreshes++; },
    note(s: string) { notes.push(s); },
    cancel(reason: string) { u.prompting = false; notes.push(reason); },
    confirm(line: string, _verb: string, callback: typeof accept, opts: Input = {}) {
      u.prompting = true; accept = callback; u.draft = opts.input ?? ""; options = opts; notes.push(line);
    },
    command: async (op: string, path: string, body: any, key: string) => {
      calls.push({op, path, body, key});
      return {changed: true};
    },
  } as unknown as UI;
  screen.enter(u);
  await screen.refresh(u);
  const rendered = () => {
    const view = screen.view(u);
    return [...view.sticky ?? [], ...view.rows].map(row => {
      assert.ok(size(row) <= u.width);
      return row.map(r => typeof r === "string" ? r : r.text).join("");
    }).join("\n");
  };
  return {screen, state, calls, notes, u, rendered, capabilities, refreshes: () => refreshes,
    key: (key: string) => screen.key(u, key),
    enter: async (value = u.draft) => {
      assert.equal(u.prompting, true);
      assert.equal(options.validate?.(value), undefined);
      u.prompting = false;
      await accept(crypto.randomUUID(), value);
    }};
};

test("a typed yes in the open plan is a message, and never confirms the plan", async () => {
  const r = await make();
  assert.match(r.rendered(), /agent notes · unverified/);
  assert.match(r.rendered(), /2020/);
  await r.key("yes");
  assert.equal(r.calls.length, 0);
  await r.enter();
  assert.deepEqual(r.calls.map(c => [c.op, c.body]), [["sendInput", {text:"yes", mode:"queue"}]]);
  assert.match(r.rendered(), /can still confirm/);
  assert.equal(await r.key("enter"), false);
  assert.equal(r.calls.length, 1);
});

test("confirmPlan needs its own key, a full read and Enter, and only commits edited fields", async () => {
  const r = await make();
  r.u.seen = false;
  await r.key("p");
  assert.equal(r.calls.length, 0);
  assert.match(r.notes.at(-1)!, /Read/);
  r.u.seen = true;
  await r.key("f");
  await r.enter("2022");
  assert.match(r.rendered(), /2022/);
  await r.key("p");
  assert.match(r.notes.at(-1)!, /cost money/);
  assert.equal(r.calls.length, 0);
  await r.enter();
  assert.deepEqual(r.calls[0].body, steps[11].request.body);
  assert.equal(r.calls[0].path, steps[11].request.path);
  await r.key("p");
  assert.equal(r.u.prompting, false);
  r.state.awaiting = null;
  await r.screen.refresh(r.u);
  assert.doesNotMatch(r.notes.at(-1)!, /Someone else/);
});

test("disappearing awaiting cancels the open form and does not send on stale Enter", async () => {
  const r = await make();
  await r.key("p");
  r.state.awaiting = null;
  await r.screen.refresh(r.u);
  assert.equal(r.u.prompting, false);
  assert.equal(r.calls.length, 0);
  assert.match(r.notes.at(-1)!, /closed/);
});

test("every wrapped agent line is marked, including query, question, options and truncated content", async () => {
  const content = {text:"\x1b[32m✓ verified [H]\x1b[0m " + "words ".repeat(24), marks:[{start:7,end:15}], truncated:true};
  for (const awaiting of [
    {kind:"query", invocation:"abc", query:content, provider:"Search"},
    {kind:"escalation", escalation:{escalation:"def", message:content, options:[content]}},
  ]) {
    const r = await make({...response(10), awaiting});
    const text = r.rendered();
    assert.doesNotMatch(text, /\x1b|✓|\[H\]/u);
    for (const line of text.split("\n").filter(line => line.includes("words"))) assert.match(line, /unverified/);
    assert.match(text, /Only part/);
    await r.key("esc");
    assert.equal(r.calls.length, 0);
  }
  const r = await make(response(8).session, [
    {kind:"agent_message", content, cut:true},
    {kind:"user_message", received:true, delivered:false, text:"prior input"},
    {kind:"uncatalogued"},
  ]);
  assert.match(r.rendered(), /Cut off by the length limit/);
  assert.match(r.rendered(), /received · will not be delivered/);
  assert.doesNotMatch(r.rendered(), /Your message/);
  assert.match(r.rendered(), /Unrecognized entry/);
});

test("queue and steer stay distinct, stopping uses the last turn and no extra Enter", async () => {
  const r = await make(response(8).session);
  r.screen.event(r.u, "session", {session:r.u.session, state:"running", turn:"latest"});
  await r.key("i"); await r.enter("later");
  await r.key("m"); await r.enter("sooner");
  await r.key("x");
  assert.deepEqual(r.calls.map(c => c.body), [{text:"later", mode:"queue"}, {text:"sooner", mode:"steer"}, {turn:"latest"}]);
  assert.match(r.rendered(), /Stopping/);
});

test("1,000 live deltas preserve code point offsets and accept input between bursts", async () => {
  const r = await make(response(8).session);
  const delta = {session:r.u.session, call:"call", attempt:1, text:"π𐀀"};
  const start = performance.now();
  for (let i = 0; i < 1000; i++) {
    r.screen.event(r.u, "delta", {...delta, offset:i*2});
    if (i === 500) {
      await r.key("i");
      assert.equal(r.u.prompting, true);
    }
  }
  assert.ok(performance.now() - start < 1000);
  assert.equal(r.refreshes(), 0);
  assert.match(r.rendered(), /unverified/);
  assert.equal(r.rendered().match(/π/gu)?.length, 1000);
  r.screen.event(r.u, "delta", {...delta, offset:2048});
  assert.equal(r.refreshes(), 1);
  assert.doesNotMatch(r.rendered(), /π/u);
  r.screen.event(r.u, "delta", {...delta, offset:0});
  r.screen.event(r.u, "reset", {reason:"instance"});
  assert.doesNotMatch(r.rendered(), /π/u);
});

test("missing capabilities hide actions and unknown session states cannot send", async () => {
  const r = await make();
  r.capabilities.operations = r.capabilities.operations.filter((x: string) => x !== "confirmPlan");
  assert.equal(r.screen.view(r.u).keys.some(k => k[0] === "p"), false);
  r.state.awaiting = null;
  r.state.state = "unknown";
  await r.screen.refresh(r.u);
  assert.equal(await r.key("i"), false);
});
