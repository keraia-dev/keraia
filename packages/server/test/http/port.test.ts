// SPDX-License-Identifier: AGPL-3.0-only

// The listener on a port: which addresses it has, who may ask, and with which proof.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, globSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { StartError } from "../../src/codes.ts";
import { listenOnPort } from "../../src/http/listener.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { startTestServer } from "../support/server.ts";
import { endpointOf, startOnPort } from "./support.ts";
import { answersHere, canConnect, exchange, freePort, occupy, requestText } from "./wire.ts";

const HEALTH = "/v1/health";
const LOOPBACK = ["127.0.0.1", "::1"];
/** What a machine without IPv6 lacks, so that these tests run there as well. */
const present = LOOPBACK.filter((address) => Object.values(networkInterfaces()).some((all) => all?.some((one) => one.address === address)));

describe("HTTP-01 the port is open on loopback only, on both addresses or not at all", () => {
  test("every loopback address answers, and no other address of the machine does", async () => {
    const { port, good } = await startOnPort();
    for (const host of present) assert.equal((await exchange({ port, host }, requestText("GET", HEALTH, good))).answers[0]?.status, 200, host);
    // Link-local addresses need a scope; what listens there is in the list of the system below.
    const others = Object.values(networkInterfaces()).flatMap((all) => all ?? []).filter(({ internal, address }) => !internal && !address.startsWith("fe80:"));
    for (const { address } of others) assert.equal(await answersHere({ port, host: address }), false, address);
    const { stdout, error } = spawnSync("lsof", ["-nP", "-a", "-p", String(process.pid), `-iTCP:${port}`, "-sTCP:LISTEN", "-Fn"], { encoding: "utf8" });
    if (error) return assert.ok(others.length > 0, "without lsof and without another address this proves nothing");
    assert.deepEqual(stdout.split("\n").filter((line) => line.startsWith("n")).sort(), present.map((address) => `n${address.includes(":") ? `[${address}]` : address}:${port}`).sort());
  });

  for (const taken of present) {
    test(`the start fails if somebody else has ${taken}, and leaves nothing open`, async () => {
      const other = await occupy(await freePort(), taken);
      const root = newProject();
      const before = ledgerOf(root).length;
      await assert.rejects(startTestServer({ root, tcp: { port: other.port } }), (error: StartError) => {
        assert.ok(error instanceof StartError, String(error));
        assert.deepEqual([error.code, error.details], ["port_in_use", { port: other.port }]);
        return true;
      });
      assert.equal(ledgerOf(root).length, before);
      for (const host of present) if (host !== taken) assert.equal(await canConnect({ port: other.port, host }), false, `${host} is still open`);
      assert.deepEqual(globSync("{server.json,token,server.sock}", { cwd: join(root, ".keraia/run") }), []);
      // The lock is free again.
      await (await startTestServer({ root })).stop();
    });
  }

  test("without IPv6 on the machine the port is open on 127.0.0.1 alone", async () => {
    const port = await freePort();
    const listener = await listenOnPort(port, { maxBodyBytes: 1, idleSeconds: 60, handle: async () => new Response("here"), failed: () => new Response() }, ["127.0.0.1"]);
    assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), "here");
    assert.equal(await canConnect({ port, host: "::1" }), false);
    await listener.close();
  });

  test("no listener leaves the address to Bun, whose default is the whole network", () => {
    const source = readFileSync(join(import.meta.dirname, "../../src/http/listener.ts"), "utf8");
    const calls = [...source.matchAll(/Bun\.serve\((.*)/g)].map(([, options]) => options);
    assert.equal(calls.length, 2);
    for (const options of calls) assert.match(options!, /^\{ (unix: socket|hostname, port), /);
  });
});

describe("HTTP-06 a request on the port presents the token of this start", () => {
  const COMMAND = { "Content-Type": "application/json", "Idempotency-Key": "0123456789abcdef" };

  test("without it, or with another one, nothing is answered and nothing is recorded", async () => {
    const { port, token, good, root } = await startOnPort();
    assert.equal(Buffer.from(token, "base64url").length, 32);
    const before = ledgerOf(root).length;
    const { Authorization: _, ...anonymous } = good;
    const wrong: Record<string, string | null>[] = [
      { Authorization: null }, { Authorization: "" }, { Authorization: "Bearer" }, { Authorization: token }, { Authorization: `Basic ${token}` }, { Authorization: `Bearer ${token}x` },
      { Authorization: `Bearer ${token.slice(0, -1)}` }, { Authorization: `Bearer ${token.toLowerCase()}` }, { Authorization: `bearer ${token}, Bearer x` }, { "X-Token": token }, { Cookie: `token=${token}` },
    ];
    for (const headers of wrong) {
      for (const [method, path] of [["GET", HEALTH], ["GET", "/v1/nothing"], ["GET", "/v1/events?after=start"], ["POST", "/v1/glossary"]] as const) {
        const { answers: [answer] } = await exchange({ port }, requestText(method, path, { ...anonymous, ...(method === "POST" && COMMAND), ...headers }, method === "POST" ? '{"add":["A1"]}' : ""));
        assert.deepEqual([answer?.status, answer?.code, answer?.headers.get("www-authenticate")], [401, "token_required", "Bearer"], `${method} ${path} ${JSON.stringify(headers)}`);
        assert.match(answer!.body, /"applied":"(no|not_by_this_attempt)"/);
      }
    }
    assert.equal(ledgerOf(root).length, before);
    // In the address it would end in histories and logs. It is refused there although the header is right.
    assert.equal((await exchange({ port }, requestText("GET", `${HEALTH}?token=${token}`, good))).answers[0]?.code, "invalid_request");
    assert.equal((await exchange({ port }, requestText("GET", `${HEALTH}?token=${token}`, anonymous))).answers[0]?.code, "token_required");
  });

  test("it is made anew at every start, lies in a private file, and is gone after the stop", async () => {
    const first = await startOnPort();
    const { tokenFile, url } = endpointOf(first.root)!;
    assert.equal(url, `http://127.0.0.1:${first.port}`);
    assert.equal(statSync(tokenFile).mode & 0o777, 0o600);
    assert.equal(statSync(join(tokenFile, "..")).mode & 0o777, 0o700);
    await first.stop();
    assert.throws(() => statSync(tokenFile), { code: "ENOENT" });

    const second = await startOnPort({ root: first.root });
    assert.notEqual(second.token, first.token);
    const old = { ...second.good, Authorization: first.good.Authorization };
    assert.equal((await exchange({ port: second.port }, requestText("GET", HEALTH, old))).answers[0]?.code, "token_required");
    assert.equal((await exchange({ port: second.port }, requestText("GET", HEALTH, second.good))).answers[0]?.status, 200);
    await second.stop();

    // What a killed server left behind must not look like the token of the next one.
    writeFileSync(tokenFile, first.token);
    await startTestServer({ root: first.root });
    assert.equal(existsSync(tokenFile), false);
  });

  test("it is in that file and nowhere else", async () => {
    const { port, token, good, root, seams, client } = await startOnPort();
    const answers = [await exchange({ port }, requestText("GET", HEALTH, good)), await exchange({ port }, requestText("GET", "/v1/nothing", good)), await exchange({ port }, requestText("GET", HEALTH, { ...good, Authorization: "Bearer x" }))];
    seams.steps.fail("command.validated");
    (await client.call("changeGlossary", { body: { add: ["A1"] } })).refused("internal");
    (await client.call("changeGlossary", { body: { add: ["B2"] } })).ok();
    assert.equal(JSON.stringify(answers).includes(token), false);
    assert.equal(JSON.stringify(seams.log.entries).includes(token), false);
    // Every program of this account can read both of a running process.
    assert.equal(JSON.stringify([process.env, process.argv, process.title]).includes(token), false);
    const holding = globSync("**/*", { cwd: root, withFileTypes: true, exclude: () => false }).concat(globSync(".keraia/**/*", { cwd: root, withFileTypes: true }))
      .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).filter((path) => readFileSync(path).includes(token));
    assert.deepEqual([...new Set(holding)].map((path) => path.slice(path.lastIndexOf(".keraia"))), [".keraia/run/token"]);
  });

  test("the socket needs none, and the capabilities say on either side what holds there", async () => {
    const { client, port, good } = await startOnPort();
    (await client.call("getHealth")).ok();
    assert.equal((await client.call("getCapabilities")).ok().authentication, "none");
    const answer = await fetch(`http://127.0.0.1:${port}/v1/capabilities`, { headers: { Authorization: good.Authorization, "X-Keraia-Client": "t/0" } });
    assert.equal(((await answer.json()) as { authentication: string }).authentication, "token");
  });
});
