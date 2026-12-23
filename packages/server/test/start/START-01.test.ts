// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { Ledger } from "@keraia/kernel/core";
import { askHealth, publishedServer } from "../../src/client/index.ts";
import { StartError } from "../../src/codes.ts";
import { TestClient } from "../support/client.ts";
import { knowLedger, newProject } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { KERAIA, PATIENT, begin, canonical, changeEvents, edit, endLater, headFile, launch, listing, lockFile, refusal, runFile, stop } from "./support.ts";


interface Fault {
  readonly code: string;
  /** Makes the fault in a healthy project that this machine knows. Returns the folder to start in, if it is another one. */
  make(root: string): Promise<string | void> | string | void;
  details(root: string): object;
  offer?: readonly string[];
  /** Whatever is found out after the socket exists has made `run`; the rest of the folder is as it was. */
  isLate?: true;
  args?: readonly string[];
}

const FAULTS: Fault[] = [
  { code: "ledger_missing", make: (root) => rmSync(join(root, ".keraia"), { recursive: true }), details: () => ({}) },
  { code: "project_nested", make: (root) => join(root, "work"), details: (root) => ({ root: join(root, "work"), inside: root }) },
  { code: "settings_invalid", make: (root) => writeFileSync(join(root, "policy.toml"), "no toml"), details: () => ({ file: "policy.toml", fields: [{ path: "policy.toml", problem: "policy.toml: the statement that begins on line 1 is not TOML" }] }) },
  {
    code: "unsafe_layout", details: () => ({ entries: ["work"] }),
    make(root) { rmSync(join(root, "work"), { recursive: true }); symlinkSync("/usr", join(root, "work")); },
  },
  {
    code: "project_not_trusted", make: (root) => edit(join(root, "keraia.toml"), 'search = "none"', 'search = "brave"'), details: () => ({ settings: [{ name: "web.search", value: "brave" }] }),
    offer: ["keraia", "serve", "--detach", "--trust", "sha256:"],
  },
  {
    code: "locked_by_other_host",
    make: (root) => writeFileSync(lockFile(root), JSON.stringify({ pid: 4711, startedAt: "2026-12-01T10:00:00.000Z", host: "other", program: "keraia serve", hostId: "other", boot: "b", start: "s", file: "1:1", token: "t" })),
    details: () => ({ pid: 4711, host: "other", startedAt: "2026-12-01T10:00:00.000Z", command: "keraia serve" }),
  },
  {
    code: "locked", details: () => ({ pid: process.pid, command: "keraia-kernel" }),
    make(root) { const ledger = Ledger.open(join(root, ".keraia/ledger")); after(() => ledger.close()); knowLedger(root); },
  },
  { code: "ledger_torn", make: (root) => changeEvents(root, (bytes) => Buffer.concat([bytes, Buffer.from('{"half')])), details: () => ({ line: 1, tailBytes: 6 }), offer: ["keraia-kernel", "ledger", "recover"], isLate: true },
  {
    code: "ledger_truncated", details: () => ({ expected: 5, found: 0 }), offer: ["keraia-kernel", "ledger", "recover", "--accept-lost-events"], isLate: true,
    make: (root) => writeFileSync(headFile(root), `${JSON.stringify({ seq: 5, hash: `sha256:${"0".repeat(64)}` })}\n`),
  },
  { code: "ledger_head_mismatch", make: (root) => rmSync(headFile(root)), details: () => ({ head: "missing" }), offer: ["keraia-kernel", "ledger", "recover", "--accept-unproven-end"], isLate: true },
  {
    code: "ledger_head_mismatch", make: (root) => writeFileSync(headFile(root), `${JSON.stringify({ seq: 0, hash: `sha256:${"0".repeat(64)}` })}\n`),
    details: () => ({ head: "other_ledger" }), isLate: true,
  },
  { code: "unsafe_runtime_dir", make: (root) => symlinkSync("/usr", join(root, ".keraia/run")), details: (root) => ({ path: join(root, ".keraia/run") }), isLate: true },
  { code: "socket_path_occupied", make(root) { mkdirSync(runFile(root), { mode: 0o700 }); writeFileSync(runFile(root, "server.sock"), "mine"); }, details: (root) => ({ path: runFile(root, "server.sock") }), isLate: true },
];

/** What a start may leave besides the folder as it was: `run` and the log, but nothing in them that clients look for. */
const withoutRun = (files: string[]) => files.filter((name) => !/^\.keraia\/(run|log)/.test(name));

describe("START-01 order of a start, and the report of a failed one", () => {
  test("START-01 the steps come in this order, and until the last one nothing is answered but health", async () => {
    const root = newProject();
    const seams = testSeams();
    const hold = seams.steps.hold("start.load");
    const starting = begin(root, { seams });
    await hold.reached;
    const client = new TestClient(runFile(root, "server.sock"), "start");
    assert.equal((await client.call("getHealth")).ok().status.state, "starting");
    const answers = await Promise.all([
      client.call("getProject"), client.call("getCapabilities"), client.call("listSessions"), client.call("listClaims"), client.call("listSources"),
      client.call("listJobs"), client.call("listDocuments"), client.call("createSession"), client.call("changeGlossary", { body: { add: ["x"] } }), client.call("getBlob", { params: { sha256: `sha256:${"0".repeat(64)}` } }),
    ]);
    for (const answer of answers) answer.refused("starting");
    hold.release();
    const server = await starting;
    assert.deepEqual(seams.steps.passed.filter((step) => step.startsWith("start.") || step === "lock.acquired"),
      ["start.harden", "start.inspect", "start.lock", "lock.acquired", "start.room", "start.load", "start.recover", "start.ready"]);
    assert.equal((await client.call("getHealth")).ok().status.state, "ready");
    await server.stop();
  });

  for (const { code, make, details, offer, isLate, args = [] } of FAULTS) {
    test(`START-01 the launcher says ${code} ${JSON.stringify(details("/p"))} in one line, with ${offer ? "an offer" : "no offer"}, and nothing is left`, PATIENT, async () => {
      const root = canonical(newProject());
      const folder = await make(root) ?? root;
      const before = listing(root);
      const line = await launch(folder, ...args);
      assert.ok(!line.ok);
      const { error } = line;
      assert.deepEqual([error.code, error.details], [code, details(root)]);
      assert.ok(error.message.length > 20 && error.message.endsWith(".") || code === "locked_by_other_host");
      if (offer) assert.ok(error.offer?.effect && error.offer.run.join(" ").startsWith(offer.join(" ")), JSON.stringify(error.offer));
      else assert.equal(error.offer, undefined);
      assert.equal(error.offer?.isLauncher, offer && offer[0] === "keraia");
      const after = listing(root);
      assert.deepEqual(isLate ? withoutRun(after) : after, isLate ? withoutRun(before) : before);
      if (code !== "socket_path_occupied" && code !== "unsafe_runtime_dir") assert.ok(!existsSync(runFile(root, "server.sock")) && !existsSync(runFile(root, "server.json")));
    });
  }

  /** The launcher looks for a server before any server can look at the folder. */
  const instead = (path: string, make: (path: string) => void) => { rmSync(path, { recursive: true, force: true }); make(path); };
  const pipe = (path: string) => { execFileSync("mkfifo", [path]); };
  const ODD: [what: string, code: string | undefined, make: (root: string) => void][] = [
    ["the lock is a pipe", "unsafe_layout", (root) => pipe(lockFile(root))],
    ["the lock is a link to itself", "unsafe_layout", (root) => symlinkSync("ledger.lock", lockFile(root))],
    ["the lock is a folder", "locked", (root) => { mkdirSync(lockFile(root)); }],
    ["the lock is closed to this account", "project_read_only", (root) => { writeFileSync(lockFile(root), "{"); chmodSync(lockFile(root), 0); }],
    ["the folder of the ledger is a file", "unsafe_layout", (root) => instead(join(root, ".keraia/ledger"), (path) => writeFileSync(path, "x"))],
    [".keraia is a file", "unsafe_layout", (root) => instead(join(root, ".keraia"), (path) => writeFileSync(path, "x"))],
    [".keraia is closed to this account", "project_read_only", (root) => chmodSync(join(root, ".keraia"), 0)],
    ["keraia.toml is closed to this account", "project_read_only", (root) => chmodSync(join(root, "keraia.toml"), 0)],
    ["server.json is a pipe", undefined, (root) => { mkdirSync(runFile(root), { mode: 0o700 }); pipe(runFile(root, "server.json")); }],
  ];
  for (const [what, code, make] of ODD) {
    test(`START-01 ${what}: the launcher says its one line, and stop has an answer`, { timeout: 30_000 }, async () => {
      const root = canonical(newProject());
      make(root);
      try {
        const line = await launch(root);
        assert.equal(line.ok ? undefined : line.error.code, code);
        const { code: status, output, errors } = await stop(root);
        assert.deepEqual([status, output, errors], [0, code === undefined ? "The server has ended.\n" : "No server runs for this folder.\n", ""]);
      } finally {
        for (const path of [join(root, ".keraia"), lockFile(root)]) if (existsSync(path)) chmodSync(path, 0o700);
      }
    });
  }

  test("START-01 a port that is taken ends the start, and the next one succeeds", PATIENT, async () => {
    const root = canonical(newProject());
    const other = createServer();
    await new Promise<void>((resolve) => { other.listen(0, "127.0.0.1", resolve); });
    after(() => other.close());
    const { port } = other.address() as { port: number };
    const line = await launch(root, "--tcp", String(port));
    assert.deepEqual(!line.ok && [line.error.code, line.error.details], ["port_in_use", { port }]);
    assert.deepEqual([existsSync(runFile(root, "server.json")), existsSync(lockFile(root))], [false, false]);
    assert.ok((await launch(root)).ok);
  });

  test("START-01 root is refused, and so is a folder that does not exist", async () => {
    const root = newProject();
    const before = listing(root);
    assert.equal((await refusal(root, { machine: { uid: 0 } })).code, "running_as_root");
    assert.deepEqual(listing(root), before);
    assert.equal((await refusal(join(root, "nowhere"))).code, "ledger_missing");
  });

  test("START-01 what the check of the ledger finds is the reason of the launcher, never only a line of the log", async () => {
    const seams = testSeams();
    seams.steps.fail("start.load", new StartError("ledger_inconsistent", "An event contradicts earlier ones.", { seq: 7 }));
    const error = await refusal(newProject(), { seams });
    assert.deepEqual([error.code, error.details], ["ledger_inconsistent", { seq: 7 }]);
  });

  test("START-01 a server outlives the terminal it was launched from", PATIENT, async () => {
    const root = canonical(newProject());
    let shown = "";
    const terminal = Bun.spawn([KERAIA, "serve", "--detach"], { cwd: root, env: process.env, terminal: { data: (_, bytes) => { shown += Buffer.from(bytes).toString("utf8"); } } });
    assert.equal(await terminal.exited, 0, shown);
    endLater(root);
    terminal.terminal!.close();
    await new Promise((resolve) => { setTimeout(resolve, 200); });
    const { socket, pid } = publishedServer(root)!;
    assert.equal((await askHealth(socket))?.pid, pid);
    assert.ok(shown.includes('"ok":true'));
  });

  test("START-01 what the launcher promises is true: the instance it names answers under the published path", PATIENT, async () => {
    const root = canonical(newProject());
    const line = await launch(root);
    const published = publishedServer(root)!;
    const health = await askHealth(published.socket);
    assert.deepEqual([line.ok && line.instance, health?.instance, health?.pid, health?.project?.root, health?.status.state], [published.instance, published.instance, published.pid, root, "ready"]);
    assert.deepEqual(await launch(root), line);
  });
});
