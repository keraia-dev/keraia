// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { Settings } from "../src/settings.ts";
import { size, type UI } from "../src/ui.ts";

test("model choices remain independent, never expose keys and leave current bindings intact", () => {
  const settings = new Settings();
  const bindings = Object.freeze({
    generator: Object.freeze({ method: "llm", endpoint: "remote", provider: "faux", model: "one", key: "secret" }),
    checker: { method: "minicheck", model: "two" },
    auditor: { method: "none" },
  });
  let page = 0;
  const u = { project: { roles: bindings }, target: { first: true }, width: 76, height: 15,
    go(n: number) { page = n; }, reset() {} } as unknown as UI;
  const lines = () => settings.view(u).rows.map(row => row.map(c => typeof c === "string" ? c : c.text).join(""));
  settings.enter();
  assert.equal(lines().filter(line => line.includes("Keep current")).length, 4);
  assert.match(lines().join("\n"), /one · faux · remote/);
  assert.doesNotMatch(lines().join("\n"), /secret|save|apply/i);
  for (const k of ["right", "down", "right", "right", "down", "left", "enter"]) settings.key(u, k);
  assert.equal(page, 1);
  const choices = lines().map(line => line.slice(0, 36)).join("\n");
  assert.match(choices, /Agent +Agent SDK/);
  assert.match(choices, /Extractor +Provider API/);
  assert.match(choices, /First check +Local model/);
  assert.match(lines().join("\n"), /two/);
  u.target = { from: 4 };
  settings.enter();
  settings.key(u, "right");
  settings.key(u, "esc");
  assert.equal(page, 4);
  assert.match(lines().join("\n"), /First check +Local model/);
  for (const w of [76, 114]) {
    u.width = w;
    for (let i = 0; i < 4; i++) {
      settings.key(u, "down");
      assert.ok(settings.view(u).rows.every(row => size(row) <= w));
      assert.ok(settings.view(u).rows.length <= u.height);
    }
  }
});
