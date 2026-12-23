// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Mock } from "../../../docs/api/examples/mock.ts";
import { Connection, earlier, reconnectDelay, recovery, uncertain } from "../src/connection.ts";
import { findProject, runLauncher } from "../src/launcher.ts";
import { parseStream, socketPath } from "../src/socket.ts";

const story = readFileSync(new URL("../../../docs/api/examples/session.http.jsonl", import.meta.url), "utf8")
  .trim().split("\n").map(line => JSON.parse(line));
const project = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tui-")));
  writeFileSync(join(root, "keraia.toml"), "");
  return root;
};
async function until(condition: () => boolean, what: string) {
  for (const end = Date.now() + 4000; !condition(); await sleep(5)) assert.ok(Date.now() < end, what);
}
const offer = { run: ["/bin/echo", '{"ok":true}'], isLauncher: true };
async function connected(run: (api: Connection, mock: Mock, events: (name: string) => any[], log: string[]) => Promise<void>) {
  const root = project();
  const log: string[] = [];
  const mock = new Mock({ root, speed: 24, heartbeatMs: 100, log: line => log.push(line) });
  const notices = new Map<string, any[]>();
  const events = (name: string) => notices.get(name) ?? [];
  const api = new Connection(root, (name, data) => {
    if (!notices.has(name)) notices.set(name, []);
    events(name).push(data);
  });
  try {
    await mock.listen();
    await api.launch(offer);
    await until(() => api.state === "live", "waiting for the first live stream");
    await run(api, mock, events, log);
  } finally {
    api.close();
    if (!events("launcher").some(error => error.code === "stopping")) await mock.close();
    rmSync(root, { recursive: true, force: true });
  }
}

async function command(api: Connection, step: number, key: string = crypto.randomUUID()) {
  const { request } = story[step - 1];
  const op = step === 8 ? "createSession" : step === 9 ? "sendInput" : step === 12 ? "confirmPlan" :
    step === 27 || step === 31 ? "startRelease" : step === 33 ? "signRelease" : "recordDecisions";
  await until(() => api.cursor === request.headers["X-Keraia-Seen"] && api.can(op), "ready for command " + step);
  return api.command(op, request.path, request.body, key);
}

test("any byte split gives the same frames, including split UTF-8 and CRLF", () => {
  const raw = Buffer.from(': keepalive\r\nevent: hello\r\ndata: {"hello":"語"}\r\n\r\nevent: future\ndata: ignore\n\nevent: ledger\nid: 2.abc\ndata: {"type":"new","text":"é"}\n\n');
  for (let pos = 0; pos <= raw.length; pos++) {
    const frames: any[] = [];
    const parse = parseStream(frame => frames.push(frame));
    parse(raw.subarray(0, pos));
    parse(raw.subarray(pos));
    assert.deepEqual(frames, [{ event: "hello", data: { hello: "語" } }, { event: "ledger", id: "2.abc", data: { type: "new", text: "é" } }]);
  }
});

test("older cursors and job revisions lose, reconnect jitter caps at five seconds", () => {
  assert.ok(earlier({ cursor: "9.a" }, { cursor: "10.b" }));
  assert.ok(earlier({ revision: 2 }, { revision: 3 }));
  assert.ok(!earlier({ revision: 3 }, { revision: 3 }));
  for (let i = 0; i < 16; i++) {
    const ms = reconnectDelay(i);
    assert.ok(ms >= 0 && ms < Math.min(250 * 2 ** i, 5000));
  }
});

test("queries before discovery cannot fall back to HTTP over TCP", async () => {
  const api = new Connection(".", () => {});
  await assert.rejects(api.get("/v1/project"), { code: "unsafe_socket" });
  api.close();
});

test("canonical nearest project, private Unix directory and unknown launch offers", async () => {
  const root = project();
  const nested = join(root, "sub", "nested");
  const run = join(root, ".keraia", "run");
  mkdirSync(nested, { recursive: true });
  mkdirSync(run, { recursive: true });
  const unix = join(run, "server.sock");
  writeFileSync(join(run, "server.json"), JSON.stringify({ endpoints: [{ transport: "tcp" }, { transport: "unix", path: unix }] }));
  const answers: any[] = [];
  const api = new Connection(nested, (name, data) => { if (name === "launcher") answers.push(data); });
  try {
    assert.equal(findProject(nested), root);
    chmodSync(run, 0o755);
    assert.throws(() => socketPath(root), { code: "unsafe_socket" });
    chmodSync(run, 0o700);
    assert.equal(socketPath(root), unix);
    const error = { code: "future", message: "Read the new settings.", offer: { ...offer, effect: "Try again." } };
    await api.launch({ run: ["/bin/echo", JSON.stringify({ ok: false, error })], isLauncher: true });
    assert.deepEqual(answers, [error]);
    assert.equal(api.state, "failed");
    await assert.rejects(runLauncher(root, new AbortController().signal, { run: ["/usr/bin/false"], isLauncher: false }), { code: "command_failed" });
  } finally {
    api.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("the mock records each command with the current cursor and applies 3…182 once, even across a break", async () => {
  await connected(async (api, mock, events, log) => {
    assert.equal(api.has("futureCommand"), false);
    assert.equal(api.can("futureCommand"), false);
    const docs = api.get("/v1/documents");
    assert.equal(docs, api.get("/v1/documents"));
    const initial = await docs;
    assert.equal(await api.get("/v1/documents"), initial);
    assert.ok(log.some(line => line.includes("304")));
    for (const step of [8, 9, 12, 17, 18, 21, 25, 26, 27, 30, 31, 33]) await command(api, step);
    await until(() => Number.parseInt(api.cursor) === 182, "signed bundle");
    assert.equal(mock.step, 33);
    assert.deepEqual(events("applied"), Array.from({ length: 180 }, (_, i) => i + 3));
    assert.ok(events("state").includes("offline"));
    assert.ok(events("ledger").length < events("applied").length, "replay has no live notifications");
    assert.ok(log.every(line => !line.includes("invalid_cursor")));
  });
});

test("dropping a frame reconnects without replay prompts, silence and replacement also recover", async () => {
  await connected(async (api, mock, events) => {
    await mock.fault("drop");
    await command(api, 8);
    await until(() => events("ready").length > 1, "repaired stream");
    assert.deepEqual(events("applied"), [3, 4]);
    assert.deepEqual(events("ledger"), []);
    await mock.fault("silence");
    await until(() => events("ready").length > 2, "silence detected");
    await mock.fault("update");
    await until(() => events("ready").length > 3, "new projection read");
    assert.deepEqual(events("reset"), [{ reason: "instance" }, { reason: "projection" }]);
    await mock.fault("restore");
    await until(() => api.state === "live" && Number.parseInt(api.cursor) === 2, "fresh history");
    assert.equal(events("reset").at(-1).reason, "history");
    await mock.fault("stop");
    await until(() => api.state === "failed", "honoured a deliberate stop");
    assert.equal(events("launcher").at(-1).code, "stopping");
    assert.ok(!events("state").includes("relaunching"));
  });
});

test("during catch-up approval is blocked, and an unanswered message is settled by key", async () => {
  await connected(async (api, mock, events, log) => {
    await command(api, 8);
    await mock.fault("behind");
    await until(() => api.state === "behind", "behind");
    await assert.rejects(api.command("recordDecisions", "/v1/human/decisions", {}, crypto.randomUUID()), { code: "unavailable" });
    await mock.fault("lose");
    const key = crypto.randomUUID();
    await assert.rejects(command(api, 9, key), { code: "unclear" });
    await until(() => events("settled").length > 0, "message outcome");
    assert.deepEqual(events("settled"), [{ key, state: "recorded" }]);
    assert.equal(log.filter(line => line.startsWith("POST") && line.includes("/input")).length, 1);
    assert.ok(log.some(line => line.startsWith("GET /v1/commands/" + key)));
  });
});

for (const fault of ["fail", "forget"] as const) {
  test(fault + " during approval never repeats it or reports an unconfirmed failure", async () => {
    await connected(async (api, mock, events, log) => {
      await command(api, 8);
      await command(api, 9);
      await mock.fault(fault);
      const key = crypto.randomUUID();
      await assert.rejects(command(api, 12, key), { code: "unclear" });
      await until(() => api.state === "read-only", "read only");
      assert.ok(!api.can("confirmPlan") && !api.can("sendInput"));
      assert.ok(api.can("cancelJob") && api.can("abortTurn"));
      assert.deepEqual(events("settled"), []);
      await mock.fault("restart");
      await until(() => events("settled").length > 0, "approval outcome");
      assert.deepEqual(events("settled"), [{ key, state: fault === "fail" ? "recorded" : "not_recorded" }]);
      assert.equal(log.filter(line => line.includes("/confirm")).length, 1);
      assert.ok(!events("state").includes("relaunching"));
    });
  });
}

test("only an unexplained outage can launch the server after three refusals", () => {
  assert.equal(recovery("stopping", 5, 0, 10), "stopped");
  assert.equal(recovery("", 2, 0, 100), "wait");
  assert.equal(recovery("", 3, 0, 100), "launch");
  assert.equal(recovery("restarting", 5, 30_000, 29_999), "wait");
  assert.equal(recovery("", 5, 30_000, 30_000), "timeout");
});

test("read_only after a missing answer or an uncertain write cannot settle the command", () => {
  for (const applied of [undefined, "unknown"]) {
    const missing = uncertain(false, applied);
    assert.equal(missing, true);
    assert.equal(uncertain(missing, "not_by_this_attempt"), true);
    assert.equal(uncertain(missing, "no"), false);
  }
  assert.equal(uncertain(false, "not_by_this_attempt"), false);
});

test("a busy server retries a message with its original key and replayed responses keep only IDs", async () => {
  await connected(async (api, mock, events, log) => {
    const key = crypto.randomUUID();
    await mock.fault("busy");
    const session = await command(api, 8, key);
    assert.deepEqual(events("busy").length, 1);
    assert.equal(log.filter(line => line.startsWith("POST /v1/sessions ")).length, 3);
    const repeated = await api.command("createSession", "/v1/sessions", story[7].request.body, key);
    assert.equal(repeated.session.session, session.session.session);
    assert.equal(repeated.session.state, undefined);
    assert.equal(repeated.cursor, session.cursor);
  });
});

test("a program is done when it exits, even if what it started keeps its output open", async () => {
  // The started process outlives the program, as a server does. Its number comes back in the output.
  const answers = {
    launcher: { run: `sleep 10 & echo '{"ok":false,"error":{"code":"future","message":"'$!'"}}'; exit 1`, code: "future", pid: (error: any) => error.message },
    command: { run: "sleep 10 & echo $! >&2; exit 3", code: "command_failed", pid: (error: any) => error.details.output },
  };
  for (const [kind, { run, code, pid }] of Object.entries(answers)) {
    const error = await runLauncher("/", new AbortController().signal, { run: ["/bin/sh", "-c", run], isLauncher: kind === "launcher" }).catch(e => e);
    assert.equal(error.code, code);
    assert.ok(process.kill(Number(pid(error)), "SIGTERM"), kind + " was waited for beyond its exit");
  }
});
