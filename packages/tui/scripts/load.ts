// SPDX-License-Identifier: AGPL-3.0-only
// Run with bun packages/tui/scripts/load.ts. No server, external requests or foreground terminal.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { render, useInput } from "ink";
import { createElement } from "react";
import { App } from "../src/app.ts";
import { terminalRows } from "../src/index.ts";

const recorded = readFileSync(new URL("../../../docs/api/examples/session.http.jsonl", import.meta.url), "utf8")
  .trim().split("\n").map(s => JSON.parse(s).response.body);
const session = { ...recorded[7].session, state: "running", turn: "active" };
const project = { ...recorded[4], sessions: [session] };
const items = Array.from({ length: 100 }, (_, seq) => seq % 2
  ? { seq, kind: "user_message", delivered: true, text: "Compare the two studies and identify the relevant passages." }
  : { seq, kind: "agent_message", content: { text: "The first paper reports a change from 31% to 12%. I will check the second paper.", marks: [{ start: 38, end: 41 }] } });
const keys = [..."абвгдежзийклмнопрстуфхцч"];
const interval = 80;
const duration = (keys.length + 1) * interval;
const percentile = (xs: number[], p: number) => Number(xs.toSorted((a, b) => a - b)[Math.ceil(xs.length * p) - 1]!.toFixed(1));

async function measure(columns: number, rows: number, streaming: boolean) {
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
  const stdout = Object.assign(new PassThrough(), { isTTY: true, columns, rows });
  const pending = new Map<string, number>();
  const latency: number[] = [];
  let frames = 0, sent = 0, deltas = 0, last = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  stdout.setEncoding("utf8").on("data", (chunk: string) => {
    for (const [ch, due] of pending) {
      if (!chunk.includes(ch)) continue;
      latency.push(performance.now() - due);
      pending.delete(ch);
    }
  });

  // Keep the 30 Hz budget of runTui. The input and output streams remain interactive for Ink.
  const app = new App(".", () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      last = performance.now();
      instance.rerender(createElement(View));
    }, Math.max(0, 34 - (performance.now() - last)));
  }, () => assert.fail("Unexpected exit"));
  function View() {
    useInput(input => { void app.key(input); });
    return terminalRows(app.frame(columns, rows));
  }
  const instance = render(createElement(View), {
    stdout, stdin, interactive: true, alternateScreen: true, patchConsole: false, maxFps: 30,
    incrementalRendering: true, onRender() { frames++; app.painted(); },
  });
  try {
    Object.assign(app.api, {
      capabilities: recorded[3], state: "live", project,
      get: async (path: string) => path === "/v1/project" ? project : path === "/v1/jobs" ? {items: []}
        : path.endsWith("/items") ? {items} : session,
    });
    app.event("ready", project);
    await sleep(300);
    stdin.write("i");
    await sleep(100);
    assert.ok(app.prompting, "Message field did not open");
    const start = performance.now();
    frames = 0;
    // Timestamp keys by their scheduled arrival. A blocked event loop also counts as delay.
    do {
      const elapsed = Math.floor(performance.now() - start);
      if (streaming) while (deltas < Math.min(elapsed, duration)) {
        app.event("delta", {session: session.session, call: "current", attempt: 1, offset: deltas * 2, text: "π "});
        deltas++;
      }
      while (sent < keys.length && elapsed >= interval * (sent + 1)) {
        const key = keys[sent++]!;
        pending.set(key, start + sent * interval);
        stdin.write(key);
      }
      if (elapsed >= duration) break;
      await sleep(1);
    } while (true);
    const elapsed = Math.round(performance.now() - start);
    const paints = frames;
    await sleep(150);
    assert.equal(app.draft, keys.join(""));
    assert.equal(latency.length, keys.length);
    if (streaming) {
      const lines = app.screen.view(app).rows.flat().map(c => typeof c === "string" ? c : c.text).join("");
      assert.equal(lines.match(/π/g)?.length, deltas);
    }
    console.log(JSON.stringify({columns, rows, history: items.length, deltas, elapsedMs: elapsed, paints,
      keys: latency.length, p50Ms: percentile(latency, .5), p95Ms: percentile(latency, .95), maxMs: percentile(latency, 1)}));
  } finally {
    app.close();
    clearTimeout(timer);
    instance.unmount();
    await instance.waitUntilExit();
  }
}

for (const [columns, rows] of [[80, 24], [120, 40]] as const) {
  for (const streaming of [false, true]) await measure(columns, rows, streaming);
}
