// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { startOnPort } from "../http/support.ts";
import { newProject } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";
import { TestClient } from "../support/client.ts";
import { streams } from "./bench.ts";
import { join } from "node:path";

test("STREAM-19 `hello` comes at once, although there is nothing to replay and the clock stands still", async () => {
  const { client, seams, records } = await startTestServer();
  const { cursorOf } = await import("../../src/ports/index.ts");
  const head = cursorOf(records.history.head);
  // Nothing after `hello` may be needed for the head of the answer to leave.
  const hold = seams.steps.hold("stream.replay");
  const response = await client.send("GET", `/v1/events?after=${head}`, { "Accept-Encoding": "gzip, br" });
  assert.equal(response.status, 200);
  assert.deepEqual([response.headers.get("content-type"), response.headers.get("cache-control"), response.headers.get("content-encoding")], ["text/event-stream; charset=utf-8", "no-store", null]);
  const reader = response.body!.getReader();
  const text = new TextDecoder().decode((await reader.read()).value);
  assert.match(text, /^event: hello\ndata: \{[^\n]*\}\n\n$/);
  assert.equal((JSON.parse(text.split("data: ")[1]!) as { head: string }).head, head);
  hold.release();
  await reader.cancel();
  assert.equal(seams.clock.monotonic(), 0);
});

test("STREAM-19 what is known before the stream begins is an answer of its own, not a frame", async () => {
  const root = newProject();
  const seams = testSeams();
  const loading = seams.steps.hold("start.load");
  const starting = startOnPort({ root, seams, limits: streams(1) });
  await loading.reached;
  const early = new TestClient(join(root, ".keraia/run/server.sock"), "0.0000000000000000");
  const refused = async (response: Response, status: number, code?: string) => {
    const body = await response.json() as { error: { code: string } };
    assert.deepEqual([response.status, response.headers.get("content-type")?.split(";")[0]], [status, "application/json"], JSON.stringify(body));
    if (code) assert.equal(body.error.code, code);
  };
  await refused(await early.send("GET", "/v1/events?after=start"), 503, "starting");
  loading.release();
  const { client, port, good } = await starting;
  await refused(await client.send("GET", "/v1/events?after=yesterday"), 400, "invalid_cursor");
  await refused(await fetch(`http://127.0.0.1:${port}/v1/events?after=start`, { headers: { ...good, "X-Keraia-Client": "keraia-test/0", Origin: "https://evil.example" } }), 403);
  await refused(await client.send("GET", "/v1/events?after=900.0123456789abcdef"), 409, "history_diverged");
  const only = await client.stream();
  await refused(await client.send("GET", "/v1/events?after=start"), 429, "too_many_streams");
  only.close();
});
