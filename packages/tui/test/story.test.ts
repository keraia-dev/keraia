// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Mock } from "../../../docs/api/examples/mock.ts";
import { App } from "../src/app.ts";

for (const [cols, rows] of [[80, 24], [120, 40]] as const)
test(`keyboard story from first run through the signed bundle at ${cols}×${rows}`, { timeout: 60_000 }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tui-story-")));
  writeFileSync(join(root, "keraia.toml"), "");
  const log: string[] = [];
  const mock = new Mock({ root, speed: 20, heartbeatMs: 150, log: line => log.push(line) });
  let dirty = true, text = "";
  const app = new App(root, () => { dirty = true; }, () => assert.fail("unexpected exit"));
  function paint() {
    for (let redraws = 0; dirty; redraws++) {
      assert.ok(redraws < 8, "render loop");
      dirty = false;
      text = app.frame(cols, rows).map(row => row.map(c => typeof c === "string" ? c : c.text).join("")).join("\n");
      app.painted();
    }
  }
  async function waitFor(stage: string, ready: () => boolean) {
    for (const end = Date.now() + 2800; ; await sleep(10)) {
      paint();
      if (ready()) return;
      assert.ok(Date.now() < end, [stage, text, ...log.slice(-10)].join("\n"));
    }
  }
  const visible = (s: string) => waitFor(s, () => text.includes(s));
  const liveAt = (n: number) => waitFor("live at " + n, () => app.api.state === "live" && Number.parseInt(app.api.cursor) === n);
  async function press(...keys: string[]) {
    for (const key of keys) {
      paint();
      await app.key(key, false, true);
      paint();
    }
  }
  async function readToEnd() {
    for (let i = 0; i < 12 && !app.seen; i++) await press("pgdown");
    assert.ok(app.seen, text);
  }
  async function openFirst(question: string) {
    await waitFor(question, () => text.includes("Review queue") && (text.includes("Sentence c:") || text.includes("Enter")));
    if (!text.includes("Sentence c:")) await press("enter");
    await visible("Sentence c:");
    // A second audit can finish between opening the conclusion and reading its premises.
    for (let tries = 0; tries < 3 && text.includes("l reload"); tries++) {
      if (tries) await sleep(150);
      await press("l");
    }
    assert.ok(!text.includes("l reload"), text);
    await readToEnd();
    await visible(question);
  }
  try {
    await mock.listen();
    // The mock is already serving this project. Only the launcher's success line is simulated.
    await app.api.launch({ run: ["/bin/echo", '{"ok":true}'], isLauncher: true });
    await visible("Agent SDK");
    await press("enter", "n", "retrieval-grounding", "enter");
    await visible("message");
    await press("i", "How does retrieval grounding affect unsupported statements in question answering?", "enter");
    await visible("From year");
    await press("f", "ctrl+u", "2022", "enter");
    await visible("2022");
    await readToEnd();
    await press("p", "enter");
    await liveAt(120);
    await press("3");
    await visible("authorial");
    await press("enter");
    for (let i = 0; i < 2; i++) {
      await readToEnd();
      await visible("mark as mine");
      await press("s");
    }
    await readToEnd();
    await visible("sign marked");
    assert.equal(mock.step, 12);
    await press("enter");
    await liveAt(122);
    await openFirst("Would you overrule");
    assert.match(text, /We did not test questions/);
    await press("r", "enter");
    await liveAt(167);
    await openFirst("Does this conclusion");
    await press("s", "enter");
    await liveAt(168);
    await openFirst("Does the passage support");
    await press("s", "enter");
    await liveAt(169);
    await press("5");
    await visible("run release checks");
    await press("g", "enter");
    await visible("Review the sample");
    await press("enter");
    await openFirst("Read the passage independently");
    assert.doesNotMatch(text, /verified by model/);
    await press("s", "enter");
    await liveAt(177);
    await visible("run release checks");
    await press("g", "enter");
    await visible("Ready for signature");
    await readToEnd();
    await visible("Signing code");
    const code = text.match(/Signing code\s+([a-f0-9]{4} [a-f0-9]{4})/)?.[1];
    assert.equal(code, "0336 8329");
    await press("s", "0", "esc", "home");
    assert.ok(app.seen && !app.prompting);
    await press("s", ...code.replace(" ", ""));
    assert.ok(text.includes("Signing code") && text.includes(code), text);
    await press("enter");
    await liveAt(182);
    await visible("bundles/retrieval-grounding-5101e6.keraia-bundle.zip");
    assert.equal(mock.step, 33);
    assert.equal(log.filter(line => line.startsWith("POST /v1/human/decisions")).length, 6);
  } finally {
    app.close();
    await mock.close();
    rmSync(root, { recursive: true, force: true });
  }
});
