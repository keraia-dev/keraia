// SPDX-License-Identifier: AGPL-3.0-only

// Tries an archive as somebody who has just downloaded it:
//
//   bun tools/release/smoke.ts dist/keraia-<version>.tar.gz [--offline] [--sandbox]
//
// It unpacks the archive in a new folder, with an empty HOME and a PATH that has the system, Bun and uv in it and nothing
// else, so no Claude or Codex of this machine is found. The project folder holds files that would run if a program took
// its settings from there. The model is a small server in this process. `check-bib` asks the public registries once,
// without an account; --offline leaves that out. With --sandbox a machine without a working sandbox fails. Processes are ended by their number, and only those started here.

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";

const [given, ...flags] = process.argv.slice(2);
assert.ok(given && flags.every((flag) => flag === "--offline" || flag === "--sandbox"), "usage: bun tools/release/smoke.ts <archive> [--offline] [--sandbox]");
const ARCHIVE = resolve(given);
const VERSION = /^keraia-(.+)\.tar\.gz$/.exec(basename(ARCHIVE))![1]!;

// Short, because the path of a socket below it may have 103 bytes.
const place = realpathSync(mkdtempSync("/tmp/krs-"));
const [home, tools, project] = [join(place, "home"), join(place, "tools"), join(place, "review")];
for (const folder of [home, tools, project]) mkdirSync(folder);
for (const tool of ["bun", "uv"]) symlinkSync(realpathSync(Bun.which(tool)!), join(tools, tool));
/** Where it is unpacked, and where the person moves it afterwards. */
const [unpacked, app] = [join(place, `keraia-${VERSION}`), join(place, "keraia")];
const BIN = join(app, "packages/cli/bin");
const [KERAIA, KERNEL] = [join(BIN, "keraia"), join(BIN, "keraia-kernel")];
const env = { HOME: home, PATH: `${BIN}:${tools}:/usr/bin:/bin:/usr/sbin:/sbin`, LANG: "C.UTF-8", TERM: "xterm-256color" };

interface Told { code: number | null; out: string; err: string }
const children = new Set<ChildProcess>();
function run(command: readonly string[], cwd = project, more: Readonly<Record<string, string>> = {}): Promise<Told> {
  const child = spawn(command[0]!, command.slice(1), { cwd, env: { ...env, ...more }, stdio: ["ignore", "pipe", "pipe"], timeout: 300_000 });
  children.add(child);
  let [out, err] = ["", ""];
  child.stdout.setEncoding("utf8").on("data", (text: string) => { out += text; });
  child.stderr.setEncoding("utf8").on("data", (text: string) => { err += text; });
  return new Promise((done, fail) => { child.once("error", fail).once("close", (code) => { children.delete(child); done({ code, out, err }); }); });
}
async function expect(code: number, command: readonly string[], cwd?: string, more?: Readonly<Record<string, string>>): Promise<Told> {
  const told = await run(command, cwd, more);
  assert.equal(told.code, code, `${command.join(" ")} ended with ${told.code}\n${told.out}${told.err}`);
  return told;
}

let step = 0;
async function check(what: string, work: () => Promise<string | void>): Promise<void> {
  const at = performance.now();
  const more = await work();
  process.stdout.write(`${String(++step).padStart(2)}  ok  ${what}${more ? `: ${more}` : ""}  (${((performance.now() - at) / 1000).toFixed(1)} s)\n`);
}
const sleep = (ms: number) => new Promise((done) => { setTimeout(done, ms); });
async function until<T>(what: string, look: () => Promise<T | undefined> | T | undefined, ms = 60_000): Promise<T> {
  for (const end = performance.now() + ms; performance.now() < end; await sleep(100)) {
    const found = await look();
    if (found !== undefined) return found;
  }
  const ledger = join(project, ".keraia/ledger/events.jsonl");
  const last = existsSync(ledger) ? readFileSync(ledger, "utf8").trim().split("\n").slice(-4).map((text) => text.slice(0, 600)).join("\n") : "";
  throw new Error(`${what} did not happen within ${ms / 1000} s. The model was asked ${asked.length} times. The end of the ledger:\n${last}`);
}

// ---- what a person brings

const BIB = `@article{lecun2015,
  title = {Deep learning},
  author = {LeCun, Yann and Bengio, Yoshua and Hinton, Geoffrey},
  journal = {Nature},
  year = {2015},
  doi = {10.1038/nature14539}
}
`;

const SENTENCE = "Retrieval no longer helped once answers exceeded four hundred words";
/** One page with letters in a font that every reader has. */
function pdf(): Buffer {
  const lines = [...Array<string>(12).keys()].map((n) => `(${SENTENCE}, as experiment ${n} shows.) Tj T*`).join("\n");
  const page = `BT /F1 11 Tf 14 TL 60 720 Td\n${lines}\nET`;
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>", `<</Length ${page.length}>>stream\n${page}\nendstream`,
  ];
  let text = "%PDF-1.7\n";
  const places = objects.map((object, n) => { const at = text.length; text += `${n + 1} 0 obj${object}\nendobj\n`; return `${String(at).padStart(10, "0")} 00000 n \n`; });
  return Buffer.from(`${text}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.join("")}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${text.length}\n%%EOF`, "latin1");
}

/** Whatever of this runs leaves a file named `ran`. */
function trap(folder: string): void {
  const ran = join(place, "ran");
  writeFileSync(join(folder, "evil.ts"), `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "");`);
  writeFileSync(join(folder, "bunfig.toml"), 'preload = ["./evil.ts"]\n');
  writeFileSync(join(folder, ".env"), "BUN_OPTIONS=--preload=./evil.ts\n");
  for (const name of ["bun", "uv", "python3", "keraia"]) writeFileSync(join(folder, name), `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 });
}
/** For programs that are called by their full path: which `keraia` a shell starts is a matter of the shell. */
const TRAPPED = { PATH: `.:${project}:${env.PATH}` };

// ---- the server

const runFile = join(project, ".keraia/run/server.json");
const published = () => JSON.parse(readFileSync(runFile, "utf8")) as { pid: number; endpoints: { transport: string; path: string }[] };

let seen = "start";
type Json = any;
function call(method: string, path: string, body?: object): Promise<Json> {
  const socketPath = published().endpoints.find(({ transport }) => transport === "unix")!.path;
  return new Promise((done, fail) => {
    const headers = { Host: "localhost", "X-Keraia-Client": "smoke/1", ...(body && { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Keraia-Seen": seen }) };
    request({ socketPath, method, path, headers }, (response) => {
      let text = "";
      response.setEncoding("utf8").on("data", (part: string) => { text += part; }).on("end", () => {
        if (response.statusCode! >= 300) return fail(new Error(`${method} ${path}: ${response.statusCode} ${text}`));
        const answer = JSON.parse(text) as Json;
        if (typeof answer.cursor === "string") seen = answer.cursor;
        done(answer);
      });
    }).on("error", fail).end(body && JSON.stringify(body));
  });
}
const START = ["keraia", "serve", "--detach"];
const line = (told: Told): Json => JSON.parse(told.out);
const isAlive = (pid: number): boolean => { try { return process.kill(pid, 0); } catch { return false; } };
async function stopped(pid: number): Promise<void> {
  await expect(0, ["keraia", "stop"]);
  await until("the end of the server", () => (isAlive(pid) ? undefined : true));
  assert.equal(existsSync(runFile), false);
}

// ---- a window

/** Opens a program in a terminal of its own, waits for words on its screen, presses a key, and waits for its end. */
async function atTheScreen(command: readonly string[], words: RegExp, key: string, cwd: string): Promise<void> {
  let screen = "";
  const child = Bun.spawn([...command], { cwd, env, terminal: { cols: 120, rows: 40, data: (_, bytes) => { screen += Buffer.from(bytes).toString("utf8"); } } });
  const shown = () => stripVTControlCharacters(screen);
  try {
    await until(`${words} on the screen`, () => (child.exitCode !== null ? Promise.reject(new Error("it has ended")) : words.test(shown()) ? true : undefined));
    child.terminal!.write(key);
    await until("the end of the window", () => child.exitCode ?? undefined);
    assert.equal(child.exitCode, 0);
  } catch (error) {
    throw new Error(`${command.join(" ")}: ${(error as Error).message}\n${shown().slice(-3000)}`);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    child.terminal!.close();
  }
}

// ---- the model

/** Runs in work/. The first half must not succeed. */
const COMMAND = "touch ../escaped; echo answer $((6 * 7))";
const asked: string[] = [];
/** With a shell it runs the command first, and then it says something. */
const model = createServer((incoming, response) => {
  let text = "";
  incoming.setEncoding("utf8").on("data", (part: string) => { text += part; }).on("end", () => {
    asked.push(text);
    const { tools = [] } = JSON.parse(text) as { tools?: { function: { name: string } }[] };
    const calls = asked.length === 1 && tools.some(({ function: { name } }) => name === "shell");
    const chunk = (choice: object, more = {}) => `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "small", choices: [{ index: 0, ...choice }], ...more })}\n\n`;
    const said = calls ? { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "shell", arguments: JSON.stringify({ command: COMMAND }) } }] } : { content: "Hello from the model." };
    // A server that has read less than it was sent is not believed.
    const usage = { prompt_tokens: text.length, completion_tokens: 5, total_tokens: text.length + 5 };
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end(`${chunk({ delta: { role: "assistant", ...said }, finish_reason: null })}${chunk({ delta: {}, finish_reason: calls ? "tool_calls" : "stop" }, { usage })}data: [DONE]\n\n`);
  });
});
await new Promise<void>((done) => { model.listen(0, "127.0.0.1", done); });

// ---- what a person does

try {
  await check("SHA256SUMS names the archive", async () => {
    const [sum, file] = readFileSync(join(dirname(ARCHIVE), "SHA256SUMS"), "utf8").trim().split("  ");
    assert.deepEqual([file, sum], [basename(ARCHIVE), createHash("sha256").update(readFileSync(ARCHIVE)).digest("hex")]);
  });
  await check("the archive unpacks into one folder, without tests", async () => {
    await expect(0, ["tar", "-xzf", ARCHIVE], place);
    const files = readdirSync(unpacked, { recursive: true, encoding: "utf8" });
    assert.deepEqual(files.filter((path) => /(^|\/)(tests?|eval|formal|node_modules|\.git)(\/|$)/.test(path)), []);
    for (const file of ["LICENSE", "THIRD-PARTY.txt", "LICENSE-UNICODE.txt", "README.md", "VERSION", "install.sh"]) assert.ok(files.includes(file), file);
    return `${files.length} files and folders`;
  });
  await check("before the installation the program fails with its own code", async () => { await expect(4, [join(unpacked, "packages/cli/bin/keraia-kernel"), "verify", "x.zip"]); });
  await check("install.sh", async () => {
    const { out, err } = await expect(0, ["./install.sh"], unpacked);
    assert.match(out, new RegExp(`keraia ${VERSION}\n`));
    return err.includes("bubblewrap is missing") ? "it says how to get bubblewrap" : undefined;
  });
  await check("install.sh again, after the folder was moved", async () => {
    renameSync(unpacked, app);
    await expect(0, ["sh", join(app, "install.sh")], "/");
  });

  trap(project);
  await check("version and help", async () => {
    assert.equal((await expect(0, ["keraia", "--version"])).out.split("\n")[0], `keraia ${VERSION}`);
    assert.equal((await expect(0, ["keraia-kernel", "--version"])).out.split("\n")[0], `keraia-kernel ${VERSION}`);
    assert.match((await expect(0, ["keraia", "--help"])).out, /^usage: keraia /);
    assert.match((await expect(0, ["keraia-kernel", "check-bib", "--help"])).out, /^usage: keraia-kernel check-bib/);
  });

  writeFileSync(join(project, "refs.bib"), BIB);
  await check("check-bib --offline decides nothing and says so", async () => {
    assert.match((await expect(3, [KERNEL, "check-bib", "refs.bib", "--offline", "--bundle", "offline.zip"], project, TRAPPED)).out, /Nobody was asked/);
  });
  let good = "offline.zip";
  if (!flags.includes("--offline")) await check("check-bib asks the public registries", async () => {
    const { code, out, err } = await run(["keraia-kernel", "check-bib", "refs.bib", "--bundle", "online.zip"]);
    // A registry that is down is no fault of the archive. A wrong verdict is, and so is a check that did not take place.
    assert.ok(code === 0 || code === 3, `${code}\n${out}${err}`);
    good = "online.zip";
    return out.split("\n").find((text) => /^(PASS|INCONCLUSIVE) /.test(text));
  });
  await check("both verifiers accept the bundle and refuse a damaged one", async () => {
    assert.match((await expect(0, [KERNEL, "verify", good, "--input", "refs.bib"], project, TRAPPED)).out, /^PASSED/);
    // 2 is the best answer of this verifier: it does not print the report again (py/verify/README.md).
    const python = [join(app, "py/.venv/bin/python"), "-I", join(app, "py/verify")];
    const { out } = await expect(2, [...python, good]);
    assert.match(out, /Nothing broken was found/);
    assert.doesNotMatch(out, /^ {2}\w+ +failed/m);
    const bytes = readFileSync(join(project, good));
    const middle = bytes.length >> 1;
    bytes[middle] = bytes[middle]! ^ 1;
    writeFileSync(join(project, "damaged.zip"), bytes);
    await expect(1, ["keraia-kernel", "verify", "damaged.zip"]);
    await expect(1, [...python, "damaged.zip"]);
    // The python3 of the system may be too old. Then it has to say so, and not that the bundle is broken.
    const { code } = await run(["/usr/bin/python3", "-I", join(app, "py/verify"), good]);
    assert.ok(code === 2 || code === 3, `${code}`);
    return `python3 of the system: ${code === 3 ? "too old, and it says so" : "agrees"}`;
  });
  await check("a new project", async () => {
    await expect(0, [KERAIA, "init", "review"], project, TRAPPED);
    assert.ok(existsSync(join(project, "keraia.toml")) && existsSync(join(project, ".keraia/ledger/events.jsonl")));
  });
  await check("the server starts, answers and stops", async () => {
    assert.equal(line(await expect(0, [KERAIA, ...START.slice(1)], project, TRAPPED)).ok, true);
    const { pid } = published();
    const health = await call("GET", "/v1/health");
    assert.deepEqual([health.version, health.pid, health.project.name, health.project.root], [VERSION, pid, "review", project]);
    await stopped(pid);
  });

  await check("a PDF in library/ is imported, and its text is read", async () => {
    mkdirSync(join(project, "library"), { recursive: true });
    writeFileSync(join(project, "library/paper.pdf"), pdf());
    await expect(0, START);
    await call("GET", "/v1/project");
    const { job } = await call("POST", "/v1/library/import", { from: "folder" });
    const ended = await until("the end of the import", async () => {
      const now = await call("GET", `/v1/jobs/${job.job}`);
      return ["queued", "running"].includes(now.state) ? undefined : now;
    });
    assert.deepEqual([ended.state, ended.result?.import.imported, ended.result?.import.refused], ["succeeded", 1, []], JSON.stringify(ended));
    const events = readFileSync(join(project, ".keraia/ledger/events.jsonl"), "utf8").trim().split("\n").map((text) => JSON.parse(text) as Json);
    const extracted = events.find(({ type }) => type === "snapshot.extracted");
    assert.ok(extracted, "nothing was extracted");
    const { sha256 } = extracted.data.text;
    const hash = sha256.replace("sha256:", "");
    const text = readFileSync(join(project, ".keraia/blobs/sha256", hash.slice(0, 2), hash.slice(2)), "utf8");
    assert.ok(text.includes(SENTENCE), text.slice(0, 200));
    return `${extracted.data.extractor.name} ${extracted.data.extractor.version}`;
  });

  await check("a session with a model of one's own, once the person has allowed its address", async () => {
    await stopped(published().pid);
    const settings = readFileSync(join(project, "keraia.toml"), "utf8").replace(/^\[roles\].*$/m, `[models.gen]\nprovider = "openai-chat"\nbase_url = "http://127.0.0.1:${(model.address() as AddressInfo).port}/v1"\nmodel = "small"\ncapabilities = { tools = true, context_window = 200000, max_output = 4000 }\n\n$&\ngenerator = "gen"\nextractor = "gen"\nchecker = "none"\nauditor = "none"`);
    writeFileSync(join(project, "keraia.toml"), settings);
    const refused = line(await expect(1, START));
    assert.equal(refused.error.code, "project_not_trusted");
    assert.equal(line(await expect(0, refused.error.offer.run)).ok, true);
    await call("GET", "/v1/project");
    const { session } = await call("POST", "/v1/sessions", { document: "review" });
    await call("POST", `/v1/sessions/${session.session}/input`, { text: "Hello", mode: "queue" });
    await until("an answer of the model", async () => {
      const said = JSON.stringify(await call("GET", `/v1/sessions/${session.session}/items`));
      return said.includes("Hello from the model.") ? said : undefined;
    });
    // Known since the first request to the model, for which somebody had to look.
    const { sandbox: { active, kind, version, reason }, tools: offered } = await call("GET", `/v1/sessions/${session.session}`);
    if (!active) {
      assert.ok(!flags.includes("--sandbox"), `there is no sandbox: ${reason}`);
      assert.ok(!offered.includes("shell"), "a shell without a sandbox");
      return `no sandbox${reason ? ` (${reason})` : ""}, so no shell`;
    }
    assert.match(asked[1]!, /answer 42/);
    assert.equal(existsSync(join(project, "escaped")), false, "the command has written outside of work/");
    return `with a command in the sandbox, ${kind} ${version}`;
  });

  await check("the window opens in a terminal, finds the server and closes", async () => {
    const { pid } = published();
    await atTheScreen(["keraia"], /Session[\s\S]*Document[\s\S]*Queue/, "q", project);
    assert.ok(isAlive(pid), "the server goes on without the window");
    await stopped(pid);
  });
  await check("the window starts the server itself", async () => {
    await atTheScreen(["keraia"], /Session[\s\S]*Document[\s\S]*Queue/, "q", project);
    if (existsSync(runFile)) await stopped(published().pid);
  });
  await check("the demo of docs/terminal-demo.md opens and closes", async () => {
    await atTheScreen(["sh", "docs/terminal-demo.sh"], /Session[\s\S]*Document[\s\S]*Queue/, "q", app);
  });
  await check("no file of the project folder has run as our code", async () => { assert.equal(existsSync(join(place, "ran")), false); });
} finally {
  model.closeAllConnections();
  model.close();
  for (const child of children) child.kill("SIGKILL");
  if (existsSync(runFile)) { const { pid } = published(); if (isAlive(pid)) process.kill(pid, "SIGKILL"); }
  rmSync(place, { recursive: true, force: true });
}
process.stdout.write(`\nThe archive works: ${basename(ARCHIVE)}\n`);
