// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { hashJson } from "@keraia/kernel/core";
import type { RoleChoices } from "../../src/contract/index.ts";
import { A_KEY, CLAUDE, GEMINI, OPUS, computer, ollama, ownAt, room, test } from "./support.ts";

test("SETTINGS-07 an approval holds for exactly the request that was shown", async () => {
  const one = await room();
  const own = ownAt("https://models.example.org/v1", { keyVariable: "EXAMPLE_API_KEY" });
  const roles: RoleChoices = { generator: OPUS, extractor: own };
  const shown = await one.shown(roles);
  const others: Record<string, RoleChoices> = {
    "another model": { ...roles, generator: { ...OPUS, model: "claude-haiku-5-5" } }, "another service": { ...roles, generator: CLAUDE }, "one role more": { ...roles, auditor: GEMINI }, "one role less": { generator: OPUS },
    "another variable": { ...roles, extractor: { ...own, keyVariable: "OTHER_API_KEY" } }, "no variable": { ...roles, extractor: ownAt("https://models.example.org/v1") },
    "another address": { ...roles, extractor: { ...own, address: "https://models.example.net/v1" } }, "another path": { ...roles, extractor: { ...own, address: "https://models.example.org/v2" } },
    "another protocol": { ...roles, extractor: { ...own, provider: "openai-responses" } }, "another role for it": { generator: OPUS, checker: own },
  };
  const [before, head] = [one.read(), one.events().length];
  for (const [what, changed] of Object.entries(others)) {
    const { details } = (await one.apply(shown, changed)).refused("consent_changed");
    assert.equal(details!["consent"], (await one.shown(changed)).consent, what);
    assert.notEqual(details!["consent"], shown.consent, what);
  }
  // Blocked, and approved all the same.
  const blocked = { ...roles, extractor: ownAt("http://192.168.1.20:8000/v1", { keyVariable: "EXAMPLE_API_KEY" }) };
  assert.equal((await one.apply({ ...shown, consent: hashJson("invented") }, blocked)).refused("consent_changed").details?.["consent"], undefined);
  assert.deepEqual([one.read(), one.events().length], [before, head]);
  assert.equal((await one.apply(shown, roles)).ok().changed, true);
});

test("SETTINGS-07 a service that comes up, goes down or changes its state does not make an approval fail", async () => {
  const server = await ollama([{ name: "example-new:30b", capabilities: ["tools"] }]);
  const world = computer({ local: { ollama: server.url }, clients: { "claude-cli": { state: "ready", pays: "plan" } } });
  const one = await room({ world });
  const roles: RoleChoices = { generator: { use: "service", service: "ollama", model: "example-new:30b" }, extractor: CLAUDE, auditor: GEMINI };
  const shown = await one.shown(roles);
  assert.deepEqual(shown.setup.entries.map(({ entry, state }) => [entry, state]), [["ollama", "ready"], ["claude-agent", "not_checked"], ["google", "key_missing"]]);

  await server.close();
  world.env["GEMINI_API_KEY"] = A_KEY;
  (await one.client.call("askService", { params: { service: "claude-agent" }, body: {} })).ok();
  one.seams.clock.advance(3_600_000);
  const later = await one.shown(roles);
  assert.deepEqual(later.setup.entries.map(({ entry, state }) => [entry, state]), [["ollama", "not_running"], ["claude-agent", "ready"], ["google", "ready"]]);
  assert.equal(later.consent, shown.consent);
  assert.equal((await one.apply(shown, roles)).ok().changed, true);
});

test("SETTINGS-07 what the catalogue says about terms is part of the approval", async () => {
  const { SERVICES } = await import("@keraia/providers");
  const one = await room();
  const shown = await one.shown({ auditor: GEMINI });
  const google = SERVICES.find(({ id }) => id === "google")! as { terms: readonly object[] };
  const { terms } = google;
  try {
    // As after an update of the server.
    google.terms = terms.map((row) => ({ ...row, note: "Other words." }));
    (await one.apply(shown, { auditor: GEMINI })).refused("consent_changed");
  } finally {
    google.terms = terms;
  }
  assert.equal((await one.apply(shown, { auditor: GEMINI })).ok().changed, true);
});
