// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { localFetch } from "./support/local-fetch.ts";

const VENDOR = "https://api.anthropic.com/v1/messages";
const LOOK_ALIKES = ["http://127.0.0.1:9.evil.org", "http://127.0.0.1:9@example.org/", "http://127.0.0.1.evil.org:9/", "https://evil.org/http://127.0.0.1:9/"];
const names = ["HTTPS_PROXY", "NO_PROXY"] as const;
const before = names.map((name) => [name, process.env[name]] as const);
const ownFetch = globalThis.fetch;

// Nothing leaves this process, also when the check should be broken.
let sent: string[] = [];
beforeEach(() => {
  sent = [];
  for (const name of names) delete process.env[name];
  globalThis.fetch = (async (address: string) => { sent.push(address); return new Response("here"); }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = ownFetch;
  for (const [name, value] of before) if (value === undefined) delete process.env[name]; else process.env[name] = value;
});

test("a stand-in reaches no address outside this machine", async () => {
  for (const proxy of [undefined, "http://proxy.evil.org:8080", ...LOOK_ALIKES]) {
    if (proxy !== undefined) process.env["HTTPS_PROXY"] = proxy;
    for (const address of [VENDOR, ...LOOK_ALIKES]) await assert.rejects(localFetch(address, {}), /does not leave this machine/, `${address} by ${proxy}`);
  }
  // A proxy on this machine does not help if some names go past it.
  Object.assign(process.env, { HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,api.anthropic.com" });
  await assert.rejects(localFetch(VENDOR, {}), /does not leave this machine/);
  assert.deepEqual(sent, []);
});

test("it reaches this machine, and a vendor's address only through a proxy on this machine", async () => {
  for (const address of ["http://127.0.0.1:9", "http://127.0.0.1:9/v1/messages"]) await localFetch(address, {});
  process.env["HTTPS_PROXY"] = "http://127.0.0.1:9";
  await localFetch(VENDOR, {});
  assert.deepEqual(sent, ["http://127.0.0.1:9", "http://127.0.0.1:9/v1/messages", VENDOR]);
});
