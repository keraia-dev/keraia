// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import type { LedgerEvent } from "@keraia/schema";
import { type Parts, type Server, startServer } from "../../src/app.ts";
import { publishedServer } from "../../src/client/index.ts";
import { StartError } from "../../src/codes.ts";
import { LIMITS, type Limits } from "../../src/limits.ts";
import { type Consent, cursorOf } from "../../src/ports/index.ts";
import { type StartDeps, createStart } from "../../src/start/index.ts";
import { TestClient } from "../support/client.ts";
import type { StartLine } from "../support/process.ts";
import { knowLedger, newProject } from "../support/project.ts";
import { type TestSeams, testSeams } from "../support/seams.ts";

/** Real programs on a busy machine. */
export const PATIENT = { timeout: 120_000 };
export const KERAIA = join(import.meta.dirname, "../../../cli/bin/keraia");

export const eventsFile = (root: string): string => join(root, ".keraia/ledger/events.jsonl");
export const headFile = (root: string): string => join(root, ".keraia/ledger/head");
export const lockFile = (root: string): string => join(root, ".keraia/ledger/ledger.lock");
export const runFile = (root: string, name = ""): string => join(root, ".keraia/run", name);
export const canonical = (root: string): string => realpathSync.native(root);

/** A folder that goes with the test file. Short, because the path of a socket may have 103 bytes. */
export function scratch(): string {
  const folder = canonical(mkdtempSync(join(tmpdir(), "krt-")));
  after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** Every entry with its kind, its mode, and the hash of its content or the target of a link. */
export function listing(folder: string, prefix = ""): string[] {
  return readdirSync(folder, { withFileTypes: true }).toSorted((a, b) => (a.name < b.name ? -1 : 1)).flatMap((entry) => {
    const [path, name] = [join(folder, entry.name), `${prefix}${entry.name}`];
    const mode = (lstatSync(path).mode & 0o777).toString(8);
    if (entry.isSymbolicLink()) return [`${name} -> ${readlinkSync(path)}`];
    if (entry.isDirectory()) return [`${name}/ ${mode}`, ...listing(path, `${name}/`)];
    return [`${name} ${mode} ${entry.isFile() ? createHash("sha256").update(readFileSync(path)).digest("hex") : "special"}`];
  });
}

export interface Told { readonly code: number | null; readonly signal: string | null; readonly output: string; readonly errors: string }

/** A program from beginning to end, with the folder it is called from. */
export function told(command: readonly string[], cwd: string, env: Readonly<Record<string, string | undefined>> = {}): Promise<Told> {
  const [program, ...args] = command as [string, ...string[]];
  const child = spawn(program, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  after(() => { child.kill("SIGKILL"); });
  let [output, errors] = ["", ""];
  child.stdout.setEncoding("utf8").on("data", (text: string) => { output += text; });
  child.stderr.setEncoding("utf8").on("data", (text: string) => { errors += text; });
  return new Promise((resolve) => { child.once("close", (code, signal) => resolve({ code, signal, output, errors })); });
}

export type LauncherLine = Extract<StartLine, { ok: true }> | { ok: false; error: { code: string; message: string; details: Record<string, unknown>; offer?: { run: string[]; effect: string; isLauncher: boolean } } };

/** `keraia serve --detach` in this folder, as a client runs it. The server it leaves behind ends with the test file. */
export async function launch(root: string, ...args: string[]): Promise<LauncherLine> {
  const { code, output, errors } = await told([KERAIA, "serve", "--detach", ...args], root);
  endLater(root);
  assert.equal(output.split("\n").length, 2, `one line of JSON, not: ${output}${errors}`);
  const line = JSON.parse(output) as LauncherLine;
  assert.equal(code, line.ok ? 0 : 1);
  return line;
}
/** The folder is gone when the hooks of a test file run, so the process is remembered. */
export function endLater(root: string): void {
  const pid = publishedServer(root)?.pid;
  if (pid === undefined || pid === process.pid) return;
  after(() => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // It has ended.
    }
  });
}
export const stop = (root: string): Promise<Told> => told([KERAIA, "stop"], root);

export interface Beginning { consent?: Consent; machine?: StartDeps["machine"]; seams?: TestSeams; limits?: Partial<Limits>; parts?: Partial<Parts> }

/** Two starts must not make the same IDs. */
let beginnings = 0;

/** A start in this process that does not vouch for the ledger, unlike `startTestServer`. */
export async function begin(folder: string, { consent, machine, seams = testSeams(`beginning ${beginnings++}`), limits = {}, parts = {} }: Beginning = {}) {
  const umask = process.umask();
  try {
    const server = await startServer({
      folder, version: "0.0.0-test", seams, limits: { ...LIMITS, ...limits }, ...(consent && { consent }),
      parts: { createStart: (deps) => createStart({ ...deps, ...(machine && { machine }) }), ...parts },
    });
    let stopped: Promise<void> | undefined;
    const end = () => stopped ??= server.life.stop("stopping");
    after(end);
    return { ...server, seams, stop: end };
  } finally {
    process.umask(umask);
  }
}

/** The refusal of a start. */
export async function refusal(folder: string, beginning?: Beginning): Promise<StartError> {
  const error: unknown = await begin(folder, beginning).then(() => new Error("the server has started"), (reason: unknown) => reason);
  if (!(error instanceof StartError)) throw error;
  return error;
}

export const clientOf = ({ socket, records }: Pick<Server, "socket" | "records">): TestClient => new TestClient(socket, cursorOf(records.history.head));

/** A project that has been open here, with some more events, and is known to have ended in good order. */
export async function usedProject(changes = 1): Promise<string> {
  const root = canonical(newProject());
  const server = await begin(root);
  const client = clientOf(server);
  for (let i = 0; i < changes; i++) (await client.call("changeGlossary", { body: { add: [`Term ${i}`] } })).ok();
  await server.stop();
  return root;
}

export const eventsIn = (root: string): LedgerEvent[] => readFileSync(eventsFile(root), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as LedgerEvent);

/** Changes one place of a text file. */
export function edit(path: string, from: string, to: string): void {
  const text = readFileSync(path, "utf8");
  assert.ok(text.includes(from), `${path} has no ${from}`);
  writeFileSync(path, text.replace(from, () => to));
}

/** Changes the ledger behind the back of this machine, or as a crash would (`isOurs`). */
export function changeEvents(root: string, change: (bytes: Buffer) => Uint8Array, isOurs = true): void {
  writeFileSync(eventsFile(root), change(readFileSync(eventsFile(root))));
  if (isOurs) knowLedger(root);
}

/**
 * A small volume of its own, macOS only. `fill` sees it writable; afterwards it can be attached again read-only. Without
 * -nobrowse it would appear on the desktop.
 */
export async function onVolume(format: "APFS" | "ExFAT", { readonly = false, fill = () => {} }: { readonly?: boolean; fill?: (mount: string) => Promise<void> | void }, use: (mount: string) => Promise<void>): Promise<void> {
  const folder = scratch();
  const [image, mount] = [join(folder, "d.dmg"), join(folder, "v")];
  mkdirSync(mount);
  const hdiutil = (...args: string[]) => { execFileSync("hdiutil", args, { stdio: ["ignore", "ignore", "pipe"] }); };
  const attached = async (options: string[], action: (mount: string) => Promise<void> | void) => {
    hdiutil("attach", "-quiet", "-nobrowse", ...options, "-mountpoint", mount, image);
    try {
      await action(mount);
    } finally {
      hdiutil("detach", "-quiet", "-force", mount);
    }
  };
  hdiutil("create", "-quiet", "-size", "20m", "-fs", format, "-volname", "KeraiaTest", image);
  if (!readonly) return attached([], async (path) => { await fill(path); await use(path); });
  await attached([], fill);
  await attached(["-readonly"], use);
}
export const ON_MAC = { skip: process.platform === "darwin" ? false : "needs hdiutil", ...PATIENT };

const sha256 = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
export const canonicalJson = (value: unknown): string => JSON.stringify(value, (_, inner: unknown) =>
  typeof inner === "object" && inner !== null && !Array.isArray(inner) ? Object.fromEntries(Object.entries(inner).toSorted(([a], [b]) => (a < b ? -1 : 1))) : inner);

/** The hash of an event, computed without the kernel. `body` covers what happened, and `hash` the public header with `body` in it. */
export function seal({ v, seq, prev, type, doc, ...content }: Record<string, unknown>): string {
  return sha256(canonicalJson({ v, seq, prev, type, doc, body: sha256(canonicalJson(content)) }));
}

/** Changes events and makes the chain and the head right again, as somebody with a script could. */
export function rewriteLedger(root: string, change: (event: Record<string, unknown>) => Record<string, unknown>): void {
  let prev: unknown;
  let text = "";
  for (const event of eventsIn(root) as unknown as Record<string, unknown>[]) {
    const { hash: _, ...content } = change(event);
    const next = { ...content, prev: prev ?? content["prev"] };
    prev = seal(next);
    text += `${canonicalJson({ ...next, hash: prev })}\n`;
  }
  writeFileSync(eventsFile(root), text);
  writeFileSync(headFile(root), `${JSON.stringify({ seq: eventsIn(root).length - 1, hash: prev })}\n`);
}
