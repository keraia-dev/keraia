// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { startTestServer } from "../support/server.ts";

test("STREAM-06 only `start` and the cursor of an event are accepted, and event 0 is the first", async () => {
  const { client } = await startTestServer();
  for (let count = 0; count < 5; count++) (await client.call("changeGlossary", { body: { add: [`T${count}`] } })).ok();
  const whole = await client.stream("start");
  await whole.until("caught_up");
  assert.deepEqual([whole.ledger[0]!.data.seq, whole.ledger[0]!.data.type], [0, "project.initialized"]);
  const ids = whole.ledger.map(({ id }) => id);
  const good = ids[5]!;
  const [seq, hash] = good.split(".") as [string, string];

  const bad = [
    "", "after=", "after=-1", "after=1e3", "after=0x10", "after=0", "after=5", `after=${seq}`, `after=${seq}.`, `after=.${hash}`, `after=0${good}`, `after=%20${good}`, `after=${good}%20`, `after=${good}%0A`, `after=%2B${good}`,
    `after=${seq}.${hash.toUpperCase()}X`, `after=${seq}.${hash.slice(1)}`, `after=${good}0`, `after=-${good}`, `after=${seq}.0.${hash}`, "after=Start", "after=start%00", `after=${"9".repeat(400)}.${hash}`, `after=99999999999999999999.${hash}`, `after=${good}&after=start`, `after=start&after=start`,
  ];
  for (const query of bad) {
    const response = await client.send("GET", `/v1/events?${query}`);
    const body = await response.json() as { error: { code: string } };
    assert.equal(response.status, 400, `${query}: ${JSON.stringify(body)}`);
    assert.ok(["invalid_cursor", "invalid_request"].includes(body.error.code), `${query}: ${body.error.code}`);
    assert.match(response.headers.get("content-type")!, /^application\/json/);
  }

  // The header wins, and a malformed one is an error: it does not fall back to the address.
  for (const after of ["start", ids[1]!, ids[7]!]) {
    const stream = await client.stream(after, { "Last-Event-ID": good });
    await stream.until("caught_up");
    assert.deepEqual(stream.ledger.map(({ id }) => id), ids.slice(6));
    stream.close();
  }
  for (const header of ["5", "-1", `${good}x`, " "]) {
    const response = await client.send("GET", "/v1/events?after=start", { "Last-Event-ID": header });
    if (header.trim() === "") continue;
    assert.equal(response.status, 400, header);
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, "invalid_cursor");
  }
  const empty = await client.send("GET", "/v1/events?after=start", { "Last-Event-ID": "" });
  assert.equal(empty.status, 400, "an empty header is no cursor");
});
