// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { SERVICES, type Service } from "@keraia/providers";
import type { RoleChoices } from "../../src/contract/index.ts";
import { GEMINI, OPUS, ownAt, room, test } from "./support.ts";

type Changeable = { -readonly [Key in keyof Service]: Service[Key] };
/** The catalogue with another entry for a service, as a later version may have it. */
async function withService(id: string, change: Partial<Service>, run: () => Promise<void>): Promise<void> {
  const service = SERVICES.find((one) => one.id === id)! as Changeable;
  const before = { ...service };
  Object.assign(service, change);
  try {
    await run();
  } finally {
    for (const key of Object.keys(change)) if (!Object.hasOwn(before, key)) delete (service as unknown as Record<string, unknown>)[key];
    Object.assign(service, before);
  }
}

test("SETTINGS-23 what a provider says about texts is told with its source and its date, and what it does not say is unknown", async () => {
  const old = { plan: "free", training: "yes", humanReview: "unknown", note: "Read by people.", source: "https://example.org/a", date: "2025-12-23" } as const;
  const rows = [old, { ...old, plan: "paid", training: "unknown", note: "No statement was found.", source: "https://example.org/b" }] as const;
  await withService("groq", { terms: rows }, async () => {
    const one = await room();
    const { services } = (await one.client.call("listServices")).ok();
    assert.deepEqual(services.find(({ service }) => service === "groq")!.terms, rows);
    const { destinations } = await one.shown({ auditor: { use: "service", service: "groq", model: "openai/gpt-oss-120b" } });
    assert.deepEqual(destinations[0]!.terms, rows, "both plans, because nobody can see which one a key belongs to");
    assert.deepEqual(services.flatMap(({ terms }) => terms).filter(({ training, source }) => training === "no" && !source.startsWith("https://")), []);
  });
});

test("SETTINGS-23 a use that the terms forbid is blocked, and only that one", async () => {
  await withService("google", { forbids: ["auditor"] }, async () => {
    const one = await room();
    const { services } = (await one.client.call("listServices")).ok();
    const { fits } = services.find(({ service }) => service === "google")!.models.find(({ model }) => model === GEMINI.model)!;
    assert.deepEqual([fits.auditor, fits.generator.fit], [{ fit: "no", reason: "terms_forbid" }, "yes"]);
    const roles: RoleChoices = { generator: OPUS, auditor: GEMINI };
    const { setup, consent, revision } = await one.shown(roles);
    assert.deepEqual([setup.problems.filter(({ blocks }) => blocks).map(({ role, code }) => [role, code]), consent], [[["auditor", "terms_forbid"]], undefined]);
    (await one.apply({ revision, consent: revision }, roles)).refused("consent_changed");
    assert.ok((await one.shown({ generator: GEMINI })).consent !== undefined);
  });
});

test("SETTINGS-23 an address of one's own has no terms", async () => {
  const one = await room();
  const { destinations: [own] } = await one.shown({ auditor: ownAt("https://models.example.org/v1") });
  assert.deepEqual([own!.service, own!.name, own!.terms], [undefined, "models.example.org", []]);
});
