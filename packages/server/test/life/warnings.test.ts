// SPDX-License-Identifier: AGPL-3.0-only

// Which of the warnings of the contract are raised by LIFE itself. `server_busy` is in LIFE-09 and LIFE-11.

import assert from "node:assert/strict";
import { test } from "node:test";
import { startTestServer } from "../support/server.ts";
import { modules } from "./modules.ts";

test("SETTINGS-11 a provider that cannot be reached is a warning in words, until all of them can be reached again", async () => {
  const { client, life } = await startTestServer({ parts: { modules } });
  const warned = async () => (await client.call("getHealth")).ok().status.warnings.filter(({ code }) => code === "provider_unreachable").map(({ message }) => message);
  life.upstream("provider", "one", { state: "throttled" });
  life.upstream("registry", "crossref", { state: "unreachable" });
  assert.deepEqual(await warned(), [], "a pause that a provider asks for is none, and a registry is no provider");
  life.upstream("provider", "one", { state: "unreachable" });
  life.upstream("provider", "two", { state: "unreachable" });
  life.upstream("provider", "one", null);
  assert.deepEqual(await warned(), ["A model provider cannot be reached."]);
  life.upstream("provider", "two", null);
  assert.deepEqual(await warned(), []);
});
